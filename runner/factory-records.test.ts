import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { runSummaries } from "../admin/board.ts";
import { eventsAll, metricsOf, runDetails } from "../admin/timeline.ts";
import { archiveFactory, type Snapshot } from "./archive-capture.ts";
import { verifyArchive } from "./archive-restore.ts";
import type { Config } from "./config.ts";
import { restoreRecords } from "./factory-records.ts";

const repo = "one/app__x", slug = "one__app__x", repos = [repo, "one/app"];
const t = "2026-12-01T02:03:04.000Z", fileTime = t.replace(/[:.]/g, "-");
const runName = fileTime + "__" + slug + "__7__build.json";
function scratch(ctx: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "sf-records-"));
  ctx.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("#114 dry run and restore durable history from a real factory snapshot after source loss", ctx => {
  const dataDir = scratch(ctx), dest = scratch(ctx), sessionId = randomUUID(), revision = "c".repeat(64);
  const cfg = { repos, dataDir } as Config;
  mkdirSync(join(dataDir, "runs"));
  mkdirSync(join(dataDir, "state"));
  const run = { issue: 7, repo, phase: "build", sessionId, attempt: "first", status: "paused", startedAt: t,
    model: "original", stepLog: [{ step: "architecture", at: t, command: "ignored" }],
    buildCheck: { result: "passed", at: t, sha: "c".repeat(40), container: "ignored" },
    reported: { status: "working", attempt: "first", pr: "https://github.com/" + repo + "/pull/8",
      criteria: { passed: 1, total: 2, other: "ignored" } } };
  writeFileSync(join(dataDir, "runs", runName), JSON.stringify(run));
  writeFileSync(join(dataDir, "runs", fileTime + "__one__app__triage-1-2.json"), JSON.stringify({ repo: repos[1], phase: "triage" }));
  writeFileSync(join(dataDir, "state", slug + "__7.json"), JSON.stringify({ lastSession: sessionId,
    active: { sessionId, attempt: "first", revision, container: "ignored", stop: true }, ready: { at: t } }));
  const earlier = "2026-11-30T02:03:04.000Z";
  writeFileSync(join(dataDir, "events.jsonl"), [ { t, repo, issue: 7, from: "working", to: "paused" },
    { t: earlier, repo, issue: 7, from: null, to: "working" } ].map(e => JSON.stringify(e)).join("\n"));
  writeFileSync(join(dataDir, "metrics.jsonl"), [{ t, ...run, seconds: 42 }, { t, repo: repos[1], phase: "triage", kind: "triage" }]
    .map(m => JSON.stringify(m)).join("\n") + "\n");

  const rsa = generateKeyPairSync("rsa", { modulusLength: 3072 }), ed = generateKeyPairSync("ed25519");
  const file = archiveFactory(cfg, "abc1234", { recipient: Buffer.from(rsa.publicKey.export({ format: "pem", type: "spki" })),
    signing: Buffer.from(ed.privateKey.export({ format: "pem", type: "pkcs8" })) }, Date.parse(t));
  const { snapshot } = verifyArchive(file, { verifier: Buffer.from(ed.publicKey.export({ format: "pem", type: "spki" })),
    identity: Buffer.from(rsa.privateKey.export({ format: "pem", type: "pkcs8" })) });
  rmSync(dataDir, { recursive: true });
  const dry = restoreRecords(snapshot, repos);
  assert.equal(dry.runs, 2);
  assert.equal(dry.metrics, 2);
  assert.deepEqual(readdirSync(dest), []);
  const result = restoreRecords(snapshot, repos, dest, [repo]);
  assert.equal(result.release, "abc1234");
  assert.equal(result.metrics, 1);
  assert.equal(result.runs, 1);
  assert.equal(result.events, 2);
  assert.equal(result.issues[0].repo, repo);
  assert.equal(result.issues[0].state.active?.attempt, "first");
  assert.ok(result.issues[0].state.active?.stop); // a reason to hold, never a queued stop
  assert.deepEqual(readdirSync(dest).sort(), ["events.jsonl", "metrics.jsonl", "runs"]);
  assert.deepEqual(readdirSync(join(dest, "runs")), [runName]);
  const restored = readFileSync(join(dest, "runs", runName), "utf8");
  assert.equal(JSON.parse(restored).reported.pr, run.reported.pr);
  const current = { ...cfg, dataDir: dest };
  assert.equal(runSummaries(current, repo, new Set([7])).get(7)?.[0].phase, "build");
  assert.equal(runDetails(current, repo, 7)[0].attempt, "first");
  assert.doesNotMatch(restored + JSON.stringify(result) + readFileSync(join(dest, "metrics.jsonl"), "utf8"), /ignored|ready/);
  const events = readFileSync(join(dest, "events.jsonl"), "utf8");
  assert.deepEqual(events.trim().split("\n").map(line => JSON.parse(line).t), [earlier, t]);
  if (process.platform !== "win32") assert.equal(statSync(join(dest, "runs", runName)).mode & 0o777, 0o600);
  assert.throws(() => restoreRecords(snapshot, repos, dest), /Invalid/);
  assert.equal(readFileSync(join(dest, "events.jsonl"), "utf8"), events);
});

