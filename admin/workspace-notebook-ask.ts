// Questions are local, extractive reads. A model needs the separately
// registered, supervised Workbench. A transfer needs its own exact release.
import type { Config } from "../runner/config.ts";
import { boundWatch, watchSignature, watchScope, matchesSignature } from "../runner/context-watch-access.ts";
import { watchStore } from "../runner/context-watch-store.ts";
import { githubWatchReader } from "../runner/context-watch-github.ts";
import { watchedPassage, type PassageRef } from "../runner/context-watch-passage.ts";
import type { WatchReader } from "../runner/context-watch.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { localPolicy } from "../runner/security-local.ts";
import { policyWorkItem } from "../runner/security-work-item.ts";
import { savedConversation } from "../runner/workbench-conversation.ts";
import { sessionStore } from "../runner/workbench-session-store.ts";
import { permits, sourcePolicy, type SourceHost, type SourcePlan } from "../runner/workbench-source-policy.ts";
import { workbenchSources } from "../runner/workbench-sources.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import { workspaceShellAccess } from "./workspace-access.ts";
import { validNote } from "./workspace-context-store.ts";
import { workLinks } from "./workspace-links.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { workspaceSecurity } from "./workspace-security.ts";
import { projectGenerations } from "./workspace-store.ts";

type Passage = NonNullable<Awaited<ReturnType<typeof watchedPassage>>>;
type Citation = { repo: string; path: string; revision: string; start: number; end: number; text: string;
  origin: "context" | "implementation"; pin: string };
type Scope = { actor: string; project: string; generation: string; references: PassageRef[] };
type Review = { question: string; decision: string; example: string; proof: string };
type Note = Scope & Review & { at: number; revision: string; sources: Omit<Citation, "text">[] };

const fail = (status: number, error: string) => ({ status, body: { error } });
const hidden = fail(404, "not-found"), invalid = fail(400, "invalid"), stale = fail(412, "stale");
const fields = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype && Object.keys(v).every(k => keys.includes(k));

function terms(question: string) {
  const words = question.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [];
  if (words.some(w => /^(connect|verbind|vernetz|konnektiv)/.test(w)))
    return ["endpoint", "connect", "component", "endpunkt", "verbind", "komponente", "knoten", "konnektiv"];
  return words.filter(w => !/^(which|what|does|that|this|already|exist|welche|sind|diese|schon)$/.test(w)).slice(0, 8);
}

