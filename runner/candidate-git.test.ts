import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { candidateTree, matchesCandidate } from "./candidate-git.ts";
import { checkoutRepository } from "./checkout-tree-fixture.ts";
import { inventory, pilotGit } from "./workbench-release-sources.ts";

const path = "src/roads.cjs", testPath = "tests/run", other = "private/other.txt";
const base = { [path]: "module.exports = 1;", [testPath]: "test", [other]: "PRIVATE", ".env": "PRIVATE" };
const patch = { [path]: "module.exports = 2;\n", [testPath]: "verify Straße\n" };
const allowed = Object.keys(patch);

test("#246 compute the complete Git tree privately, preserve unselected paths and modes, and match exactly one parent", t => {
  const { repository, commit } = checkoutRepository(t, base);
  const git = (args: string[], input?: string) => pilotGit(repository, args, input).toString().trim();
  const update = (name: string, content: string, mode: string) =>
    git(["update-index", "--cacheinfo", mode, git(["hash-object", "-w", "--stdin"], content), name]);
  update(testPath, base[testPath], "100755");
  const parent = git(["commit-tree", git(["write-tree"]), "-p", commit, "-m", "Parent"]);
  const initial = inventory(repository);
  const tree = candidateTree(repository, parent, patch, allowed);
  assert.equal(inventory(repository), initial);
  for (const name of allowed) update(name, patch[name], name === testPath ? "100755" : "100644");
  assert.equal(tree, git(["write-tree"]));

  const exact = git(["commit-tree", tree, "-p", parent, "-m", "Expected"]);
  const merge = git(["commit-tree", tree, "-p", parent, "-p", commit, "-m", "Unexpected parent"]);
  const wrong = git(["commit-tree", tree, "-p", commit, "-m", "Different parent"]);
  update(other, "Unrelated change", "100644");
  const modified = git(["commit-tree", git(["write-tree"]), "-p", parent, "-m", "Changed after verification"]);
  git(["update-ref", "refs/replace/" + modified, exact]);
  git(["update-ref", "refs/replace/" + parent, wrong]);
  git(["update-ref", "refs/heads/main", modified]);
  writeFileSync(join(repository, "config"), "unreadable repository config\n");
  const before = inventory(repository);
  assert.equal(candidateTree(repository, parent, patch, allowed), tree);
  assert.ok(matchesCandidate(repository, parent, tree, exact));
  for (const pin of [merge, wrong, modified, tree, "HEAD", exact.slice(0, 12), "f".repeat(40)])
    assert.ok(!matchesCandidate(repository, parent, tree, pin));
  assert.ok(!matchesCandidate(repository, parent, "b".repeat(40), exact));
  assert.ok(!matchesCandidate(repository, "HEAD", tree, exact));
  assert.equal(inventory(repository), before);
});

test("#246 reject unrelated, unsafe, empty and no-op changes before freezing the candidate", t => {
  const { repository, commit } = checkoutRepository(t, base);
  const git = (args: string[], input?: string) => pilotGit(repository, args, input).toString().trim();
  git(["update-index", "--add", "--cacheinfo", "120000", git(["hash-object", "-w", "--stdin"], other), "link"]);
  const parent = git(["commit-tree", git(["write-tree"]), "-p", commit, "-m", "Unsafe link"]);
  const before = inventory(repository);
  const refused = /Candidate tree unavailable/;
  for (const changes of [{}, { [path]: base[path] }, { ...patch, [other]: "extra" }, { [path]: "\0" }])
    assert.throws(() => candidateTree(repository, parent, changes, allowed), refused);
  for (const name of ["link", "missing", ".env", "src/../../outside"])
    assert.throws(() => candidateTree(repository, parent, { [name]: "unsafe" }, [name]), refused);
  assert.throws(() => candidateTree(repository, "HEAD", patch, allowed), refused);
  assert.equal(inventory(repository), before);
});
