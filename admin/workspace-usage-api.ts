// Only a scope and a UTC calendar month may be selected. No login, arbitrary
// date range, member filter, drill-down request or export reaches the service.
import type { Config } from "../runner/config.ts";
import type { UsageSelection } from "../runner/usage-contract.ts";
import { readUsage } from "../runner/workbench-bridge.ts";
import { allowedUsage } from "./workspace-usage-access.ts";

export async function usageRequest(load: () => Config, req: Request, reader = readUsage) {
  const denied = { status: 403, body: { error: "denied" } };
  const unavailable = { status: 503, body: { error: "unavailable" } };
  if (req.method !== "GET") return denied;
  const params = new URL(req.url).searchParams;
  if (new Set(params.keys()).size !== params.size) return denied;
  const selection = (params.size ? Object.fromEntries(params) :
    { scope: "mine", month: new Date().toISOString().slice(0, 7) }) as UsageSelection;
  const login = req.headers.get("x-forwarded-user");
  try {
    const cfg = load();
    const access = allowedUsage(cfg, login, selection, Date.now());
    if (!access) return denied;
    const { revision } = access.member;
    const actor = access.member.login.toLowerCase();
    const result = await reader({ kind: "usage", actor, revision, selection });
    const fresh = load();
    if (fresh.dataDir !== cfg.dataDir ||
        allowedUsage(fresh, login, selection, Date.now())?.member.revision !== revision) return denied;
    if (!result || result.revision !== revision || result.login !== actor ||
        result.month !== selection.month || result.scope !== selection.scope ||
        (selection.scope === "mine" ? !Array.isArray(result.details) :
          result.scope === "mine" || result.id !== selection.id || Object.hasOwn(result, "details"))) return unavailable;
    return { status: 200, body: { ...result, login } };
  } catch { return unavailable; }
}
