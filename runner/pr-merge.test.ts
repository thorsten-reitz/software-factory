import assert from "node:assert/strict";
import { test } from "node:test";
import { engineeringFixture } from "./engineering-fixture.ts";
import { mergeFixture } from "./pr-merge-fixture.ts";
import { observeMerge } from "./pr-merge.ts";

test("#282 prove the resulting commit and exact trees for merge, squash and rebase, without inferring the single-commit method", async t => {
  const { change } = engineeringFixture(t).first.context;
  for (const strategy of ["merge", "squash", "rebase", "linear"] as const) {
    const branch = "release/v1.0";
    const f = mergeFixture(change, branch, strategy);
    const read = () => observeMerge(change, branch, f.get);
    const proof = await read();
    assert.equal(proof.state, "merged");
    assert.deepEqual(proof, { state: "merged", branch, strategy, base: change.pr!.base, head: change.pr!.head,
      commit: f.commit, mergedAt: f.mergedAt, original: proof.original });
    assert.match(proof.original, /^[a-f0-9]{64}$/);
    assert.notEqual(proof.commit, change.pr!.merge);
    assert.notEqual(proof.commit, change.pr!.head);
    const revised = structuredClone(change);
    revised.delivery!.revision++;
    revised.pr!.merge = "9".repeat(40);
    assert.deepEqual(await observeMerge(revised,branch,f.get),proof,"a different decision scope retains the actual merge");
    Object.assign(f.pull, { body: "PRIVATE_BODY", title: "New title" });
    Object.assign(f.result, { message: "PRIVATE_COMMIT", url: "https://secret.invalid" });
    const diff = f.advance();
    assert.deepEqual(await read(), proof, "later branch tip still contains merge");
    diff.merge_base_commit.sha = change.pr!.base;
    assert.deepEqual(await read(), { state: "unavailable" });
    diff.merge_base_commit.sha = f.commit;
    diff.commits[0].sha = "3".repeat(40);
    assert.deepEqual(await read(), { state: "unavailable" });
  }
});

test("#282 approval, a synthetic merge SHA and closing without merge cannot prove a merge", async t => {
  const { change } = engineeringFixture(t).first.context;
  const f = mergeFixture(change);
  const read = () => observeMerge(change, "main", f.get);
  Object.assign(f.pull, { state: "open", merged: false, merged_at: null, merge_commit_sha: change.pr!.merge,
    reviews: [{ state: "APPROVED" }] });
  assert.deepEqual(await read(), { state: "open" });
  f.pull.state = "closed";
  assert.deepEqual(await read(), { state: "closed" });
  f.pull.merged = true;
  assert.deepEqual(await read(), { state: "unavailable" });
  f.pull.merged_at = new Date(f.mergedAt).toISOString();
  assert.deepEqual(await read(), { state: "unavailable" });
  f.pull.merge_commit_sha = f.commit;
  for (const at of ["2024-02-30T00:00:00Z", "now", new Date(Date.now()+60000).toISOString()]) {
    f.pull.merged_at = at;
    assert.deepEqual(await read(), { state: "unavailable" });
  }
});

test("#282 a branch containing the original PR commits does not establish a rewrite method", async t => {
  const { change } = engineeringFixture(t).first.context;
  const f = mergeFixture(change);
  f.pull.merge_commit_sha = f.ref.object.sha = change.pr!.head;
  const proof = await observeMerge(change,"main",f.get);
  assert.equal(proof.state,"merged");
  assert.equal(proof.strategy,"linear");
  assert.equal(proof.commit,change.pr!.head);
});

test("#282 require the same repository, issue, reviewed candidate, intended branch and PR before disclosing a changed revision", async t => {
  const { first,second } = engineeringFixture(t), { change } = first.context;
  const f = mergeFixture(change), other = mergeFixture(second.context.change);
  const read = () => observeMerge(change, "main", f.get);
  assert.equal(second.context.change.origin.issue.number, change.origin.issue.number);
  assert.deepEqual(await observeMerge(change, "main", path => other.get(path.replace(f.root,other.root))),
    { state: "unavailable" });
  f.pull.head.sha = "4".repeat(40);
  f.pull.base.sha = "5".repeat(40);
  assert.deepEqual(await read(), { state: "stale", currentHead: f.pull.head.sha, currentBase: f.pull.base.sha });
  f.pull.base.ref = "staging";
  assert.deepEqual(await read(), { state: "stale" });
  f.pull.base.ref = "main";
  for (const [obj, edit] of [[f.pull.head, { sha: "PRIVATE" }], [f.pull, { node_id: "another-pr" }],
    [f.linked, { node_id: "another-issue" }], [f.pull.base.repo, { node_id: "other-repo" }]] as const) {
    const before = { ...obj };
    Object.assign(obj,edit);
    assert.deepEqual(await read(), { state: "unavailable" });
    Object.assign(obj,before);
  }
  let calls = 0;
  for (const branch of ["../main", "main?alt", "a//b", "main%2Fcustom"])
    assert.deepEqual(await observeMerge(change,branch,async () => calls++), { state: "unavailable" });
  assert.equal(calls,0);
});

test("#282 disconnected, ambiguous, incomplete and divergent ancestry must stay unconfirmed", async t => {
  const { change } = engineeringFixture(t).first.context;
  for (const strategy of ["merge", "squash", "rebase"] as const) {
    const f = mergeFixture(change,"main",strategy);
    const read = () => observeMerge(change,"main",f.get);
    const previous = structuredClone(f.result);
    f.result.tree.sha = "5".repeat(40);
    assert.deepEqual(await read(), { state:"unavailable" });
    f.result.tree.sha = previous.tree.sha;
    f.result.parents[0].sha = "6".repeat(40);
    assert.deepEqual(await read(), { state:"unavailable" });
    f.result.parents = previous.parents;
    f.ref.ref = "refs/heads/dev";
    assert.deepEqual(await read(), { state:"unavailable" });
    f.ref.ref = "refs/heads/main";
    if (strategy === "merge") f.result.parents.reverse();
    if (strategy === "squash") f.pull.commits++;
    if (strategy === "rebase") {
      const edit = f.responses.get(f.root + "/git/commits/" + f.result.parents[0].sha) as typeof f.result;
      edit.tree.sha = "6".repeat(40);
    }
    assert.deepEqual(await read(), { state:"unavailable" });
  }
});

test("#282 interruption or a changed PR or branch during proof cannot confirm the previous merge", async t => {
  const { change } = engineeringFixture(t).first.context;
  const f = mergeFixture(change);
  f.advance();
  for (const step of ["pull", "ref", "outage"]) {
    let reads = 0;
    const result = await observeMerge(change,"main",async path => {
      if (step === "outage" && path.includes("/compare/")) throw Error("PRIVATE_FAILURE");
      if (step === "pull" && path.includes("/pulls/") && ++reads === 2)
        return { ...f.pull, merge_commit_sha: "9".repeat(40) };
      if (step === "ref" && path.includes("/git/ref/") && ++reads === 2)
        return { ...f.ref, object: { type: "commit", sha: "9".repeat(40) } };
      return f.get(path);
    });
    assert.deepEqual(result, { state: step === "outage" ? "unavailable" : "stale" });
    assert.equal((await observeMerge(change,"main",f.get)).state,"merged");
  }
});
