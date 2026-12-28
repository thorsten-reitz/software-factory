import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkoutRepository } from "./checkout-tree-fixture.ts";
import { prepareTree } from "./checkout-tree.ts";
import { pilotGit } from "./workbench-release-sources.ts";

const road = "src/roads.cjs", allowed = { [road]: "module.exports = 'Straße';\n", "test.cjs": "require('./src/roads.cjs')\n" };
const refused = /Isolated checkout unavailable/;

test("#245 the disposable tree contains only approved blobs from the pinned commit, isolated per attempt", t => {
  const { repository, commit } = checkoutRepository(t, {
    ...allowed, "private/scenarios.txt": "PRIVATE", ".env": "SECRET", ".gitattributes": "* filter=untrusted",
  });
  const git = (args: string[], input?: string) => pilotGit(repository, args, input).toString().trim();
  const empty = git(["mktree"], ""), replacement = git(["commit-tree", empty, "-m", "Different tip"]);
  git(["update-ref", "refs/heads/main", replacement]);
  git(["update-ref", "refs/replace/" + commit, replacement]);
  writeFileSync(join(repository, "config"), "unreadable local config\n");
  const paths = Object.keys(allowed);
  const first = prepareTree(repository, commit, paths);
  t.after(first.dispose);
  const second = prepareTree(repository, commit, paths);
  t.after(second.dispose);
  assert.notEqual(first.root, second.root);
  assert.deepEqual(first.snapshot(), allowed);
  assert.deepEqual(readdirSync(first.root).sort(), ["src", "test.cjs"]);
  assert.throws(() => first.read("private/scenarios.txt"), refused);
  assert.throws(() => first.write("src/new.cjs", "extra"), refused);
  assert.throws(() => first.write(road, "token = 'SYNTHETIC_SECRET'"), refused);
  assert.throws(() => first.write(road, "x".repeat(1024 * 1024 + 1)), refused);
  assert.equal(first.read(road), allowed[road]);
  first.write(road, "module.exports = 42;\n");
  assert.equal(first.read(road), "module.exports = 42;\n");
  assert.deepEqual(second.snapshot(), allowed);
  first.dispose();
  assert.ok(!existsSync(first.root));
  assert.throws(() => first.read(road), refused);
  assert.deepEqual(second.snapshot(), allowed);
});

test("#245 reject path aliases, credentials, binary data, symlink blobs, Git links and non-commit revisions", t => {
  const { repository } = checkoutRepository(t, {
    ...allowed, "secret.txt": "Bearer private-credential-fixture", "binary": "\0data", "credentials.json": "{}", ".env": "x",
  });
  const git = (args: string[], input?: string) => pilotGit(repository, args, input).toString().trim();
  const blob = git(["hash-object", "-w", "--stdin"], "../other-project");
  git(["update-index", "--add", "--cacheinfo", "120000", blob, "link"]);
  git(["update-index", "--add", "--cacheinfo", "160000", git(["rev-parse", "HEAD"]), "submodule"]);
  const tree = git(["write-tree"]), commit = git(["commit-tree", tree, "-m", "Unsafe paths"]);
  for (const pin of [tree, blob, "HEAD", commit.slice(0, 8), commit + "^", "--help", "0".repeat(40)])
    assert.throws(() => prepareTree(repository, pin, [road]), refused);
  for (const path of ["secret.txt", "binary", ".env", "credentials.json", "link", "submodule", "missing", "src",
    "/absolute", "../file", "x/y.", "NUL", "src\\roads.cjs", "src/./roads.cjs", "src//roads.cjs", ".git/config", "*", ":all", ""])
    assert.throws(() => prepareTree(repository, commit, [path]), refused);
  for (const paths of [[], [road, road], [road, "SRC/other.cjs"]])
    assert.throws(() => prepareTree(repository, commit, paths), refused);
  mkdirSync(join(repository, "objects", "info"), { recursive: true });
  writeFileSync(join(repository, "objects", "info", "alternates"), "other-project");
  assert.throws(() => prepareTree(repository, commit, [road]), refused);
});

test("#245 changed bytes, extra metadata or hard links invalidate reads, writes and snapshots", t => {
  const { repository, commit } = checkoutRepository(t, allowed);
  const tree = prepareTree(repository, commit, Object.keys(allowed));
  t.after(tree.dispose);
  const tampered = () => {
    assert.throws(tree.snapshot, refused);
    assert.throws(() => tree.read(road), refused);
    assert.throws(() => tree.write(road, "replacement"), refused);
  };
  const file = join(tree.root, "test.cjs");
  writeFileSync(file, "other");
  tampered();
  writeFileSync(file, allowed["test.cjs"]);
  linkSync(file, join(tree.root, "..", "other"));
  tampered();
  unlinkSync(join(tree.root, "..", "other"));
  assert.deepEqual(tree.snapshot(), allowed);
  mkdirSync(join(tree.root, ".git"));
  tampered();
});
