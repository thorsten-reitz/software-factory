// Work-item receipts are a separate read from the ordinary security panel.
// Neither a repository grant nor console access can unlock a receipt.
import type { Config } from "../runner/config.ts";
import { inspectHistory, type Receipt } from "../runner/action-history.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { policyWorkItem } from "../runner/security-work-item.ts";
import { workspacePrincipal } from "./workspace-access.ts";
import { ScopeError } from "./workspace-scope-error.ts";

export type HistoryQuery = { project: string; receipt?: string; before?: string };
const references = ["actor", "mandate", "service", "reviewer", "correlation", "attempt", "parent", "session",
  "request", "scope", "policy", "rule", "target", "audience", "evidence", "grant", "approval", "source",
  "payload", "descriptor", "result", "effect", "run"] as const;
const hash = (value: unknown) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const id = (row: Receipt) => fingerprint(["workspace-receipt/v1", row.item, row.sequence, row.descriptor]);
function summary({ kind, reason }: Receipt) { return { kind, reason }; }
function timeline(row: Receipt) {
  return { ...summary(row), id: id(row), at: row.at, operation: row.operation, request: row.request.slice(0, 16) };
}

// Only fixed labels and opaque references. Never resolve source contents or
// evidence in this projection. The global integrity range is operator-only.
export function itemHistory(cfg: Config, login: string, revision: string, repo: string, issue: number,
                            query?: HistoryQuery) {
  const member = workspacePrincipal(cfg, login);
  if (!member) throw new ScopeError("denied");
  if (member.revision !== revision) throw new ScopeError("scope-changed");
  const binding = member.repositories.find(r => r.repo === repo);
  if (!binding || (query && !binding.projects.includes(query.project))) throw new ScopeError("not-found");
  const roles = new Map(member.memberships.map(m => [fingerprint(m.id), m.role]));
  const reviewer = (project: string) => roles.get(project) === "owner" || roles.get(project) === "auditor";
  const elevated = binding.projects.length > 0 && binding.projects.map(fingerprint).every(reviewer);
  if (query && !elevated) throw new ScopeError("denied");

  const item = fingerprint(policyWorkItem(repo, "issue", issue));
  const now = Date.now();
  const { status, rows: retained, expiresAt } = inspectHistory(cfg, item, now);
  if (status === "damaged" || status === "unavailable") {
    if (query) throw new ScopeError("unavailable");
    return { status };
  }
  // A global pruning proof cannot identify a deleted entry's item. A
  // control left without a project set cannot be inspected here either.
  const rows = retained.filter(r => r.projects.length);
  if (!rows.length) {
    if (query) throw new ScopeError("stale");
    return { status: "empty" };
  }
  // The current map can omit historical links. Check the original project
  // set as well, including a shared repository that has since been split.
  const readable = rows.every(row => row.item === item && row.projects.every(project => roles.has(project)));
  if (!readable) {
    if (query) throw new ScopeError("denied");
    return { status: "empty" };
  }
  const details = elevated && rows.every(row => row.projects.every(reviewer));
  // Avoid disclosing the event time of an unscoped control through its expiry.
  const next = rows.length === retained.length ? expiresAt :
    cfg.actionHistoryDays ? rows.reduce((earliest, row) => Math.min(earliest, row.at), Infinity) + cfg.actionHistoryDays * 86_400_000 : undefined;
  const expiry = next === undefined ? {} : { refreshIn: Math.max(0, next - now) };
  if (!query) return { status, details, ...expiry, last: summary(rows.at(-1)!) };
  if (!details) throw new ScopeError("denied");
  if (query.receipt) {
    const event = rows.find(row => id(row) === query.receipt);
    if (!event) throw new ScopeError("stale");
    const refs = Object.fromEntries(references.filter(name => hash(event[name])).map(name => [name, event[name]]));
    return { status, ...expiry, receipt: { ...timeline(event), refs } };
  }
  const end = query.before ? rows.findIndex(row => id(row) === query.before) : rows.length;
  if (end < 1) throw new ScopeError("stale");
  const page = rows.slice(Math.max(0, end - 20), end);
  return { status, ...expiry, ...(end > page.length && { before: id(page[0]) }),
    entries: page.reverse().map(timeline) };
}
