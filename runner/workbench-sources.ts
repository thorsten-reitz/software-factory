// Private, short-lived host registry for one reviewed Workbench scope.
// No handle is a grant. Every read and every derivative reopens its parents.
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
type Prompt = { input: SelectionRequest; reads: string[]; search?: string; root: SourceRef };
const opaque = () => randomBytes(32).toString("hex");
const safe = <T>(fn: () => T) => { try { return fn(); } catch { return undefined; } };
const textSize = (text: string) => typeof text === "string" && text.isWellFormed() && !!text.trim() &&
  !text.includes("\0") && Buffer.byteLength(text) <= 65536;
const coverage = (all: boolean) => all ? "complete" as const : "partial" as const;

export const releaseBinding = (plan: SourcePlan, field: "selection" | "instruction", pin: string) =>
  fingerprint(["workbench-release/v1", plan, field, pin]);

export function workbenchSources(host: SourceHost) {
  const plan = structuredClone(host.reviewed());
  requireSource(plan);
  const { scope } = sourcePolicy(host, plan);
  const binding = fingerprint(plan);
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
    return result;
  }

  function reopen(pin: SourcePin, use: Use) {
    const before = sourcePolicy(host, plan, pin, use);
    const doc = host.load(structuredClone(pin));
    requireSource(doc && (pin.kind === "file" ? doc.kind === "file" && doc.path === pin.path && doc.mode === pin.mode :
      doc.kind === "issue" && doc.number === pin.number));
    const content = sourceContent(doc);
    requireSource(content.digest === pin.digest && sourcePolicy(host, plan, pin, use).evidence === before.evidence);
    return content;
  }
  function origin(pin: SourcePin, content: string) {
    return register(sourceRecord({ scope, handling: pin.handling, authority: "workbench-source", revision: pin.revision,
      id: fingerprint(["origin/v1", binding, pin]), content }), use => {
      sourcePolicy(host, plan, pin, use);
      reopen(pin, "read");
    });
  }
  // Protected history holds digests only. The reference records exactly who
  // read which revision and range, separately from any later model call.
  function record(source: SourcePin, use: Use, range: Range, hash: string) {
    const decision = sourcePolicy(host, plan, source, use);
    const receipt = { version: 1, consumer: binding, source, use, range, hash,
      actor: plan.actor, service: plan.service, evidence: decision.evidence };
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
      requireSource(validQuery(query) && searches.size < 16);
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
        result.sources.push(origin(source, scanned.content.text));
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
    const parent = origin(pin, content.text);
    const ref = register(derivativeRecord({ ...meta, kind: "excerpt", inputs: [parent], selection: range,
      parentContent: content.text, content: text, id: fingerprint(["excerpt/v1", parent, range]) }), () => {});
    const root = register(derivativeRecord({ ...meta, kind: "tool-output", inputs: [ref], content: text,
      id: fingerprint(["read/v1", ref, match?.search]) }), () => {
      if (match) sourcePolicy(host, plan, pin, "search");
    });
    verify([root], "read");
    const receipt = record(pin, "read", range, hash);
    const key = opaque();
    reads.set(key, { ref: root, passage: { source: pin, ...range, hash, search: match?.search } });
    return { key, text, root: structuredClone(root), receipt: structuredClone(receipt) };
  }
  function read(handle: string) {
    return safe(() => {
      const match = matches.get(handle);
      requireSource(match);
      return passage(match.source, match, match);
    });
  }
  function retrieve(id: string, range?: Range) {
    return safe(() => {
      const pin = plan.resources.find(r => r.id === id);
      requireSource(pin && (range === undefined || Object.keys(range).length === 2 &&
        Object.hasOwn(range, "start") && Object.hasOwn(range, "end")));
      return passage(pin, range);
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
    const { handling } = verify(inputs, "model");
    const content = canonicalJSON({ instruction: input.instruction, selection: input.selection, passages,
      coverage: coverage(!!complete), query: complete?.query });
    requireSource(textSize(content));
    const root = register(derivativeRecord({ kind: "prompt", scope, revision: "1", inputs, handling,
      id: fingerprint(["prompt/v1", inputs, digest(content), prompt.search]), authority: "workbench", content }),
      () => { if (complete) for (const pin of plan.resources) sourcePolicy(host, plan, pin, "search"); });
    return { root, content };
  }
  function propose(input: SelectionRequest, keys: string[], search?: string) {
    return safe(() => {
      sourcePolicy(host, plan);
      requireSource(prompts.size < 32 && Array.isArray(keys) && keys.length <= 16 && new Set(keys).size === keys.length);
      const proposal = structuredClone({ input, reads: keys, search });
      const { root } = compose(proposal);
      const key = opaque();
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
        id: opaque(), revision: "1" }), () => {});
    });
  }
  // Only the host attaches a reply to its own prepared request. A provider
  // may select passage handles present in that payload, never name an origin.
  function reply(key: string, text: string, cited: string[]) {
    return safe(() => {
      const prompt = prompts.get(key);
      requireSource(prompt && prepared.has(key) && Array.isArray(cited) && cited.length <= 16 &&
        new Set(cited).size === cited.length && [...cited].every(id => prompt.reads.includes(id)) && answers.size < 32);
      if (cited.length) verify(cited.map(id => reads.get(id)!.ref), "cite");
      const root = derive("model-output", text, [prompt.root]);
      requireSource(root);
      const answer = opaque();
      const refs = cited.map(read => {
        const token = opaque();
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
    plan.session === s.session && plan.actor === s.actor && plan.binding === s.binding &&
    plan.deployment === s.deployment && plan.installation === s.installation &&
    plan.catalogueDigest === s.catalogueDigest && plan.provider === s.provider && plan.model === s.model &&
    plan.destination === s.destination && plan.audience === s.audience && fingerprint(plan.item) === fingerprint(s.item);
  return { search, read, retrieve, propose, modelInput, matchesSession, envelope, lineage, derive, reply, answer, open,
    eligible: (ref: SourceRef, use: Use) => !!safe(() => verify([ref], use)) };
}
