import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drillFixture } from "../scripts/factory-drill.ts";
import { archiveFactory, archiveRoot } from "./archive-capture.ts";
import { seal } from "./archive-envelope.ts";
import { verifyArchive } from "./archive-restore.ts";
import { objectName } from "./backup-storage.ts";
import { inventory, restoreFactory } from "./factory-restore.ts";
import { publishFactory, rollbackFactory } from "./factory-publish.ts";
import { reconcileFactory } from "./factory-reconcile.ts";
import { getState, setState } from "./issues.ts";
import { receipt } from "./reconciliation.ts";
import { scenarioSource } from "./session-work.ts";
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

test("#126 after a verified drain, work that waited for a slot or CI goes on with its own facts, everything unclear is held", async t => {
  const root = temp(t), f = await drillFixture(root, true);
  const { cfg, old, plan, keys, writeKeys, storage, remotes, repo, checker } = f;
  const at = new Date().toISOString(), head = "a".repeat(40), base = "b".repeat(40), other = "c".repeat(40);
  const waiting = (n: number, stage: string) => {
    const task = { ...structuredClone(remotes.get(9)!), latest: { number: n + 10, state: "OPEN" }, branch: head };
    Object.assign(task.issue!, { number: n, url: "https://github.com/" + repo + "/issues/" + n, labels: [{ name: "factory" }, { name: "factory:" + stage }] });
    remotes.set(n, { ...task, pull: { headRefOid: head, baseRefName: "main", state: "OPEN", isCrossRepository: false,
      url: "https://github.com/" + repo + "/pull/" + (n + 10), comments: { totalCount: 0, nodes: [] } } });
  };
  for (const [n, stage] of [[10, "accepting"], [11, "working"], [12, "accepting"], [13, "working"], [14, "review"], [15, "checking"]] as const) waiting(n, stage);
  const failing = [{ name: "e2e / check", state: "failure", url: "https://ci.example/1", app: "github-actions", id: 5, summary: "red", extra: "ignored" },
    { name: "two\nlines", state: "failure", url: null }];
  const facts = { updatedFor: base, noRebaseFor: other, platform: true, lostRetries: 1, ci: { sha: head, since: at, at, result: "red", failing } };
  setState(old, repo, 10, { ...facts, ready: { phase: "accept", mode: "new", at }, retry: { model: "opus", phase: "accept" } } as object);
  setState(old, repo, 11, { platform: false, ci: { sha: head, since: at, pending: ["e2e"] } });
  setState(old, repo, 12, { active: { sessionId: checker, attempt: "gone", revision: "d".repeat(64) } });
  // 13 has no record at all: its label may be older than the factory's knowledge of it
  setState(old, repo, 14, { rebased: { from: base, base: other, at, sha: head, verified: true }, verification: checker, updatedFor: "not a commit" });
  setState(old, repo, 15, {});
  plan.factory = objectName(false);
  await storage.put(plan.factory, readFileSync(archiveFactory(old, "v1", writeKeys)));
  const deps = { ...f.deps, open: async () => [...remotes.keys()] };
  const { review } = await restoreFactory(cfg, plan, keys, storage, { dryRun: true, move: true }, deps);
  const mode = { activate: review, fenced: plan.previousHost, networkReady: true };
  const by = (r: Awaited<ReturnType<typeof restoreFactory>>) => Object.fromEntries((r as any).issues.map((i: any) => [i.issue, i.hold ?? i.continues ?? i.pause ?? null]));
  // Without the proof of a drain a running label still means a job may be lost
  assert.deepEqual(by(await restoreFactory(cfg, plan, keys, storage, mode, deps)), { 7: f.builder, 8: "merged", 9: "publication_unconfirmed",
    10: "no_checkpoint", 11: "no_checkpoint", 12: "uncertain_write", 13: "no_checkpoint", 14: null, 15: "no_checkpoint" });
  assert.deepEqual(getState(cfg, repo, 10), { restoreHold: "no_checkpoint" });
  assert.deepEqual(getState(cfg, repo, 14), {});
  await rollbackFactory(cfg, review, join(root, "manual"), deps.stopped);
  assert.deepEqual(by(await restoreFactory(cfg, plan, keys, storage, { ...mode, move: true }, deps)), { 7: f.builder, 8: "merged", 9: "publication_unconfirmed",
    10: "accepting", 11: "working", 12: "uncertain_write", 13: "no_checkpoint", 14: null, 15: "checking" });
  const { extra, ...check } = failing[0];
  assert.deepEqual(getState(cfg, repo, 10), { ...facts, ci: { ...facts.ci, failing: [check] } });
  assert.deepEqual(getState(cfg, repo, 11), { platform: false }, "a CI wait starts over");
  assert.deepEqual(getState(cfg, repo, 12), { restoreHold: "uncertain_write" });
  assert.deepEqual(getState(cfg, repo, 14), { rebased: { from: base, base: other, at, sha: head, verified: true }, verification: checker });
  assert.deepEqual(getState(cfg, repo, 8), { restoreHold: "merged", lastSession: f.merged });
});

