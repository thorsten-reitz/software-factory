// This route can read a projection or publish a request. Only the assistant
// poller may test or change a deployment. Never return the queued envelope.
import type { Config } from "../runner/config.ts";
import { parseDeploymentRequest } from "../runner/model-deployment-contract.ts";
import { enqueueDeployment } from "../runner/model-deployment-inbox.ts";
import { readDeployments } from "../runner/workbench-bridge.ts";
import { readWorkspaceJson } from "./request-protection.ts";
import { uuid } from "./workspace-contribution-store.ts";

export async function deploymentRequest(req: Request, login: string, authorised: () => Config | undefined, socket?: string) {
  const denied = { status: 403, body: { error: "denied" } };
  const invalid = { status: 400, body: { error: "invalid" } };
  const unavailable = { status: 503, body: { error: "unavailable" } };
  try {
    if (!authorised()) return denied;
    const actor = login.toLowerCase();
    const { searchParams } = new URL(req.url);
    if (req.method === "GET") {
      const requestId = searchParams.get("requestId") ?? undefined;
      if (searchParams.size && (searchParams.size !== 1 || !uuid(requestId))) return invalid;
      const view = await readDeployments({ kind: "deployments", actor, requestId }, socket);
      if (!authorised()) return denied;
      return view ? { status: 200, body: view } : unavailable;
    }
    if (req.method !== "POST" || searchParams.size) return invalid;
    const request = parseDeploymentRequest(await readWorkspaceJson(req, 4096).catch(() => undefined));
    if (!request) return invalid;
    const cfg = authorised();
    if (!cfg) return denied;
    return enqueueDeployment(cfg, actor, request)
      ? { status: 202, body: { requestId: request.requestId } }
      : { status: 409, body: { error: "conflict" } };
  } catch { return unavailable; }
}
