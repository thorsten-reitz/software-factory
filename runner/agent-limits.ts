// Session lineage is assigned by the host. No account, project, parent or
// capability can be set through a workspace request or by the agent.
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { limitReceipt, restrictionRecorded } from "./action-lifecycle.ts";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { readRunnerState } from "./control.ts";
import { GITHUB_LOGIN, trustedByRunner } from "./issues.ts";
import { REPO_NAME, type Config } from "./config.ts";
import { actionJournal, fingerprint, syncDirectory } from "./security-action-events.ts";
import type { ActionHost, ActionRecord } from "./security-actions.ts";
import type { SourceRef } from "./security-provenance.ts";
import { policyWorkItem } from "./security-work-item.ts";

const fields = ["source", "provider", "model", "tool", "destination"] as const;
type Field = typeof fields[number];
type Cut = { field: Field; value: string };
export type CallContext = {
  session: string; operation: string; purpose: string; cuts: Cut[];
};
const operations = ["model", "source-read", "tool-read", "tool-write", "handover", "continue", "transfer", "export", "edit-offline"];
const purposes = ["build", "accept", "check", "export", "triage", "improvement", "workbench"];
const hash = (key: string) => typeof key === "string" && /^[a-f0-9]{64}$/.test(key);
const fail = (): never => { throw Error("Session controls unavailable"); };
export const sessionKey = (id: string) => typeof id === "string" && id ? fingerprint(["session", id]) : fail();
const itemKey = (repo: string, issue: number) => fingerprint(policyWorkItem(repo, "issue", issue));

// Store only fixed vocabulary and protected references. Pin sources by
// stable identity across revisions. A model belongs to its provider and
// a tool restriction applies to the observed operation, e.g. write.
export function callContext(r: ActionRecord, refs: SourceRef[], phase: string): CallContext {
  const cuts: Cut[] = [];
  const add = (field: Field, value: unknown) => cuts.push({ field, value: fingerprint(value) });
  for (const id of new Set(refs.map(ref => ref.id))) add("source", id);
  if (r.provider) add("provider", r.provider);
  if (r.model && r.provider) add("model", [r.provider, r.model]);
  if (r.tool) add("tool", [r.operation, r.tool]);
  if (r.destination) add("destination", r.destination);
  const purpose = r.initiator.job ?? phase;
  return {
    session: sessionKey(r.session), cuts,
    operation: operations.includes(r.operation) ? r.operation : "unsupported",
    purpose: purposes.includes(purpose) ? purpose : "other",
  };
}

type Registration = { key: string; repo: string; issue: number; owner: string; parent?: string };
type Request = {
  registration: string; revision: string; decision: string; cut: Cut; actor: string;
};
type State = "pending" | "active" | "refused";
const root = (cfg: Config) => join(cfg.dataDir, "agent-limits");
const folder = (cfg: Config, key: string) => join(root(cfg), hash(key) ? key : fail());
function exists(path: string, directory = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!(directory ? stat.isDirectory() : stat.isFile()) ||
      (process.platform !== "win32" && (stat.mode & 0o077 || stat.uid !== process.getuid!()))) fail();
  return true;
}

function read<T>(path: string): T {
  if (!exists(path)) fail();
  return JSON.parse(readFileSync(path, "utf8"));
}
function publish(dir: string, name: string, value: unknown) {
  const path = join(dir, name);
  try {
    writeFileSync(path, JSON.stringify(value), { mode: 0o600, flag: "wx", flush: true });
    syncDirectory(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || fingerprint(read(path)) !== fingerprint(value)) throw error;
  }
}

export function registration(cfg: Config, key: string) {
  const dir = folder(cfg, key);
  if (!exists(root(cfg), true) || !exists(dir, true)) return;
  const row = read<Registration>(join(dir, "session.json"));
  if (row.key !== key || !REPO_NAME.test(row.repo) || !GITHUB_LOGIN.test(row.owner) ||
      !Number.isSafeInteger(row.issue) || row.issue < 1 || (row.parent !== undefined && !hash(row.parent))) fail();
  return row;
}

// A genuine new session has no parent. Resume always reuses its host key.
// A delegated child cannot replace its parent or escape to another item.
export function registerSession(cfg: Config, input: { session: string; parent?: string; repo: string; issue: number; owner: string }) {
  const { session, repo, issue, owner, parent } = input;
  const key = sessionKey(session);
  if (!REPO_NAME.test(repo) || !GITHUB_LOGIN.test(owner) || !Number.isSafeInteger(issue) || issue < 1) fail();
  const row: Registration = { key, repo, issue, owner };
  if (parent !== undefined) {
    const prior = registration(cfg, sessionKey(parent));
    if (!prior || prior.repo !== repo || prior.issue !== issue || prior.owner !== owner || prior.key === key) return fail();
    row.parent = prior.key;
  }
  for (const path of [root(cfg), folder(cfg, key)]) {
    mkdirSync(path, { mode: 0o700, recursive: true });
    if (!exists(path, true)) fail();
  }
  publish(folder(cfg, key), "session.json", row);
  syncDirectory(root(cfg));
  syncDirectory(cfg.dataDir);
}

