// A verified return identifies a candidate. It cannot supply a trusted test
// result or authorise a build, publication, acceptance or deployment.
import { candidateTree, matchesCandidate, withCandidateGit } from "./candidate-git.ts";
import { permittedChange } from "./candidate-verification.ts";
import { prepareTree } from "./checkout-tree.ts";
import { REPO_NAME } from "./config.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { validLocalReturn, type LocalReturn } from "./local-return.ts";
import { fingerprint } from "./security-action-storage.ts";
import { credentialFree } from "./workbench-credential-check.ts";

export { validLocalReturn, type LocalReturn };

export type CandidateScope = {
  actor: string; claim: string; repo: string; repoId: string; base: string; edits: string[];
};
export type CandidateHost = {
  // Factory-owned object store. No contributor-supplied directory, remote,
  // credentials, refs or Git configuration are used to inspect the objects.
  repository: string;
  // Independently resolve the current repository, default head, claimant's
  // contribution and eligible evidence for that exact commit and claim.
  observe(ref: string): Omit<CandidateScope, "edits"> & LocalReturn | undefined;
};
type Refusal = { ok: false; reason: "return" | "access" | "base" | "candidate" | "evidence" | "unavailable"; current?: string };
type Result = { ok: true; commit: string; tree: string; proof: string } | Refusal;

const oid = (id: string) => typeof id === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id);

function compare(host: CandidateHost, scope: CandidateScope, input: LocalReturn): Refusal | undefined {
  const seen = host.observe(input.ref);
  if (!seen) return { ok: false, reason: "unavailable" };
  if (seen.actor !== scope.actor || seen.claim !== scope.claim || seen.repo !== scope.repo ||
      seen.repoId !== scope.repoId || seen.ref !== input.ref) return { ok: false, reason: "access" };
  if (!oid(seen.base) || !oid(seen.commit)) return { ok: false, reason: "unavailable" };
  if (seen.base !== scope.base) return { ok: false, reason: "base", current: seen.base };
  if (seen.commit !== input.commit) return { ok: false, reason: "candidate", current: seen.commit };
  if (input.evidence && input.evidence !== seen.evidence) return { ok: false, reason: "evidence" };
}

function inspect(repository: string, scope: CandidateScope, commit: string) {
  const { base, edits } = scope;
  const paths = withCandidateGit(repository, base, git => {
    if (git(["cat-file", "-t", commit]).toString().trim() !== "commit" ||
        !credentialFree(git(["cat-file", "commit", commit]))) return;
    const bytes = git(["diff-tree", "--no-commit-id", "--no-renames", "--no-ext-diff", "--no-textconv",
      "--name-only", "-r", "-z", base, commit, "--"]);
    const names = bytes.toString("utf8").split("\0");
    if (names.pop() === "" && names.length && names.every(name => edits.includes(name))) return names;
  });
  if (!paths) return;
  // Only approved text files can change. Rebuild the full tree privately
  // from the pinned parent to detect hidden edits, links and mode changes.
  const files = prepareTree(repository, commit, paths);
  try {
    const changes = files.snapshot();
    if (!permittedChange(changes, edits) ||
        !Object.values(changes).every(value => credentialFree(Buffer.from(value)))) return;
    const tree = candidateTree(repository, base, changes, edits);
    if (matchesCandidate(repository, base, tree, commit)) return tree;
  } finally { files.dispose(); }
}

export function verifyLocalCandidate(host: CandidateHost, scope: CandidateScope, input: LocalReturn): Result {
  try {
    if (!validLocalReturn(input)) return { ok: false, reason: "return" };
    if (!oid(scope.base) || scope.base.length !== input.commit.length ||
        typeof scope.repo !== "string" || !REPO_NAME.test(scope.repo) ||
        typeof scope.repoId !== "string" || !scope.repoId.trim() ||
        typeof scope.actor !== "string" || !GITHUB_LOGIN.test(scope.actor) ||
        typeof scope.claim !== "string" || !/^[a-f0-9]{64}$/.test(scope.claim) ||
        !Array.isArray(scope.edits) || !scope.edits.length || scope.edits.length > 128)
      return { ok: false, reason: "access" };
    const refusal = compare(host, scope, input);
    if (refusal) return refusal;
    const { commit } = input;
    const tree = inspect(host.repository, scope, commit);
    if (!tree) return { ok: false, reason: "candidate" };
    // A moving ref or withdrawn observation cannot complete after slow Git
    // reads. The caller also rechecks the live claim before committing.
    return compare(host, scope, input) ?? { ok: true, commit, tree,
      proof: fingerprint(["factory-local-candidate/v1", scope, input, tree]) };
  } catch { return { ok: false, reason: "unavailable" }; }
}
