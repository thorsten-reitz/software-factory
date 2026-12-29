// Private host registry for one reviewed Workbench scope. Session mode
// rebuilds from witnessed results. Every use rechecks current authority.
import { randomBytes } from "node:crypto";
import { appendReceipt } from "./action-history.ts";
import type { FossSession } from "./foss-assistance.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { digest } from "./security-manifest.ts";
import {
  derivativeRecord, resolveProvenance, sourceRecord, sourceRef,
  type ProvenanceRecord, type SourceRef,
} from "./security-provenance.ts";
import { sourceContent, validQuery } from "./workbench-source-content.ts";
import { permits, requireSource, sourcePolicy, type SourceHost, type SourcePin, type SourcePlan, type Use } from "./workbench-source-policy.ts";
import { selectionPins, type SelectionRequest } from "./workbench-source-selection.ts";

type Range = { start: number; end: number };
type Passage = Range & { source: SourcePin; hash: string; search?: string };
type Search = { query: string; matches: string[]; complete: boolean; sources: SourceRef[] };
type Read = { passage: Passage; ref: SourceRef };
type Entry = { row: ProvenanceRecord; check: (use: Use) => void };
type Prompt = { input: SelectionRequest; reads: string[]; search?: string; extraRefs?: SourceRef[]; root: SourceRef };
export type SourceSnapshot = { id: string; text: string; query?: string };
const opaque = () => randomBytes(32).toString("hex");
const safe = <T>(fn: () => T) => { try { return fn(); } catch { return undefined; } };
const textSize = (text: string) => typeof text === "string" && text.isWellFormed() && !!text.trim() &&
  !text.includes("\0") && Buffer.byteLength(text) <= 65536;
const coverage = (all: boolean) => all ? "complete" as const : "partial" as const;

export const releaseBinding = (plan: SourcePlan, field: "selection" | "instruction", pin: string) =>
  fingerprint(["workbench-release/v1", plan, field, pin]);

