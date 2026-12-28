import { test, type TestContext } from "node:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { proxyUsers, workspacePrincipal } from "../admin/workspace-access.ts";
import { adminSecret, createHandler } from "../admin/main.ts";
import { workLinks, historyScope } from "../admin/workspace-links.ts";
import { watchFixture } from "../admin/workspace-watch-fixture.ts";
import { tickProjectSetup } from "./project-setup-worker.ts";
import { FACTORY_DIR } from "./config.ts";
import { setupFixture } from "../admin/workspace-setup-fixture.ts";
import { activeWorkspace, activateWorkspace, inspectWorkspace, previewWorkspace } from "../admin/workspace-store.ts";
import { legacyEffects } from "./agent-gate.ts";
import type { SetupDraft } from "./project-setup-types.ts";

const engine = "example/engine", checks = "example/checks", starter = "example/starter";
const draft: SetupDraft = {
  kind: "project", id: "off", name: "Fitness", owner: "lead", members: [
    { login: "consultant", role: "contributor" }, { login: "auditor", role: "auditor" },
  ], brief: { purpose: "Review datasets", users: "Publishers", outcome: "Fewer errors", constraints: "Offline",
    sensitivity: "Synthetic", responsibilities: "Lead", exclusions: "Deployment" },
};
const origin = "https://factory.test";

function host(t: TestContext, existing = false) {
  const f = setupFixture(existing);
  t.after(f.cleanup);
  async function request(login: string, data?: object, token?: string, expected = 200) {
    const response = await f.handler(new Request(origin + "/workspace/setup", {
      method: data ? "POST" : "GET", body: data && JSON.stringify(data),
      headers: { "x-forwarded-user": login, "content-type": "application/json", origin, "x-csrf-token": token ?? "" },
    }));
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result).slice(0, 250));
    return result;
  }
  const get = (login = "lead") => request(login);
  async function post(body: object, expected = 200, actor = "lead") {
    const { token, revision } = await get(actor);
    return request(actor, { revision, ...body }, token, expected);
  }
  const preview = async (draft: SetupDraft) => (await post({ action: "preview", draft })).preview;
  async function confirm(input: SetupDraft) {
    const plan = await preview(input);
    assert.deepEqual(plan.blockers, []);
    const body = { action: "confirm", draft: input, approval: plan.approval };
    const { request } = await post(body);
    assert.deepEqual((await post(body)).request, request);
    return request.id;
  }
  async function tick(id: string, state = "complete") {
    await Promise.all([f.tick(), f.tick()]);
    const result = (await get()).requests.find((r: any) => r.id === id);
    assert.equal(result.state, state, JSON.stringify(result));
    return result;
  }
  return { ...f, get, post, preview, confirm, tick, tickHost: f.tick, request };
}

