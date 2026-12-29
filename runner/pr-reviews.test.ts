import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { engineeringFixture } from "./engineering-fixture.ts";
import { reviewFixture } from "./pr-reviews-fixture.ts";
import { readReviews, validReviewers, type ReviewLedger } from "./pr-reviews.ts";
import { fingerprint } from "./security-action-storage.ts";

const scope = fingerprint("review-scope");
function fixture(t:TestContext) {
  const { first,second } = engineeringFixture(t);
  const { change } = first.context;
  const f = reviewFixture(change);
  const read = (prior?:ReviewLedger, get = f.get, pin = scope) => readReviews(change,f.roster,prior,get,pin);
  return { ...f,change,other:second.context.change,read };
}

test("#282 a change request withdraws approval, dismissal never restores it, a fresh human decision is distinct", async t => {
  const f = fixture(t);
  const approved = await f.read();
  assert.equal(approved.status,"current");
  assert.deepEqual(approved.renewals,[]);
  const [initial] = approved.decisions;
  assert.equal(initial.at,f.at + 1000);
  assert.equal(initial.head,f.change.pr!.head);
  assert.equal(initial.policy,f.change.origin.policy);
  assert.equal(initial.scope,scope);
  f.reviews.push(f.review(2,"CHANGES_REQUESTED"));
  const requested = await f.read(approved);
  assert.deepEqual(requested.decisions.map(d => d.state),["withdrawn","current"]);
  assert.equal(requested.decisions[0].successor,2);
  assert.equal(requested.decisions[0].endedAt,f.at + 2000);
  assert.deepEqual(requested.renewals,[{ login:"reviewer",reason:"changes_requested" }]);
  f.dismiss(f.reviews[1]);
  const dismissed = await f.read(requested);
  assert.deepEqual(dismissed.decisions.map(d => d.state),["withdrawn","dismissed"]);
  assert.equal(dismissed.decisions[1].endedAt,f.at + 2500);
  assert.equal(dismissed.decisions[1].endedBy!.login,"owner");
  assert.equal(dismissed.renewals[0].reason,"dismissed");
  assert.doesNotMatch(JSON.stringify(dismissed),/PRIVATE/);
  f.reviews.push(f.review(3,"APPROVED"),f.review(4,"APPROVED"));
  const latest = await f.read(dismissed);
  assert.deepEqual(latest.decisions.map(d => d.state),["withdrawn","dismissed","superseded","current"]);
  assert.equal(latest.decisions[0].reference,initial.reference);
  assert.deepEqual(latest.renewals,[]);
  assert.deepEqual(await f.read(JSON.parse(JSON.stringify(latest))),latest);
  f.dismiss(f.reviews[3],f.roster[0]);
  const withdrawn = await f.read(latest);
  assert.equal(withdrawn.decisions[3].state,"withdrawn");
  assert.equal(withdrawn.renewals[0].reason,"withdrawn");
});

test("#282 formal eligibility requires an independent human account, ignores findings, comments and drafts", async t => {
  const f = fixture(t);
  f.reviews.length = 0;
  f.reviews.push(f.review(1,"COMMENTED"),f.review(2,"PENDING"));
  const empty = await f.read();
  assert.equal(empty.decisions.length,0);
  assert.equal(empty.renewals[0].reason,"missing");
  f.reviews.push(f.review(3,"SPECIALIST_ASSESSMENT"));
  assert.equal((await f.read()).status,"unavailable");
  f.reviews.pop();
  const impostor = f.review(3,"APPROVED",{ login:f.roster[0].login,nodeId:"DIFFERENT" });
  const bot = f.review(4,"APPROVED");
  bot.user.type = "Bot";
  f.reviews.push(impostor,bot);
  const wrong = await f.read();
  assert.ok(wrong.decisions.every(d => !d.eligible && d.state === "ineligible"));
  assert.equal(wrong.renewals[0].reason,"ineligible");
  bot.user.type = "User";
  f.pull.user = bot.user;
  assert.equal((await f.read()).decisions[1].state,"ineligible");
  assert.ok(!validReviewers([f.roster[0],{ login:"REVIEWER",nodeId:"OTHER" }]));
  assert.ok(!validReviewers([f.roster[0],{ login:"alias",nodeId:f.roster[0].nodeId }]));
});