const entry = (name: string, obj: object) => ({
  path: "factory/" + name, executable: false, data: Buffer.from(JSON.stringify(obj)).toString("base64"),
});
const snapshot: Snapshot = { kind: "factory", createdAt: t, version: 1,
  entries: [entry("version.json", { archiveSchema: 1, sessionSchema: 1, release: "unknown" }), entry("config.json", { repos })] };

test("#114 only evidence for an interrupted delivery survives for review", () => {
  const state = { restoreHold: "publication_unconfirmed",
    delivery: { stage: "paused", attempt: "first", marker: "paused:build", text: "old message", tries: 4 },
    resume: { sessionId: randomUUID(), phase: "build", at: t, count: 1, retryModel: "other" } };
  const { issues } = restoreRecords({ ...snapshot, entries: [...snapshot.entries, entry("state/" + slug + "__7.json", state)] }, repos);
  assert.deepEqual(issues[0].state.delivery, { stage: "paused", attempt: "first", marker: "paused:build", text: "" });
  assert.equal(issues[0].state.restoreHold, "publication_unconfirmed");
  assert.doesNotMatch(JSON.stringify(issues), /old message|tries|retryModel/);
});

test("#114 admin readers can use earlier nullable run facts, triage and CI metrics, and legacy event times", ctx => {
  const dest = scratch(ctx);
  const records = [
    { repo, issue: 7, t, phase: "check", status: "approved", seconds: 2, effort: null, costUsd: null, reportedAt: null },
    { repo, phase: "triage", t, kind: "triage", status: "done", prs: [12, 13] },
    { repo, issue: 7, t, kind: "ci", checks: "required", result: "green", sha: "afbb712", seconds: 30 },
  ];
  const selected: Snapshot = { ...snapshot, entries: [...snapshot.entries,
    entry("runs/legacy.json", { repo, attempt: "old" }), entry("events/2026-12-01.jsonl", { at: t, repo, issue: 7, to: "new" }),
    { path: "factory/metrics/2026-12-01.jsonl", executable: false,
      data: Buffer.from(records.map(r => JSON.stringify(r)).join("\n") + "\n").toString("base64") }] };
  restoreRecords(selected, repos, dest);
  const cfg = { repos, dataDir: dest } as Config;
  assert.deepEqual(metricsOf(cfg), records);
  assert.deepEqual(eventsAll(cfg), [{ repo, issue: 7, t, from: null, to: "new" }]);
});

test("#114 reject mismatched and unsupported records before writing even a valid run", ctx => {
  const dest = scratch(ctx);
  const data = { repo, issue: 7, phase: "build" };
  const valid = entry("runs/" + runName, data);
  for (const extra of [
    entry("runs/" + runName.replace("__7__", "__8__"), data),
    entry("runs/" + runName.replace("__build.", "__check."), data),
    entry("runs/../bad.json", data), entry("runs/other.json", { ...data, repo: "unknown/app" }),
    entry("state/one__app__x__x__7.json", {}), entry("state/one__app__7.json", { repo }),
    entry("state/one__app__7.json", { active: { sessionId: "../bad" } }),
    entry("events/2026-12-01.jsonl", { ...data, t, to: "done", from: {} }),
    entry("metrics/2026-12-02.jsonl", { ...data, t }), entry("metrics/2026-12-01.jsonl", { ...data, t, repo: "unknown/app" }),
    valid,
  ]) assert.throws(() => restoreRecords({ ...snapshot, entries: [...snapshot.entries, valid, extra] }, repos, dest, [repo]));
  assert.throws(() => restoreRecords({ ...snapshot, entries: [snapshot.entries[1],
    entry("version.json", { sessionSchema: 1, archiveSchema: 2, release: "v2" }), valid] }, repos, dest), /Unsupported/);
  assert.throws(() => restoreRecords(snapshot, [...repos, "one__app/x"], dest));
  assert.deepEqual(readdirSync(dest), []);
});