for (const existing of [false, true]) test("#136 first OFF setup with " + (existing ? "an unrelated project" : "no map"), async t => {
  const f = host(t, existing);
  const { cfg } = f;
  const original = structuredClone(f.observed);
  assert.deepEqual((await f.get()).projects, []);
  assert.match(proxyUsers(cfg), /lead/);
  for (const actor of ["operator", "consultant", "github"]) await f.request(actor, undefined, undefined, 403);
  const brief = { kind: "project", id: "off", name: "", brief: { purpose: "Private draft" } };
  await f.post({ action: "save", draft: brief });
  assert.deepEqual((await f.get()).drafts, [brief]);
  await f.post({ action: "preview", draft: brief }, 400);
  if (!existing) {
    for (const id of ["publish", "validate"]) {
      await f.tick(await f.confirm({ kind: "offering", id, name: id }));
      assert.equal(activeWorkspace(cfg).map.projects.length, 0);
    }
  }
  const project = structuredClone({ ...draft, offerings: ["publish", "validate"], primary: "validate",
    attach: [engine, checks], delivery: "component" as const });
  await f.post({ action: "preview", draft: { ...project, primary: undefined } }, 400);
  const preview = await f.preview(project);
  assert.equal(preview.policy.revision, "FOSS:1");
  assert.ok(preview.attach.every((r: any) => r.registered && r.files.includes(".factory/setup.json")));
  assert.equal(preview.policy.assistance.reason, "off");
  assert.ok(preview.policy.repositories.every((r: any) => r.current.mode === "legacy" && r.proposed.mode === "legacy"));
  assert.deepEqual(preview.steps, ["review", "activate", "admission"]);
  const id = await f.confirm(project);
  assert.ok(!proxyUsers(cfg).includes("consultant"));
  const job = await f.tick(id);
  assert.deepEqual(job.steps, preview.steps);
  const active = inspectWorkspace(cfg);
  assert.equal(active.review, "setup/" + id);
  assert.equal(active.actor, "lead");
  assert.deepEqual(f.observed, original);
  assert.equal(f.counts.created + f.counts.registered + f.counts.pr, 0);
  assert.match(proxyUsers(cfg), /consultant/);
  assert.equal(workspacePrincipal(cfg, "consultant")!.repositories.length, 2);
  assert.ok(workspacePrincipal(cfg, "auditor")!.repositories.every(r => !r.answer));
  const view = await f.get("consultant");
  assert.deepEqual(view.scopes, []);
  assert.deepEqual(view.drafts, []);
  assert.deepEqual(view.requests, []);
  assert.equal(view.projects.length, 1);
  assert.deepEqual(view.projects[0].brief, draft.brief);
  assert.equal(view.projects[0].offerings.length, 2);
  assert.doesNotMatch(JSON.stringify(view), /managed\/strict|other|Private draft/);
  const primary = { kind: "project", id: "off", name: draft.name, primary: "publish" } as const;
  await f.post({ action: "preview", draft: primary }, 403, "consultant");
  await f.tick(await f.confirm(primary));
  const expected = structuredClone(active.map);
  expected.projects.find(p => p.id === "off")!.primary = "publish";
  assert.deepEqual(activeWorkspace(cfg).map, expected);
  assert.deepEqual((await f.get()).drafts, []);
  const completed: string[] = [];
  const jobEffect = (repo: string) => legacyEffects(cfg, repo, undefined, () => completed.push(repo));
  jobEffect(engine);
  assert.throws(() => jobEffect("managed/strict"), /held/);
  assert.deepEqual(completed, [engine]);
});

test("#136 a project without offerings or repositories can attach each later repository separately", async t => {
  const f = host(t);
  await f.tick(await f.confirm(draft));
  const initial = (await f.get()).projects[0];
  assert.deepEqual(initial.repositories, []);
  assert.deepEqual(initial.offerings, []);
  for (const repo of [engine, checks]) {
    await f.tick(await f.confirm({ kind: "project", name: draft.name, id: draft.id, attach: [repo], delivery: "component" }));
  }
  const [current] = (await f.get("consultant")).projects;
  assert.deepEqual(current.brief, draft.brief);
  assert.deepEqual(current.repositories, [checks, engine]);
  assert.equal(f.counts.registered, 0);
});

test("#136 bounded permissions, CSRF, exact remote revision, authority loss and concurrent map changes", async t => {
  const f = host(t, true);
  await f.request("lead", { action: "save", draft }, "invalid", 403);
  for (const changed of [{ owner: "operator" }, { attach: ["outside/private"] }, { members: [{ login: "auditor", role: "owner" }] }])
    await f.post({ action: "preview", draft: { ...draft, ...changed } }, 403);
  await f.post({ action: "preview", draft: { ...draft, policyFacts: {} } }, 400);
  await f.post({ action: "save", draft: { ...draft, brief: { constraints: "password=fictitious" } } }, 400);
  await f.post({ action: "preview", draft: { ...draft, source: { reference: { id: "bad", seal: "fake" } } } }, 403);
  const d = { ...draft, attach: [engine], delivery: "service" as const };
  const { approval } = await f.preview(d);
  await f.post({ action: "confirm", draft: { ...d, name: "Renamed" }, approval }, 412);
  f.observed.get(engine)!.revision = "e".repeat(40);
  await f.post({ action: "confirm", draft: d, approval }, 412);
  const first = await f.confirm(d);
  const scope = f.cfg.projectSetup!.projects[0];
  scope.leads = [];
  await f.tickHost();
  assert.deepEqual((await f.get()).requests, []);
  scope.leads = ["lead"];
  assert.equal((await f.get()).requests.find((r: any) => r.id === first).state, "attention");
  const next = await f.confirm({ ...d, name: "Revised" });
  const source = { draft: activeWorkspace(f.cfg).map };
  const { revision } = activateWorkspace(f.cfg, source, previewWorkspace(f.cfg, source).approval, "other", "host");
  assert.equal((await f.tick(next, "attention")).reason, "stale");
  assert.equal(activeWorkspace(f.cfg).revision, revision);
  assert.equal(f.counts.refresh, 0);
});