function requests(cfg: Config, row: Registration) {
  const dir = folder(cfg, row.key);
  const entries: { review: string; request: Request; state: State }[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "session.json") continue;
    const parts = /^(request|result)-([a-f0-9]{64})\.json$/.exec(name);
    if (!parts) return fail();
    const [, type, review] = parts;
    if (type === "result") {
      if (!exists(join(dir, "request-" + review + ".json"))) fail();
      continue;
    }
    const request = read<Request>(join(dir, name));
    if (request.registration !== fingerprint(row) || fingerprint(request) !== review ||
        !fields.includes(request.cut.field) || !hash(request.cut.value)) fail();
    const file = join(dir, "result-" + review + ".json");
    const state: State = exists(file) ? read(file) : "pending";
    if (!["active", "refused", "pending"].includes(state)) fail();
    entries.push({ review, request, state });
  }
  return entries;
}

// A prepared supervised call always needs its trusted registration. Missing
// records must never turn an existing session into an unrestricted new one.
export function registeredSession(cfg: Config, session: string, repo: string, issue: number) {
  try {
    let row = registration(cfg, sessionKey(session));
    const owner = row?.owner;
    for (let depth = 0; row && depth <= 128; depth++) {
      if (row.repo !== repo || row.issue !== issue || row.owner !== owner) return false;
      if (!row.parent) return true;
      row = registration(cfg, row.parent);
    }
  } catch {}
  return false;
}

// Pending restrictions take effect conservatively until the runner decides.
// Broken lineage or unreadable control state also holds legacy work.
function restricted(cfg: Config, key: string, call?: CallContext) {
  try {
    let row = registration(cfg, key);
    for (let depth = 0; row; depth++) {
      if (depth > 128) fail();
      if (requests(cfg, row).some(({ state, request }) => state !== "refused" &&
          (!call || call.cuts.some(c => c.field === request.cut.field && c.value === request.cut.value)))) return true;
      if (!row.parent) break;
      row = registration(cfg, row.parent) ?? fail();
    }
    return false;
  } catch { return true; }
}
export function sessionLimited(cfg: Config, session: string) {
  return restricted(cfg, sessionKey(session));
}
// Retained readers hold only the scoped registration key.
export function sessionKeyLimited(cfg: Config, key: string) {
  return !hash(key) || restricted(cfg,key);
}
export function sessionDenial(cfg: Config, r: ActionRecord, refs: SourceRef[]) {
  const call = callContext(r, refs, "check");
  return restricted(cfg, call.session, call);
}

export function owns(cfg: Config, row: Registration, actor: string, revision: string) {
  if (row.owner.toLowerCase() !== actor.toLowerCase()) return false;
  const member = workspacePrincipal(cfg, actor);
  return member?.revision === revision && member.repositories.some(r => r.repo === row.repo && r.answer)
    && trustedByRunner(cfg, actor, row.repo, readRunnerState(cfg).login);
}

function observed(cfg: Config, row: Registration, request: Request, now: () => number) {
  const records = actionJournal(cfg, now).resolved(itemKey(row.repo, row.issue))
    .filter(e => e.decision === request.decision && e.call?.session === row.key);
  const first = records.find(e => e.type === "decision" && e.status === "allow");
  return !!first && records.length === 3 && records.every(e => e.descriptor === first.descriptor &&
    fingerprint(e.call) === fingerprint(first.call)) && records.some(e => e.type === "attempt") &&
    records.some(e => e.type === "outcome" && ["changed", "observed"].includes(e.result)) &&
    first.call!.cuts.some(c => c.field === request.cut.field && c.value === request.cut.value);
}

// The workspace can only append an exact request selected from the fresh
// projection. The runner independently resolves the session, owner and grant.
export function requestLimit(cfg: Config, actor: string, revision: string, repo: string, issue: number, review: string,
                             now = Date.now) {
  const item = itemKey(repo, issue);
  for (const event of actionJournal(cfg, now).resolved(item)) {
    if (event.type !== "outcome" || !event.call) continue;
    const row = registration(cfg, event.call.session);
    if (!row || row.repo !== repo || row.issue !== issue || !owns(cfg, row, actor, revision)) continue;
    for (const cut of event.call.cuts) {
      const entry = { registration: fingerprint(row), revision, decision: event.decision, cut, actor };
      if (fingerprint(entry) !== review || !observed(cfg, row, entry, now)) continue;
      // A pending cut narrows permission immediately. If recording fails it
      // stays in force until the runner can verify and finish the request.
      publish(folder(cfg, row.key), "request-" + review + ".json", entry);
      limitReceipt(cfg, item, event.descriptor, review, actor, now());
      return true;
    }
  }
  return false;
}
export function processLimits(cfg: Config, now = Date.now) {
  if (!exists(root(cfg), true)) return;
  for (const key of readdirSync(root(cfg))) {
    const row = registration(cfg, key) ?? fail();
    for (const { review, request, state } of requests(cfg, row)) {
      if (state !== "pending") continue;
      if (!restrictionRecorded(cfg, review)) {
        const item = itemKey(row.repo, row.issue);
        const event = actionJournal(cfg, now).resolved(item).find(e => e.decision === request.decision);
        if (!event || !observed(cfg, row, request, now)) continue;
        limitReceipt(cfg, item, event.descriptor, review, request.actor, now());
      }
      // Expiry of a receipt cannot silently lift a previously verified cut.
      const accepted = owns(cfg, row, request.actor, request.revision);
      publish(folder(cfg, key), "result-" + review + ".json", accepted ? "active" : "refused");
    }
  }
}