test("#126 hidden scenarios return for exactly their issue and spec revision, readable for the acceptor only", async t => {
  const root = temp(t), { cfg, plan, keys, storage, deps, repo, checker, builder, writeKeys } = await drillFixture(root);
  const activate = async (selection: typeof plan, name: string) => {
    const { review } = await restoreFactory(cfg, selection, keys, storage, { dryRun: true }, deps);
    const { issues } = await restoreFactory(cfg, selection, keys, storage, { activate: review, fenced: plan.previousHost, networkReady: true }, deps) as any;
    const state = getState(cfg, repo, 7), dir = join(cfg.dataDir, "sessions", checker);
    const files = existsSync(join(dir, "scenarios")) ? readdirSync(join(dir, "scenarios")) : null;
    if (state.scenarios) {
      assert.equal(scenarioSource(cfg, repo, 7, state.scenarios.revision), join(new SessionStore(cfg.dataDir).path(checker), "scenarios"));
      if (process.platform !== "win32") {
        assert.equal(statSync(dir).mode & 0o777, 0o700);
        assert.deepEqual([statSync(join(dir, "scenarios")).mode & 0o777, statSync(join(dir, "scenarios/private")).mode & 0o777], [0o755, 0o644]);
      }
    }
    for (const path of ["restricted", "workspace", "recovery"]) assert.ok(!existsSync(join(dir, path)));
    assert.ok(!existsSync(join(cfg.dataDir, "sessions", builder, "scenarios")));
    assert.equal(state.resume?.sessionId, builder);
    await rollbackFactory(cfg, review, join(root, name), deps.stopped);
    return { files, scenarios: state.scenarios?.sessionId, note: issues.find((i: any) => i.issue === 7).scenarios };
  };
  assert.deepEqual(await activate(plan, "complete"), { files: ["private"], scenarios: checker, note: undefined });
  // An archive of another revision, or one without scenarios, must not leave a reference that points nowhere
  const file = join(root, "checker.sfa"), entry = plan.sessions.find(s => s.sessionId === checker)!;
  writeFileSync(file, (await storage.get(entry.key))!);
  for (const [name, change] of [
    ["revision", (e: any) => e.path !== "restricted/binding.json" ? e : { ...e, data: Buffer.from(JSON.stringify({ sessionId: checker, revision: "f".repeat(64) })).toString("base64") }],
    ["none", (e: any) => e.path.startsWith("restricted/") ? null : e],
  ] as const) {
    const { snapshot } = verifyArchive(file, keys);
    snapshot.entries = snapshot.entries.map(change).filter(Boolean);
    const key = objectName(false);
    await storage.put(key, seal(snapshot, writeKeys));
    const selection = { ...plan, sessions: plan.sessions.map(s => s === entry ? { ...s, key } : s) };
    assert.deepEqual(await activate(selection, name), { files: null, scenarios: undefined, note: "not archived" });
  }
});

test("#126 a pause that cannot be taken over is held with its reason instead of stopping the import", async t => {
  const root = temp(t), { cfg, plan, keys, storage, deps, repo, builder, checker, remotes, writeKeys } = await drillFixture(root);
  const cutover = { fenced: plan.previousHost, networkReady: true };
  const run = async (selection: typeof plan, move: true | undefined, host = deps) => {
    const { review } = await restoreFactory(cfg, selection, keys, storage, { dryRun: true, move }, host);
    let shown: any;
    await restoreFactory(cfg, selection, keys, storage, { ...cutover, activate: review, move }, host, async cutover => { shown = cutover; });
    const state = getState(cfg, repo, 7), session = new SessionStore(cfg.dataDir).load(builder);
    await rollbackFactory(cfg, review, join(root, "back-" + Math.random()), deps.stopped);
    assert.deepEqual(shown.pauses, []);
    assert.deepEqual([state.restoreHold, state.resume, state.lastSession, state.scenarios?.sessionId], ["unusable_pause", undefined, builder, checker]);
    assert.equal(session.status, "stopped", "its history stays readable, nothing resumes it");
    return shown.issues.find((i: any) => i.issue === 7);
  };
  const task = remotes.get(7)!.issue!, body = task.body;
  task.body = "Another task";
  assert.match((await run(plan, undefined)).reason, /specification or published pause changed/);
  task.body = body;
  remotes.get(7)!.pull!.comments.nodes.push({ author: { login: "somebody" }, body: "New", createdAt: task.updatedAt });
  const changed = await run(plan, true);
  assert.deepEqual([changed.hold, changed.pause], ["unusable_pause", undefined]);
  assert.match(changed.reason, /published report changed/);
  remotes.get(7)!.pull!.comments.nodes.pop();
  // Trouble on this host is not the pause's fault: nothing is imported
  const { review } = await restoreFactory(cfg, plan, keys, storage, { dryRun: true }, deps);
  await assert.rejects(restoreFactory(cfg, plan, keys, storage, { ...cutover, activate: review },
    { ...deps, runtime: async () => { throw Error("Docker unavailable"); } }), /Docker unavailable/);
  assert.deepEqual(readdirSync(cfg.dataDir), []);
  // A damaged record: a person can still supply another archive, a guided move holds the issue in every step
  const file = join(root, "builder.sfa"), entry = plan.sessions.find(s => s.sessionId === builder)!;
  writeFileSync(file, (await storage.get(entry.key))!);
  const { snapshot } = verifyArchive(file, keys);
  const resume = snapshot.entries.find(e => e.path === "recovery/resume.json")!;
  resume.data = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(resume.data, "base64").toString()), mode: "update" })).toString("base64");
  const key = objectName(false);
  await storage.put(key, seal(snapshot, writeKeys));
  const damaged = { ...plan, sessions: plan.sessions.map(s => s === entry ? { ...s, key } : s) };
  await assert.rejects(restoreFactory(cfg, damaged, keys, storage, { staging: join(root, "refused") }, deps), /Invalid pause identity/);
  const trial = await restoreFactory(cfg, damaged, keys, storage, { staging: join(root, "trial"), move: true }, deps);
  assert.deepEqual(trial.sessions.find(s => s.sessionId === builder), { repo, issue: 7, sessionId: builder, kind: "recoverable",
    eligible: false, unusable: "Invalid pause identity" });
  assert.ok(!existsSync(join(root, "trial/sessions", builder, "workspace")));
  assert.equal((await run(damaged, true)).reason, "Invalid pause identity");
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
