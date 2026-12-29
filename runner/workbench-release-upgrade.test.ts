// Exercise the real operator hold, runner and persistent Legacy records
// with synthetic job output, host commands and installed version markers.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { adminSecret, createHandler, reconcileAction, startAction } from "../admin/main.ts";
import { initializeHistory, witnessPath } from "./action-history.ts";
import { type Config, type Issue, loadConfig } from "./config.ts";
import { heldUntil } from "./control.ts";
import { handoverStatus, reservation, reserveHandover, settleHandover } from "./handover-store.ts";
import { getState } from "./issues.ts";
import { CONTAINER_UID, setContainerUid } from "./jobfiles.ts";
import { finish, launch, listContainers, markReady } from "./jobs.ts";
import { checkBinding, RecoveryError, runtimeBinding } from "./recovery.ts";
import { fingerprint } from "./security-action-storage.ts";
import { containerWork } from "./session-work.ts";
import { SessionStore } from "./sessions.ts";
import { legacyDowngrade, supervisedImages } from "./supervised-compatibility.ts";
import { imageFixture } from "./supervised-compatibility-fixture.ts";
import { assistanceStatus, engineeringStatus } from "./workbench-routing.ts";

const engine = "off-demo/engine", profiles = "off-demo/profiles", strict = "restricted-demo/service";
const operator = "operator", domain = "factory.example.org";
const issue = (repo: string, number: number): Issue => ({
  number, title: "OFF connectivity", body: "Check two disconnected road loops.", comments: [],
  labels: [{ name: "factory" }], url: "https://github.com/" + repo + "/issues/" + number,
});

function installation(t: TestContext, previous: string) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-upgrade-")), path = join(dataDir, "config.json");
  const original = { dataDir, repos: [engine, profiles, strict], maxParallel: 1,
    admin: { domain, users: [operator], oauthClientId: "synthetic" },
    securityProfiles: { mode: "foss", requiredSources: { "restricted-demo": "mandatory" } } };
  const configure = (settings = {}) => writeFileSync(path, JSON.stringify({ ...original, ...settings }));
  const load = () => loadConfig(path);
  configure();
  const before = globalThis.Bun, uid = CONTAINER_UID, env = process.env;
  const token = randomUUID(), modelToken = randomUUID();
  process.env = { ANTHROPIC_API_KEY: modelToken };
  setContainerUid(process.getuid?.() ?? uid);
  t.after(() => {
    process.env = env;
    globalThis.Bun = before;
    setContainerUid(uid);
    rmSync(dataDir, { force: true, recursive: true });
  });

  const commands: string[][] = [], launches: string[] = [];
  let images = imageFixture(previous);
  const empty = { totalCount: 0, nodes: [] };
  let container: { name: string; labels: Record<string, string>; startedAt: string } | undefined;
  (globalThis as any).Bun = {
    spawn(cmd: string[], opts: { env: Record<string, string> }) {
      commands.push(cmd);
      const [tool, action, target] = cmd;
      let out = "";
      if (tool === "gh" && action === "auth" && target === "token") out = token;
      if (tool === "gh" && action === "api" && target === "graphql") {
        assert.ok(cmd.some(part => part.includes("query Recovery(")));
        out = JSON.stringify({ data: { repository: { ref: null, pullRequests: empty, latest: empty,
          issue: { comments: empty } } } });
      }
      if (tool === "docker" && action === "image" && target === "inspect") out = images.installed.job.digest;
      if (tool === "docker" && action === "ps" && cmd.includes("label=software-factory=1")) out = container?.name ?? "";
      if (tool === "docker" && action === "inspect" && container?.name === target)
        out = JSON.stringify([{ Config: { Labels: container.labels },
          State: { Running: true, StartedAt: container.startedAt, FinishedAt: "", ExitCode: 0 } }]);
      if (tool === "docker" && action === "run") {
        assert.equal(container, undefined);
        assert.ok(cmd.includes(images.reviewed.job.digest));
        assert.ok(cmd.includes("GH_TOKEN") && opts.env.GH_TOKEN === token);
        assert.ok(cmd.includes("ANTHROPIC_API_KEY") && opts.env.ANTHROPIC_API_KEY === modelToken);
        assert.ok(!cmd.join(" ").includes(token) && !cmd.join(" ").includes(modelToken));
        const labels = Object.fromEntries(cmd.filter((_, i) => cmd[i - 1] === "--label").map(l => l.split("=")));
        container = { labels, name: cmd[cmd.indexOf("--name") + 1], startedAt: new Date().toISOString() };
        launches.push(labels["sf.attempt"]);
      }
      if (tool === "docker" && action === "rm" && container?.name === target) container = undefined;
      return { stdout: new Blob([out]).stream(), stderr: new Blob([]).stream(), exited: Promise.resolve(0) };
    },
  };
  const release = (version: string, previous?: string) => {
    images = imageFixture(version);
    const { commit } = images.installed.runner;
    writeFileSync(join(dataDir, "release.json"), JSON.stringify({ mode: "release", version, previous, commit }));
  };
  // These are fixture version labels. A real image or binary change requires staging.
  release(previous);
  async function install(kind: "rollout" | "back", from: string, to: string, number: number) {
    const cfg = load();
    const request = await startAction(cfg, kind, operator, Date.now(), to);
    assert.equal(request.status, 202);
    assert.ok(heldUntil(cfg));
    const unit = commands.filter(c => c[0] === "systemd-run").at(-1)!;
    assert.equal(unit.at(-1)!.split(";")[0], "/usr/local/bin/factory-rollout" + (kind === "back" ? " --previous" : ""));
    // A polling runner must leave the same queued job available after the hold.
    const queued = getState(cfg, profiles, number);
    await assert.rejects(launch(cfg, profiles, issue(profiles, number), "check", "new"),
      (e: unknown) => e instanceof RecoveryError && e.decision.code === "held");
    assert.deepEqual(getState(cfg, profiles, number), queued);
    release(to, from);
    const id = (request.body.action as { id: string }).id;
    writeFileSync(join(dataDir, "admin", "exit-" + id), "0");
    const result = await reconcileAction(load());
    assert.deepEqual([result?.result, result?.from, result?.to, result?.installed], ["success", from, to, to]);
    assert.equal(heldUntil(cfg), 0);
  }
  const binding = (cfg: Config, repo: string) => runtimeBinding(cfg, repo, { env: { GH_TOKEN: token }, app: false, args: [] });
  return { configure, load, dataDir, commands, launches, binding, install, images: () => images };
}

