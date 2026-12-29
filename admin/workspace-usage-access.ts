// The active map grants project roles. An offering association alone grants
// nothing. Check the entire reverse mapping, including hidden projects.
import type { Config } from "../runner/config.ts";
import type { UsageReport, UsageSelection } from "../runner/usage-contract.ts";
import { workspacePrincipal } from "./workspace-access.ts";
import { activeWorkspace } from "./workspace-store.ts";

export function allowedUsage(cfg: Config, login: string | null, selection: UsageSelection, now: number) {
  if (!selection || typeof selection !== "object" || Array.isArray(selection)) return;
  const { scope, month } = selection;
  if (typeof month !== "string" || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month) ||
      month > new Date(now).toISOString().slice(0, 7)) return;
  const keys = scope === "mine" ? ["scope", "month"] : ["scope", "month", "id"];
  if (Object.keys(selection).length !== keys.length || !keys.every(k => Object.hasOwn(selection, k))) return;
  const member = workspacePrincipal(cfg, login);
  if (!member?.memberships.some(m => m.role !== "auditor")) return;
  const { revision, map } = activeWorkspace(cfg);
  if (revision !== member.revision) return;
  const owners = new Set(member.memberships.filter(m => m.role === "owner").map(m => m.id));
  const scopes: UsageReport["scopes"] = [{ scope: "mine" }];
  for (const { id, name } of map.projects) if (owners.has(id)) scopes.push({ scope: "project", id, name });
  for (const { id, name } of map.offerings) {
    const projects = map.projects.filter(p => p.offerings.includes(id));
    if (projects.length && projects.every(p => owners.has(p.id))) scopes.push({ scope: "offering", id, name });
  }
  if (selection.scope !== "mine" && !scopes.some(s => s.scope !== "mine" &&
      s.scope === selection.scope && s.id === selection.id)) return;
  // Flag structural coverage gaps without revealing whether a hidden
  // repository had any activity during the selected period.
  const visible = new Set(member.repositories.filter(r => r.answer).map(r => r.repo));
  const partial = selection.scope !== "mine" && map.projects.some(p =>
    (selection.scope === "project" ? p.id === selection.id : p.offerings.includes(selection.id)) &&
    p.repositories.some(r => !visible.has(r)));
  return { scopes, member, partial };
}
