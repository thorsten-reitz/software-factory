// Isolated OFF recording host for tests and the read-only loopback fixture.
import type { TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import { ScopeError } from "../admin/workspace-scope-error.ts";
import type { PolicyLoad } from "../admin/workspace-security.ts";
import type { ReviewRule } from "./action-reviews.ts";
import { registerSession } from "./agent-limits.ts";
import type { Config } from "./config.ts";
import { readFossAccess, recordFossAccess } from "./foss-access.ts";
import { assistanceRevision, decideFossSession, screeningBinding, type FossSession } from "./foss-assistance.ts";
import { fingerprint } from "./security-action-storage.ts";
import { actionService, type ActionFacts, type ActionHost, type ActionRecord } from "./security-actions.ts";
import { a, b, ra, repo as sharedRepo, adoptionFixture } from "./security-adoption-fixture.ts";
import { localPolicy } from "./security-local.ts";
import { derivativeRecord, sourceRef, type Handling, type SourceRef } from "./security-provenance.ts";
import { guide, sourceFixture } from "./security-source-fixture.ts";
import { policyWorkItem } from "./security-work-item.ts";

export function assistanceFixture(t?: TestContext, { shared = false, soleOwner = false, actor = "owner",
    reviewAccess = true, adopt = true, maxCalls = 12, maxBytes = 16384 } = {}) {
  const f = adoptionFixture(t);
  if (t) f.clock.now = Date.UTC(2026, 11, 20, 12);
  let binding = f.revision;
  if (soleOwner) {
    f.draft.memberships = f.draft.memberships.filter(g => g.role !== "owner" || g.login === "owner");
    binding = f.publish();
  }
  const repo = shared ? sharedRepo : ra, projects = shared ? [a, b] : [a], issue = 42;
  const scope = { repo, issue, projects }, workItem = policyWorkItem(repo, "issue", issue);
  const cfg: Config = { ...f.cfg, allowedUsers: ["owner", "author", "contributor"],
    policySources: {}, securityProfiles: { mode: "foss" },
    agentExecution: { deployment: "test", target: "off-east", mandates: [] } };
  const load = () => cfg;
  const sourceRevision = "2026-12-10T15:00:00.000Z";
  const item = { type: "issue" as const, project: a, generation: f.revision, repo, repoId: "OFF",
    sourceId: "issue-42", number: issue, sourceRevision, revision: fingerprint(["saved", 1]) };
  const provider = "example-assistant", model = "example-model", destination = "example-review-space", audience = "engine-team";
  const handling: Handling = { categories: ["synthetic"], obligations: [], destinations: [destination], audiences: [audience] };
  const docs = sourceFixture();
  const note = "Inspect the synthetic OFF roads.", args = JSON.stringify({ number: issue });
  const source = docs.attach(item.sourceId, note, handling, undefined, scope);
  const file = docs.attach("guide-file", guide, handling, undefined, scope);
  const argument = docs.attach("issue-number", args, handling, undefined, scope);
  const session: FossSession = {
    revision: assistanceRevision, service: "workbench-assistant", purpose: "workbench", actor, session: "session-42",
    item: structuredClone(item), binding, deployment: "test", installation: "off-east", registration: "recording-v1",
    provider, model, destination, audience, operations: ["model", "source-read", "tool-read"],
    classifications: ["public", "synthetic"], sources: [source, file, argument], maxCalls, maxBytes,
    expiresAt: f.now() + 3600000,
  };
  const grants = { revision: fingerprint([repo, "initial grants"]) };
  const access = (project: string, reference = "initial", result: "passed" | "failed" = "passed") =>
    recordFossAccess(cfg, "owner", { project, repo, generation: f.revision, bindingRevision: binding,
      grantRevision: grants.revision, reference, result }, f.now());
  const decide = (project: string, choice: "adopt" | "revoke" = "adopt") =>
    decideFossSession(cfg, "owner", project, session, choice, f.now());
  registerSession(cfg, { session: session.session, repo, issue, owner: actor });
  for (const project of projects) {
    if (reviewAccess) access(project);
    if (adopt) decide(project);
  }

  const rule: ReviewRule = { revision: "disclosure-v1", expiresAt: session.expiresAt, exclusions: ["writes"],
    disclosures: [{ id: "FOSS-DISCLOSURE", revision: 1 }] };
  const steps = new Map<string, ActionFacts>(), checks = new Map<string, string>();
  const received: ActionRecord[] = [];
  const host: ActionHost = {
    load, now: f.now, lookup: key => structuredClone(steps.get(key)!),
    assistance: { session: () => session, resolve: () => item, screened: request => checks.get(request),
      grantRevision: name => name === repo ? grants.revision : undefined },
    review: { rule: () => rule, inspect: () => true },
    lineage: () => ({ lookup: ref => docs.registry.get(ref.id), current: row => docs.live.get(row.id) }),
    visible: (_, ref) => docs.live.get(ref.id)?.access === true,
    async receive(r) { received.push(r); return "observed"; },
  };
  const service = actionService(host);
  function derive(id: string, kind: "model-output" | "prompt" | "summary", content: string, inputs: SourceRef[], labels = handling) {
    const row = derivativeRecord({ kind, id, authority: "workbench", revision: "1", scope, handling: labels, content, inputs });
    docs.registry.set(id, row);
    docs.live.set(id, { ...structuredClone(row), access: true });
    return sourceRef(row);
  }
  // Only the synthetic fixture builder knows the fixed screened examples.
  // The dispatch lookup cannot mint a new result after a change to the bytes.
  function screen(facts: ActionFacts) {
    checks.set(facts.record.request, screeningBinding(session, facts));
  }
  function step(key: string, operation: "model" | "source-read" | "tool-read", inputs = [source]) {
    const content = operation === "model" ? note + " Question " + key : operation === "source-read" ? guide : note;
    const root = operation === "model" ? derive(key, "prompt", content, inputs) : operation === "source-read" ? file : source;
    const facts: ActionFacts = {
      record: {
        request: key, attempt: "attempt-" + key, correlation: "roads", session: session.session,
        initiator: { user: actor }, service: session.service, project: a, repo, issue, binding, sourceRevision,
        operation, payload: Buffer.from(content), ...(operation === "model" && { provider, model, destination, audience }),
        ...(operation === "tool-read" && { tool: "read-issue", args: Buffer.from(args) }),
      },
      root, phase: "workbench", resourceAccess: true, workflow: true, limits: [], evidence: [], expiresAt: session.expiresAt,
      inventory: { models: [provider + "/" + model], tools: ["read-issue"], destinations: [destination] },
      ...(operation === "model" && { target: { routine: true, publication: false, audience, visibility: "private" } }),
      ...(operation === "tool-read" && { argumentRoot: argument }),
    };
    screen(facts);
    steps.set(key, facts);
    return facts;
  }
  const first = step("first", "model");
  const labels = new Map([actor, session.service, provider, model, destination, audience, "read-issue"].map(s => [s, s]));
  const policy: PolicyLoad = (scope, action, preview) => {
    const data = localPolicy(cfg, { now: host.now })(scope, action, preview);
    if (preview || action !== "review-access" || scope.repo !== repo) return data;
    return { ...data, inputs: { resource: repo, grantRevision: grants.revision },
      evidence: readFossAccess(cfg, scope, grants.revision, host.now()) };
  };
  policy.inspectAction = (scope, selection, reader, revision) => {
    if (scope.repo !== repo || scope.workItem && scope.workItem !== workItem) return;
    if (revision !== undefined && revision !== sourceRevision) throw new ScopeError("stale");
    if (selection.model || selection.scenario) throw new ScopeError("not-found");
    return service.project("first", [], labels, reader, { repo, workItem, revision: scope.revision });
  };
  const handle = createHandler(load, undefined, async () => [], {
    read: async (_, name) => name !== repo ? [] : [{
      type: "issue", number: issue, title: "Check the OFF road network", stage: "question",
      assignment: [actor], since: sourceRevision, sourceId: item.sourceId, sourceRevision,
    }], historical: async () => null, clarification: async () => null,
  }, policy, { now: () => host.now() });
  return { ...f, cfg, host, service, received, handle, labels, repo, binding, workItem, item, session, access, decide,
    grants, docs, handling, source, file, rule, steps, checks, screen, step, derive, first };
}
