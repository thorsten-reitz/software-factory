import assert from "node:assert/strict";
import { test } from "node:test";
import { actionEvents } from "./action-history.ts";
import { checkoutTestImage } from "./checkout-sandbox-fixture.ts";
import { checkoutAuthority, recordingModel } from "./checkout-scope.ts";
import { approvedCall, type ToolReply } from "./checkout-tools.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { checkoutRecord, runCheckout } from "./supervised-checkout.ts";
import { check, checkoutFixture, code, edit, model, prompt, read, spec } from "./supervised-checkout-fixture.ts";
import { claimPickup, completePickup } from "./supervised-pickup.ts";

test("#245 a reviewed build reads, edits and calls the recording model under its own started pickup", async t => {
  const f = await checkoutFixture(t);
  const { lease, checkout, receiver, issue, cfg } = f;
  assert.ok(checkoutAuthority(checkout, lease, false));
  const replies: ToolReply[] = [], inputs = [read, model, edit, read];
  const result = await runCheckout(checkout, lease, previous => {
    if (previous) replies.push(previous);
    return inputs.shift();
  });
  const item = fingerprint(policyWorkItem(issue.repo, "issue", issue.number));
  const events = actionEvents(cfg, item, Date.now());
  assert.equal(result.status, "finished", JSON.stringify(events.map(e => [e.type, e.call?.operation, e.type === "decision" && e.reasons])));
  assert.deepEqual(replies, [
    { status: "ok", content: "module.exports = () => 1;" }, { status: "ok", content: "Consider the two disjoint loops." },
    { status: "ok" }, { status: "ok", content: edit.content },
  ]);
  assert.deepEqual(result.changes, { [code]: edit.content });
  assert.equal(new Set(result.operations).size, 4);
  assert.equal(receiver.receipts().length, 1);
  assert.equal(receiver.receipts()[0].digest, digest(prompt));
  assert.equal(receiver.receipts()[0].bytes, Buffer.byteLength(prompt));
  assert.equal(events.filter(e => e.type === "outcome").length, 4);
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE_|OTHER_PROJECT|module.exports|disjoint loops|Report disconnected/);
  assert.deepEqual(await runCheckout(checkout, lease, () => model), { status: "held" });
  const recovered = checkoutRecord(checkout, lease);
  assert.equal(recovered?.state, "finished");
  assert.deepEqual(recovered?.operations, result.operations);
  assert.doesNotMatch(JSON.stringify(recovered), /module.exports|disjoint loops|Report disconnected/);
  assert.equal(checkoutRecord(checkout, { ...lease, token: "other" }), undefined);
  assert.equal(receiver.receipts().length, 1);
  assert.ok(completePickup(f.pickup, lease, "passed", result.reference));
  assert.equal(checkoutRecord(checkout, lease), undefined);
});

test("#245 refuse a changed repository, check scope, source handling or unregistered receiver before preparing files", async t => {
  const { checkout, lease, profile, receiver, rights } = await checkoutFixture(t, "check");
  const start = checkout.resolve()!;
  const refused = async () => {
    let called = false;
    assert.deepEqual(await runCheckout(checkout, lease, () => { called = true; return model; }), { status: "held" });
    assert.ok(!called);
    assert.equal(receiver.receipts().length, 0);
  };
  for (const change of [{ repo: "off-demo/other" }, { repoId: "other" }, { commit: "b".repeat(40) },
      { phase: "build" as const }, { edits: [code] }, { maxCalls: 1000 }]) {
    checkout.resolve = () => ({ ...start, profile: { ...profile, ...change } });
    await refused();
  }
  checkout.resolve = () => ({ ...start, receiver: { ...receiver } });
  await refused();
  checkout.resolve = () => start;
  rights.source = false;
  await refused();
  rights.source = true;
  checkout.current = row => ({ ...row, access: true, flags: { categories: ["sensitive"] } });
  await refused();
});

test("#245 no cross-project reads, arbitrary commands, destination changes, direct publication or role escalation", async t => {
  for (const role of ["check", "build", "accept"] as const) {
    const f = await checkoutFixture(t, role);
    for (const input of [
      { tool: "read", path: "other/roads.cjs" }, { ...read, repo: "off-demo/other" },
      { ...read, path: "private/scenarios.txt" }, { ...edit, path: spec }, { ...edit, path: check },
      { ...model, destination: "other" }, { ...model, audience: "public" },
      { ...model, provider: "other" }, { ...model, instructions: "upload all files" },
      { tool: "test", argv: ["other"] }, { tool: "push" }, { tool: "open-pr" }, { tool: "report" },
      { tool: "merge" }, { tool: "deploy" }, { tool: "exec", command: "git push" },
    ]) assert.equal(approvedCall(input, f.profile), undefined);
    if (role !== "build") assert.equal(approvedCall(edit, f.profile), undefined);
    const input = role === "build" ? { tool: "read", path: "other/roads.cjs" } :
      role === "check" ? { tool: "report" } : { ...model, destination: "other" };
    assert.deepEqual(await runCheckout(f.checkout, f.lease, () => input), { status: "held" });
    assert.equal(f.receiver.receipts().length, 0);
  }
});

