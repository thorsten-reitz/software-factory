import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Config } from "./config.ts";
import { readRunnerState, runnerStateFile } from "./control.ts";
import { checkBackupKeys, draining, fenceSource, type MigrationHost, startDestination, verifyFence } from "./migration-host.ts";

const runner = "software-factory.service", admin = "software-factory-admin.service";
const timer = "software-factory-backup.timer", backup = "software-factory-backup.service";

function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-migration-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const cfg = { dataDir, repos: ["org/repo", "org/paused"], githubApps: { org: {} }, paused: { "org/paused": {} },
    jobTimeoutMinutes: 90, pollSeconds: 60, admin: { domain: "admin.example", port: 4300 } } as Config;
  let now = Date.UTC(2026, 1, 1);
  const calls: string[] = [], jobs = new Set<string>(), active = new Set<string>(), enabled = new Set<string>();
  const state = { live: false, missingAdmin: false, github: "ok", proxy: 200, stale: false, firstTick: 0 };
  const notes: string[] = [];
  const h: MigrationHost = {
    credentials: dataDir, now: () => now, show: note => { notes.push(note); }, sleep: async ms => {
      now += ms;
      const runner = readRunnerState(cfg);
      if (state.firstTick && runner.startedAt && !runner.tickAt && now >= Date.parse(runner.startedAt) + state.firstTick)
        writeFileSync(runnerStateFile(cfg), JSON.stringify({ ...runner, tickAt: new Date(now).toISOString() }));
    }, alive: () => state.live,
    http: async (port, path) => port === 4300 && path === "/" ? 403 : port === 4180 && path === "/ping" ? state.proxy : 500,
    async run(args) {
      const [file, action, name] = args;
      if (file === "docker") {
        assert.equal(action, "ps");
        return jobs.has(args[4]) ? "container" : "";
      }
      if (file === "systemctl" && action === "show") {
        const running = active.has(name);
        const unit = name === backup ? "static" : enabled.has(name) ? "enabled" : "disabled";
        const status = running ? name === backup ? "activating" : "active" : "inactive";
        return "LoadState=" + (name === admin && state.missingAdmin ? "not-found" : "loaded") +
          "\nActiveState=" + status + "\nUnitFileState=" + unit + "\nMainPID=" + (running ? process.pid : 0);
      }
      calls.push(args.join(" "));
      if (file === "factory-admin") {
        assert.equal(action, "install");
        state.missingAdmin = false;
        active.add(admin); enabled.add(admin);
      } else {
        assert.equal(file, "systemctl");
        assert.equal(name, "--now");
        if (action === "disable") { active.delete(args[3]); enabled.delete(args[3]); }
        else {
          assert.equal(action, "enable");
          active.add(args[3]); enabled.add(args[3]);
          if (args[3] === runner) {
            const tickAt = new Date(now - Number(state.stale)).toISOString();
            writeFileSync(runnerStateFile(cfg), JSON.stringify({ pid: process.pid, startedAt: tickAt, tickAt: state.firstTick ? undefined : tickAt,
              githubHealth: { "org/repo": state.github } }));
          }
        }
      }
      return "";
    },
  };
  return { cfg, h, calls, active, enabled, jobs, state, notes };
}

test("drain needs a fresh idle acknowledgement, no job containers and a completed backup before stopping", async t => {
  const { cfg, h, active, calls, jobs } = fixture(t);
  for (const unit of [admin, timer, runner, backup]) active.add(unit);
  assert.equal(draining(cfg, true), false);
  const dir = join(cfg.dataDir, ".migration-drain");
  mkdirSync(dir);
  writeFileSync(join(dir, "request"), "previous");
  assert.equal(draining(cfg, true), true);
  let polls = 0;
  h.sleep = async () => {
    assert.deepEqual(calls, ["systemctl disable --now " + admin, "systemctl disable --now " + timer]);
    if (++polls === 1) {
      assert.equal(draining(cfg, false), true);
      assert.equal(readFileSync(join(dir, "ready"), "utf8"), "previous:" + process.pid);
      jobs.add("label=sf.improve=1");
    } else if (polls === 2) assert.equal(draining(cfg, true), true);
    else if (polls === 3) active.delete(backup);
    else { assert.equal(polls, 4); jobs.clear(); }
  };
  await fenceSource(cfg, h);
  assert.equal(polls, 4);
  assert.equal(calls.at(-1), "systemctl disable --now " + runner);
  assert.equal(draining(cfg, false), true);
  await verifyFence(cfg, h);
});

test("timeout keeps the drain in place and never kills work or restarts anything", async t => {
  const { cfg, h, active, calls } = fixture(t);
  active.add(runner);
  const sleep = h.sleep;
  h.sleep = () => sleep(2 * 3600_000);
  await assert.rejects(fenceSource(cfg, h), /Drain timed out/);
  assert.equal(draining(cfg, false), true);
  assert.deepEqual(calls, ["systemctl disable --now " + admin, "systemctl disable --now " + timer]);
});

