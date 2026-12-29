// The runner imports originals from registered, read-only receivers. Reports,
// timeline summaries and references presented by a client are never authority.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { sourceKey, uuid, validSource } from "../admin/workspace-contribution-store.ts";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import { repositoryProjects } from "../admin/workspace-map.ts";
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { appendReceipt, inspectHistory, type Receipt } from "./action-history.ts";
import { sessionKey } from "./agent-limits.ts";
import { validExecution } from "./agent-mandates.ts";
import { currentConfig, type Config } from "./config.ts";
import { results, type Change, type Check, type Context, type EngineeringHost,
  type Execution, type Fact, type Observation } from "./engineering-contract.ts";
import { validOrigin } from "./engineering-origin.ts";
import { executionItem } from "./execution-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { engineeringReadable } from "./supervised-pickup.ts";
import { sessionStore } from "./workbench-session-store.ts";

const service = fingerprint("factory-engineering-observation/v1");
const id = (s: string) => typeof s === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,199}$/.test(s);
const hash = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const sha = (s: string) => typeof s === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);
const time = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000;
const fields = (v: object, names: string[]) => !!v && Object.getPrototypeOf(v) === Object.prototype &&
  Object.keys(v).every(k => names.includes(k));
const execution = (e: Execution) => fields(e, ["phase", "session", "attempt"]) &&
  ["check", "build", "accept"].includes(e.phase) && uuid(e.session) && id(e.attempt);

function validChange(c: Change) {
  if (!fields(c, ["origin", "delivery", "candidate", "pr", "artefact"]) || !validOrigin(c.origin)) return false;
  const { candidate, pr, delivery, artefact, origin: { issue } } = c;
  if (candidate !== undefined && (!fields(candidate, ["tree", "commit"]) || !Object.keys(candidate).length ||
      !Object.values(candidate).every(sha))) return false;
  if (pr !== undefined && (!fields(pr, ["repo", "repoId", "type", "number", "sourceId", "base", "head", "merge"]) ||
      !validSource(pr) || pr.type !== "pr" || pr.repo !== issue.repo || pr.repoId !== issue.repoId ||
      !sha(pr.base) || !sha(pr.head) || pr.merge !== undefined && !sha(pr.merge) ||
      candidate?.commit !== undefined && candidate.commit !== pr.head)) return false;
  if (delivery !== undefined && (!fields(delivery, ["id", "revision"]) || !uuid(delivery.id) ||
      !Number.isSafeInteger(delivery.revision) || delivery.revision < 1)) return false;
  return artefact === undefined || typeof artefact === "string" && /^sha256:[0-9a-f]{64}$/.test(artefact);
}

function validCheck(c: Check, { change, builder }: Context) {
  const { pr, candidate, artefact, origin } = change;
  const revisions = pr ? [pr.head, pr.merge, candidate?.tree] :
    candidate ? [candidate.commit, candidate.tree] : [origin.specification.commit];
  return fields(c, ["control", "kind", "producer", "source", "run", "attempt", "execution", "revision"]) &&
    [c.control, c.producer, c.source, c.run, c.attempt].every(id) && execution(c.execution) &&
    ["check", "test", "secret-scan", "acceptance", "review", "effect"].includes(c.kind) &&
    (!["acceptance", "review"].includes(c.kind) || c.producer !== builder) &&
    typeof c.revision === "string" && [...revisions, artefact].includes(c.revision);
}

// Re-resolve the host, installation and all shared projects independently
// of both the check and decision producers. A retired project cannot inherit proof.
function current(host: EngineeringHost) {
  const cfg = currentConfig(host.load()), install = cfg.agentExecution;
  const context = structuredClone(host.current());
  if (!context || !fields(context, ["change", "execution", "builder", "policy", "checks", "actor", "effect"]) ||
      !validChange(context.change) || !execution(context.execution) || !id(context.builder) ||
      ![context.policy, context.actor, context.effect].every(hash) ||
      !Array.isArray(context.checks) || !context.checks.length || context.checks.length > 128 ||
      ![...context.checks].every(c => validCheck(c, context)) ||
      new Set(context.checks.map(c => c.control)).size !== context.checks.length) return;
  const { origin, delivery } = context.change;
  const { installation, project, generation, projects, issue } = origin;
  if (!install || !validExecution(install) || install.target !== installation.target ||
      install.deployment !== installation.deployment || !cfg.repos.includes(issue.repo)) return;
  const { revision, map } = activeWorkspace(cfg);
  if (projectGenerations(cfg, revision).get(project) !== generation ||
      fingerprint(repositoryProjects(map, issue.repo)) !== fingerprint(projects)) return;
  if (delivery && deliveryStore(cfg.dataDir, project, generation).detail(delivery.id)?.revision !== delivery.revision) return;
  return { cfg, context, revision };
}

type Entry = { reference: string; slot: string; observation: Observation; conflict?: string };