type Option = { field: Field; label: string; review: string; state?: State };
type Call = {
  group: "reads" | "sends" | "changes" | "refusals" | "held" | "unknown";
  at: number; operation: string; purpose: string; target?: string; remote: boolean; reason: string; options: Option[];
};
const reasons = [
  "access-review", "independent-owner", "assistance-scope", "assistance-content", "budget", "revoked",
  "allowed", "claimed", "unsupported", "authority", "expired", "session-limit", "mandate", "inventory", "audience", "approval",
  "verification", "publication", "source-access", "source-review", "source-changed", "source-unavailable",
  "source-session", "source-audience", "source-destination", "excluded-model", "excluded-provider",
  "excluded-tool", "excluded-destination", "policy", "unavailable",
];

// Join only correlated decisions, attempts and observations. A review, a claim
// without an outcome and a replay are never reported as received bytes.
export function projectCalls(host: Pick<ActionHost, "load" | "visible"> & Partial<Pick<ActionHost, "now">>, reader: string,
                             item: { repo: string; workItem: string; revision: string },
                             labels: ReadonlyMap<string, string>, refs: SourceRef[] = []) {
  try {
    const cfg = host.load();
    const member = workspacePrincipal(cfg, reader);
    if (member?.revision !== item.revision || !member.repositories.some(r => r.repo === item.repo)) return;
    const readable = new Set(member.memberships.map(m => fingerprint(m.id)));
    const rows = actionJournal(cfg, host.now).resolved(fingerprint(item.workItem), readable);
    const grouped = new Map<string, typeof rows>();
    for (const row of rows) {
      const events = grouped.get(row.decision) ?? [];
      events.push(row);
      grouped.set(row.decision, events);
    }
    const calls: Call[] = [];
    const ids = [...labels.keys()];
    for (const events of grouped.values()) {
      const d = events.find(e => e.type === "decision");
      if (!d?.call) continue; // Earlier receipt versions have no safe detail.
      const { operation, purpose, cuts, session } = d.call;
      if (new Set(events.map(e => e.type)).size !== events.length ||
          events.some(e => e.descriptor !== d.descriptor || fingerprint(e.call) !== fingerprint(d.call))) return;
      const outcome = events.find(e => e.type === "outcome");
      const attempted = events.some(e => e.type === "attempt");
      if (outcome && (!attempted || d.status !== "allow")) return;
      if (d.status === "allow" && !attempted) continue; // An unused permission is not a call.
      const confirmed = attempted && (outcome?.result === "observed" || outcome?.result === "changed");
      const remote = cuts.some(c => c.field === "destination");
      const group = d.status === "deny" || outcome?.result === "stopped" ? "refusals" :
        d.status === "review" ? "held" : !confirmed ? "unknown" : outcome?.result === "changed" ? "changes" :
        remote ? "sends" : "reads";
      const reason = group === "unknown" ? "unknown" : outcome?.result === "stopped" ? "changed" :
        reasons.includes(d.reasons[0]) ? d.reasons[0] : "unavailable";
      const provider = ids.find(id => cuts.some(c => c.field === "provider" && c.value === fingerprint(id)));
      const label = (c: Cut) => {
        const id = ids.find(key => c.value === fingerprint(c.field === "tool" ? [operation, key] :
          c.field === "model" ? [provider, key] : key));
        if (!id || (c.field === "source" && !refs.some(r => r.id === id &&
            d.sources.includes(fingerprint(r)) && host.visible(reader, r)))) return;
        return labels.get(id);
      };
      const destination = cuts.find(c => c.field === "destination");
      const options: Option[] = [];
      const row = confirmed && registration(cfg, session);
      if (row && row.repo === item.repo && itemKey(row.repo, row.issue) === d.item && owns(cfg, row, reader, item.revision)) {
        const entries = requests(cfg, row);
        for (const cut of cuts) {
          const name = label(cut);
          if (!name) continue;
          const review = fingerprint({ registration: fingerprint(row), revision: item.revision, decision: d.decision, cut, actor: reader });
          const state = entries.find(e => e.review === review || (e.state !== "refused" &&
            e.request.cut.field === cut.field && e.request.cut.value === cut.value))?.state;
          options.push({ field: cut.field, label: name, review, state });
        }
      }
      calls.push({ group, at: outcome?.at ?? d.at, operation: operations.includes(operation) ? operation : "unsupported",
        purpose: purposes.includes(purpose) ? purpose : "other", target: destination && label(destination), remote, reason, options });
    }
    return calls.sort((a, b) => b.at - a.at);
  } catch { return; }
}