async function consoleAccess(load: () => Config) {
  const handler = createHandler(load);
  const open = (login: string) => handler(new Request("https://" + domain + "/", { headers: { "x-forwarded-user": login } }));
  const page = await open(operator);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /app\.js/);
  assert.equal((await open("outsider")).status, 403);
}

async function complete(cfg: Config) {
  const [job] = await listContainers();
  writeFileSync(join(containerWork(cfg, job), "status.json"), JSON.stringify({ status: "approved", attempt: job.attempt }));
  await finish(cfg, { ...job, running: false, exitCode: 0, finishedAt: new Date().toISOString() });
  const state = getState(cfg, job.repo, job.issue);
  assert.equal(state.active, undefined);
  assert.equal(state.lastSession, job.sessionId);
  assert.equal(state.scenarios?.sessionId, job.sessionId);
  assert.deepEqual(await listContainers(), []);
  return state;
}

async function pickUp(cfg: Config, number: number, readyAt: string) {
  await launch(cfg, profiles, issue(profiles, number), "check", "new");
  const [next] = await listContainers();
  assert.deepEqual([next.repo, next.issue, next.phase, next.readyAt, next.slotWait],
    [profiles, number, "check", readyAt, true]);
  return complete(cfg);
}

for (const previous of ["v0.6.0", "v0.6.2"])
test("#233 #292 drain, upgrade and roll back " + previous + " preserving Legacy without enrolling a project", async t => {
  const { dataDir, configure, load, commands, launches, binding, install, images } = installation(t, previous);
  const cfg = load(), secret = adminSecret(cfg);
  const before = images();
  assert.equal(supervisedImages(before), undefined);
  await consoleAccess(load);
  // Keep an already completed result, a running check and the next queued issue.
  await launch(cfg, engine, issue(engine, 6), "check", "new");
  const prior = await complete(cfg);
  await launch(cfg, engine, issue(engine, 7), "check", "new");
  const [stopped] = await listContainers();
  await finish(cfg, { ...stopped, running: false, exitCode: 137, finishedAt: new Date().toISOString() },
    "Stopped before rollout", { stopped: true });
  await launch(cfg, engine, issue(engine, 7), "check", "retry");
  const active = getState(cfg, engine, 7).active!;
  markReady(cfg, profiles, 8, "check", "new");
  const queued = getState(cfg, profiles, 8);
  assert.ok(queued.ready);
  const refused = await startAction(cfg, "rollout", operator);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, "runs-active");
  assert.equal(heldUntil(cfg), 0);
  assert.ok(!commands.some(c => c[0] === "systemd-run"));
  assert.deepEqual(getState(cfg, engine, 7).active, active);
  assert.deepEqual(getState(cfg, profiles, 8), queued);
  const drained = await complete(cfg);
  const retained = [prior.lastSession!, stopped.sessionId!, drained.lastSession!];
  const history = () => {
    const store = new SessionStore(dataDir);
    return retained.map(id => {
      const session = store.load(id), [attempt] = store.attempts(session);
      checkBinding(store.path(id), binding(load(), session.repo));
      assert.equal(attempt.outcome, id === stopped.sessionId ? "stopped" : "completed");
      return { session, attempt, evidence: readFileSync(join(store.path(id), "attempts", attempt.attempt, "facts.json"), "utf8") };
    });
  };
  const records = history();
  assert.equal(records[2].attempt.attempt, active.attempt);
  assert.equal(records[2].session.sessionId, active.sessionId);
  assert.equal(records[2].session.parentSessionId, stopped.sessionId);
  async function verify(reason: string, waiting: number, expected: ReturnType<typeof getState>) {
    const fresh = load();
    assert.equal(assistanceStatus(fresh).reason, reason);
    assert.equal(adminSecret(fresh), secret);
    await consoleAccess(load);
    assert.equal(existsSync(join(dataDir, "workspace-map")), false);
    assert.deepEqual(fresh.repos, cfg.repos);
    assert.deepEqual(fresh.securityProfiles, cfg.securityProfiles);
    assert.equal(engineeringStatus(fresh, profiles).mode, "legacy");
    assert.deepEqual(getState(fresh, engine, 6), prior);
    assert.deepEqual(getState(fresh, engine, 7), drained);
    assert.deepEqual(getState(fresh, profiles, waiting), expected);
    assert.deepEqual(history(), records);
    assert.deepEqual(launches, records.map(r => r.attempt.attempt));
    const count = commands.length;
    assert.deepEqual(engineeringStatus(fresh, strict), { mode: "held", reason: "policy" });
    await assert.rejects(launch(fresh, strict, issue(strict, 99), "check", "new"),
      (e: unknown) => e instanceof RecoveryError && e.decision.code === "held");
    assert.equal(commands.length, count, "No credential lookup, GitHub call or runtime for a mandatory job");
    assert.deepEqual(getState(fresh, strict, 99), {});
  }
  await install("rollout", previous, "v0.7.0", 8);
  assert.ok(supervisedImages(images()));
  assert.notEqual(images().installed.job.digest, before.installed.job.digest);
  await verify("off", 8, queued);
  configure({ workbenchAssistant: { enabled: true, deployment: "staging", target: "off-east",
    provider: "unavailable", projects: [{ id: "synthetic", generation: randomUUID(), members: [operator] }] } });
  await verify("provider", 8, queued);
  const upgraded = await pickUp(load(), 8, queued.ready!.at);
  retained.push(upgraded.lastSession!);
  records.push(history().at(-1)!);
  markReady(load(), profiles, 9, "check", "new");
  const waiting = getState(load(), profiles, 9);
  configure({ workbenchAssistant: { enabled: false } });
  await verify("off", 9, waiting);
  // #251 Keep a post-upgrade protected reservation and its current witness.
  // The old runner cannot rely on this new record for its own admission check.
  initializeHistory(cfg);
  t.after(() => rmSync(witnessPath(cfg), { force: true, recursive: true }));
  const pin = fingerprint("OFF-spec"), request = fingerprint("OFF-handover");
  assert.ok(reserveHandover(cfg, { repo: strict, pin, request, existing: [], path: "features/OFF-99/spec.md" }));
  assert.ok(settleHandover(cfg, strict, request,
    { repo: strict, repoId: "restricted", type: "issue", sourceId: "source-99", number: 99 }));
  const latest = reservation(cfg, strict, pin);
  assert.ok(latest?.issue);
  assert.equal(legacyDowngrade(load(), strict, before), false);
  configure({ paused: { [strict]: { by: operator } } });
  assert.ok(legacyDowngrade(load(), strict, before));
  await install("back", "v0.7.0", previous, 9);
  assert.deepEqual(images(), before);
  assert.equal(supervisedImages(images()), undefined);
  assert.ok(legacyDowngrade(load(), strict, images()));
  await verify("off", 9, waiting);
  assert.deepEqual(getState(load(), profiles, 8), upgraded);
  await pickUp(load(), 9, waiting.ready!.at);
  assert.equal(new Set(launches).size, 5);
  assert.deepEqual(history(), records);
  assert.deepEqual(reservation(load(), strict, pin), latest);
  assert.equal(handoverStatus(load(), strict, 99), "held");
});
