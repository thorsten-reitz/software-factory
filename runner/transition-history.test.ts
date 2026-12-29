import assert from "node:assert/strict";
import { test } from "node:test";
import { historyFixture } from "./pr-history-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { queue } from "./supervised-queue.ts";
import { transitionHistory } from "./transition-history.ts";
import { registerAcceptance } from "./transition-history-fixture.ts";

test("#283 bind the current review roster, withdrawals and observed merge to the exact registered PR", async t => {
  const f = historyFixture(t);
  await f.poll();
  const joined = () => transitionHistory(f.cfg,f.history("owner")!,f.source().read()!)!;
  const open = joined();
  assert.ok(open.current && open.approved);
  assert.deepEqual(open.acceptance,[]);
  assert.equal(open.observedMerge,undefined);
  const batch = f.source().read()!, h = f.history("owner")!;
  assert.ok(open.reviewRefs.includes(h.reviews.decisions[0].reference));
  assert.equal(transitionHistory(f.cfg,h,{ ...batch,requirements:fingerprint("other controls") }),undefined);
  for (const patch of [{ scope:fingerprint("old scope") },{ nodeId:"other" },{ login:"builder" },{ eligible:false }]) {
    const wrong = structuredClone(h);
    Object.assign(wrong.reviews.decisions[0],patch);
    assert.equal(transitionHistory(f.cfg,wrong,batch)?.approved,false);
  }
  f.reviews.dismiss(f.reviews.reviews[0]);
  await f.poll();
  const dismissed = joined();
  assert.ok(dismissed.current && !dismissed.approved);
  assert.notDeepEqual(dismissed.reviewRefs,open.reviewRefs);
  f.reviews.reviews.push(f.reviews.review(2,"APPROVED"));
  await f.land();
  const merged = joined();
  assert.ok(merged.approved);
  assert.equal(merged.observedMerge,f.history()!.confirmed!.original);
  f.ci.responses.delete(f.reviews.reviewsPath + "1");
  await f.poll();
  const unavailable = joined();
  assert.ok(!unavailable.current && !unavailable.approved);
  assert.equal(unavailable.observedMerge,undefined);
  f.watch.history!.readers = ["auditor"];
  f.write();
  assert.equal(transitionHistory(f.cfg,h,batch),undefined);
});

test("#283 the oldest required approval expires even when the provider still returns it", async t => {
  const f = historyFixture(t);
  const other = { login:"second",nodeId:"REVIEWER-2" };
  f.watch.history!.reviewers.push(other);
  f.write();
  f.reviews.reviews.push(f.reviews.review(2,"APPROVED",other));
  const read = async () => {
    await f.poll();
    return transitionHistory(f.cfg,f.history("owner")!,f.source().read()!)!;
  };
  const initial = await read(), first = Date.parse(f.reviews.reviews[0].submitted_at);
  assert.ok(initial.approved);
  assert.equal(initial.approvalAt,first);
  assert.equal(initial.approvalExpiresAt,first + f.settings.ttlMs);
  t.mock.method(Date,"now",() => first + f.settings.ttlMs);
  const expired = await read();
  assert.ok(expired.current && !expired.approved);
  assert.equal(expired.approvalExpiresAt,initial.approvalExpiresAt);
  f.reviews.reviews.push(f.reviews.review(3,"APPROVED"));
  const renewed = await read();
  assert.ok(renewed.approved);
  assert.equal(renewed.approvalAt,Date.parse(f.reviews.reviews[1].submitted_at));
});

// Register both protected sessions and use the actual private acceptance
// store, pickup queue, reports and original evidence witness.
test("#283 only the last independent acceptance can contribute its unexpired originals", async t => {
  const f = historyFixture(t);
  const { cfg } = f, { observation,expiresAt } = registerAcceptance(f);
  await f.poll();
  const h = f.history("owner")!, batch = f.source().read()!;
  assert.equal(h.attempts.at(-1)?.result,"accepted");
  const read = () => transitionHistory(cfg,h,batch)!;
  assert.deepEqual(read().acceptance,[observation]);
  assert.equal(read().expiresAt,expiresAt);
  const last = h.attempts.at(-1)!;
  last.references[0] = fingerprint("a different result");
  assert.deepEqual(read().acceptance,[]);
  last.references[0] = fingerprint(observation);
  t.mock.method(Date,"now",() => expiresAt);
  assert.deepEqual(read().acceptance,[]);
  t.mock.restoreAll();
  const later = queue(cfg);
  later.jobs.push({ ...later.jobs.at(-1)!,confirmed:undefined });
  assert.ok(later.save());
  assert.deepEqual(read().acceptance,[]);
});
