// Account defaults only. The selected project explains inheritance and never
// determines which account is updated. No runner or console action is issued.
import type { Config } from "../runner/config.ts";
import { workspaceShellAccess } from "./workspace-access.ts";
import { readPreferences, writePreference, type PreferenceKey } from "./workspace-preferences.ts";

type Member = NonNullable<ReturnType<typeof workspaceShellAccess>>;
type Protection = {
  secret: (cfg: Config) => string;
  token: (secret: string, login: string) => string;
  allowed: (cfg: Config, req: Request, secret: string, login: string) => boolean;
};

export function preferenceState(cfg: Config, member: Member, project?: string) {
  try {
    return { preferences: member.preferences(project, readPreferences(cfg.dataDir, member.login)) };
  } catch {
    return { preferences: member.preferences(project, {}), preferencesUnavailable: true };
  }
}

async function readChange(req: Request) {
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return;
  const reader = req.body?.getReader();
  if (!reader) return;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((bytes += value.byteLength) > 1024) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!body || Object.keys(body).length !== 3 || typeof body.field !== "string" ||
      typeof body.version !== "string" || !(body.value === null || typeof body.value === "string")) return;
  return body as { field: PreferenceKey; version: string; value: string | null };
}

export async function preferenceRequest(current: () => Config, req: Request, params: URLSearchParams, guard: Protection) {
  const fail = (status: number, error: string) => ({ status, body: { error } });
  const denied = fail(403, "denied");
  const invalid = fail(400, "invalid");
  const write = req.method === "POST";
  if (!write && req.method !== "GET") return denied;
  try {
    // Consume the bounded body before resolving the active map and writing
    // synchronously. A delayed upload cannot extend a superseded membership.
    const change = write ? await readChange(req).catch(() => undefined) : undefined;
    const cfg = current();
    const member = workspaceShellAccess(cfg, req);
    if (!member) return denied;
    const { login, revision } = member;
    if (params.get("revision") !== revision) return fail(409, "scope-changed");
    if ([...params.keys()].some(k => !["revision", "project"].includes(k) || params.getAll(k).length !== 1)) return invalid;
    const project = params.get("project") ?? undefined;
    if (project !== undefined && !member.memberships.some(p => p.id === project)) return fail(404, "not-found");
    // Domain separation keeps even a dual-role user's preference token out of
    // the operator API and other workspace mutations.
    const secret = guard.secret(cfg) + "/workspace/preferences/v1";
    if (write && !guard.allowed(cfg, req, secret, login)) return denied;
    const token = guard.token(secret, login);
    const links = cfg.admin?.inferenceCredentials === true && member.memberships.some(m => m.role !== "auditor")
      ? { inferenceCredentials: true } : {};
    if (!write) return { status: 200, body: { login, revision, token, ...links, ...preferenceState(cfg, member, project) } };
    if (!change) return invalid;
    const { field, value, version } = change;
    const permitted = member.preferences(project, {});
    if (!Object.hasOwn(permitted, field) || (value !== null && !permitted[field].choices.some(v => v === value))) return invalid;
    const { account, conflict } = writePreference(cfg.dataDir, login, field, value, version);
    return { status: conflict ? 412 : 200, body: { login, revision, token, ...links, preferences: member.preferences(project, account) } };
  } catch {
    return fail(503, "unavailable");
  }
}
