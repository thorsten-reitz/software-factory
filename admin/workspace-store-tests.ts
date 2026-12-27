import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../runner/config.ts";
import type { AssistantCatalogue } from "../runner/workbench-routing.ts";
import { createHandler } from "./main.ts";
import { workspaceCommand } from "./workspace-cli.ts";
import { activeWorkspace, activateWorkspace, inspectWorkspace, previewWorkspace } from "./workspace-store.ts";
import { proxyUsers } from "./workspace-access.ts";
import type { WorkspaceMap } from "./workspace-map.ts";

function host(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-map-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "config.json"), path = join(root, "private-draft.json");
  const example = readFileSync(new URL("../workspace-map.example.json", import.meta.url), "utf8");
  const draft: WorkspaceMap = JSON.parse(example);
  writeFileSync(path, example);
  writeFileSync(config, JSON.stringify({
    language: "en", dataDir: join(root, "data"), repos: ["example/ra", "example/rb", "example/shared", "example/unlinked"],
    admin: { domain: "factory.example.org", users: ["operator"], workspace: { enabled: true } },
  }));
  const cfg = loadConfig(config);
  const run = (...args: string[]) => workspaceCommand(cfg, args, "maintainer");
  const active = join(cfg.dataDir, "workspace-map", "active.json");
  return { cfg, draft, path, active, run };
}

test("#226 workspace routes diagnoses Legacy before map activation without exposing private host settings", t => {
  const { cfg: { dataDir }, path } = host(t);
  const repos = ["off-demo/roads", "off-demo/engine"];
  function inspect(options = {}, catalogue?: AssistantCatalogue) {
    writeFileSync(path, JSON.stringify({ dataDir, repos, ...options }));
    const cfg = loadConfig(path);
    assert.throws(() => workspaceCommand(cfg, ["routes", "off-demo/engine"], "maintainer"), /Usage/);
    const result = workspaceCommand(cfg, ["routes"], "maintainer", catalogue);
    assert.ok("assistance" in result);
    assert.doesNotMatch(JSON.stringify(result), /private-canary|maintainer/);
    assert.equal(existsSync(dataDir), false);
    return result;
  }
  const before = inspect();
  assert.deepEqual(before.assistance, { mode: "unavailable", reason: "off" });
  assert.deepEqual(before.engineering, repos.map(repo => ({ repo, mode: "legacy", reason: "legacy" })));
  const workbenchAssistant = { enabled: true, target: "private-canary", secret: "private-canary" };
  const invalid = inspect({ workbenchAssistant });
  assert.equal(invalid.assistance.reason, "invalid");
  assert.deepEqual(invalid.engineering, before.engineering);
  const pilot = { workbenchAssistant: {
    enabled: true, deployment: "staging", target: "host-1", provider: "private-canary",
    projects: [{ id: "pilot", generation: "11111111-1111-4111-8111-111111111111", members: ["author"] }],
  } };
  const missing = inspect(pilot);
  assert.equal(missing.assistance.reason, "provider");
  assert.deepEqual(missing.engineering, before.engineering);
  const configured = inspect(pilot, () => ({
    version: 1, deployment: "staging", target: "host-1", provider: "private-canary",
    model: "private-canary", revision: "r1", routes: { model: { destination: "private-canary", audience: "private-canary" } },
  }));
  assert.deepEqual(configured.assistance, { mode: "live", reason: "live" });
  assert.deepEqual(configured.engineering, before.engineering);

  const governed = inspect({ securityProfiles: { mode: "managed" }, enforcePolicies: [repos[0]] });
  assert.deepEqual(governed.engineering, [
    { repo: repos[0], mode: "held", reason: "policy" }, { repo: repos[1], mode: "legacy", reason: "observed" },
  ]);
  assert.deepEqual(governed.heldIfPoliciesEnforced, [repos[1]]);
  const recording = inspect({ workbenchAssistant, agentExecution: { deployment: "test", target: "private-canary", mandates: [] } });
  assert.equal(recording.assistance.mode, "recording");
  assert.deepEqual(recording.engineering, repos.map(repo => ({ repo, mode: "held", reason: "recording-only" })));
  assert.deepEqual(inspect(), before);
});

