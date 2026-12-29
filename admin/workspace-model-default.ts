// Admin projects an existing preference and queues decisions. No activation,
// owner decision, or provider credential is managed in this process.
import type { Config } from "../runner/config.ts";
import type { ProjectChoices } from "../runner/workbench-choice.ts";
import { enqueueDefault, parseDefaultRequest } from "../runner/workbench-defaults-inbox.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import type { Current } from "./workspace-document-api.ts";
import type { Installed } from "./workspace-installed.ts";
import { ScopeError } from "./workspace-scope-error.ts";

type Option = { id: string; activation?: string; offer: { billing?: { ownerType: string } } };
const tokenKey = (secret: string, binding: string, version: string) =>
  secret + "/workspace/model-default" + binding + version;

// Never return a stored deployment identifier to contributors. Match the
// exact activated payer variant against the actor's freshly filtered list.
export function projectSelection(view: ProjectChoices | undefined, choices: Option[], name: string,
    login: string, secret: string, binding: string, canManage: boolean) {
  if (!view) return { project: name, state: "unavailable" };
  const candidates = view.choice ? choices.filter(c => c.activation === view.choice) : choices;
  const selected = candidates.length === 1 && candidates[0].offer.billing?.ownerType !== "personal"
    ? candidates[0].id : undefined;
  const state = !view.choice ? "none" : selected ? "available" : "unavailable";
  const { owner, expected } = view;
  return { project: name, state, selected, ...(canManage && owner && {
    owner: { ...owner, expected, token: csrfToken(tokenKey(secret, binding, expected), login) },
  }) };
}

export async function defaultRequest(req: Request, current: Current, revision: string, project: string,
    login: string, binding: string, secret: (cfg: Config) => string, installed?: Installed, requestId?: string) {
  const authorised = () => {
    const { cfg, member } = current(revision);
    if (member.login !== login || !member.memberships.some(m => m.id === project && m.role === "owner"))
      throw new ScopeError("denied");
    return cfg;
  };
  const cfg = authorised();
  const invalid = { status: 400, body: { error: "invalid" } };
  const command = req.method === "POST" ? parseDefaultRequest(await readWorkspaceJson(req, 2048).catch(() => undefined)) : undefined;
  if (!requestId) {
    if (!command || command.project !== project) return invalid;
    if (!postAllowed(cfg, req, tokenKey(secret(cfg), binding, command.expected), login)) throw new ScopeError("denied");
  }
  const view = await installed?.projectChoices?.(project, requestId);
  const fresh = authorised();
  if (!view?.owner || view.project !== project) throw new ScopeError("unavailable");
  if (requestId) return { status: 200, body: { result: view.result } };
  if (!command || command.expected !== view.expected ||
      command.choice !== null && !view.owner.options.some(o => o.id === command.choice)) throw new ScopeError("stale");
  if (!postAllowed(fresh, req, tokenKey(secret(fresh), binding, command.expected), login)) throw new ScopeError("denied");
  if (!enqueueDefault(fresh, login.toLowerCase(), command)) throw new ScopeError("stale");
  return { status: 202, body: { requestId: command.requestId } };
}
