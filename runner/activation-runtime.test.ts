import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { activationRuntime, stoppedFactory, workspaceMatches } from "./activation-runtime.ts";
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
  const calls: string[] = [], missing = new Set<string>();
  const replies: Record<string, string> = {
    "systemctl show": "inactive", "systemctl list-units": "", "docker ps": "",
    "gh auth token": "login", "gh api repos/a/b": JSON.stringify({ full_name: "a/b", permissions: { push: true } }),
    "gh api repos/a/b/contents/.factory/Dockerfile": JSON.stringify({ sha: "c".repeat(40) }),
    "gh api -H": "**Type:** Platform", "docker image": digest, "docker run": "1000",
  };
  (globalThis as any).Bun = { spawn(cmd: string[]) {
    const line = cmd.join(" ");
    calls.push(line);
    if (cmd[1] === "build") missing.clear();
    if (missing.has(line)) return { stdout: new Blob().stream(), stderr: new Blob(["No such image"]).stream(), exited: Promise.resolve(1) };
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
  return { cfg, task, s, scratch, replies, calls, missing };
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

test("activation checks current credentials and the installed project image without starting a job", async t => {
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
  assert.ok(!calls.some(c => c.startsWith("docker build")));
});

test("a new host builds the missing project image once, outside live data; an unclear answer from GitHub never means the default image", async t => {
  const { cfg, s, task, scratch, replies, calls, missing } = fixture(t);
  const tag = "sf-job-a-b:cccccccccccc-bbbbbbbbbbbb", built = "sha256:" + "d".repeat(64);
  const dockerfile = "gh api repos/a/b/contents/.factory/Dockerfile";
  replies[dockerfile] = JSON.stringify({ sha: "c".repeat(40), content: Buffer.from("FROM factory-job\n").toString("base64") });
  replies[`docker image inspect ${tag} --format {{.Id}}`] = built;
  replies["docker build"] = "";
  replies[`docker run --rm --network none --entrypoint claude ${built} --version`] = "1 (Claude Code)";
  missing.add("docker image inspect " + tag);
  assert.equal((await activationRuntime(cfg, s, task, scratch)).imageDigest, built);
  const builds = calls.filter(c => c.startsWith("docker build"));
  assert.equal(builds.length, 1);
  assert.ok(builds[0].includes(tag) && builds[0].endsWith(join(scratch, "images", "a__b")));
  assert.deepEqual(readdirSync(cfg.dataDir), ["scratch"]);
  missing.add(dockerfile);
  await assert.rejects(activationRuntime(cfg, s, task, scratch), /No such image/);
});

test("only the container's own refusal means a different workspace", async t => {
  const { cfg, calls } = fixture(t);
  assert.equal(await workspaceMatches(digest, cfg.dataDir, "first", "e".repeat(64)), true);
  assert.match(calls[0], /--network none .*target=\/work\/repo,readonly .*RESUME_WORKSPACE=e{64} .*factory-checkpoint\.mjs --verify$/);
  const prev = (globalThis as any).Bun;
  const failing = (text: string) => { (globalThis as any).Bun = { spawn: () => ({ stdout: new Blob().stream(), stderr: new Blob([text]).stream(), exited: Promise.resolve(2) }) }; };
  try {
    failing("Checkpoint failed: Workspace changed or unverifiable. Explicit retry required.");
    assert.equal(await workspaceMatches(digest, cfg.dataDir, "first", "e".repeat(64)), false);
    failing("docker: Error response from daemon");
    await assert.rejects(workspaceMatches(digest, cfg.dataDir, "first", "e".repeat(64)), /daemon/);
  } finally { (globalThis as any).Bun = prev; }
});

test("real Docker: the image's own check accepts the observed workspace and refuses a changed one", {
  skip: process.env.FACTORY_DOCKER_TEST !== "1", timeout: 180000,
}, async t => {
  const root = mkdtempSync(join(tmpdir(), "sf-matches-")), tag = "sf-matches-test:" + process.pid;
  const prev = (globalThis as any).Bun;
  t.after(() => {
    (globalThis as any).Bun = prev;
    rmSync(root, { recursive: true, force: true });
    try { execFileSync("docker", ["image", "rm", "-f", tag], { stdio: "ignore" }); } catch { /* never built */ }
  });
  (globalThis as any).Bun = { spawn(cmd: string[]) {
    const p = spawn(cmd[0], cmd.slice(1), { stdio: ["ignore", "pipe", "pipe"] });
    return { stdout: Readable.toWeb(p.stdout), stderr: Readable.toWeb(p.stderr), kill: () => p.kill(),
      exited: new Promise(done => p.on("close", done)) };
  } };
  const image = join(root, "image"), work = join(root, "work"), repo = join(root, "repo");
  for (const dir of [image, work, repo]) mkdirSync(dir, { mode: 0o700 });
  copyFileSync(join(import.meta.dirname, "../image/bin/factory-checkpoint.mjs"), join(image, "factory-checkpoint.mjs"));
  writeFileSync(join(image, "Dockerfile"), `FROM node:24-bookworm\nCOPY factory-checkpoint.mjs /usr/local/bin/\nUSER ${process.getuid!()}\n`);
  execFileSync("docker", ["build", "-q", "-t", tag, image], { stdio: "pipe", timeout: 150000 });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e", ...args], { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "tracked"), "base");
  git("add", ".");
  git("commit", "-qm", "c");
  writeFileSync(join(repo, "tracked"), "changed");
  writeFileSync(join(repo, "new"), "untracked");
  execFileSync("docker", ["run", "--rm", "--network", "none", "--entrypoint", "node", "-e", "ATTEMPT=one", "-e", "FACTORY_WORK=/work",
    "--mount", `type=bind,source=${work},target=/work`, "--mount", `type=bind,source=${repo},target=/work/repo`,
    tag, "/usr/local/bin/factory-checkpoint.mjs", "--observe"], { stdio: "pipe" });
  const { fingerprint } = JSON.parse(readFileSync(join(work, "workspace.json"), "utf8")).git;
  assert.equal(await workspaceMatches(tag, repo, "one", fingerprint), true);
  writeFileSync(join(repo, "new"), "different");
  assert.equal(await workspaceMatches(tag, repo, "one", fingerprint), false);
  await assert.rejects(workspaceMatches(tag + "-missing", repo, "one", fingerprint));
});

test("activation mints and revokes only the original mode's repository-scoped App token", async t => {
  const { cfg, s, task, scratch, calls, replies } = fixture(t);
  cfg.githubApps = { a: { appId: 1, installationId: 2, slug: "factory" } };
  task.body = "Spec: features/one/spec.md";
  const permissions = runPermissions({ kind: "job", phase: "build", mode: "retry", platform: true });
  const mint = t.mock.method(defaultDeps, "mint", async () => ({ token: "temporary" }));
  const revoke = t.mock.method(defaultDeps, "revoke", async () => {});
  await assert.rejects(activationRuntime(cfg, s, task, scratch), /Rebuild/);
  assert.equal(mint.mock.callCount(), 0);
  replies['docker image inspect ' + digest + ' --format {{index .Config.Labels "software-factory.report"}}'] = "1";
  const result = await activationRuntime(cfg, s, task, scratch);
  assert.equal(result.binding, runtimeBinding(cfg, s.repo, { app: true, env: {}, args: [], permissions }));
  assert.deepEqual(mint.mock.calls.map(c => c.arguments.slice(1)), [[s.repo, permissions]]);
  assert.deepEqual(revoke.mock.calls.map(c => c.arguments), [["temporary"]]);
  await activationRuntime(cfg, { ...s, phase: "accept" }, task, scratch);
  assert.deepEqual(mint.mock.calls[1].arguments.slice(1), [s.repo,
    runPermissions({ kind: "job", phase: "accept", mode: "retry", platform: true })]);
  assert.equal(revoke.mock.callCount(), 2);
  assert.equal(calls.some(c => c.includes("--version") || c.includes("auth token")), false);
  assert.deepEqual(readdirSync(cfg.dataDir), ["scratch"]);
});
