import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptionFixture, a, b, ra, rb, rc, repo } from "./security-adoption-fixture.ts";
import { executionStatus, legacyGate, legacyEffects, manualImprovementAllowed, unattendedHold } from "./agent-gate.ts";
import { initializeHistory } from "./action-history.ts";
import { loadConfig, type Config } from "./config.ts";
import { executionHeld } from "./execution-scope.ts";
import { docker, gh, isolated } from "./shell.ts";
import { launch } from "./jobs.ts";
import { startTriage, syncTriage, triageContainerName, triageInputDir, triageStateDir, triageStateFile } from "./triage.ts";
import { maybeImprove } from "./improve.ts";
import { syncIncidents } from "./incidents.ts";
import { syncIndex } from "./feature-index.ts";
import { pipelinesPass } from "./pipelines.ts";
import { requestImprove, requestTriage, withRepoState, withTriage } from "../admin/main.ts";

function host(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-gate-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const path = join(dataDir, "config.json");
  const save = (options = {}) => writeFileSync(path, JSON.stringify({ dataDir, repos: [ra], factoryRepo: ra, ...options }));
  save();
  return { path, save, cfg: loadConfig(path) };
}

test("#180 legacy defaults, exact owner matching, malformed settings, and recording-only installations", t => {
  const { path, cfg, save } = host(t);
  assert.equal(legacyGate(cfg, ra).reason, "legacy");
  assert.equal(manualImprovementAllowed(cfg), true);
  for (const mode of ["off", "foss"]) {
    save({ securityProfiles: { mode, requiredSources: { "OFF-demo": "private" } } });
    assert.equal(executionStatus(cfg, ra), "held");
    assert.equal(executionStatus(cfg, "off-demo-other/engine"), "legacy");
    assert.equal(manualImprovementAllowed(cfg), false);
  }
  save({ agentExecution: { deployment: "test", target: "off-east", mandates: [] } });
  assert.equal(legacyGate(cfg, ra).reason, "recording-only");
  save({ agentExecution: { deployment: "test", target: "*", mandates: [] } });
  assert.throws(() => loadConfig(path), /agentExecution/);
  assert.equal(executionStatus(cfg, ra), "held");
  writeFileSync(path, "{");
  assert.equal(legacyGate(cfg, ra).reason, "unavailable");
});

test("#180 checks every linked project while the workspace UI is disabled", t => {
  const f = adoptionFixture(t);
  const cfg = { ...f.cfg, admin: undefined, policySources: {}, securityProfiles: { mode: "off" as const } };
  assert.equal(executionStatus(cfg, repo), "legacy");
  const source = { ...f.cfg.policySources!.service, projects: [b] };
  const strict = { ...cfg, policySources: { service: source } };
  assert.equal(executionStatus(strict, ra), "legacy");
  assert.equal(executionStatus(strict, rb), "held");
  assert.equal(executionStatus(strict, repo), "held");
  f.draft.projects.find(p => p.id === a)!.repositories.push(rc);
  f.publish();
  assert.equal(executionStatus(f.cfg, rc), "held");
  writeFileSync(join(f.root, "workspace-map", "active.json"), "{}");
  assert.equal(legacyGate(cfg, ra).reason, "unavailable");
});

