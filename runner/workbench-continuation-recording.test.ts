import assert from "node:assert/strict";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { inspectHistory } from "./action-history.ts";
import { itemId } from "./action-reviews.ts";
import { registration, sessionKey } from "./agent-limits.ts";
import { currentEffects, loadRun, runKey } from "./execution-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { guide } from "./security-source-fixture.ts";
import { continuationRecording } from "./workbench-continuation-recording.ts";

const token = fingerprint("new-attempt");
const restricted = /OFF_PRIVATE|off-native-1|off-first|session-42|attempt-1|roads-42/;

test("#208 a compatible recording resumes once with the original identity and a distinct retained attempt", async t => {
  const f = await continuationRecording(t);
  const { adapter, original, store, claims, cfg, key } = f;
  const before = adapter.inspect();
  assert.deepEqual(before.reasons, []);
  assert.equal(before.checkpoint.state, "current");
  assert.equal(before.observed.last, "source-read");
  assert.equal(before.observed.dirty, false);
  assert.ok(before.statement && before.outstanding);
  const choice = { action: "resume" as const, settings: before.settings };
  let checked = 0;
  await adapter.apply(choice, token, undefined, () => { checked++; });
  assert.equal(checked, 1);
  assert.equal(adapter.result(token), true);
  assert.equal(adapter.result(fingerprint("unrelated")), false);
  const after = adapter.inspect();
  assert.equal(after.sessions.length, 1);
  assert.equal(after.sessions[0].id, before.sessions[0].id);
  assert.deepEqual(after.sessions[0].attempts.map(a => a.outcome), ["interrupted", "completed"]);
  assert.equal(after.observed.last, "model");
  assert.equal(after.outstanding, "");
  assert.doesNotMatch(JSON.stringify(after), restricted);
  const attempts = store.attempts(store.load(original.sessionId));
  assert.equal(attempts[1].continues, attempts[0].attempt);
  const next = loadRun(cfg, runKey(token))!;
  assert.equal(next.mode, "resume");
  assert.equal(next.session, sessionKey(original.sessionId));
  assert.equal(next.previous, runKey(key));
  assert.deepEqual(next.steps[0], loadRun(cfg, runKey(key))!.steps[0]);
  await assert.rejects(adapter.apply(choice, token));
  await assert.rejects(adapter.apply(choice, fingerprint("another")));
  assert.equal(claims.length, 2);
  const history = inspectHistory(cfg, itemId(f.records[0].record));
  assert.equal(history.status, "verified");
  assert.deepEqual(history.rows.filter(r => r.kind === "observed").map(r => r.operation), ["source-read", "model"]);
  assert.doesNotMatch(JSON.stringify(history.rows), restricted);
});

for (const transfer of [true, false]) {
  test("#208 a fresh retry " + (transfer ? "with the exact approved guide" : "without context") +
       " gets independent authority and no native state", async t => {
    const { adapter, cfg, original, store, source, claims } = await continuationRecording(t);
    const view = adapter.inspect();
    assert.equal(view.handover, guide);
    assert.equal(view.handoverSource?.name, "guides/road-network.md");
    const choice = { action: "retry" as const, settings: view.options[transfer ? 1 : 0] };
    await adapter.apply(choice, token, transfer ? view.handover : undefined);
    const { sessions } = adapter.inspect();
    assert.equal(sessions.length, 2);
    assert.equal(sessions[0].attempts.length, 1);
    assert.equal(sessions[1].retryOf, sessions[0].id);
    assert.notEqual(sessions[0].id, sessions[1].id);
    assert.equal(sessions[1].settings.model, transfer ? "review-model" : "example-model");
    assert.deepEqual(store.load(original.sessionId), original);
    const fresh = store.list().sessions.find(s => s.sessionId !== original.sessionId)!;
    assert.equal(fresh.parentSessionId, original.sessionId);
    assert.equal(fresh.originalMode, "retry");
    assert.equal(fresh.model, choice.settings.model);
    const grant = registration(cfg, sessionKey(fresh.sessionId))!;
    assert.ok(grant);
    assert.equal(grant.parent, undefined);
    const dir = store.path(fresh.sessionId);
    for (const part of ["native", "workspace"]) assert.equal(existsSync(join(dir, part)), false);
    assert.equal(readFileSync(join(dir, "attempts", token, "prompt.md"), "utf8").trim(), transfer ? guide : source.title);
    for (const file of ["SESSION.md", "task.md", "decisions.md"])
      assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), restricted);
    assert.equal(adapter.result(token), true);
    assert.equal(claims.length, 2);
  });
}