export function workbenchSources(host: SourceHost, { session = false } = {}) {
  const plan = structuredClone(host.reviewed());
  requireSource(plan);
  const { scope } = sourcePolicy(host, plan);
  const binding = fingerprint(plan);
  // Rebuild private handles from witnessed results after restart. Their
  // scope includes the session, actor, document version and approved set.
  const keyFor = (...parts: unknown[]) => session ? fingerprint(["session-source/v1", binding, ...parts]) : opaque();
  const loaded = new Map<string, ReturnType<typeof sourceContent>>();
  const searched = new Set<string>();
  const entries = new Map<string, Entry>(), searches = new Map<string, Search>();
  const matches = new Map<string, Passage>(), reads = new Map<string, Read>(), prompts = new Map<string, Prompt>();
  const prepared = new Set<string>();
  const answers = new Map<string, { root: SourceRef; text: string; citations: string[]; prompt: Prompt }>();
  const citations = new Map<string, { answer: string; read: string }>();

  function register(row: ProvenanceRecord, check: Entry["check"]) {
    const ref = sourceRef(row);
    requireSource(entries.size < 512 || entries.has(ref.recordDigest));
    entries.set(ref.recordDigest, { row: structuredClone(row), check });
    return ref;
  }
  // The only bridge across scopes is a new, consumer-bound reference to an
  // exact approved origin. Never relax the equality rule for ordinary records.
  function lineage(use: Use = "model") {
    return {
      lookup: (ref: SourceRef) => structuredClone(entries.get(ref.recordDigest)?.row),
      current(row: ProvenanceRecord) {
        const entry = entries.get(sourceRef(row).recordDigest);
        if (!entry) return;
        entry.check(use);
        const { authority, revision, fingerprint, handling } = entry.row;
        return { access: true, authority, revision, fingerprint, handling: structuredClone(handling) };
      },
    };
  }
  function verify(refs: SourceRef[], use: Use) {
    sourcePolicy(host, plan);
    const result = resolveProvenance({ scope, refs, ...lineage(use),
      destination: plan.destination, audience: plan.audience });
    requireSource(result.status === "allow" && permits(result.handling, plan));
    if (result.handling.deploymentRules?.length)
      requireSource(host.eligible?.(plan.eligibility, result.handling.deploymentRules));
    return result;
  }

  function reopen(pin: SourcePin, use: Use, claimed = false) {
    const before = sourcePolicy(host, plan, pin, use);
    if (session && !claimed) {
      const content = loaded.get(pin.id);
      requireSource(content && content.digest === pin.digest);
      return content;
    }
    const doc = host.load(structuredClone(pin));
    requireSource(doc && (pin.kind === "file" ? doc.kind === "file" && doc.path === pin.path && doc.mode === pin.mode :
      doc.kind === "issue" && doc.number === pin.number));
    const content = sourceContent(doc);
    requireSource(content.digest === pin.digest && sourcePolicy(host, plan, pin, use).evidence === before.evidence);
    return content;
  }
  function origin(pin: SourcePin) {
    // The reviewed inventory already contains an exact content digest.
    // Register its pin without fetching bytes before the action claim.
    return register({ format: "factory-source/v1", kind: "source", inputs: [], fingerprint: pin.digest,
      scope, handling: pin.handling, authority: "workbench-source", revision: pin.revision,
      id: fingerprint(["origin/v1", binding, pin]) }, use => {
      sourcePolicy(host, plan, pin, use);
      if (session) sourcePolicy(host, plan, pin, "read");
      else reopen(pin, "read");
    });
  }
  // Protected history holds digests only. The reference records exactly who
  // read which revision and range, separately from any later model call.
  function record(source: SourcePin, use: Use, range: Range, hash: string) {
    const decision = sourcePolicy(host, plan, source, use);
    const receipt = { version: 1, consumer: binding, source, use, range, hash,
      actor: plan.actor, service: plan.service, evidence: decision.evidence };
    // The session action service records the claim and outcome once.
    // Replaying a checkpoint does not make a new read or receipt.
    if (session && use !== "cite") return receipt;
    const request = opaque();
    appendReceipt(decision.cfg, {
      at: decision.now, operation: "source-read", kind: "observed", reason: "observed",
      item: fingerprint(plan.item), projects: decision.projects.map(fingerprint),
      request, correlation: binding, attempt: request, scope: fingerprint(scope), descriptor: fingerprint(receipt),
      source: fingerprint(source), payload: hash, actor: fingerprint(plan.actor), service: fingerprint(plan.service),
      target: fingerprint([source.repoId, source.sourceId, source.revision, range]), audience: fingerprint(plan.audience),
      policy: fingerprint(["workbench-sources/v1", use, source.uses]), evidence: decision.evidence,
    });
    return receipt;
  }

  function search(query: string) {
    return safe(() => {
      requireSource(!session && validQuery(query) && searches.size < 16);
      sourcePolicy(host, plan);
      const key = opaque();
      const result: Search = { query, complete: plan.complete === true && plan.resources.length > 0, matches: [], sources: [] };
      for (const source of plan.resources) {
        if (result.matches.length >= 16) { result.complete = false; break; }
        const scanned = safe(() => {
          const content = reopen(source, "search");
          const found = content.search(query);
          record(source, "search", { start: 0, end: Buffer.byteLength(content.text) }, fingerprint([query, found]));
          return { content, found };
        });
        if (!scanned) { result.complete = false; continue; }
        result.sources.push(origin(source));
        if (scanned.found.truncated) result.complete = false;
        for (const range of scanned.found.matches) {
          if (result.matches.length >= 16) { result.complete = false; break; }
          const handle = opaque();
          matches.set(handle, { source, ...range, search: key, hash: digest(scanned.content.read(range.start, range.end)) });
          result.matches.push(handle);
        }
      }
      sourcePolicy(host, plan);
      searches.set(key, result);
      return { key, matches: [...result.matches], coverage: coverage(result.complete) };
    });
  }

  function passage(pin: SourcePin, requested?: Range, match?: Passage) {
    requireSource(reads.size < 64);
    const content = reopen(pin, "read");
    const start = requested ? requested.start : 0, end = requested ? requested.end : Buffer.byteLength(content.text);
    const text = content.read(start, end), hash = digest(text);
    requireSource(!match || hash === match.hash);
    const range = { start, end };
    const meta = { scope, handling: pin.handling, authority: "workbench-source", revision: pin.revision };
    const parent = origin(pin);
    const ref = register(derivativeRecord({ ...meta, kind: "excerpt", inputs: [parent], selection: range,
      parentContent: content.text, content: text, id: fingerprint(["excerpt/v1", parent, range]) }), () => {});
    const root = register(derivativeRecord({ ...meta, kind: "tool-output", inputs: [ref], content: text,
      id: fingerprint(["read/v1", ref, match?.search]) }), () => {
      if (match) sourcePolicy(host, plan, pin, "search");
    });
    verify([root], "read");
    const receipt = record(pin, "read", range, hash);
    const key = keyFor("passage", root);
    reads.set(key, { ref: root, passage: { source: pin, ...range, hash, search: match?.search } });
    return { key, text, root: structuredClone(root), receipt: structuredClone(receipt) };
  }
  function read(handle: string) {
    return safe(() => {
      const match = matches.get(handle);
      requireSource(!session && match);
      return passage(match.source, match, match);
    });
  }
  function retrieve(id: string, range?: Range) {
    return safe(() => {
      const pin = plan.resources.find(r => r.id === id);
      requireSource(!session && pin && (range === undefined || Object.keys(range).length === 2 &&
        Object.hasOwn(range, "start") && Object.hasOwn(range, "end")));
      return passage(pin, range);
    });
  }
  // The approved request names a resource, not its unread content. The
  // action service binds the literal query separately for each search.
  function resource(id: string, query?: string) {
    const pin = plan.resources.find(p => p.id === id);
    requireSource(session && pin && (query === undefined || validQuery(query)));
    const { evidence } = sourcePolicy(host, plan, pin, query === undefined ? "read" : "search");
    requireSource(pin.uses.includes("read") && pin.uses.includes("model"));
    return { pin, evidence };
  }
  function inventory(id: string, query?: string) {
    return safe(() => {
      const { pin, evidence } = resource(id, query), content = canonicalJSON(pin);
      const root = register(sourceRecord({ scope, handling: pin.handling, authority: "workbench-inventory",
        id: fingerprint(["inventory/v1", binding, pin]), revision: pin.revision, content }),
        () => { resource(id, query); });
      return { payload: Buffer.from(content), root, origin: origin(pin), evidence };
    });
  }
  function ranges(content: ReturnType<typeof sourceContent>, query?: string) {
    if (query === undefined) return [{ start: 0, end: Buffer.byteLength(content.read()) }];
    const result = content.search(query);
    requireSource(!result.truncated);
    return result.matches;
  }
  // Only the host's claimed receiver calls fetch. The checkpoint is private,
  // including nonmatching bytes needed to verify the exact approved digest.
  function fetch(id: string, query?: string): SourceSnapshot | undefined {
    return safe(() => {
      const { pin } = resource(id, query);
      const content = reopen(pin, query === undefined ? "read" : "search", true);
      ranges(content, query);
      return { id, text: content.text, ...(query !== undefined && { query }) };
    });
  }
  // Restore only the witnessed operation and its result. Every subsequent
  // use still resolves the live grant, head, policy and document authority.
  function restore(snapshot: SourceSnapshot) {
    return safe(() => {
      const { id, text, query } = snapshot;
      const { pin } = resource(id, query);
      requireSource(typeof text === "string" && text.isWellFormed() && digest(text) === pin.digest);
      const bytes = Buffer.from(text);
      const content = sourceContent(pin.kind === "file" ? { kind: "file", path: pin.path, mode: pin.mode, bytes } :
        { kind: "issue", number: pin.number, bytes });
      const selected = ranges(content, query);
      loaded.set(id, content);
      if (query !== undefined) searched.add(origin(pin).recordDigest);
      return selected.map(range => passage(pin, range, query === undefined ? undefined : {
        source: pin, ...range, search: keyFor("search", pin, query), hash: digest(content.read(range.start, range.end)),
      }));
    });
  }
  function released(input: SelectionRequest) {
    const saved = host.saved();
    requireSource(saved);
    const pins = selectionPins(plan.item, saved, input);
    function capture(field: "selection" | "instruction", pin: string) {
      const key = releaseBinding(plan, field, pin);
      const release = () => {
        const proof = host.release(key);
        requireSource(proof && proof.binding === key && Number.isSafeInteger(proof.expiresAt) &&
          proof.expiresAt > host.now() && permits(proof.handling, plan));
        return proof;
      };
      const proof = structuredClone(release());
      return register(sourceRecord({ scope, id: key, authority: "workbench-" + field, revision: pin,
        handling: proof.handling, content: pins[field] }), () => {
        sourcePolicy(host, plan);
        const current = host.saved();
        requireSource(current && selectionPins(plan.item, current, input).selectionPin === pins.selectionPin &&
          fingerprint(release()) === fingerprint(proof));
      });
    }
    return [capture("selection", pins.selectionPin), capture("instruction", pins.instructionPin), ...pins.contributors];
  }

  function readAgain(p: Passage, use: Use) {
    const text = reopen(p.source, use).read(p.start, p.end);
    requireSource(digest(text) === p.hash);
    return text;
  }
  function covered(p: Omit<Prompt, "root">) {
    if (!p.search) return;
    const search = searches.get(p.search);
    requireSource(search);
    // Absence is a claim about this literal query only. Never disclose a
    // separate private search term, or infer completeness from just the hits.
    if (!search.complete || !p.input.instruction.includes(search.query) && !p.input.selection.includes(search.query) ||
        !plan.resources.every(pin => pin.uses.includes("model") && pin.uses.includes("read"))) return;
    const used = p.reads.map(key => reads.get(key)!.passage);
    if (search.matches.every(key => {
      const match = matches.get(key)!;
      return used.some(r => r.search === p.search && r.source.id === match.source.id &&
        r.start === match.start && r.end === match.end && r.hash === match.hash);
    })) return search;
  }
  function compose(prompt: Omit<Prompt, "root">) {
    const { input, reads: keys } = prompt;
    const inputs = released(input);
    const passages = keys.map(key => {
      const result = reads.get(key);
      requireSource(result);
      inputs.push(result.ref);
      return { key, text: readAgain(result.passage, "model") };
    });
    const complete = covered(prompt);
    // Negative results also have contributors, even if no passage matched.
    if (complete) inputs.push(...complete.sources);
    if (prompt.extraRefs) {
      requireSource(session && Array.isArray(prompt.extraRefs) && prompt.extraRefs.length <= plan.resources.length &&
        [...prompt.extraRefs].every(ref => searched.has(ref.recordDigest)));
      inputs.push(...prompt.extraRefs);
    }
    const { handling } = verify(inputs, "model");
    const content = canonicalJSON({ instruction: input.instruction, selection: input.selection, passages,
      coverage: coverage(!!complete), query: complete?.query });
    requireSource(textSize(content));
    const root = register(derivativeRecord({ kind: "prompt", scope, revision: "1", inputs, handling,
      id: fingerprint(["prompt/v1", inputs, digest(content), prompt.search]), authority: "workbench", content }),
      () => { if (complete) for (const pin of plan.resources) sourcePolicy(host, plan, pin, "search"); });
    return { root, content };
  }
  function propose(input: SelectionRequest, keys: string[], search?: string, extraRefs?: SourceRef[]) {
    return safe(() => {
      sourcePolicy(host, plan);
      requireSource(prompts.size < 32 && Array.isArray(keys) && keys.length <= 16 && new Set(keys).size === keys.length);
      const proposal = structuredClone({ input, reads: keys, search, extraRefs });
      const { root } = compose(proposal);
      const key = keyFor("prompt", root);
      prompts.set(key, { ...proposal, root });
      return key;
    });
  }
  // Host-only input for #227. Rebuild immediately before use and supply the
  // live lineage adapter to the action service for its under-claim check.
  function modelInput(key: string) {
    return safe(() => {
      const prompt = prompts.get(key);
      requireSource(prompt);
      const { root, content } = compose(prompt);
      requireSource(root.recordDigest === prompt.root.recordDigest);
      const result = verify([root], "model");
      prepared.add(key);
      return { version: 1 as const, root, payload: Buffer.from(content),
        sources: result.refs.filter(ref => entries.get(ref.recordDigest)?.row.kind === "source") };
    });
  }

  // A provider envelope is a derivative of the released prompt and any
  // history. Rebuilding the same bytes under the claim must give the same pin.
  function envelope(content: string, inputs: SourceRef[]) {
    return safe(() => {
      requireSource(textSize(content));
      const { handling } = verify(inputs, "model");
      return register(derivativeRecord({ scope, kind: "prompt", content, inputs, handling, authority: "workbench",
        id: fingerprint(["envelope/v1", inputs, digest(content)]), revision: "1" }), () => {});
    });
  }
  function derive(kind: "summary" | "model-output" | "note" | "export", content: string, inputs: SourceRef[]) {
    return safe(() => {
      requireSource(["summary", "model-output", "note", "export"].includes(kind) && textSize(content));
      const { handling } = verify(inputs, kind === "export" ? "handover" : "model");
      return register(derivativeRecord({ scope, kind, content, inputs, handling, authority: "workbench",
        id: keyFor("derivative", kind, digest(content), inputs), revision: "1" }), () => {});
    });
  }
  // Only the host attaches a reply to its own prepared request. A provider
  // may select passage handles present in that payload, never name an origin.
  function reply(key: string, text: string, cited: string[], envelopeRoot?: SourceRef) {
    return safe(() => {
      const prompt = prompts.get(key);
      requireSource(prompt && prepared.has(key) && Array.isArray(cited) && cited.length <= 16 &&
        new Set(cited).size === cited.length && [...cited].every(id => prompt.reads.includes(id)) && answers.size < 32);
      if (cited.length) verify(cited.map(id => reads.get(id)!.ref), "cite");
      if (envelopeRoot) {
        const envelope = entries.get(envelopeRoot.recordDigest)?.row;
        requireSource(envelope?.kind === "prompt" && envelope.inputs.some(ref => ref.recordDigest === prompt.root.recordDigest));
      }
      const root = derive("model-output", text, [envelopeRoot ?? prompt.root]);
      requireSource(root);
      const answer = keyFor("answer", key, root, cited);
      const refs = cited.map(read => {
        const token = keyFor("citation", answer, read);
        citations.set(token, { read, answer });
        return token;
      });
      answers.set(answer, { text, root, citations: refs, prompt });
      return answer;
    });
  }
  function answer(id: string) {
    return safe(() => {
      const value = answers.get(id);
      requireSource(value);
      verify([value.root], "model");
      return { text: value.text, root: structuredClone(value.root), citations: [...value.citations],
        coverage: coverage(!!covered(value.prompt)) };
    });
  }
  function open(answerId: string, token: string) {
    return safe(() => {
      const citation = citations.get(token);
      requireSource(citation && citation.answer === answerId && answer(answerId));
      const { passage: p, ref } = reads.get(citation.read)!;
      verify([ref], "cite");
      const text = readAgain(p, "cite"), { start, end, source } = p;
      record(source, "cite", { start, end }, p.hash);
      return { path: source.kind === "file" ? source.path : "#" + source.number, revision: source.revision, start, end, text };
    });
  }
  const matchesSession = (s: FossSession) =>
    plan.eligibility === s.eligibility && plan.session === s.session && plan.actor === s.actor && plan.binding === s.binding &&
    plan.deployment === s.deployment && plan.installation === s.installation &&
    plan.catalogueDigest === s.catalogueDigest && plan.provider === s.provider && plan.model === s.model &&
    plan.destination === s.destination && plan.audience === s.audience && fingerprint(plan.item) === fingerprint(s.item);
  return { search, read, retrieve, inventory, fetch, restore, propose, modelInput, matchesSession, envelope, lineage, derive, reply, answer, open,
    eligible: (ref: SourceRef, use: Use) => !!safe(() => verify([ref], use)) };
}