test("#282 a new head, base, eligibility, policy or scope requires a new review, including a push mid-read", async t => {
  const f = fixture(t);
  const before = await f.read(), old = before.decisions[0];
  const pr = f.change.pr!;
  const nextScope = await f.read(before,f.get,fingerprint("another-scope"));
  assert.equal(nextScope.renewals[0].reason,"scope");
  assert.equal((await f.read(nextScope)).decisions[0].state,"stale");
  f.roster.push({ login:"peer",nodeId:"REVIEWER-2" });
  const roster = await f.read(before);
  assert.deepEqual(roster.renewals,[{ login:"peer",reason:"missing" }]);
  f.roster.shift();
  assert.equal((await f.read(before)).decisions[0].state,"ineligible");
  f.roster[0] = { login:old.login,nodeId:old.nodeId };
  f.change.origin.policy = fingerprint("next-policy");
  const policy = await f.read(before);
  assert.equal(policy.renewals[0].reason,"policy");
  assert.equal(policy.decisions[0].policy,old.policy);
  f.change.origin.policy = old.policy!;
  f.pull.base.sha = pr.base = "1".repeat(40);
  assert.equal((await f.read(before)).renewals[0].reason,"base");
  f.pull.base.sha = pr.base = old.base!;
  f.pull.base.ref = "different-branch";
  assert.equal((await f.read(before)).renewals[0].reason,"base");
  f.pull.base.ref = "main";
  let reads = 0;
  const interrupted = await f.read(before,async path => {
    if (path === f.path && ++reads === 2) f.pull.head.sha = "2".repeat(40);
    return f.get(path);
  });
  assert.equal(interrupted.status,"stale");
  assert.equal(interrupted.renewals[0].reason,"head");
  f.change.candidate!.commit = pr.head = f.pull.head.sha;
  const changed = await f.read(interrupted);
  assert.equal(changed.decisions[0].reference,old.reference);
  assert.equal(changed.decisions[0].head,old.head);
  f.reviews.push(f.review(2,"APPROVED"));
  const fresh = await f.read(changed);
  assert.deepEqual(fresh.decisions.map(d => d.state),["superseded","current"]);
  assert.deepEqual(fresh.renewals,[]);
});

test("#282 outages, dropped decisions, foreign repositories and mismatched dismissal evidence cannot prove approval", async t => {
  const f = fixture(t), prior = await f.read();
  const unavailable = await f.read(prior,async () => { throw Error("unavailable"); });
  assert.equal(unavailable.status,"unavailable");
  assert.equal(unavailable.decisions[0].state,"unknown");
  assert.deepEqual(await f.read(unavailable),prior);
  const other = reviewFixture(f.other);
  assert.equal(f.other.pr!.number,f.change.pr!.number);
  assert.equal((await f.read(prior,path => other.get(path.replace(f.path,other.path)))).status,"unavailable");
  const cross = await readReviews(f.other,f.roster,prior,other.get,scope);
  assert.equal(cross.status,"unavailable");
  assert.deepEqual(cross.decisions,[]);
  const review = f.reviews.pop()!;
  assert.equal((await f.read(prior)).status,"unavailable");
  f.reviews.push(review);
  f.dismiss(review);
  f.events[0].created_at = new Date(prior.decisions[0].at - 1).toISOString();
  assert.equal((await f.read(prior)).status,"unavailable");
  f.events.length = 0;
  assert.equal((await f.read(prior)).status,"unavailable");
});

test("#282 a review after merge cannot approve the merged revision or supersede an earlier approval", async t => {
  const f = fixture(t), prior = await f.read();
  f.pull.state = "closed";
  assert.equal((await f.read(prior)).renewals[0].reason,"closed");
  f.pull.merged = true;
  f.pull.merged_at = new Date(f.at + 1500).toISOString();
  f.reviews.push(f.review(2,"CHANGES_REQUESTED"));
  const merged = await f.read(prior);
  assert.deepEqual(merged.decisions.map(d => d.state),["current","stale"]);
  assert.equal(merged.decisions[1].reason,"after_merge");
  assert.deepEqual(merged.renewals,[]);
  f.reviews.shift();
  f.reviews[0].state = "APPROVED";
  const late = await f.read();
  assert.equal(late.decisions[0].state,"stale");
  assert.ok(late.renewals.length);
});

test("#282 an old or synthetic merge review has no inferred base, head or policy binding", async t => {
  const f = fixture(t);
  f.reviews[0].commit_id = f.change.pr!.merge!;
  const ledger = await f.read();
  const [other] = ledger.decisions;
  assert.equal(other.state,"stale");
  assert.equal(other.reason,"head");
  assert.equal(other.head,f.change.pr!.merge);
  assert.equal(other.base,undefined);
  assert.equal(other.policy,undefined);
  assert.equal(other.scope,undefined);
  f.reviews[0].commit_id = f.change.pr!.head;
  assert.equal((await f.read(ledger)).status,"unavailable");
});

test("#282 complete stable pages required for both reviews and provider dismissal history", async t => {
  const f = fixture(t);
  for (let i = 2; i <= 100; i++) f.reviews.push(f.review(i,"COMMENTED"));
  assert.equal((await f.read()).status,"unavailable");
  f.responses.set(f.reviewsPath + "2",[f.review(101,"CHANGES_REQUESTED")]);
  assert.equal((await f.read()).renewals[0].reason,"changes_requested");
  let n = 0;
  const raced = await f.read(undefined,async path => {
    if (path === f.reviewsPath + "2" && ++n === 2) f.responses.set(path,[]);
    return f.get(path);
  });
  assert.equal(raced.status,"unavailable");
  f.responses.set(f.reviewsPath + "2",[f.reviews[0]]);
  assert.equal((await f.read()).status,"unavailable");
  f.responses.set(f.reviewsPath + "2",[]);
  f.responses.set(f.eventsPath + "1",Array.from({ length:100 },(_,i) => ({ event:"assigned",id:i+1 })));
  assert.equal((await f.read()).status,"unavailable");
  f.responses.set(f.eventsPath + "2",[]);
  assert.equal((await f.read()).status,"current");
});
