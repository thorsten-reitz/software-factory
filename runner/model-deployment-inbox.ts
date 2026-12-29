// Admin publishes complete, authenticated requests. Only the assistant's
// exclusive poller owns the deployment registry and its durable receipts.
import { createHmac, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uuid } from "../admin/workspace-contribution-store.ts";
import { regular } from "./archive-files.ts";
import type { Config } from "./config.ts";
import { matchesSignature } from "./context-watch-access.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { parseDeploymentRequest, type DeploymentRequest } from "./model-deployment-contract.ts";
import type { DeploymentRegistry } from "./model-deployments.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";

type Envelope = { actor: string; at: number; scope: string; request: DeploymentRequest };
const root = (cfg: Config) => join(cfg.dataDir, "model-deployment-requests");
const scope = (cfg: Config) => fingerprint([cfg.admin?.domain, cfg.agentExecution, cfg.workbenchAssistant]);
const operator = (cfg: Config, actor: string) => typeof actor === "string" && GITHUB_LOGIN.test(actor) &&
  cfg.admin?.users.some(u => u.toLowerCase() === actor);

function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || process.platform !== "win32" && (stat.uid !== process.getuid!() || stat.mode & 0o077))
    throw Error("Private inbox unavailable");
  return true;
}

function signature(cfg: Config, data: Envelope) {
  const secret = regular(join(cfg.dataDir, "admin", "secret"), 1024, true).data.toString("utf8").trim();
  if (secret.length < 32) throw Error("Missing request key");
  return createHmac("sha256", secret).update("model-deployment-request/v1/" + fingerprint(data)).digest("hex");
}

function read(cfg: Config, id: string): Envelope | undefined {
  const dir = join(root(cfg), id);
  if (!directory(dir)) return;
  const { data, tag } = JSON.parse(regular(join(dir, "request.json"), 8192, true).data.toString("utf8"));
  if (matchesSignature(tag, signature(cfg, data)) && Number.isSafeInteger(data.at) &&
      parseDeploymentRequest(data.request)?.requestId === id) return data;
}

function discard(dir: string) {
  unlinkSync(join(dir, "request.json"));
  rmdirSync(dir);
}

// An interrupted staging write or an envelope signed before key rotation
// must never consume a queue slot indefinitely or hide a withdrawal.
function* pending(cfg: Config) {
  for (const id of readdirSync(root(cfg)).filter(uuid)) {
    try {
      const row = read(cfg, id);
      if (row) yield row;
    } catch { /* Never interpret a damaged request. */ }
  }
}

// Bind the id before publishing the first request. A retry can race
// dequeue, or arrive much later, after the envelope has been removed.
// The digest has no authority to execute or confirm a request.
function bindRequest(dir: string, actor: string, request: DeploymentRequest) {
  const ids = join(dir, "bindings");
  mkdirSync(ids, { recursive: true, mode: 0o700 });
  if (!directory(ids)) return false;
  const file = join(ids, request.requestId);
  const expected = fingerprint([actor, request]);
  try {
    writeFileSync(file, expected, { flag: "wx", mode: 0o600, flush: true });
    syncDirectory(ids);
    return true;
  } catch {
    return regular(file, 64, true).data.toString("utf8") === expected;
  }
}

export function enqueueDeployment(cfg: Config, actor: string, request: DeploymentRequest): boolean {
  if (!operator(cfg, actor) || !parseDeploymentRequest(request) ||
      lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) return false;
  const dir = root(cfg), id = request.requestId;
  if (!directory(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!directory(dir)) return false;
    syncDirectory(cfg.dataDir);
  }
  const same = () => {
    const prior = read(cfg, id);
    return prior?.actor === actor && fingerprint(prior.request) === fingerprint(request);
  };
  if (directory(join(dir, id))) return same();
  let count = 0;
  for (const _ of pending(cfg)) if (++count >= 64) return false;
  if (!bindRequest(dir, actor, request)) return false;
  const data = { actor, at: Date.now(), scope: scope(cfg), request };
  const json = JSON.stringify({ data, tag: signature(cfg, data) });
  // A rename cannot replace an existing nonempty request directory.
  const temp = join(dir, ".tmp-" + randomUUID());
  mkdirSync(temp, { mode: 0o700 });
  writeFileSync(join(temp, "request.json"), json, { flag: "wx", mode: 0o600, flush: true });
  syncDirectory(temp);
  try { renameSync(temp, join(dir, id)); }
  catch { discard(temp); return same(); }
  syncDirectory(dir);
  return true;
}

export function deploymentInbox(load: () => Config, registry: DeploymentRegistry) {
  const started = Date.now();
  function view(actor: string, requestId?: string) {
    if (operator(load(), actor) && (requestId === undefined || uuid(requestId))) return registry.view(actor, requestId);
  }
  function tick() {
    const cfg = load(), dir = root(cfg);
    if (!directory(dir) || lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) return;
    let count = 0;
    for (const row of pending(cfg)) {
      if (++count > 64) return;
      try {
        const { actor, at, request } = row;
        const live = load(), age = Date.now() - at;
        if (cfg.dataDir !== live.dataDir) return;
        if (operator(live, actor)) {
          const expired = age < 0 || age > 60_000 || row.scope !== scope(live) ||
            (request.action === "test" && at < started);
          // apply records a pending or final receipt before its first await.
          // Never wait for a measurement before acting on a withdrawal.
          void registry.apply(actor, request, expired).catch(() => {});
        }
        discard(join(dir, request.requestId));
        syncDirectory(dir);
      } catch { /* An unreadable request never authorises any action. */ }
    }
  }
  return { view, tick };
}