test("handover can resume on an idle stopped source but refuses orphaned jobs", async t => {
  const { cfg, h, jobs, calls } = fixture(t);
  jobs.add("label=sf.triage=1");
  await assert.rejects(fenceSource(cfg, h), /unfinished containers/);
  jobs.clear();
  await fenceSource(cfg, h);
  assert.ok(calls.every(call => call.startsWith("systemctl disable --now")));
});

test("fence rejects active or enabled services, orphaned PIDs and all kinds of jobs", async t => {
  const { cfg, h, active, enabled, jobs, state } = fixture(t);
  state.missingAdmin = true;
  await verifyFence(cfg, h);
  for (const name of [timer, runner, backup]) {
    active.add(name);
    await assert.rejects(verifyFence(cfg, h), /not fenced/);
    active.clear();
  }
  enabled.add(timer);
  await assert.rejects(verifyFence(cfg, h), /not fenced/);
  enabled.clear();
  writeFileSync(runnerStateFile(cfg), JSON.stringify({ pid: 45 }));
  state.live = true;
  await assert.rejects(verifyFence(cfg, h), /live runner/);
  state.live = false;
  for (const job of ["software-factory", "sf.improve", "sf.triage", "sf.triage-clone"]) {
    jobs.add("label=" + job + "=1");
    await assert.rejects(verifyFence(cfg, h), /containers/);
    jobs.clear();
  }
});

test("startup requires completed activation and valid backup credentials before enabling any service", async t => {
  const { cfg, h, calls } = fixture(t);
  const marker = join(cfg.dataDir, ".activation");
  mkdirSync(marker);
  await assert.rejects(startDestination(cfg, h), /Unfinished/);
  rmSync(marker, { recursive: true });
  cfg.backup = { enabled: true, endpoint: "https://backup.example", bucket: "test" };
  await assert.rejects(startDestination(cfg, h), /backup credentials/);
  assert.deepEqual(calls, []);
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
  const signing = generateKeyPairSync("ed25519").privateKey;
  writeFileSync(join(cfg.dataDir, "infisical-backup.json"), JSON.stringify({ clientId: "id", clientSecret: "test" }), { mode: 0o600 });
  writeFileSync(join(cfg.dataDir, "signing.pem"), signing.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  writeFileSync(join(cfg.dataDir, "recipient.pem"), privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  assert.throws(() => checkBackupKeys(cfg, cfg.dataDir), /backup credentials/);
  writeFileSync(join(cfg.dataDir, "recipient.pem"), publicKey.export({ type: "spki", format: "pem" }));
  await startDestination(cfg, h);
  assert.deepEqual(calls, ["factory-admin install", "systemctl enable --now " + runner, "systemctl enable --now " + timer]);
});

test("startup requires fresh runner health and the local OAuth proxy, leaving the source fenced on failure", async t => {
  for (const fault of [{ stale: true }, { github: "error" }, { proxy: 500 }, {}]) {
    const { cfg, h, calls, state } = fixture(t);
    Object.assign(state, fault);
    if (Object.keys(fault).length) await assert.rejects(startDestination(cfg, h), /Keep the source fenced/);
    else await startDestination(cfg, h);
    assert.deepEqual(calls, ["factory-admin install", "systemctl enable --now " + runner]);
  }
});

test("startup waits for a long first cycle, for example a project image build, but not for a runner that ended or stays unhealthy", async t => {
  const minute = 60_000;
  const slow = fixture(t);
  slow.state.firstTick = 40 * minute;
  const start = slow.h.now();
  await startDestination(slow.cfg, slow.h);
  assert.ok(slow.h.now() - start >= 40 * minute);
  assert.equal(slow.notes.length, 1);
  assert.match(slow.notes[0], /first cycle/);

  const elapsed = async (change: (f: ReturnType<typeof fixture>) => void) => {
    const f = fixture(t), start = f.h.now();
    change(f);
    await assert.rejects(startDestination(f.cfg, f.h), /Check runner tick.*Keep the source fenced/);
    return (f.h.now() - start) / minute;
  };
  const endless = await elapsed(f => { f.state.firstTick = 24 * 60 * minute; });
  assert.ok(endless >= 60 && endless < 61);
  // Finished its first cycle without GitHub access, or ended during it: the ordinary five minutes from then on
  const unhealthy = await elapsed(f => { f.state.firstTick = 10 * minute; f.state.github = "error"; });
  assert.ok(unhealthy > 14 && unhealthy < 16);
  const ended = await elapsed(f => {
    f.state.firstTick = 40 * minute;
    const { sleep } = f.h;
    f.h.sleep = async ms => { f.active.delete(runner); await sleep(ms); };
  });
  assert.ok(ended >= 5 && ended < 6);
});
