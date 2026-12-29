// Admin publishes complete, authenticated requests. Only the assistant's
// exclusive poller owns the deployment registry and its durable receipts.
import { uuid } from "../admin/workspace-contribution-store.ts";
import type { Config } from "./config.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { parseDeploymentRequest } from "./model-deployment-contract.ts";
import type { DeploymentRegistry } from "./model-deployments.ts";
import { fingerprint } from "./security-action-storage.ts";
import { requestInbox } from "./workbench-request-inbox.ts";

const scope = (cfg: Config) => fingerprint([cfg.admin?.domain, cfg.agentExecution, cfg.workbenchAssistant]);
const operator = (cfg: Config, actor: string) => typeof actor === "string" && GITHUB_LOGIN.test(actor) &&
  cfg.admin?.users.some(u => u.toLowerCase() === actor);

const inbox = requestInbox("model-deployment", parseDeploymentRequest,
  (cfg, actor) => operator(cfg, actor) ? scope(cfg) : undefined);
export const enqueueDeployment = inbox.enqueue;

export function deploymentInbox(load: () => Config, registry: DeploymentRegistry) {
  const started = Date.now();
  function view(actor: string, requestId?: string) {
    if (operator(load(), actor) && (requestId === undefined || uuid(requestId))) return registry.view(actor, requestId);
  }
  function tick() {
    inbox.tick(load, (cfg, { actor, request, at, scope: prior }, expired) => {
      if (!operator(cfg, actor)) return;
      const stale = expired || prior !== scope(cfg) || (request.action === "test" && at < started);
      // apply records a pending or final receipt before its first await.
      // Never wait for a measurement before acting on a withdrawal.
      void registry.apply(actor, request, stale).catch(() => {});
    });
  }
  return { view, tick };
}
