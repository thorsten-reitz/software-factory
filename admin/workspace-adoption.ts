import type { Config } from "../runner/config.ts";
import { adoption, type AdoptionOptions } from "../runner/security-adoption.ts";
import { csrfToken, postAllowed } from "./request-protection.ts";
import { workspaceAccess } from "./workspace-access.ts";
import { historyScope } from "./workspace-links.ts";

async function readDecision(req: Request) {
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return;
  const reader = req.body?.getReader();
  if (!reader) return;
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if ((length += value.byteLength) > 512) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!data || Object.keys(data).length !== 2 || typeof data.review !== "string" ||
      !/^[a-f0-9]{64}$/.test(data.review) || !["approve", "refuse"].includes(data.decision)) return;
  return data as { review: string; decision: "approve" | "refuse" };
}

export async function adoptionRequest(load: () => Config, req: Request, params: URLSearchParams,
                                      secret: (cfg: Config) => string, options?: AdoptionOptions) {
  const fail = (status: number, error: string) => ({ status, body: { error } });
  const denied = fail(403, "denied");
  const write = req.method === "POST";
  if (!write && req.method !== "GET") return denied;
  const project = params.get("project"), binding = params.get("revision");
  if (!project || !binding || !params.get("scope") || [...params.keys()].length !== 3) return fail(400, "invalid");
  try {
    // No upload, browser identity, supplied pin or decision flag can stand in
    // for a fresh server-side review. Read the bounded body before checking grants.
    const input = write ? await readDecision(req).catch(() => undefined) : undefined;
    const cfg = load();
    const member = workspaceAccess(cfg, req);
    if (!member || !member.memberships.some(p => p.id === project && p.role === "owner")) return denied;
    const { login, revision } = member;
    if (binding !== revision || params.get("scope") !== historyScope(login, revision)) return fail(409, "scope-changed");
    const key = secret(cfg) + "/workspace/adoption/v1/" + revision + "/" + project;
    if (write && !postAllowed(cfg, req, key, login)) return denied;
    if (write && !input) return fail(400, "invalid");
    const host = adoption(load, options);
    if (input) {
      const current = host.review(login, project, revision);
      if (current.status === "identity-required") return denied;
      if (current.review !== input.review) return fail(412, "review-changed");
    }
    const view = input ? host.decide(login, project, revision, input.review, input.decision)
      : host.review(login, project, revision);
    return { status: 200, body: {
      login, revision, project, ...view,
      ...(view.review && { token: csrfToken(key, login) }),
    } };
  } catch {
    // An uncertain write is reconciled by reading the project's current
    // decision. Never echo a private validation error or resubmit here.
    return fail(503, "unavailable");
  }
}
