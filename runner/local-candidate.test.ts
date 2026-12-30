import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { checkoutRepository } from "./checkout-tree-fixture.ts";
import {
  validLocalReturn, verifyLocalCandidate, type CandidateHost, type CandidateScope, type LocalReturn,
} from "./local-candidate.ts";
import { fingerprint } from "./security-action-storage.ts";
import { inventory, pilotGit } from "./workbench-release-sources.ts";

const path = "src/roads.cjs", spec = "features/roads/spec.md", hidden = "private/other.txt";
const marker = "ghp_" + "a".repeat(28);
function fixture(t: TestContext) {
  const { repository, commit: base } = checkoutRepository(t, {
    [path]: "module.exports = 1;", [spec]: "Reviewed contract", [hidden]: "PRIVATE_TEST_MARKER",
  });
  const git = (args: string[], input?: string) => pilotGit(repository, args, input).toString().trim();
  function candidate(name = path, body = "throw Error('Do not execute');", mode = "100644", message = "Road fix") {
    git(["read-tree", base]);
    git(["update-index", "--add", "--cacheinfo", mode, git(["hash-object", "-w", "--stdin"], body), name]);
    const tree = git(["write-tree"]);
    return { tree, commit: git(["commit-tree", tree, "-p", base, "-m", message]) };
  }
  const { commit, tree } = candidate();
  const scope: CandidateScope = {
    actor: "developer", claim: fingerprint("claim"), repo: "off-demo/engine", repoId: "R1", base, edits: [path],
  };
  const input = { ref: "branch:feat/roads", commit, evidence: fingerprint("authorised-local-evidence") };
  const observed = { actor: scope.actor, claim: scope.claim, repo: scope.repo, repoId: scope.repoId, base, ...input };
  const host: CandidateHost = { repository, observe: () => observed };
  const check = (submitted: LocalReturn = input) => verifyLocalCandidate(host, scope, submitted);
  return { git, candidate, repository, tree, commit, scope, observed, input, host, check };
}

test("#306 local return accepts only bounded reference data and never lets a local report supply a gate", () => {
  const commit = "a".repeat(40);
  const allowed = { ref: "pr:42", commit };
  assert.ok(validLocalReturn(allowed));
  for (const bad of [
    null, {}, { ...allowed, commit: "HEAD" }, { ...allowed, commit: commit.slice(0, 12) },
    { ...allowed, evidence: "my tests passed" }, { ...allowed, publish: true }, { ...allowed, accepted: true },
    { ...allowed, checks: { "secret-scan": "passed" } }, { ...allowed, repo: "x/y" },
    ...["branch:", "branch:--help", "branch:x/../y", "branch:feat.lock/x", "branch:HEAD",
      "branch:feat@{1}", "branch:refs/heads/main", "branch:feat/" + marker, "branch:test\ncandidate",
      "pr:-1", "pr:0", "pr:999999999999", "commit:" + "b".repeat(40), "https://example.org/pull/1"]
      .map(ref => ({ ref, commit })),
  ]) assert.equal(validLocalReturn(bad), false);
});

test("#306 verify branch, commit and PR against an independent reader and exact Git objects without touching the source", t => {
  const { git, repository, commit, tree, scope, observed, input, check } = fixture(t);
  git(["update-ref", "refs/replace/" + commit, scope.base]);
  writeFileSync(join(repository, "config"), "invalid source config\n");
  const before = inventory(repository), proofs = new Set<string>();
  for (const ref of [input.ref, "commit:" + commit, "pr:99"]) {
    observed.ref = ref;
    const verified = check({ ...input, ref });
    assert.ok(verified.ok);
    assert.deepEqual(Object.keys(verified).sort(), ["commit", "ok", "proof", "tree"]);
    assert.equal(verified.commit, commit);
    assert.equal(verified.tree, tree);
    assert.deepEqual(check({ ...input, ref }), verified);
    assert.match(verified.proof, /^[0-9a-f]{64}$/);
    proofs.add(verified.proof);
  }
  assert.equal(proofs.size, 3);
  assert.equal(inventory(repository), before);
});

test("#306 wrong owner, claim, repo or evidence, changed base, and a moving ref cannot settle a return", t => {
  const { host, input, observed, check } = fixture(t);
  for (const change of [{ actor: "different" }, { claim: fingerprint("other") }, { repo: "other/demo" },
    { repoId: "recreated" }, { ref: "pr:2" }]) {
    host.observe = () => ({ ...observed, ...change });
    assert.deepEqual(check(), { ok: false, reason: "access" });
  }
  host.observe = () => observed;
  assert.deepEqual(check({ ...input, evidence: fingerprint("forged") }), { ok: false, reason: "evidence" });
  assert.deepEqual(check({ ...input, gate: "passed" } as LocalReturn), { ok: false, reason: "return" });
  const current = "c".repeat(40);
  host.observe = () => ({ ...observed, base: current });
  assert.deepEqual(check(), { ok: false, reason: "base", current });
  let reads = 0;
  host.observe = () => ++reads === 1 ? observed : { ...observed, commit: current };
  assert.deepEqual(check(), { ok: false, reason: "candidate", current });
  host.observe = () => ({ ...observed, commit: marker });
  assert.deepEqual(check(), { ok: false, reason: "unavailable" });
  host.observe = () => { throw Error(marker); };
  assert.deepEqual(check(), { ok: false, reason: "unavailable" });
});

test("#306 an observed ref cannot smuggle unrelated edits, scanner exceptions, secrets, merges or a second parent", t => {
  const { git, candidate, input, observed, scope, check, tree } = fixture(t);
  scope.edits.push(spec);
  const other = candidate(path, "module.exports = 9;").commit;
  const pins = [
    scope.base, tree, "f".repeat(40), candidate(hidden).commit, candidate(spec).commit,
    candidate(path, "executable", "100755").commit, candidate(path, hidden, "120000").commit,
    candidate(path, marker).commit, candidate(path, "module.exports = 3;", "100644", marker).commit,
    candidate(path, "// gitleaks:allow").commit,
    git(["commit-tree", tree, "-p", other, "-m", "Wrong parent"]),
    git(["commit-tree", tree, "-p", scope.base, "-p", other, "-m", "Unexpected merge"]),
  ];
  for (const commit of pins) {
    observed.commit = commit;
    const result = check({ ...input, commit });
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_TEST_MARKER|ghp_|secret-scan|other.txt/);
  }
});