test("observe mode runs what a policy would hold and says so, one repository after the other", t => {
  const { path, cfg, save } = host(t);
  const managed = { securityProfiles: { mode: "managed" } }, required = { securityProfiles: { mode: "foss", requiredSources: { "OFF-demo": "private" } } };
  for (const settings of [managed, required]) {
    save({ ...settings });
    assert.deepEqual(legacyGate(cfg, ra), { allowed: false, reason: "policy" }); // the default does not change
    save({ ...settings, enforcePolicies: true });
    assert.equal(executionStatus(cfg, ra), "held");
    for (const enforce of [false, []]) {
      save({ ...settings, enforcePolicies: enforce });
      assert.deepEqual(legacyGate(cfg, ra), { allowed: true, reason: "observed", would: "policy" });
      assert.equal(executionStatus(cfg, ra), "observed");
      assert.equal(manualImprovementAllowed(cfg), true);
    }
    save({ ...settings, repos: [ra, rb], enforcePolicies: [rb.toUpperCase()] });
    assert.deepEqual([ra, rb].map(r => executionStatus(cfg, r)), ["observed", "held"]);
    assert.equal(manualImprovementAllowed(cfg), false); // its archive would include the enforced repository
  }
  save({ enforcePolicies: false });
  assert.equal(executionStatus(cfg, ra), "legacy");
  for (const enforcePolicies of ["off", 0, ["ra"], [ra, 1], {}]) {
    save({ enforcePolicies });
    assert.throws(() => loadConfig(path), /enforcePolicies/);
    assert.equal(executionStatus(cfg, ra), "held");
  }
});

test("observe mode never weakens what is not a policy", t => {
  const { path, cfg, save } = host(t);
  const off = { enforcePolicies: false };
  save({ ...off, agentExecution: { deployment: "test", target: "off-east", mandates: [] } });
  assert.equal(legacyGate(cfg, ra).reason, "recording-only");
  save({ ...off, repos: [rb] });
  assert.equal(legacyGate(cfg, ra).reason, "detached");
  save({ ...off, securityProfiles: { mode: "managed" } });
  mkdirSync(join(cfg.dataDir, "agent-limits"), { mode: 0o755 });
  writeFileSync(join(cfg.dataDir, "agent-limits", "broken"), "");
  assert.equal(manualImprovementAllowed(cfg), false);
  // Limits that cannot be read count as limits, so a restricted session does not go on (the reason is not "unavailable")
  rmSync(join(cfg.dataDir, "agent-limits"), { recursive: true });
  writeFileSync(join(cfg.dataDir, "agent-limits"), "");
  assert.deepEqual(legacyGate(cfg, ra, "11111111-1111-4111-8111-111111111111"), { allowed: false, reason: "session-limit" });
  assert.equal(legacyGate(cfg, ra).reason, "observed");
  save({ ...off, securityProfiles: { mode: "unknown" } });
  assert.equal(legacyGate(cfg, ra).reason, "unavailable");
  writeFileSync(path, "{");
  assert.equal(legacyGate(cfg, ra).reason, "unavailable");
});

test("a map problem concerns only the repositories it is about", t => {
  const f = adoptionFixture(t);
  const cfg = { ...f.cfg, policySources: {}, securityProfiles: { mode: "off" as const } };
  // Detaching one mapped repository used to hold every other one.
  const rest = { ...cfg, repos: cfg.repos.filter(r => r !== rb) };
  assert.equal(executionStatus(rest, ra), "legacy");
  const source = { ...f.cfg.policySources!.service, projects: [b] };
  const strict = { ...rest, policySources: { service: source } };
  assert.equal(executionStatus(strict, ra), "legacy");
  assert.equal(executionStatus(strict, repo), "held"); // still linked to the governed project
  // A broken map cannot tell which repositories it is about: held where policies are enforced, observed elsewhere.
  writeFileSync(join(f.root, "workspace-map", "active.json"), "{}");
  assert.deepEqual([ra, rb].map(r => legacyGate({ ...cfg, enforcePolicies: [rb] }, r)),
    [{ allowed: true, reason: "observed", would: "unavailable" }, { allowed: false, reason: "unavailable" }]);
});

test("switching the workspace on before its first map holds nothing, losing a managed installation still does", t => {
  const { cfg, save } = host(t);
  save({ admin: { workspace: { enabled: true } } });
  assert.equal(executionStatus(cfg, ra), "legacy");
  mkdirSync(join(cfg.dataDir, "policy-adoption"));
  assert.equal(legacyGate(cfg, ra).reason, "unavailable");
});

