// Private assistant/host boundary. Reconstruct one row per actual model call
// from the witnessed session head and its dispatch claim. Technical budgets,
// deployment qualification samples and local source reads are not calls here.
import { isDeepStrictEqual } from "node:util";
import { repositoryProjects, type WorkspaceMap } from "../admin/workspace-map.ts";
import { activeWorkspace, inspectWorkspace } from "../admin/workspace-store.ts";
import type { Config } from "./config.ts";
import { effectLedger } from "./execution-effects.ts";
import { fingerprint } from "./security-action-storage.ts";
import { reconcileUsage, usageTotals, type UsageRecord } from "./usage-accounting.ts";
import type { UsageDetail } from "./usage-contract.ts";
import { describe, type State } from "./workbench-session-plan.ts";
import { attributedSessions, sessionStore } from "./workbench-session-store.ts";

function check(value: unknown): asserts value {
  if (!value) throw Error("Usage evidence unavailable");
}

// Follow only the active approval chain. Reusing a project or offering ID
// after deletion does not make its previous generation visible.
function workspaceHistory(cfg: Config) {
  const active = activeWorkspace(cfg);
  const history = [inspectWorkspace(cfg)];
  check(history[0].revision === active.revision);
  const revisions = new Map([[active.revision, 0]]);
  function index(binding: string) {
    while (!revisions.has(binding)) {
      const previous = history.at(-1)!.previous;
      check(previous && !revisions.has(previous));
      revisions.set(previous, history.length);
      history.push(inspectWorkspace(cfg, previous));
    }
    return revisions.get(binding)!;
  }
  const at = (binding: string) => history[index(binding)].map;
  function continuous(binding: string, project: string, offering?: string) {
    const end = index(binding);
    for (let i = 0; i <= end; i++) {
      const { map } = history[i];
      const p = map.projects.find(p => p.id === project);
      if (map.organisation.id !== active.map.organisation.id || !p ||
          (offering && !p.offerings.includes(offering))) return false;
    }
    return true;
  }
  return { at, continuous, revision: active.revision };
}

function installedRows(cfg: Config, at: (binding: string) => WorkspaceMap) {
  const ledger = effectLedger(cfg.dataDir);
  const rows: UsageRecord[] = [];
  for (const state of attributedSessions(cfg)) {
    const { session, attribution, pending } = state;
    const { binding, item, registration } = session;
    const project = at(binding).projects.find(p => p.id === item.project);
    check(project && attribution);
    const { offerings } = project;
    const owner = attribution.funding?.ownerType;
    const payer = owner === "project" || owner === "personal" || owner === "organisation" ? owner : "unknown";
    const common = {
      version: 1, binding, initiator: { user: session.actor.toLowerCase() },
      project: project.id, repo: item.repo, issue: item.number, offerings,
      ...(offerings.length === 1 && { offering: offerings[0] }),
      session: /^[a-f0-9]{64}$/.test(session.session) ? session.session : fingerprint(session.session),
      deployment: attribution.deploymentId, revision: registration, payer, runtime: "api",
      operation: state.task.action ?? "model",
    } as const;
    function dispatch(step: NonNullable<State["pending"]>, index: number) {
      const { request, attempt } = describe(state, step, index);
      const entry = ledger.read(step.effect, request);
      if (!entry) return;
      check(entry.claim.binding === step.binding && entry.claim.attempt === attempt);
      return { identity: { request, attempt, at: entry.claim.at }, status: entry.state };
    }
    for (const [i, step] of state.steps.entries()) {
      if (step.intent.operation !== "model") continue;
      const call = dispatch(step, i);
      check(call?.status === "observed" && !("id" in step.result) && step.evidence === step.result.receipt);
      const usage = step.result.result.usage;
      // Existing adapters and the enforcement counter include cache tokens in
      // input. Project disjoint categories without altering that counter.
      const units = usage?.input !== undefined && usage.output !== undefined ? {
        ...usage, input: usage.input - (usage.cacheRead ?? 0) - (usage.cacheWrite ?? 0), output: usage.output,
      } : undefined;
      rows.push({ ...common, ...call.identity, outcome: "received", ...(units && { units }) });
    }
    if (pending?.intent.operation === "model") {
      const call = dispatch(pending, state.steps.length);
      // Review, failed grant checks and an unclaimed proposal are not sends.
      // A crash between handoff and checkpoint can leave only a claim.
      check(!state.sent || call);
      if (!call || !state.sent && ["stopped", "absent"].includes(call.status)) continue;
      const failed = state.sent && ["refused", "provider", "spending"].includes(state.reason);
      rows.push({ ...common, ...call.identity, outcome: failed ? "failed" : "pending" });
    }
  }
  return rows;
}

// Statements are normalised by a trusted operator offline. Adjustments may
// supply facts for an existing request, never change its identity or rights.
// Full observations support other runtimes and scheduled work.
type Adjustment = Pick<UsageDetail, "request"> & Partial<Pick<UsageDetail, "outcome" | "charge" | "units" | "offering">>;
export type UsageStatement = { version: 1; observations: UsageRecord[]; adjustments: Adjustment[] };
const key = (n: number) => "usage-statement/v1/" + n;

export function usageEvidence(cfg: Config, incoming?: UsageStatement, record = false) {
  const history = workspaceHistory(cfg);
  const rows = installedRows(cfg, history.at);
  const known = new Map(rows.map(row => [row.request, row]));
  const seen = new Set<string>();
  function apply(statement: UsageStatement) {
    check(statement?.version === 1 && Object.keys(statement).length === 3 &&
      Array.isArray(statement.observations) && Array.isArray(statement.adjustments) &&
      statement.observations.length + statement.adjustments.length > 0);
    for (const row of statement.observations) {
      rows.push(row);
      known.set(row.request, row);
    }
    for (const change of statement.adjustments) {
      const row = known.get(change.request);
      check(row && Object.keys(change).length > 1 &&
        Object.keys(change).every(k => ["request", "outcome", "charge", "units", "offering"].includes(k)));
      const adjusted = { ...row, ...change };
      rows.push(adjusted);
      known.set(row.request, adjusted);
    }
    seen.add(fingerprint(statement));
  }
  // Each independent slot has a witnessed existence check, also after
  // retention. A missing statement cannot silently zero out a month.
  let page = 0;
  for (;;) {
    const stored = sessionStore<UsageStatement>(cfg, key(page)).read();
    if (!stored) break;
    check(stored.version === 1);
    apply(stored.value);
    page++;
  }
  const fresh = incoming !== undefined && !seen.has(fingerprint(incoming));
  if (fresh) apply(incoming);
  const reconciled = reconcileUsage(rows);
  for (const row of reconciled) {
    const map = history.at(row.binding);
    const project = map.projects.find(p => p.id === row.project);
    check(project && repositoryProjects(map, row.repo).includes(row.project) &&
      isDeepStrictEqual(project.offerings, row.offerings));
  }
  if (fresh) {
    // Every component is non-negative. Prove the largest possible monthly
    // projection is representable before committing immutable evidence.
    const months = new Map<string, UsageRecord[]>();
    for (const row of reconciled) {
      const month = new Date(row.at).toISOString().slice(0, 7);
      if (!months.has(month)) months.set(month, []);
      months.get(month)!.push(row);
    }
    for (const rows of months.values()) usageTotals(rows);
    if (record) check(sessionStore<UsageStatement>(cfg, key(page)).append(0, incoming, Date.now()));
  }
  return { rows: reconciled, history, fresh };
}
