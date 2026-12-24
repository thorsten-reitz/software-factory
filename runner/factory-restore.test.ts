import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drillFixture } from "../scripts/factory-drill.ts";
import { archiveRoot } from "./archive-capture.ts";
import { inventory, restoreFactory } from "./factory-restore.ts";
import { publishFactory, rollbackFactory } from "./factory-publish.ts";
import { reconcileFactory } from "./factory-reconcile.ts";
import { getState } from "./issues.ts";
import { receipt } from "./reconciliation.ts";
import { SessionStore } from "./sessions.ts";

function temp(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-drill-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("#114 signed selection, fresh setup, manual fencing and trust checks precede publication", async t => {
  const root = temp(t);
  const { cfg, plan, keys, storage, deps, objects, repo } = await drillFixture(root);
  const light = { ...plan, sessions: [] };
  const dry = { dryRun: true as const };
  const forbidden = async () => { throw Error("Unexpected online call"); };
  const offline = { ...deps, stopped: forbidden, open: forbidden, authorize: forbidden, runtime: forbidden, remote: forbidden };
  const items = [];
  for await (const item of inventory(storage, keys)) items.push(item);
  assert.equal(items.filter(v => v.kind === "factory").length, 1);
  assert.equal(items.filter(v => v.kind === "recoverable").length, 3);
  const report = await restoreFactory(cfg, light, keys, storage, dry, offline);
  assert.match(report.review, /^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(report).includes(cfg.preview!.password));
  const mode = { activate: report.review, fenced: plan.previousHost, networkReady: true };
  const missing = { ...cfg, admin: undefined, preview: undefined };
  const incomplete = await restoreFactory(missing, light, keys, storage, { staging: join(root, "draft") }, offline);
  assert.ok(incomplete.required.includes("preview") && incomplete.required.includes("admin") && !incomplete.review);
  await assert.rejects(restoreFactory(missing, light, keys, storage, mode, offline), /Missing host setup/);
  await assert.rejects(restoreFactory({ ...cfg, allowedUsers: ["other"] }, light, keys, storage, mode, offline), /trust review/);
  await assert.rejects(restoreFactory(cfg, light, keys, storage, { ...mode, networkReady: false }, offline), /DNS/);
  await assert.rejects(restoreFactory(cfg, light, keys, storage, { ...mode, fenced: "other" }, offline), /fenced/);
  await assert.rejects(restoreFactory(cfg, light, keys, storage, mode, { ...deps, stopped: forbidden }), /Unexpected/);
  await assert.rejects(restoreFactory(cfg, light, keys, storage, mode,
    { ...deps, authorize: async () => { throw Error("Missing credentials"); } }), /credentials/);
  await assert.rejects(restoreFactory(cfg, light, keys, storage, { staging: join(cfg.dataDir, "stage") }, offline), /outside/);
  await assert.rejects(restoreFactory(cfg, { ...plan, sessions: [plan.sessions[0], plan.sessions[0]] },
    keys, storage, dry, offline), /duplicate/);
  const stale = join(root, "stale");
  await assert.rejects(restoreFactory(cfg, { ...plan, sessions: [{ ...plan.sessions[0], repo: "wrong/" + repo.split("/")[1] }] },
    keys, storage, { staging: stale }, offline), /identity/);
  assert.ok(!existsSync(stale));
  await restoreFactory(cfg, light, keys, storage, mode, deps);
  assert.equal(new SessionStore(cfg.dataDir).list().sessions.length, 0);
  await rollbackFactory(cfg, report.review, join(root, "no-sessions"), deps.stopped);
  objects.get(plan.factory)![100] ^= 1;
  await assert.rejects(restoreFactory(cfg, light, keys, storage, mode, offline));
  assert.deepEqual(readdirSync(cfg.dataDir), []);
});

test("#114 activation repeats reconciliation, keeps unverified work on hold and only imports approved retries", async t => {
  const root = temp(t);
  const { cfg, plan, keys, storage, deps, remotes, repo, builder } = await drillFixture(root);
  const light = { ...plan, sessions: [plan.sessions[0]] };
  const stage = join(root, "stage");
  const reviewed = await restoreFactory(cfg, light, keys, storage, { staging: stage }, deps);
  writeFileSync(join(stage, "data/runs/check.json"), "UNTRUSTED");
  const mode = { activate: reviewed.review, fenced: plan.previousHost, networkReady: true };
  let calls = 0;
  await assert.rejects(restoreFactory(cfg, light, keys, storage, mode, { ...deps,
    ci: async () => ++calls === 1 ? "green" : "pending" }), /changed during/);
  assert.equal(calls, 2);
  assert.deepEqual(readdirSync(cfg.dataDir), []);
  const mismatch = { ...deps, matches: async () => false };
  await assert.rejects(restoreFactory(cfg, light, keys, storage, mode, mismatch), /Only a fresh Retry/);
  assert.deepEqual(readdirSync(cfg.dataDir), []);
  light.sessions[0].retryOnly = true;
  await assert.rejects(restoreFactory(cfg, light, keys, storage, mode, mismatch), /trust review/);
  const { review } = await restoreFactory(cfg, light, keys, storage, { dryRun: true }, mismatch);
  await restoreFactory(cfg, light, keys, storage, { ...mode, activate: review }, mismatch);
  assert.equal(getState(cfg, repo, 7).resume?.restored, "retry");
  assert.equal(getState(cfg, repo, 8).restoreHold, "merged");
  assert.equal(getState(cfg, repo, 9).restoreHold, "publication_unconfirmed");
  assert.equal(new SessionStore(cfg.dataDir).load(builder).status, "paused");
  assert.match(readFileSync(join(cfg.dataDir, "runs/check.json"), "utf8"), /approved/);
  assert.equal(remotes.get(7)!.comments.length, 1);
  await assert.rejects(restoreFactory(cfg, light, keys, storage, { ...mode, activate: review }, mismatch), /clean data/);
  await assert.rejects(rollbackFactory(cfg, reviewed.review, join(root, "wrong"), deps.stopped), /Wrong restore/);
  writeFileSync(join(cfg.dataDir, "runner.json"), "{}");
  await assert.rejects(rollbackFactory(cfg, review, join(root, "late"), deps.stopped), /clean data/);
  assert.equal(getState(cfg, repo, 7).resume?.sessionId, builder);
});

test("#114 current GitHub publication evidence wins over reservations without replay", async t => {
  const { cfg, deps, remotes, repo, builder } = await drillFixture(temp(t));
  const interrupted = await reconcileFactory(cfg, [{ repo, issue: 7, state: { active: {
    sessionId: builder, attempt: "newer", revision: "d".repeat(64),
  } } }], [{ eligible: true, session: { repo, issue: 7, sessionId: builder, attempts: ["build-7"] } as import("./sessions.ts").Session }], deps);
  assert.equal(interrupted.results.find(d => d.issue === 7)?.hold, "conflicting_pause");
  const r = remotes.get(9)!;
  const delivery = { attempt: "build-9", stage: "failed", marker: "failed:build", text: "" };
  r.issue!.labels[1].name = "factory:failed";
  r.comments.push({ author: { login: "somebody" }, createdAt: new Date().toISOString(),
    body: "<!-- software-factory:failed:build -->\n" + receipt("build-9") });
  const read = async () => (await reconcileFactory(cfg, [{ repo, issue: 9, state: { delivery } }], [], deps)).results;
  const first = await read();
  assert.equal(first.find(d => d.issue === 9)?.hold, "publication_unconfirmed");
  assert.equal(first.find(d => d.issue === 7)?.hold, "missing_pause");
  r.comments[0].author = { login: "fixture[bot]" };
  assert.ok(!(await read()).find(d => d.issue === 9)?.hold);
  assert.equal(r.comments.length, 1);
  r.comments.push(r.comments[0]);
  assert.equal((await read()).find(d => d.issue === 9)?.hold, "publication_unconfirmed");
});

test("#114 preserve setup artifacts and release the lock only after a complete transaction", async t => {
  const root = temp(t), dataDir = join(root, "live");
  const cfg = { dataDir } as Parameters<typeof publishFactory>[0];
  const stopped = async () => {};
  mkdirSync(join(dataDir, "jobs"), { recursive: true });
  writeFileSync(join(dataDir, "release.json"), "LOCAL");
  const review = "1".repeat(64);
  const build = async (dir: string) => {
    assert.ok(existsSync(join(dataDir, ".activation")));
    writeFileSync(join(dir, "metrics.jsonl"), "restored");
  };
  await assert.rejects(publishFactory(cfg, review, stopped, async dir => { await build(dir); throw Error("abort"); }), /abort/);
  assert.deepEqual(readdirSync(dataDir).sort(), ["jobs", "release.json"]);
  await publishFactory(cfg, review, stopped, build);
  await rollbackFactory(cfg, review, join(root, "saved"), stopped);
  assert.deepEqual(readdirSync(dataDir).sort(), ["jobs", "release.json"]);
  assert.equal(readFileSync(join(dataDir, "release.json"), "utf8"), "LOCAL");
  assert.equal(readFileSync(join(root, "saved/metrics.jsonl"), "utf8"), "restored");
  // factory-backup status and factory-sessions list create empty folders. Looking must not block the import or its rollback.
  const look = () => { archiveRoot(cfg); new SessionStore(dataDir).list(); };
  look();
  await publishFactory(cfg, review, stopped, async dir => {
    await build(dir);
    mkdirSync(join(dir, "sessions/imported"), { recursive: true });
  });
  assert.deepEqual(readdirSync(join(dataDir, "sessions")), ["imported"]);
  look();
  await rollbackFactory(cfg, review, join(root, "looked"), stopped);
  assert.deepEqual(readdirSync(join(root, "looked/sessions")), ["imported"]);
  assert.deepEqual(readdirSync(dataDir).sort(), ["archives", "jobs", "release.json"]);
  for (const name of ["archives", "sessions"]) {
    mkdirSync(join(dataDir, name, "old"), { recursive: true });
    await assert.rejects(publishFactory(cfg, review, stopped, build), /clean data/);
    rmSync(join(dataDir, name), { recursive: true });
  }
  mkdirSync(join(dataDir, ".activation"));
  await assert.rejects(publishFactory(cfg, review, stopped, build), /EEXIST/);
  assert.ok(existsSync(join(dataDir, ".activation")));
});