test("#180 credentials, network and subprocess remain unused when scope changes after preflight", async t => {
  const { cfg, save } = host(t);
  const effects: string[] = [];
  const old = globalThis.Bun;
  t.after(() => { globalThis.Bun = old; });
  (globalThis as any).Bun = { spawn: (args: string[]) => { effects.push(args[0]); throw Error("Unexpected command"); } };
  await legacyEffects(cfg, ra, undefined, async () => {
    await Promise.resolve();
    save({ securityProfiles: { mode: "managed" } });
    await assert.rejects(gh(["issue", "comment", "42", "-R", ra], "private"), /held/);
    await assert.rejects(docker(["run", "image"]), /held/);
  });
  await assert.rejects(launch(cfg, ra, { number: 42 } as any, "check", "new"), /per-call/);
  assert.equal(await startTriage(cfg, ra, [{ repo: ra, login: "owner", pr: 42, at: "" }]), false);
  await syncIndex(cfg, ra);
  await syncIncidents({ ...loadConfig(join(cfg.dataDir, "config.json")), incidents: { fallbackRepo: ra } }, []);
  await pipelinesPass(cfg, { latest: async () => { effects.push("release"); return null; } } as any, Date.now(), true);
  assert.deepEqual(effects, []);
});

test("an error about one issue is contained, a policy that begins to hold the repository during the pass is not", async t => {
  const { cfg, save } = host(t);
  const done: number[] = [];
  const pass = () => legacyEffects(cfg, ra, undefined, async () => {
    for (const issue of [1, 2, 3]) await isolated("issue:error", { repo: ra, issue }, async () => {
      if (issue === 1) throw Error("about issue 1");
      done.push(issue);
      if (issue === 2 && done.length > 2) { save({ securityProfiles: { mode: "managed" } }); throw Error("any"); }
    });
  });
  await pass();
  assert.deepEqual(done, [2, 3]);
  await assert.rejects(pass(), /held: policy/);
  assert.deepEqual(done, [2, 3, 2]);
});

test("#180 revoking one requester stops the shared triage container and clears running cards without GitHub calls", async t => {
  const { path, save } = host(t);
  save({ allowedUsers: ["owner", "contributor"] });
  const cfg = loadConfig(path);
  const name = triageContainerName(ra), startedAt = new Date().toISOString();
  mkdirSync(triageInputDir(cfg, ra), { recursive: true });
  mkdirSync(triageStateDir(cfg), { recursive: true });
  for (const [pr, login] of [[42, "owner"], [43, "contributor"]] as const) {
    writeFileSync(triageStateFile(cfg, ra, pr), JSON.stringify({
      repo: ra, pr, login, status: "running", requestedAt: startedAt, startedAt,
    }));
  }
  const cards = () => withTriage(cfg, { repo: ra, deps: [{ number: 42 }, { number: 43 }] } as any).deps!;
  const commands: string[][] = [];
  const old = globalThis.Bun;
  t.after(() => { globalThis.Bun = old; });
  (globalThis as any).Bun = { spawn(cmd: string[]) {
    commands.push(cmd);
    const stdout = cmd[1] === "ps" ? name : cmd[1] === "inspect" ? JSON.stringify([{
      Config: { Labels: { "sf.repo": ra, "sf.prs": "42,43" } }, State: { Running: true, StartedAt: startedAt },
    }]) : "";
    return { stdout, stderr: "", exited: Promise.resolve(0) };
  } };
  assert.equal((await syncTriage(cfg)).running, 1);
  assert.deepEqual(cards().map(d => d.triage?.status), ["running", "running"]);
  // An unreadable map is no refusal: the run goes on and keeps its place.
  mkdirSync(join(cfg.dataDir, "workspace-map"));
  writeFileSync(join(cfg.dataDir, "workspace-map", "active.json"), "{");
  assert.equal((await syncTriage(cfg)).running, 1);
  assert.deepEqual(cards().map(d => d.triage?.status), ["running", "running"]);
  save({ allowedUsers: ["owner"] }); // Reuse the runner's original snapshot.
  assert.deepEqual(await syncTriage(cfg), { running: 0, repos: new Set() });
  assert.deepEqual(commands.filter(cmd => cmd[0] !== "docker" || !["ps", "inspect"].includes(cmd[1])), [
    ["docker", "kill", name], ["docker", "rm", "-f", name],
  ]);
  assert.equal(existsSync(triageInputDir(cfg, ra)), false);
  for (const { triage } of cards()) {
    assert.equal(triage?.status, "failed");
    assert.equal(triage.reason.code, "held");
  }
});