test("#136 interrupted admission retries the exact activation without repeating any map write", async t => {
  const f = host(t);
  f.faults.admission = true;
  const id = await f.confirm(draft);
  const partial = await f.tick(id, "attention");
  assert.deepEqual(partial.steps, ["review", "activate"]);
  const { revision } = activeWorkspace(f.cfg);
  await f.post({ action: "retry", id }, 403, "consultant");
  f.faults.admission = false;
  await f.post({ action: "retry", id });
  await f.tick(id);
  assert.equal(f.counts.refresh, 2);
  assert.equal(activeWorkspace(f.cfg).revision, revision);
});

test("#136 stopped before create, then reconciles a lost create response, with a paused binding and one review", async t => {
  const f = host(t);
  const proposal = { ...draft, create: starter, delivery: "service" as const };
  f.faults.owner = true;
  assert.deepEqual((await f.preview(proposal)).blockers, ["repository-owner"]);
  f.faults.owner = false;
  f.faults.collision = true;
  assert.deepEqual((await f.preview(proposal)).blockers, ["repository-collision"]);
  f.faults.collision = false;
  const preflight = await f.preview(proposal);
  assert.equal(preflight.create.visibility, "private");
  assert.ok(preflight.create.files.includes("docs/PRD.md"));
  f.faults.timeout = true;
  const id = await f.confirm(proposal);
  assert.equal(f.counts.created, 0);
  assert.equal((await f.tick(id, "attention")).reason, "repository-unavailable");
  assert.equal(f.counts.created, 1);
  assert.throws(() => activeWorkspace(f.cfg));
  await f.post({ action: "retry", id });
  const result = await f.tick(id);
  assert.equal(result.pullRequest, "https://github.com/example/starter/pull/1");
  assert.deepEqual(f.counts, { created: 1, registered: 1, refresh: 1, pr: 1 });
  assert.equal(f.cfg.paused![starter].by, "lead");
  assert.deepEqual(activeWorkspace(f.cfg).map.projects[0].repositories, [starter]);
  const dir = join(f.cfg.dataDir, "project-setup");
  const receipt = readFileSync(join(dir, readdirSync(dir).find(s => s.endsWith(".request"))!), "utf8");
  assert.doesNotMatch(receipt, /authorization|x-csrf-token|admin\/secret|access_token/i);
});

test("#136 a shared attachment previews access lost and enforces every project grant afterwards", async t => {
  const f = host(t, true);
  const map = activeWorkspace(f.cfg).map;
  map.projects.push({ id: "data", name: "Data", offerings: [], repositories: [engine] });
  map.memberships.push({ project: "data", login: "lead", role: "owner" },
    { project: "data", login: "previous", role: "contributor" });
  activateWorkspace(f.cfg, { draft: map }, previewWorkspace(f.cfg, { draft: map }).approval, "fixture", "host");
  const proposal = { ...draft, attach: [engine, checks], delivery: "component" as const };
  const plan = await f.preview(proposal);
  assert.deepEqual(plan.shared, [{ repo: engine, gained: 0, lost: 1 }]);
  assert.doesNotMatch(JSON.stringify(plan), /previous/);
  assert.deepEqual(plan.access.find((r: any) => r.login === "consultant").repositories, [checks]);
  await f.tick(await f.confirm(proposal));
  for (const user of ["consultant", "previous"]) assert.doesNotMatch(JSON.stringify(await f.get(user)), /example\/engine/);
});