test("the documented host workflow survives loss of the draft and rolls back as a new reviewed change", t => {
  const { cfg, draft, path, active, run } = host(t);
  const check = run("validate", path);
  assert.ok("valid" in check && check.valid);
  assert.deepEqual(check.unlinked, ["example/unlinked"]);
  const preview = run("preview", path);
  assert.ok("changes" in preview);
  assert.equal(preview.previous, null);
  assert.throws(() => activeWorkspace(cfg));
  assert.throws(() => run("activate", path), /Usage/);
  assert.throws(() => run("activate", path, "--approve", preview.approval, "--review", ""), /reference/);
  const first = run("activate", path, "--approve", preview.approval, "--review", "ACCESS-1");
  assert.ok("revision" in first);
  rmSync(path);
  assert.equal(activeWorkspace(cfg).revision, first.revision);
  const inspection = run("inspect");
  assert.ok("map" in inspection);
  assert.deepEqual(inspection.repositories.find(r => r.repo === "example/shared"), {
    repo: "example/shared", projects: ["sample-a", "sample-b"], offerings: ["north", "south"],
  });
  assert.equal(inspection.actor, "maintainer");
  assert.equal(inspection.review, "ACCESS-1");
  assert.ok(Date.parse(inspection.activatedAt));
  assert.ok(!readFileSync(active, "utf8").includes("private-draft"));
  if (process.platform !== "win32") assert.equal(statSync(active).mode & 0o777, 0o600);

  draft.projects[1].repositories = ["example/rb"];
  writeFileSync(path, JSON.stringify(draft));
  const change = run("preview", path);
  assert.ok("changes" in change);
  assert.deepEqual(change.changes.affectedProjects, ["sample-a", "sample-b"]);
  assert.deepEqual(change.changes.repositories[0].gained, [
    { login: "example-contributor", capabilities: ["read", "answer"] },
    { login: "example-owner", capabilities: ["answer"] },
  ]);
  assert.equal(activeWorkspace(cfg).revision, first.revision);
  const second = run("activate", path, "--approve", change.approval, "--review", "ACCESS-2");
  assert.ok("revision" in second);
  assert.equal(second.previous, first.revision);
  const undo = run("preview-rollback", first.revision);
  assert.ok("changes" in undo);
  assert.deepEqual(undo.changes.repositories[0].lost, change.changes.repositories[0].gained);
  assert.throws(() => run("rollback", first.revision, "--approve", first.approval, "--review", "ACCESS-1"), /approval/);
  assert.equal(activeWorkspace(cfg).revision, second.revision);
  const third = run("rollback", first.revision, "--approve", undo.approval, "--review", "ACCESS-3");
  assert.ok("revision" in third);
  assert.notEqual(third.revision, first.revision);
  assert.equal(third.previous, second.revision);
  assert.equal(third.rollbackOf, first.revision);
  assert.equal(third.review, "ACCESS-3");
  assert.deepEqual(activeWorkspace(cfg).map, inspection.map);
  assert.equal(inspectWorkspace(cfg, second.revision).review, "ACCESS-2");
  assert.throws(() => run("preview-rollback", "../config.json"), /UUID/);
});

