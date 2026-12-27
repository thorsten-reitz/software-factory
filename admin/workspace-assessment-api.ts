import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../runner/config.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import { hash } from "./workspace-assessment.ts";
import { assessmentReader } from "./workspace-assessment-reader.ts";
import type { Decision } from "./workspace-assessment-store.ts";
import type { workspacePrincipal } from "./workspace-access.ts";
import { uuid } from "./workspace-contribution-store.ts";
import { deliveryStore } from "./workspace-delivery-store.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { ScopeError } from "./workspace-scope-error.ts";
import { projectGenerations } from "./workspace-store.ts";

type Current = (revision: string) => { cfg: Config; member: NonNullable<ReturnType<typeof workspacePrincipal>> };
type Choice = { requestId: string; criterion: string; stamp: string; choice: Decision["choice"] };
function valid(input: unknown): input is Choice {
  const c = input as Choice;
  return !!c && typeof c === "object" && Object.keys(c).length === 4 && uuid(c.requestId) &&
    uuid(c.criterion) && hash(c.stamp) && ["accept", "refuse", "withdraw"].includes(c.choice);
}

export async function assessmentRequest(current: Current, req: Request, params: URLSearchParams,
                                         secret: (cfg: Config) => string, sources: QueueSources) {
  const invalid = { status: 400, body: { error: "invalid" } };
  const revision = params.get("revision"), project = params.get("project"), delivery = params.get("delivery");
  const write = req.method === "POST";
  if (!write && req.method !== "GET") throw new ScopeError("denied");
  if (!revision || !project || !uuid(delivery) || params.size !== 3) return invalid;
  const { cfg, member } = current(revision);
  const { login } = member;
  if (!member.memberships.some(p => p.id === project)) throw new ScopeError("not-found");
  const generation = projectGenerations(cfg, revision).get(project)!;
  const plans = deliveryStore(cfg.dataDir, project, generation);
  const plan = plans.detail(delivery);
  if (!plan) throw new ScopeError("not-found");
  const key = (host: Config) => secret(host) + "/delivery-assessment/v1/" + revision + "/" + project + "/" + delivery;
  function checked() {
    const now = current(member.revision);
    if (now.cfg.dataDir !== cfg.dataDir || now.member.login !== login ||
        !now.member.memberships.some(p => p.id === project)) throw new ScopeError("scope-changed");
    if (write && !postAllowed(now.cfg, req, key(now.cfg), login)) throw new ScopeError("denied");
    if (plans.list().find(p => p.id === delivery)?.revision !== plan!.revision) throw new ScopeError("stale");
    return now.member;
  }
  checked();
  const input = write ? await readWorkspaceJson(req, 4096).catch(() => undefined) : undefined;
  if (write && !valid(input)) return invalid;
  const reader = await assessmentReader(cfg, { login, revision, project, generation, plan }, sources, secret(cfg), checked);
  function result(replayed?: boolean) {
    const { view } = reader.evaluate();
    const token = view.criteria.some(c => c.choices) ? csrfToken(key(cfg), login) : undefined;
    checked();
    return { status: 200, body: { ...view, token, replayed } };
  }
  if (!valid(input)) return result();
  const request = fingerprint([login.toLowerCase(), input.requestId]), digest = fingerprint(input);
  function authorize(change: Choice) {
    const { view, pins } = reader.evaluate();
    const row = view.criteria.find(c => c.id === change.criterion);
    if (!row || !row.human || !row.checks.length) throw new ScopeError("stale");
    if (!row.choices) throw new ScopeError("denied");
    if (row.stamp !== change.stamp || !row.choices.includes(change.choice)) throw new ScopeError("stale");
    return pins.get(change.criterion)!;
  }
  // Serialise with plan changes, attribution edits and map activation. No
  // provider I/O runs under the lock. A lost reply reuses the same receipt.
  const lock = join(cfg.dataDir, ".workspace-activating");
  mkdirSync(lock, { mode: 0o700 });
  try {
    checked();
    const previous = reader.store.read().decisions.find(d => d.request === request);
    if (previous) {
      const pin = reader.evaluate().pins.get(previous.criterion);
      if (pin?.binding !== previous.binding) throw new ScopeError("stale");
      if (previous.digest !== digest) return { status: 422, body: { error: "replay" } };
      return result(true);
    }
    const row = {
      ...authorize(input), request, digest, criterion: input.criterion, revision: plan.revision,
      assessment: plan.assessment, actor: login, at: new Date().toISOString(), choice: input.choice,
    };
    reader.store.append(row, () => { authorize(input); });
    return result(false);
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