// Each hit is a verbatim line, with a half-open UTF-8 span at its actual
// revision. Never manufacture a conclusion from a missing match.
function quotes(passage: Passage, repo: string, root: string, tokens: string[]) {
  const hits: Citation[] = [];
  let offset = passage.reference.start ?? 0;
  for (const line of passage.text.split(/(?<=\n)/)) {
    const text = line.replace(/\r?\n$/, ""), end = offset + Buffer.byteLength(text);
    if (end - offset <= 1024 && !/^#/.test(text) && tokens.some(t => text.toLowerCase().includes(t)))
      hits.push({ repo, path: [root, passage.path].filter(Boolean).join("/"), revision: passage.commit, start: offset, end, text,
        origin: "context", pin: fingerprint(passage.reference) });
    if (hits.length === 3) break;
    offset += Buffer.byteLength(line);
  }
  return hits;
}

function planFor(cfg: Config, queues: QueueSources, scope: Scope, revision: string) {
  try {
    const { actor, project, generation } = scope;
    const host = queues.notebook?.(actor, project, revision), plan = host?.reviewed();
    if (host && plan && plan.actor === actor && plan.binding === revision &&
        plan.item.project === project && plan.item.generation === generation &&
        sourcePolicy(host, plan).cfg.dataDir === cfg.dataDir) return { host, plan };
  } catch { /* Preserve local reading when the optional registry is down. */ }
}

function implementation(host: SourceHost, plan: SourcePlan, tokens: string[]) {
  const hits: Citation[] = [];
  const sources = workbenchSources(host);
  for (const token of tokens.slice(0, 2)) {
    const result = sources.search(token);
    for (const handle of result?.matches ?? []) {
      const read = sources.read(handle);
      if (!read || !sources.eligible(read.root, "cite")) continue;
      const { source, range } = read.receipt;
      if (source.kind !== "file" || source.watch) continue;
      const before = hits.findIndex(c => c.pin === fingerprint(source));
      if (before >= 0 && hits[before].text.length >= read.text.length) continue;
      if (before >= 0) hits.splice(before, 1);
      sourcePolicy(host, plan, source, "cite");
      hits.push({ repo: source.repo, path: source.path, revision: source.revision, ...range,
        text: read.text, origin: "implementation", pin: fingerprint(source) });
      if (hits.length === 4) return hits;
    }
  }
  return hits;
}

function checkedResources(host: SourceHost, plan: SourcePlan, passages: Passage[], usage: "handover" | "model") {
  for (const { source } of passages) {
    if (!source) return false;
    const pin = plan.resources.find(p => p.kind === "file" && p.repoId === source.repoId &&
      p.repo === source.repo && p.sourceId === source.sourceId && p.digest === source.digest &&
      p.path === source.path && p.revision === source.revision && p.watch?.id === source.watch.id);
    if (!pin || !sourcePolicy(host, plan, pin, usage)) return false;
  }
  return true;
}

function conversation(queues: QueueSources, key: string, passages: Passage[], reviewed?: ReturnType<typeof planFor>) {
  if (!reviewed || !queues.conversation) return;
  const { host, plan } = reviewed, { item, actor, binding } = plan;
  try {
    if (item.type !== "issue" || !checkedResources(host, plan, passages, "model")) return;
    const cfg = host.target.load();
    const security = workspaceSecurity(host.target.load, actor, localPolicy(cfg, { now: host.now }));
    const decision = security.resolve({ revision: binding, project: item.project, repo: item.repo,
      workItem: policyWorkItem(item.repo, item.type, item.number), action: "edit-offline" });
    if (!decision.ready) return;
    // #231 binds the offer to the conversation head as well as the file pins.
    const { revision: _, ...identity } = item;
    const saved = savedConversation(cfg, identity, decision.policyRevision);
    if (saved.document.sourceRevision !== item.sourceRevision) return;
    const offer = queues.conversation({ item: { ...identity, revision: saved.base }, actor, binding });
    if (!offer || offer.provider !== plan.provider || offer.model !== plan.model ||
        offer.expires <= host.now() || !passages.every(p =>
          offer.sources.includes(p.source!.repo + " · " + p.source!.path + " @ " + p.commit))) return;
    const { project, repo, number, sourceId, repoId, generation } = item;
    const [link] = workLinks(() => key).linksFor([project], repo, "issue", number, sourceId, { repoId, generation });
    return { ref: link.ref, mode: offer.mode };
  } catch { /* Omit the link if any check failed. */ }
}

const notes = (cfg: Config, scope: Scope) => sessionStore<Note>(cfg, fingerprint(["context-decision/v1", scope]));

// Reading a second document can outlast the permission check for the first.
async function stillReadable(cfg: Config, reader: WatchReader, actor: string, refs: PassageRef[]) {
  if (refs.length > 1) {
    const access = await Promise.all(refs.map(async ref => {
      const scope = watchScope(cfg, ref.id, actor);
      return scope?.read && reader.permission(scope.source, actor);
    }));
    if (access.some(p => p !== "read" && p !== "write")) return false;
  }
  return refs.every(ref => {
    const state = watchStore(cfg, ref.id).read(), scope = watchScope(cfg, ref.id, actor);
    return scope?.read && state?.binding === ref.binding && boundWatch(scope, state) &&
      ["current", "updated"].includes(state.health);
  });
}

function verifyPins(host: SourceHost, plan: SourcePlan, sources: Note["sources"], transfer = false) {
  try {
    for (const citation of sources.filter(c => c.origin === "implementation")) {
      const pin = plan.resources.find(p => fingerprint(p) === citation.pin);
      if (!pin) return false;
      sourcePolicy(host, plan, pin, "read");
      sourcePolicy(host, plan, pin, "cite");
      if (transfer) sourcePolicy(host, plan, pin, "handover");
    }
    return true;
  } catch { return false; }
}

// #137 can resolve only a confirmed private version. Host-supplied actor
// and project, an independent release and original contributors are required.
// No note or citation is itself permission to disclose or publish anything.
export async function notebookDecision(cfg: Config, reader: WatchReader, key: string, queues: QueueSources,
    scope: Scope, revision: string, version: number) {
  try {
    const saved = notes(cfg, scope).read();
    if (!saved || saved.version !== version || saved.value.revision !== revision) return;
    const { actor, references } = scope;
    const passages = await Promise.all(references.map(ref => watchedPassage(cfg, reader, key, actor, ref, { ...scope, revision })));
    const reviewed = planFor(cfg, queues, scope, revision);
    if (!reviewed || !passages.every((p): p is Passage => !!p) || !await stillReadable(cfg, reader, actor, references)) return;
    const { host, plan } = reviewed;
    if (!checkedResources(host, plan, passages, "handover") || !verifyPins(host, plan, saved.value.sources, true)) return;
    const binding = fingerprint(["context-to-specification/v1", plan, saved]);
    const release = host.release(binding);
    if (release?.binding !== binding || !(release.expiresAt > host.now()) || !permits(release.handling, plan) ||
        notes(cfg, scope).read()?.version !== version) return;
    return { binding, version, note: saved.value };
  } catch { return; }
}

export async function notebookAskRequest(load: () => Config, req: Request, secret: (cfg: Config) => string,
    adapter?: WatchReader, queues: QueueSources = {}) {
  try {
    if (new URL(req.url).search || !["GET", "POST"].includes(req.method)) return invalid;
    const cfg = load(), member = workspaceShellAccess(cfg, req);
    if (!member) return fail(403, "denied");
    const { login, revision } = member, actor = login.toLowerCase();
    const key = secret(cfg), csrf = key + "/workspace/notebook-ask/v1/" + revision;
    const result = (data: object) => ({ status: 200, body: { login, revision, ...data } });
    if (req.method === "GET") return result({ token: csrfToken(csrf, login) });
    if (!postAllowed(cfg, req, csrf, login)) return fail(403, "denied");
    const body = await readWorkspaceJson(req, 48 * 1024).catch(() => undefined);
    if (!fields(body, ["action", "references", "revision", "project", "question", "decision", "example", "proof", "base"]) ||
        typeof body.action !== "string" || !["open", "ask", "save", "prepare"].includes(body.action) ||
        !Array.isArray(body.references) || ![1, 2].includes(body.references.length) ||
        !body.references.every(ref => fields(ref, ["id", "binding", "commit", "path", "digest", "seal", "start", "end"]) &&
          typeof ref.id === "string" && typeof ref.seal === "string")) return invalid;
    if (body.revision !== revision) return stale;
    if (!adapter && cfg.agentExecution?.deployment === "test") return fail(503, "unavailable");
    const reader = adapter ?? githubWatchReader(cfg), refs: PassageRef[] = body.references;
    const { project = "", action, question, proof, base } = body;
    const scopes = refs.map(ref => watchScope(cfg, ref.id, login));
    if (!scopes.every(s => !!s?.read)) return hidden;
    const projects = member.memberships.filter(p => p.role !== "auditor" &&
      scopes.every(s => !s!.source.offering || p.offerings.some(o => o.id === s!.source.offering))).map(({ id, name }) => ({ id, name }));
    if (typeof project !== "string" || project && !projects.some(p => p.id === project)) return hidden;
    const generation = project && projectGenerations(cfg, revision).get(project);
    const target = generation ? { revision, project, generation } : undefined;
    if (project && !target) return hidden;
    const passages = await Promise.all(refs.map(ref => watchedPassage(cfg, reader, key, login, ref, target)));
    if (!passages.every((p): p is Passage => !!p) || !await stillReadable(cfg, reader, login, refs)) return hidden;
    const scope = target && { actor, project, generation: target.generation, references: passages.map(p => p.reference) };
    const current = () => {
      const live = load();
      return !req.signal.aborted && live.dataDir === cfg.dataDir && workspaceShellAccess(live, req)?.revision === revision &&
        refs.every((ref, i) => watchScope(live, ref.id, login)?.catalogue === scopes[i]!.catalogue);
    };
    if (!current()) return stale;
    const reviewed = scope && planFor(cfg, queues, scope, revision);
    const store = scope && notes(cfg, scope);
    const saved = store?.read();
    if (saved?.value.sources.some(s => s.origin === "implementation") &&
        (!reviewed || !verifyPins(reviewed.host, reviewed.plan, saved.value.sources))) return hidden;
    if (action === "open") {
      const draft = saved && { question: saved.value.question, decision: saved.value.decision, example: saved.value.example };
      const link = conversation(queues, key, passages, reviewed);
      return current() ? result({ projects, draft, version: saved?.version ?? 0, link }) : stale;
    }
    if (action === "prepare") {
      if (!scope || !saved || base !== saved.version) return stale;
      const resolved = await notebookDecision(cfg, reader, key, queues, scope, revision, saved.version);
      return !current() ? stale : resolved ? result({ binding: resolved.binding }) : fail(403, "held");
    }
    if (!validNote(question) || !question.trim()) return invalid;
    const seal = (payload: string) => watchSignature(key, "notebook-answer", [actor, revision, project, refs, question, payload]);
    if (action === "ask") {
      const tokens = terms(question);
      const citations = passages.flatMap((p, i) => quotes(p, scopes[i]!.source.repo,
        watchStore(cfg, p.reference.id).read()!.target.root, tokens));
      if (reviewed) {
        try { citations.push(...implementation(reviewed.host, reviewed.plan, tokens)); }
        catch { /* Partial evidence cannot establish absence. */ }
      }
      const sources = citations.map(({ text, ...source }) => source);
      const payload = Buffer.from(JSON.stringify(sources)).toString("base64url");
      return current() ? result({ citations, proof: seal(payload) + "." + payload }) : stale;
    }
    const { decision, example } = body;
    if (!scope || !store) return hidden;
    if (!validNote(decision) || !validNote(example) || !decision.trim() || !example.trim() ||
        typeof proof !== "string" || typeof base !== "number" || !Number.isSafeInteger(base) || base < 0) return invalid;
    const [signature, payload, extra] = proof.split(".");
    if (!payload || extra !== undefined || !matchesSignature(signature, seal(payload))) return stale;
    const inspected: Note["sources"] = JSON.parse(Buffer.from(payload, "base64url").toString());
    // Earlier contributors remain restrictions even when a later question
    // finds different evidence. The browser cannot strip or replace them.
    const sources = [...new Map([...(saved?.value.sources ?? []), ...inspected].map(s => [fingerprint(s), s])).values()];
    if (sources.length > 256 || sources.some(s => s.origin === "implementation") &&
        (!reviewed || !verifyPins(reviewed.host, reviewed.plan, sources)) || !current()) return stale;
    const value = { ...scope, question, decision, example, proof, sources, revision };
    if (saved && [base, base + 1].includes(saved.version) && fingerprint({ ...value, at: saved.value.at }) === fingerprint(saved.value))
      return result({ version: saved.version });
    const at = Date.now();
    if (base !== (saved?.version ?? 0) || !store.append(base, { ...value, at }, at)) return stale;
    return result({ version: base + 1 });
  } catch { return fail(503, "unavailable"); }
}
