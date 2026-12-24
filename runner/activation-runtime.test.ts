import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { activationRuntime, stoppedFactory } from "./activation-runtime.ts";
import type { Config, Issue } from "./config.ts";
import { runnerStateFile } from "./control.ts";
import { runtimeBinding } from "./recovery.ts";
import { defaultDeps, runPermissions } from "./run-tokens.ts";
import { SessionStore } from "./sessions.ts";

const digest = "sha256:" + "b".repeat(64);
function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-activation-"));
  const scratch = join(dataDir, "scratch");
  mkdirSync(scratch);
  const cfg = { dataDir, model: "haiku", workflow: "starter-kit", image: "factory-job" } as Config;
  const task: Issue = { number: 7, title: "Title", body: "", url: "https://github.com/a/b/issues/7", comments: [], labels: [] };
  const store = new SessionStore(scratch);
  const session = store.create({ repo: "a/b", issue: 7, phase: "build", role: "builder", driver: "claude-code",
    model: "opus", effort: "default", originalMode: "retry" }, "task");
  const s = store.recordAttempt(session.sessionId, { schemaVersion: 1, sessionId: session.sessionId, attempt: "first",
    startedAt: session.createdAt, imageDigest: digest, outcome: "running", cliVersion: "1" }, "prompt");
  const prev = (globalThis as any).Bun, oauth = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "provider";
  const calls: string[] = [];
  const replies: Record<string, string> = {
    "systemctl show": "inactive", "systemctl list-units": "", "docker ps": "",
    "gh auth token": "login", "gh api repos/a/b": JSON.stringify({ full_name: "a/b", permissions: { push: true } }),
    "gh api repos/a/b/contents/.factory/Dockerfile": JSON.stringify({ sha: "c".repeat(40) }),
    "gh api -H": "**Type:** Platform", "docker image": digest, "docker run": "1000",
  };
  (globalThis as any).Bun = { spawn(cmd: string[]) {
    const line = cmd.join(" ");
    calls.push(line);
    const out = replies[line] ?? replies[cmd.slice(0, 2).join(" ")] ?? replies[cmd.slice(0, 3).join(" ")];
    assert.ok(out !== undefined, "unexpected command " + line);
    return { stdout: new Blob([out]).stream(), stderr: new Blob().stream(), exited: Promise.resolve(0) };
  } };
  t.after(() => {
    (globalThis as any).Bun = prev;
    if (oauth === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    else process.env.CLAUDE_CODE_OAUTH_TOKEN = oauth;
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { cfg, task, s, scratch, replies, calls };
}

test("activation requires inactive services, no job containers and no live runner PID", async t => {
  const { cfg, replies } = fixture(t);
  await stoppedFactory(cfg);
  // A unit that ended with an error is stopped too, e.g. a backup pass that reported alerts
  replies["systemctl show"] = "failed";
  replies["systemctl list-units"] = "software-factory-backup.service loaded failed failed Backup pass";
  await stoppedFactory(cfg);
  replies["systemctl list-units"] = "";
  replies["systemctl show"] = "deactivating";
  await assert.rejects(stoppedFactory(cfg), /Stop software-factory/);
  replies["systemctl show"] = "inactive";
  replies["systemctl list-units"] = "software-factory-backup.service loaded active running";
  await assert.rejects(stoppedFactory(cfg), /backup/);
  replies["systemctl list-units"] = "";
  replies["docker ps"] = "exited-job";
  await assert.rejects(stoppedFactory(cfg), /containers/);
  writeFileSync(runnerStateFile(cfg), JSON.stringify({ pid: process.pid }));
  await assert.rejects(stoppedFactory(cfg), /still alive/);
});

test("activation checks current credentials and installed project image without building or starting a job", async t => {
  const { cfg, s, task, scratch, replies, calls } = fixture(t);
  const check = () => activationRuntime(cfg, s, task, scratch);
  process.env.CLAUDE_CODE_OAUTH_TOKEN = " ";
  await assert.rejects(check(), /provider/);
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "provider";
  replies["gh api repos/a/b"] = JSON.stringify({ full_name: "a/b", permissions: { triage: true, pull: true } });
  await assert.rejects(check(), /repository access/);
  const changed = "sha256:" + "d".repeat(64);
  replies["docker image inspect sf-job-a-b:cccccccccccc-bbbbbbbbbbbb --format {{.Id}}"] = changed;
  const probe = "docker run --rm --network none --entrypoint ";
  replies[probe + "claude " + changed + " --version"] = "1 (Claude Code)";
  const result = await activationRuntime(cfg, { ...s, phase: "check" }, task, scratch);
  const binding = runtimeBinding(cfg, s.repo, { app: false, env: { GH_TOKEN: "login" }, args: [] });
  assert.deepEqual(result, { binding, uid: 1000, imageDigest: changed, imageCli: "1" });
  assert.deepEqual(calls.filter(c => c.startsWith("docker run")), [probe + "id " + changed + " -u", probe + "claude " + changed + " --version"]);
  assert.deepEqual(readdirSync(cfg.dataDir), ["scratch"]);
});

test("activation mints and revokes only the original mode's repository-scoped App token", async t => {
  const { cfg, s, task, scratch, calls } = fixture(t);
  cfg.githubApps = { a: { appId: 1, installationId: 2, slug: "factory" } };
  task.body = "Spec: features/one/spec.md";
  const permissions = runPermissions({ kind: "job", phase: "build", mode: "retry", platform: true });
  const mint = t.mock.method(defaultDeps, "mint", async () => ({ token: "temporary" }));
  const revoke = t.mock.method(defaultDeps, "revoke", async () => {});
  const result = await activationRuntime(cfg, s, task, scratch);
  assert.equal(result.binding, runtimeBinding(cfg, s.repo, { app: true, env: {}, args: [], permissions }));
  assert.deepEqual(mint.mock.calls.map(c => c.arguments.slice(1)), [[s.repo, permissions]]);
  assert.deepEqual(revoke.mock.calls.map(c => c.arguments), [["temporary"]]);
  assert.equal(calls.some(c => c.includes("--version") || c.includes("auth token")), false);
  assert.deepEqual(readdirSync(cfg.dataDir), ["scratch"]);
});