// Separate from the ordinary issue timeline. Even opaque reference counts
// require source access, which a project owner does not necessarily have.
export function evidenceItem({ origin }: Change) {
  return fingerprint([service, origin.installation, origin.handover, sourceKey(origin.issue),
    executionItem(origin.issue.repo, origin.issue.number)]);
}
function journal(cfg: Config, change: Change) {
  return sessionStore<Entry[]>(cfg, evidenceItem(change));
}

// A rerun has a new attempt. A different conclusion for an immutable run
// cannot supersede it, even if an older notification arrives again.
function slot(o: Observation) {
  const { control, producer, source, run, attempt } = o.check;
  return fingerprint([o.change.origin.route, control, producer, source, run, attempt]);
}

// The build verifier knows the candidate before a PR exists. The publisher
// and assessor know the PR before CI observes a merge SHA. Only the reader
// may join these narrower originals, never a different candidate or route.
function sameSubject(change: Change, check: Check, produced: Change, join: boolean) {
  if (fingerprint(produced) === fingerprint(change)) return true;
  const { origin, candidate, pr } = change;
  if (!join || !pr || !candidate?.tree || candidate.commit !== pr.head || check.revision !== pr.head) return false;
  if (check.kind === "test" || check.kind === "secret-scan")
    return fingerprint(produced) === fingerprint({ origin, candidate });
  if (check.kind !== "acceptance" && !(check.kind === "effect" && check.control === "publication")) return false;
  const { merge, ...head } = pr;
  return fingerprint(produced) === fingerprint({ origin, candidate, pr: head });
}

function original(host: EngineeringHost, change: Change, check: Check, join = false) {
  try {
    const o = structuredClone(host.original(structuredClone(check)));
    if (o === "missing" || o === "withdrawn" || o === "unavailable") return o;
    if (fields(o, ["format", "change", "check", "startedAt", "observedAt", "expiresAt", "result", "raw", "original"]) &&
        o.format === "factory-engineering-observation/v1" && sameSubject(change, check, o.change, join) &&
        fingerprint(o.check) === fingerprint(check) && time(o.startedAt) && time(o.observedAt) && time(o.expiresAt) &&
        o.startedAt <= o.observedAt && o.observedAt <= Date.now() && o.observedAt < o.expiresAt &&
        results.includes(o.result) && hash(o.original) && typeof o.raw === "string" &&
        o.raw.trim() && o.raw.isWellFormed() && Buffer.byteLength(o.raw) <= 4096) return o;
    return "invalid";
  } catch { return "unavailable"; }
}

function proof(entry: Entry) {
  const { reference, observation: o } = entry, { origin } = o.change;
  const { execution, producer, source, run, attempt } = o.check;
  return {
    item: evidenceItem(o.change), operation: "control", service,
    actor: fingerprint(producer), projects: origin.projects.map(fingerprint).sort(), correlation: origin.handover,
    request: fingerprint([service, reference]), policy: origin.policy, scope: fingerprint(origin),
    descriptor: fingerprint(o.change), target: fingerprint(o.check.revision), source: fingerprint(source),
    session: sessionKey(execution.session), attempt: fingerprint(execution.attempt), run: fingerprint([run, attempt]),
    parent: origin.receipt, evidence: reference, payload: o.original, result: fingerprint(o.result),
    kind: "observed", reason: "observed",
  };
}

function verified(rows: Map<string, Receipt>, entry: Entry) {
  const expected = proof(entry), row = rows.get(expected.request);
  if (!row) return false;
  const { sequence, at, ...binding } = row;
  return at >= entry.observation.observedAt && fingerprint(binding) === fingerprint(expected);
}

const unfinished = (o: Observation) => ["pending", "missing", "unknown"].includes(o.result);

// Only this import writes private originals. An interrupted receipt write
// can be completed by replaying the exact import. Pruned receipts stay pruned.
export function importEngineeringEvidence(host: EngineeringHost): "recorded" | "conflict" | "held" {
  try {
    const state = current(host);
    if (!state) return "held";
    const { cfg, context: { change, checks } } = state;
    const store = journal(cfg, change), before = store.read(), entries = before?.value ?? [];
    let changed = false, conflict = false;
    const imported: Entry[] = [];
    for (const check of checks) {
      const o = original(host, change, check);
      if (typeof o === "string") {
        if (o === "invalid") conflict = true;
        continue;
      }
      const key = slot(o), reference = fingerprint(o);
      const previous = entries.findLast(e => e.slot === key);
      if (previous?.conflict) { conflict = true; continue; }
      const known = entries.find(e => e.reference === reference);
      if (known) { imported.push(known); continue; }
      // A delayed, previously unseen pending page cannot contradict a
      // terminal check. Leave it unconfirmed until the next complete read.
      if (previous && check.kind === "check" && o.result === "pending" && !unfinished(previous.observation) &&
          o.observedAt <= previous.observation.observedAt &&
          fingerprint(previous.observation.change) === fingerprint(change) &&
          fingerprint(previous.observation.check) === fingerprint(check)) continue;
      if (previous && (!unfinished(previous.observation) || o.observedAt < previous.observation.observedAt ||
          fingerprint(previous.observation.change) !== fingerprint(change) ||
          fingerprint(previous.observation.check) !== fingerprint(check))) {
        previous.conflict = reference;
        conflict = changed = true;
        continue;
      }
      const entry = { observation: o, reference, slot: key };
      entries.push(entry);
      imported.push(entry);
      changed = true;
    }
    if (changed && !store.append(before?.version ?? 0, entries, Date.now())) return "held";
    const history = receipts(cfg, change);
    for (const entry of imported) {
      if (verified(history, entry)) continue;
      const row = proof(entry);
      if (!appendReceipt(cfg, { ...row, at: Date.now() }, row.request, entry.reference)) return "held";
    }
    return conflict ? "conflict" : imported.length ? "recorded" : "held";
  } catch { return "held"; }
}