test("#180 protected admin calls and due schedules never start the unrestricted improvement image", async t => {
  const { cfg, save } = host(t);
  const settings = { improve: { everyDays: 1 }, allowedUsers: ["owner"], securityProfiles: { mode: "managed" } };
  save(settings);
  const live: Config = { ...cfg, ...settings, securityProfiles: { mode: "managed" } };
  assert.equal(withRepoState(live, { repo: ra } as any).execution, "held");
  assert.equal(requestImprove(live, "owner").status, 409);
  assert.equal((await requestTriage(live, "owner", { repo: ra, pr: 42 })).status, 409);
  assert.equal(await maybeImprove(live, 1), false);
  assert.equal(existsSync(join(cfg.dataDir, "improve-last")), false);
  assert.equal(existsSync(join(cfg.dataDir, "improve-requested")), false);
  save();
  assert.equal(await maybeImprove({ ...cfg, improve: { everyDays: 1 } }, 1), false);
});

test("#180 a valid production mandate still cannot authorise an unmediated container", async t => {
  const f = adoptionFixture(t);
  const env = { deployment: "production" as const, target: "factory-east" };
  const mandate = {
    ...env, job: "improvement" as const, trigger: "schedule" as const, service: "factory-improvement",
    repo: ra, projects: [a], revision: "1", review: "SEC-7", validFrom: 1, expiresAt: 9000,
    reads: ["summary"], models: ["p/m"], tools: [], operations: ["model" as const],
    destinations: ["factory"], audiences: ["team"],
  };
  const cfg = { ...f.cfg, agentExecution: { ...env, mandates: [mandate] } };
  assert.equal(unattendedHold(cfg, "triage", ra, "request-42", 2), "mandate");
  assert.equal(unattendedHold(cfg, "improvement", ra, "sf-improve", 2), "unsupported");
  assert.equal(unattendedHold(cfg, "improvement", ra, "sf-improve", 9000), "mandate");
});

test("a protected history that cannot be read right now starts nothing, but is no reason to end a running job", t => {
  const { cfg, save } = host(t);
  const dataDir = join(cfg.dataDir, "data"), session = "11111111-1111-4111-8111-111111111111";
  mkdirSync(dataDir, { mode: 0o700 });
  save({ dataDir });
  const live = { ...cfg, dataDir };
  initializeHistory(live);
  assert.deepEqual(legacyGate(live, ra, session), { allowed: true, reason: "legacy" });
  // What another process leaves for a moment between a receipt and its commit
  mkdirSync(join(dataDir, "action-events"), { mode: 0o700 });
  const partial = join(dataDir, "action-events", "000000000000001.json");
  writeFileSync(partial, "{}", { mode: 0o600 });
  assert.deepEqual(legacyGate(live, ra, session), { allowed: false, reason: "unavailable" });
  assert.equal(executionHeld(live, session), true);
  // A limit still counts, also while the history cannot be read
  writeFileSync(join(dataDir, "agent-limits"), "");
  assert.deepEqual(legacyGate(live, ra, session), { allowed: false, reason: "session-limit" });
  rmSync(join(dataDir, "agent-limits"));
  rmSync(partial);
  assert.equal(legacyGate(live, ra, session).allowed, true);
});
