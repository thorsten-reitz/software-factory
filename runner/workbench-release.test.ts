import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { initializeHistory } from "./action-history.ts";
import { loadConfig } from "./config.ts";
import {
  concurrentLegacy, privateJson, record, releaseStatus, reserveRun, stagingHost,
} from "./workbench-release.ts";

const repo = "synthetic/legacy", secret = "PRIVATE_TEST_DO_NOT_LOG";
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "legacy"), dir = join(root, "run"), file = join(root, "config.json");
  mkdirSync(dataDir, { mode: 0o700 });
  const config = (deployment: string, extra = {}) => {
    writeFileSync(file, JSON.stringify({ repos: [repo], dataDir, ...extra,
      agentExecution: { deployment, target: "east", mandates: [] } }));
    return loadConfig(file);
  };
  return { root, dir, config, file };
}

test("#233 require the same staging installation and eligible Legacy route without changing enforcement", t => {
  const { config, dir } = fixture(t);
  assert.equal(releaseStatus(dir).assistant, "pending");
  for (const deployment of ["test", "production"]) assert.throws(() => stagingHost(config(deployment), repo));
  const cfg = config("staging");
  const original = stagingHost(cfg, repo);
  assert.equal(original.target, "east");
  assert.throws(() => stagingHost(cfg, "synthetic/other"));
  for (const enforcePolicies of [true, false]) {
    config("staging", { enforcePolicies, securityProfiles: { mode: "managed" } });
    assert.throws(() => stagingHost(cfg, repo));
  }
  config("production");
  assert.throws(() => stagingHost(cfg, repo));
  assert.deepEqual(stagingHost(config("staging"), repo), original);
});

test("#233 a missing report, recording or changed result can never satisfy the live gate", t => {
  const { dir, config } = fixture(t);
  const cfg = config("staging");
  assert.throws(() => reserveRun(join(cfg.dataDir, "pilot"), cfg));
  reserveRun(dir, cfg);
  assert.throws(() => reserveRun(dir, cfg));
  const dataDir = mkdtempSync(join(dir, "sf-adoption-"));
  initializeHistory({ ...cfg, dataDir });
  record(dir, "started", { dataDir, at: Date.now(), repo, host: "a".repeat(64), revision: "b".repeat(40), item: "c".repeat(64) });
  assert.throws(() => record(dir, "started", {}));
  const held = releaseStatus(dir);
  assert.equal(held.assistant, "held for investigation");
  assert.equal(held.engineering, "pending");
  assert.doesNotMatch(JSON.stringify(held), /synthetic|sf-adoption|legacy/);
  record(dir, "assistant", { mode: "test", provider: secret });
  assert.throws(() => releaseStatus(dir), /Release evidence unavailable/);
  const path = join(dir, "assistant.json");
  const fake = { ...privateJson(path), mode: "live" };
  writeFileSync(path, JSON.stringify(fake));
  assert.throws(() => releaseStatus(dir), /Release evidence unavailable/);
});

test("#233 require an independent submission between actual model sends", () => {
  const now = Date.now();
  const ref = "a".repeat(64);
  const legacy = { mode: "legacy" as const, pr: 41, head: "f".repeat(40), startedAt: now - 4000, finishedAt: now - 100,
    check: ref, build: ref, acceptance: ref, ci: ref };
  const calls = [-5000, -3000].map(offset => ({
    at: now + offset, operation: "model", run: ref, request: ref, outcome: ref,
  }));
  assert.deepEqual(concurrentLegacy(legacy, calls), legacy);
  for (const startedAt of [now - 9000, now - 5000, now - 3999, now - 3000, now])
    assert.throws(() => concurrentLegacy({ ...legacy, startedAt }, calls));
  assert.throws(() => concurrentLegacy(legacy, [calls[0], { ...calls[1], operation: "source-read" }]));
  assert.throws(() => concurrentLegacy({ ...legacy, ci: secret }, calls));
});

test("#233 CI has no live mode and status never leaks private configuration or evidence", t => {
  const { dir, file, config } = fixture(t);
  config("staging");
  const cli = fileURLToPath(new URL("../scripts/workspace-release.ts", import.meta.url));
  const invoke = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8",
    env: { CI: "true", FACTORY_CONFIG: file, SF_WORKBENCH_ANTHROPIC_KEY: secret, SystemRoot: process.env.SystemRoot } });
  const report = invoke("--status", dir);
  assert.equal(report.status, 0);
  assert.equal(JSON.parse(report.stdout).engineering, "pending");
  for (const args of [["--live", dir, repo, file], ["--verify-legacy", dir, "1", "2", secret], ["--send", dir]]) {
    const result = invoke(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /PRIVATE_|config.json|synthetic/);
  }
  assert.equal(existsSync(dir), false);
});