function receipts(cfg: Config, change: Change) {
  const history = inspectHistory(cfg, evidenceItem(change));
  if (history.status === "unavailable" || history.status === "damaged") throw Error("Evidence unavailable");
  const index = new Map<string, Receipt>();
  for (const row of history.rows) {
    if (row.service !== service) continue;
    // Each proof is a single-use claim. Never choose the newest duplicate.
    if (index.has(row.request)) throw Error("Conflicting observation receipts");
    index.set(row.request, row);
  }
  return index;
}

// Never fall back to the previous green result when a source is unavailable,
// the expected run changes or a review is withdrawn.
function snapshot(host: EngineeringHost, state: NonNullable<ReturnType<typeof current>>) {
  const { cfg, context: { change, checks } } = state;
  const entries = journal(cfg, change).read()?.value ?? [], history = receipts(cfg, change);
  const facts = checks.map((check): Fact => {
    const { control } = check;
    const prior = entries.findLast(e => e.observation.check.control === control);
    const last = prior && verified(history, prior) ? {
      observedAt: prior.observation.observedAt,
      ...(fingerprint(prior.observation.change) === fingerprint(change) &&
          fingerprint(prior.observation.check) === fingerprint(check) && { reference: prior.reference }),
    } : {};
    const o = original(host, change, check, host.joinCommitChecks === true);
    if (typeof o === "string") return { control, ...last, result: o === "unavailable" ? "unknown" :
      o === "missing" ? "missing" : "stale" };
    const key = slot(o), entry = entries.findLast(e => e.slot === key);
    if (!entry) return { control, ...last, result: prior ? "stale" : "missing" };
    if (entry.conflict || !verified(history, entry)) return { control, result: "unknown" };
    if (entry.reference !== fingerprint(o)) return { control, ...last, result: "stale" };
    return { control, observedAt: o.observedAt, reference: entry.reference,
      result: Date.now() >= o.expiresAt ? "stale" : o.result };
  });
  return { facts, entries, history };
}

// The control service needs the exact expected identities and current facts,
// never the private originals, credentials or session store.
export function engineeringFacts(host: EngineeringHost) {
  try {
    const state = current(host);
    if (!state) return;
    const { context, revision } = state;
    const { facts } = snapshot(host, state);
    return { context, revision, facts };
  } catch { return; }
}

// #139 / #212 receive references for permitted rows only. A reference is
// not a download grant. Re-authorise the original at its owning service.
export function engineeringHistory(host: EngineeringHost, login: string,
    permitted?: (login: string, change: Change, control: string,
      original: { check: Check; reference: string; expiresAt: number }) => boolean) {
  try {
    const state = current(host);
    if (!state) return [];
    const { cfg, context, revision } = state;
    const { issue, project } = context.change.origin;
    const reader = workspacePrincipal(cfg, login);
    if (!reader || reader.revision !== revision || !reader.repositories.some(r => r.repo === issue.repo)) return [];
    const memberships = reader.memberships.map(m => m.id);
    const { facts, entries, history } = snapshot(host, state);
    return entries.flatMap(entry => {
      const { reference, observation: o } = entry;
      const { origin, pr } = o.change, { execution: e } = o.check;
      if (origin.project !== project ||
          origin.generation !== context.change.origin.generation || !verified(history, entry) ||
          !engineeringReadable(cfg, origin, e, memberships) ||
          host.visible(reader.login, reference) !== true ||
          permitted && !permitted(reader.login, structuredClone(o.change), o.check.control,
            { check: structuredClone(o.check), reference, expiresAt:o.expiresAt })) return [];
      const fact = facts.find(f => f.reference === reference);
      return [{ reference, route: origin.route, handover: origin.handover, specification: origin.specification.pin,
        phase: e.phase, session: sessionKey(e.session), attempt: fingerprint(e.attempt), kind: o.check.kind,
        producer: fingerprint(o.check.producer), run: fingerprint([o.check.run, o.check.attempt]),
        revision: o.check.revision, pr: pr?.number, base: pr?.base, head: pr?.head,
        result: o.result, observedAt: o.observedAt,
        state: entry.conflict ? "conflict" : fact?.result ?? "stale" }];
    });
  } catch { return []; }
}
