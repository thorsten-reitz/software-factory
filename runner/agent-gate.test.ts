import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptionFixture, a, b, ra, rb, rc, repo } from "./security-adoption-fixture.ts";
import { executionStatus, legacyGate, legacyEffects, manualImprovementAllowed, unattendedHold } from "./agent-gate.ts";
import { loadConfig, type Config } from "./config.ts";
import { docker, gh } from "./shell.ts";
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