test("#136 read a sealed passage, retain only its pointer, revoke it before host execution", async t => {
  const f = watchFixture(t);
  const config = f.cfg;
  Object.assign(config, { projectSetup: { organisation: f.draft.organisation, offerings: [], projects: [
    { id: "new", leads: ["keeper"], owners: ["keeper"], members: [], offerings: ["off"], attach: [], create: [] },
  ] } });
  const base = "https://" + config.admin!.domain;
  async function call(url: string, body?: object, status = 200) {
    const headers = { origin: base, "x-forwarded-user": "keeper", "content-type": "application/json" };
    const state = await (await f.handler(new Request(base + url, { headers }))).json();
    if (!body) return state;
    const response = await f.handler(new Request(base + url, { method: "POST",
      headers: { ...headers, "x-csrf-token": state.token }, body: JSON.stringify({ revision: state.revision, ...body }) }));
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data).slice(0, 150));
    return data;
  }
  const watches = "/workspace/watches", setup = "/workspace/setup";
  const watch = async () => (await call(watches)).scopes[0].sources[0];
  const add = { id: "handbook", action: "add", version: (await watch()).version, branch: "main", root: "guides" };
  const { confirmation } = await call(watches, add);
  await call(watches, { ...add, confirmation }, 202);
  await f.tick();
  const { binding, commit } = await watch();
  const { reference } = await call(watches, { action: "read", id: "handbook", binding, commit, path: "README.md" });
  const project = { ...draft, id: "new", owner: "keeper", members: [], offerings: ["off"], source: { reference } };
  await call(setup, { action: "save", draft: project });
  const { preview } = await call(setup, { action: "preview", draft: project });
  await call(setup, { action: "confirm", draft: project, approval: preview.approval });
  f.blocked.add("keeper");
  assert.deepEqual((await call(setup)).drafts, []);
  await tickProjectSetup(config, { watches: f.reader, refresh: async () => assert.fail() });
  assert.equal((await call(setup)).requests[0].reason, "denied");
  assert.ok(!activeWorkspace(config).map.projects.some(p => p.id === "new"));
  const dir = join(config.dataDir, "project-setup");
  for (const file of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), /Match endpoints/);
});

test("#136 carry a working document version through the existing document service without copying its body", async t => {
  const f = host(t, true);
  const map = activeWorkspace(f.cfg).map;
  map.projects.push({ id: "road", name: "Roads", offerings: [], repositories: [engine] });
  map.memberships.push({ project: "road", login: "lead", role: "contributor" });
  const { revision } = activateWorkspace(f.cfg, { draft: map }, previewWorkspace(f.cfg, { draft: map }).approval, "fixture", "host");
  const source = { repo: engine, repoId: "id-r", type: "issue" as const, number: 7, sourceId: "issue-7",
    sourceRevision: "2026-10-11T13:00:00.000Z", title: "Roads" };
  const queue = { contributions: async () => ({ sources: [source], incomplete: false }) };
  const service = createHandler(() => f.cfg, undefined, undefined, queue);
  const ref = workLinks(() => adminSecret(f.cfg)).linksFor(["road"], engine, "issue", 7, "issue-7")[0].ref;
  const path = "/workspace/document?" + new URLSearchParams({ revision, ref, scope: historyScope("lead", revision) });
  const get = async (url: string) => (await service(new Request(origin + url, { headers: { "x-forwarded-user": "lead" } }))).json();
  async function post(url: string, body: object) {
    const { token } = await get(url);
    const res = await service(new Request(origin + url, { method: "POST", body: JSON.stringify(body),
      headers: { origin, "content-type": "application/json", "x-forwarded-user": "lead", "x-csrf-token": token } }));
    assert.equal(res.status, 200);
  }
  await post(path, { base: 0, text: "Restricted document", requestId: randomUUID(), repin: false, sourceRevision: source.sourceRevision });
  await post("/workspace/setup", { action: "save", revision, draft: { ...draft, source: { document: ref, version: 1 } } });
  const data = await get("/workspace/setup");
  assert.equal(data.drafts[0].source.document, ref);
  assert.doesNotMatch(JSON.stringify(data), /Restricted document/);
});

test("#136 a failed proxy health check restores the previous admission container", {
  skip: process.platform === "win32",
}, () => {
  const script = readFileSync(join(FACTORY_DIR, "ops/admin/admin.sh"), "utf8");
  const definition = script.slice(script.indexOf("replace_admission()"), script.indexOf("# oauth2-proxy prüft"));
  const result = spawnSync("bash", ["-c", [
    "set -euo pipefail", "PROXY_NAME=proxy PROXY_ENV=env PROXY_IMAGE=image",
    "docker() { echo \"$*\" >&2; if [ \"$1\" = inspect ]; then return 1; fi; }",
    "curl() { return 1; }", "PROXY_PORT=4180", definition, "replace_admission",
  ].join("\n")], { encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /rename proxy proxy-previous[\s\S]+rename proxy-previous proxy\nstart proxy/);
});
