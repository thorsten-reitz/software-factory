import assert from "node:assert/strict";
import { readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { candidateTree, matchesCandidate } from "./candidate-git.ts";
import { checkoutRepository } from "./checkout-tree-fixture.ts";
import { observedCommit, plannedCommit, writeCommit, type CommitInput } from "./publication-git.ts";
import { inventory, pilotGit } from "./workbench-release-sources.ts";

function fixture(t: TestContext) {
  const { repository, commit } = checkoutRepository(t, { "src/road.cjs": "old", "private/detail.txt": "PRIVATE" });
  const changes = { "src/road.cjs": "module.exports = 3;\n" };
  const input: CommitInput = { parent: commit, tree: candidateTree(repository, commit, changes, Object.keys(changes)),
    changes, metadata: { name: "Software Factory", email: "factory@invalid.example", at: 1766666666,
      message: "feat: connect roads (#43)" } };
  const git = (args: string[], body?: string) => pilotGit(repository, args, body).toString().trim();
  return { repository, git, input, expected: plannedCommit(input)! };
}

test("#248 install the exact local commit, preserve refs and index, verify its single-parent rework", t => {
  const { repository, git, input, expected } = fixture(t);
  assert.match(expected, /^[a-f0-9]{40}$/);
  const state = () => [git(["show-ref"]), git(["ls-files", "--stage"]), git(["remote"])];
  const before = state();
  assert.ok(!observedCommit(repository, input));
  writeCommit(repository, input, () => true);
  assert.deepEqual(state(), before);
  assert.ok(observedCommit(repository, input));
  assert.ok(matchesCandidate(repository, input.parent, input.tree, expected));
  const identity = "Software Factory <factory@invalid.example> 1766666666 +0000";
  assert.equal(git(["cat-file", "commit", expected]), ["tree " + input.tree, "parent " + input.parent,
    "author " + identity, "committer " + identity, "", input.metadata.message].join("\n"));
  assert.equal(git(["show", expected + ":src/road.cjs"]), "module.exports = 3;");
  assert.equal(git(["diff-tree", "-r", "--name-only", input.parent, expected]), "src/road.cjs");
  const pack = join(repository, "objects", "pack");
  const index = readdirSync(pack).find(name => name.endsWith(".idx"))!;
  const packed = git(["verify-pack", "-v", join(pack, index)]).split("\n")
    .filter(line => /^[0-9a-f]{40} /.test(line)).map(line => line.slice(0, 40));
  assert.deepEqual(packed.sort(), git(["rev-list", "--objects", "--no-object-names", expected, "^" + input.parent])
    .split("\n").sort());
  assert.ok(!packed.includes(git(["rev-parse", input.parent + ":private/detail.txt"])));
  assert.ok(!observedCommit(repository, { ...input, metadata: { ...input.metadata, at: input.metadata.at + 1 } }));
  assert.ok(!observedCommit(repository, { ...input, changes: { "src/road.cjs": "changed again" } }));
  const changes = { "src/road.cjs": "module.exports = 4;\n" };
  const next = { ...input, parent: expected, changes, tree: candidateTree(repository, expected, changes, Object.keys(changes)) };
  writeCommit(repository, next, () => true);
  assert.ok(observedCommit(repository, next));
  assert.equal(git(["rev-parse", plannedCommit(next) + "^"]), expected);
  assert.deepEqual(state(), before);
});

test("#248 reject unsafe metadata, a changed tree, expired authority and mutations at the commit boundary", t => {
  const { repository, input } = fixture(t);
  const initial = inventory(repository);
  for (const replacement of [{ name: "Person\nparent other" }, { email: "fake> name" }, { at: -1 },
    { message: "one\nanother" }, { message: "token=SECRET_INPUT" }, { extra: "private" }]) {
    const invalid = { ...input, metadata: { ...input.metadata, ...replacement } };
    assert.equal(plannedCommit(invalid), undefined);
    assert.throws(() => writeCommit(repository, invalid, () => true));
  }
  for (const change of [{ changes: {} }, { changes: { "src/road.cjs": "old" } },
    { tree: "f".repeat(40) }, { parent: "HEAD" }]) {
    assert.throws(() => writeCommit(repository, { ...input, ...change }, () => true));
  }
  assert.throws(() => writeCommit(repository, input, () => false));
  assert.throws(() => writeCommit(repository, input, () => { input.metadata.name = "Other"; return true; }));
  assert.equal(inventory(repository), initial);
});

test("#248 ignore repository configuration and replacement refs, fail closed on lost objects", t => {
  const { repository, git, input, expected } = fixture(t);
  git(["update-ref", "refs/replace/" + expected, input.parent]);
  writeFileSync(join(repository, "config"), "unreadable config\n");
  writeCommit(repository, input, () => true);
  const stable = inventory(repository);
  assert.ok(observedCommit(repository, input));
  assert.equal(inventory(repository), stable);
  const dir = join(repository, "objects", "pack");
  const packs = readdirSync(dir).filter(n => n.endsWith(".pack"));
  assert.equal(packs.length, 1);
  unlinkSync(join(dir, packs[0]));
  assert.ok(!observedCommit(repository, input));
});