test("#208 a settings change cannot resume and a client cannot invent a handover, model or authority", async t => {
  const { adapter, store, claims } = await continuationRecording(t);
  const { settings, handover } = adapter.inspect();
  for (const field of ["driver", "provider", "model", "effort"]) {
    for (const action of ["resume", "retry"] as const)
      await assert.rejects(adapter.apply({ action, settings: { ...settings, [field]: "other" } }, token));
  }
  await assert.rejects(adapter.apply({ action: "resume", settings }, token, handover));
  await assert.rejects(adapter.apply({ action: "retry", settings }, token, "OFF_PRIVATE_PROMPT"));
  await assert.rejects(adapter.apply({ action: "retry", settings }, token, handover, () => { throw Error("revoked"); }));
  assert.equal(store.list().sessions.length, 1);
  assert.equal(claims.length, 1);
});

test("#208 missing, stale and corrupt checkpoints block resume but a separate clean retry is possible", async t => {
  const { adapter, checkpoint } = await continuationRecording(t);
  const { settings } = adapter.inspect();
  for (const state of ["stale", "corrupt", "missing"]) {
    if (state === "missing") unlinkSync(checkpoint);
    else writeFileSync(checkpoint, state === "stale" ? '{"fingerprint":"changed"}' : "{");
    const view = adapter.inspect();
    assert.equal(view.checkpoint.state, state);
    assert.deepEqual(view.reasons, ["checkpoint"]);
    assert.equal(view.statement, undefined);
    await assert.rejects(adapter.apply({ action: "resume", settings }, token));
  }
  await adapter.apply({ action: "retry", settings }, token);
  assert.equal(adapter.result(token), true);
});

test("#208 revoked access, a stale source, an edited checkout or a changed runtime cannot be reused", async t => {
  const f = await continuationRecording(t);
  const { adapter, worktree, records, documents, claims } = f;
  const { settings } = adapter.inspect();
  const live = documents.live.get("road-guide")!;
  const text = readFileSync(worktree);
  for (const reason of ["permission", "source", "worktree", "settings"]) {
    records[0].resourceAccess = reason !== "permission";
    live.revision = reason === "source" ? "2" : "1";
    writeFileSync(worktree, reason === "worktree" ? "changed" : text);
    if (reason === "settings") writeFileSync(join(f.store.path(f.original.sessionId), "runtime.sha256"), "changed");
    const view = adapter.inspect();
    assert.ok(view.reasons.includes(reason));
    assert.equal(view.handover, undefined);
    assert.equal(view.statement, undefined);
    for (const action of ["resume", "retry"] as const) await assert.rejects(adapter.apply({ action, settings }, token));
  }
  assert.equal(claims.length, 1);
});

test("#208 expired policy evidence or a changed model input cannot authorise transfer", async t => {
  const f = await continuationRecording(t);
  const { settings, handover, binding } = f.adapter.inspect();
  const choice = { action: "retry" as const, settings };
  const time = f.clock.now;
  f.clock.now += 3_600_001;
  assert.ok(f.adapter.inspect().reasons.includes("policy"));
  await assert.rejects(f.adapter.apply(choice, token, handover));
  f.clock.now = time;
  await assert.rejects(f.adapter.apply(choice, token, handover, () => {
    f.records[2].record.destination = "other-room";
  }));
  const changed = f.adapter.inspect();
  assert.notEqual(changed.binding, binding);
  assert.equal(changed.handover, undefined);
  assert.equal(f.store.list().sessions.length, 1);
  assert.equal(f.claims.length, 1);
});

test("#208 source access lost under the continuation claim prevents delivery or a second send", async t => {
  const f = await continuationRecording(t);
  const { settings, handover } = f.adapter.inspect();
  const choice = { action: "retry" as const, settings };
  const lookup = f.host.lookup;
  f.host.lookup = key => {
    const step = loadRun(f.cfg, runKey(token))?.steps[1];
    if (step && currentEffects(f.cfg).read(step.effect)) f.records[0].resourceAccess = false;
    return lookup(key);
  };
  await assert.rejects(f.adapter.apply(choice, token, handover));
  assert.equal(f.records[0].resourceAccess, false);
  f.records[0].resourceAccess = true;
  await assert.rejects(f.adapter.apply(choice, token, handover));
  assert.equal(f.adapter.result(token), false);
  assert.equal(f.claims.length, 1);
});

test("#208 an unresolved effect prevents either continuation and cannot count as completion", async t => {
  const f = await continuationRecording(t);
  const { cfg, key, adapter } = f;
  const run = loadRun(cfg, runKey(key))!, step = run.steps[1];
  const claim = { effect: step.effect, request: step.request, binding: step.basis, attempt: run.attempt, at: f.now() };
  const ledger = currentEffects(cfg);
  assert.ok(ledger.claim(claim));
  assert.ok(ledger.finish(claim, "unknown", f.now()));
  const view = adapter.inspect();
  assert.ok(view.reasons.includes("outstanding"));
  for (const action of ["resume", "retry"] as const)
    await assert.rejects(adapter.apply({ action, settings: view.settings }, token));
  assert.equal(adapter.result(token), false);
  assert.equal(f.claims.length, 1);
});
