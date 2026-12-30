// Read-only projection within the assistant process. No raw statement,
// historical membership, request text or account grant crosses the socket.
import { window as statsWindow } from "../admin/stats.ts";
import { repositoryProjects } from "../admin/workspace-map.ts";
import { allowedUsage } from "../admin/workspace-usage-access.ts";
import { currentConfig, type Config } from "./config.ts";
import { usageTotals } from "./usage-accounting.ts";
import type { UsageDetail, UsageReport } from "./usage-contract.ts";
import { usageEvidence } from "./usage-evidence.ts";
import type { UsageQuery } from "./workbench-bridge.ts";

export function usageReport(load: () => Config, query: UsageQuery, now = Date.now()) {
  try {
    const { actor, revision, selection } = query;
    if (query.kind !== "usage" || Object.keys(query).length !== 4 ||
        typeof actor !== "string" || actor !== actor.toLowerCase()) return;
    const cfg = currentConfig(load());
    const access = allowedUsage(cfg, actor, selection, now);
    if (!access || access.member.revision !== revision) return;
    const { scopes, member } = access;
    const { rows, history } = usageEvidence(cfg);
    if (revision !== history.revision) return;
    const since = selection.month + "-01T00:00:00.000Z";
    const until = new Date(since);
    until.setUTCMonth(until.getUTCMonth() + 1);
    const { from, to } = statsWindow({ since, until: new Date(until.getTime() - 1).toISOString() }, now);
    const visible: UsageDetail[] = [];
    let incomplete = access.partial;
    for (const row of rows) {
      if (row.at < from || row.at > to) continue;
      if (selection.scope === "mine" && (!("user" in row.initiator) || row.initiator.user !== actor)) continue;
      if (selection.scope === "project" && row.project !== selection.id) continue;
      if (selection.scope === "offering" && !row.offerings.includes(selection.id)) continue;
      const repo = member.repositories.find(r => r.repo.toLowerCase() === row.repo.toLowerCase());
      const original = repositoryProjects(history.at(row.binding), row.repo);
      // Enforce both the original disclosure boundary and current repository
      // access. A detached link or recycled ID must never expose old details.
      if (!repo?.answer || !repo.projects.includes(row.project) ||
          !original.every(p => repo.projects.includes(p) && history.continuous(row.binding, p))) continue;
      if (selection.scope === "offering") {
        if (!history.continuous(row.binding, row.project, selection.id)) continue;
        if (row.offering !== selection.id) {
          if (!row.offering) incomplete = true;
          continue;
        }
      }
      const { binding, version, initiator, ...detail } = row;
      if (selection.scope === "mine") {
        detail.offerings = detail.offerings.filter(id => history.continuous(binding, row.project, id));
        if (detail.offering && !detail.offerings.includes(detail.offering)) {
          delete detail.offering;
          incomplete = true;
        }
      }
      visible.push(detail);
    }
    const totals = usageTotals(visible);
    incomplete ||= !!(totals.pending || totals.unavailable || totals.pendingCharges || totals.missingCharges ||
      totals.unallocated || totals.amounts.some(a => a.estimates.length) || visible.some(row => row.outcome === "pending"));
    const fresh = currentConfig(load());
    if (fresh.dataDir !== cfg.dataDir || allowedUsage(fresh, actor, selection, now)?.member.revision !== revision) return;
    const report: UsageReport = { ...selection, scopes, totals, incomplete,
      ...(selection.scope === "mine" && { details: visible }) };
    return { ...report, login: actor, revision };
  } catch { return; }
}