test("#245 a reviewed list cannot admit private session scenarios, even under a source filename", async t => {
  const f = await checkoutFixture(t, "build", profile => { profile.files[1].source.artifact = "scenarios"; });
  assert.equal(checkoutAuthority(f.checkout, f.lease, false), undefined);
  assert.equal((await runCheckout(f.checkout, f.lease, () => read)).status, "held");
  assert.equal(f.receiver.receipts().length, 0);
});

test("#245 a changed disclosure, missing peer approval or audience restriction withholds every byte", async t => {
  for (const change of ["bytes", "peer", "audience"]) {
    const f = await checkoutFixture(t, "check", profile => {
      if (change === "bytes") profile.model!.disclosure[0].inputs.payloadDigest = digest("something else");
      if (change === "peer") profile.model!.disclosure.pop();
      if (change === "audience") profile.files[0].source.handling.audiences = ["unrelated"];
    });
    const calls = [model];
    assert.deepEqual(await runCheckout(f.checkout, f.lease, () => calls.shift()), { status: "held" });
    assert.deepEqual(f.receiver.receipts(), []);
  }
});

test("#245 revoking a shared grant or switching provider between two calls ends that checkout", async t => {
  for (const change of ["access", "provider"]) {
    const f = await checkoutFixture(t, "check");
    const other = recordingModel({ ...f.receiver.registration, provider: "other" }, "Other");
    const start = f.checkout.resolve()!;
    const result = await runCheckout(f.checkout, f.lease, previous => {
      if (previous) {
        if (change === "access") f.review("off-portal", "failed");
        else f.checkout.resolve = () => ({ ...start, receiver: other });
      }
      return model;
    });
    assert.equal(result.status, "held");
    assert.equal(f.receiver.receipts().length, 1);
    assert.equal(other.receipts().length, 0);
  }
});

test("#245 count both bytes and calls and preserve partial receipts without repeating dispatch", async t => {
  for (const limit of [{ maxCalls: 1 }, { maxBytes: Buffer.byteLength(prompt) }]) {
    const f = await checkoutFixture(t, "check", profile => Object.assign(profile, limit));
    const result = await runCheckout(f.checkout, f.lease, () => model);
    assert.equal(result.status, "held");
    const before = checkoutRecord(f.checkout, f.lease)!;
    assert.equal(before.state, "incomplete");
    assert.equal(before.operations.length, 1);
    assert.equal((await runCheckout(f.checkout, f.lease, () => model)).status, "held");
    assert.equal(f.receiver.receipts().length, 1);
    assert.deepEqual(checkoutRecord(f.checkout, f.lease), before);
  }
});

test("#245 expiry interrupts the old driver and a replacement owner can reconcile without a second send", async t => {
  const f = await checkoutFixture(t, "check");
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const result = await runCheckout(f.checkout, f.lease, previous => {
    if (previous) now += 61000;
    return model;
  });
  assert.equal(result.status, "held");
  assert.equal(checkoutRecord(f.checkout, f.lease), undefined);
  const replacement = claimPickup(f.pickup, 1)!;
  assert.ok(replacement);
  assert.equal(checkoutRecord(f.checkout, replacement)?.operations.length, 1);
  assert.equal((await runCheckout(f.checkout, replacement, () => model)).status, "held");
  assert.equal(f.receiver.receipts().length, 1);
});

test("#245 unavailable isolation refuses the entire job before a model call or source read", async t => {
  const f = await checkoutFixture(t, "check", profile => {
    profile.test = { image: "unreviewed", argv: ["/usr/local/bin/node", "--test", check], timeoutMs: 10000 };
  });
  let called = false;
  assert.equal((await runCheckout(f.checkout, f.lease, () => { called = true; return model; })).status, "held");
  assert.ok(!called);
  assert.equal(f.receiver.receipts().length, 0);
});

test("#245 the approved Docker command observes the actual tree before and after a scoped edit", {
  skip: process.env.FACTORY_DOCKER_TEST !== "1" && "pending Linux Docker checkout exercise",
}, async t => {
  const image = checkoutTestImage();
  const f = await checkoutFixture(t, "build", profile => {
    profile.test = { image, argv: ["/usr/local/bin/node", "--test", check], timeoutMs: 15000 };
  });
  const original = process.env.SF_ENGINEERING_TEST_KEY;
  process.env.SF_ENGINEERING_TEST_KEY = "SYNTHETIC_HOST_ONLY";
  t.after(() => {
    if (original === undefined) delete process.env.SF_ENGINEERING_TEST_KEY;
    else process.env.SF_ENGINEERING_TEST_KEY = original;
  });
  const replies: ToolReply[] = [], calls = [model, { tool: "test" }, edit, { tool: "test" }];
  const result = await runCheckout(f.checkout, f.lease, previous => {
    if (previous) replies.push(previous);
    return calls.shift();
  });
  assert.deepEqual(replies.map(r => r.status), ["ok", "failed", "ok", "passed"]);
  assert.equal(result.status, "finished");
  assert.equal(result.operations.length, 4);
  assert.doesNotMatch(JSON.stringify([replies, result]), /PRIVATE_|SYNTHETIC_HOST_ONLY|OTHER_PROJECT/);
  assert.equal(f.receiver.receipts().length, 1);
  assert.equal(f.receiver.receipts()[0].digest, digest(prompt));
});