test("changed drafts, competing writers and stale reviews cannot publish partial or unapproved grants", t => {
  const { cfg, draft, path, active, run } = host(t);
  const source = { draft };
  const token = previewWorkspace(cfg, source).approval;
  const publish = (approval: string) => activateWorkspace(cfg, source, approval, "ACCESS-4", "maintainer");
  publish(token);
  const original = readFileSync(active, "utf8");
  const next = previewWorkspace(cfg, source);
  draft.memberships.push({ login: "EXAMPLE-OWNER", project: "sample-b", role: "owner" });
  assert.throws(() => publish(next.approval), /duplicate membership/);
  draft.memberships.pop();
  draft.memberships[0].role = "auditor";
  writeFileSync(path, JSON.stringify(draft));
  assert.throws(() => run("activate", path, "--approve", next.approval, "--review", "ACCESS-5"), /approval/);
  const reviewed = previewWorkspace(cfg, source);
  cfg.repos.push("example/extra");
  assert.throws(() => publish(reviewed.approval), /approval/);
  cfg.repos.pop();
  const lock = join(cfg.dataDir, ".workspace-activating");
  mkdirSync(lock);
  assert.throws(() => publish(reviewed.approval), /EEXIST/);
  assert.deepEqual(readdirSync(lock), []);
  rmSync(lock, { recursive: true });
  assert.equal(readFileSync(active, "utf8"), original);
  publish(reviewed.approval);
  assert.throws(() => publish(reviewed.approval), /approval/);
  rmSync(active);
  assert.throws(() => activeWorkspace(cfg));
  assert.throws(() => previewWorkspace(cfg, source), /ENOENT/);
  assert.throws(() => publish(token), /ENOENT/, "a missing active file is not a fresh installation");
});

test("detached repository bindings fail closed and can be repaired by a reviewed removal", t => {
  const { cfg, draft } = host(t);
  const publish = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "ACCESS-6", "maintainer");
  publish();
  cfg.repos = cfg.repos.filter(r => r !== "example/shared");
  assert.throws(() => activeWorkspace(cfg), /unknown reference/);
  assert.deepEqual(inspectWorkspace(cfg).detached, ["example/shared"]);
  for (const p of draft.projects) p.repositories = p.repositories.filter(r => r !== "example/shared");
  publish();
  assert.equal(activeWorkspace(cfg).map.projects.length, 3);
});

test("the same HTTP handler and proxy generator follow each activation and disclose only the caller's scope", async t => {
  t.mock.method(console, "log", () => {});
  const { cfg, draft } = host(t);
  const publish = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "ACCESS-7", "maintainer");
  const first = publish();
  const handle = createHandler(() => cfg);
  const call = (login: string, path = "/workspace?view=projects&login=example-owner&project=sample-b", method = "GET") =>
    handle(new Request("https://factory.example.org" + path, { method, headers: { "x-forwarded-user": login } }));
  const owner = await (await call("example-owner")).text();
  assert.match(owner, /Project owner/);
  assert.match(owner, /Auditor/);
  assert.equal(owner.match(/Data exchange/g)?.length, 2);
  const member = await (await call("example-contributor")).text();
  for (const value of [first.revision, "sample-a", "North", "South", "Contributor", "Primary for defaults", "German", "the organisation"])
    assert.ok(member.includes(value), value);
  assert.doesNotMatch(member, /sample-b|sample-c|example-owner|example-auditor|example\/|unlinked|Field observations|ACCESS-7|maintainer/);
  for (const path of ["/workspace/activate", "/workspace/inspect", "/workspace/rollback", "/api/workspace"]) {
    for (const method of ["GET", "POST"]) assert.equal((await call("example-contributor", path, method)).status, 403);
  }
  assert.equal(activeWorkspace(cfg).revision, first.revision);
  draft.memberships = draft.memberships.filter(g => g.project !== "sample-a");
  const second = publish();
  assert.equal((await call("example-contributor")).status, 403);
  assert.ok(!proxyUsers(cfg).includes("example-contributor"));
  const narrowed = await (await call("example-owner")).text();
  assert.doesNotMatch(narrowed, /sample-a|North|Project owner/);
  assert.ok(narrowed.includes(second.revision));
  assert.match(narrowed, /Read-only access/);
  assert.deepEqual(await (await call("example-owner", "/workspace/session")).json(),
    { login: "example-owner", operator: false, revision: second.revision });
});
