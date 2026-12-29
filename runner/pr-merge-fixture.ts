import type { CheckGet } from "./check-provider.ts";
import type { Change } from "./engineering-contract.ts";
import type { MergeObservation } from "./pr-merge.ts";

type Strategy = Extract<MergeObservation, { state: "merged" }>["strategy"];

// Recorded responses for the same repository and PR as actionFixture.
export function mergeFixture(change: Change, branch = "main", strategy: Strategy = "merge") {
  const { pr, origin: { issue }, candidate } = change;
  if (!pr || !candidate?.tree) throw Error("Expected a published candidate");
  const root = "/repos/" + pr.repo, size = pr.head.length;
  const repo = { id: 4001, node_id: pr.repoId, full_name: pr.repo };
  const commit = "e".repeat(size), mergedAt = Date.now() - 1000;
  const first = "1".repeat(size), rewritten = "2".repeat(size), tree = "3".repeat(size);
  const pull = {
    id: 2001, node_id: pr.sourceId, number: pr.number, state: "closed", merged: true,
    user: { login: "builder", node_id: "U-BUILDER", type: "User", id: 7001 },
    merge_commit_sha: commit as string | null, merged_at: new Date(mergedAt).toISOString() as string | null,
    commits: strategy === "linear" ? 1 : 2,
    head: { repo, sha: pr.head, ref: "factory/" + issue.number }, base: { repo, sha: pr.base, ref: branch },
  };
  const ref = { ref: "refs/heads/" + branch, object: { type: "commit", sha: commit } };
  const linked = { number: issue.number, node_id: issue.sourceId };
  const responses = new Map<string, unknown>([
    [root + "/pulls/" + pr.number, pull], [root + "/issues/" + issue.number, linked],
    [root + "/git/ref/heads/" + branch, ref],
  ]);
  function object(sha: string, tree: string, ...parents: string[]) {
    const data = { sha, tree: { sha: tree }, parents: parents.map(sha => ({ sha })) };
    responses.set(root + "/git/commits/" + sha, data);
    return data;
  }
  const head = object(pr.head, candidate.tree, pull.commits === 1 ? pr.base : first);
  const parents = strategy === "merge" ? [pr.base, pr.head] : [strategy === "rebase" ? rewritten : pr.base];
  const result = object(commit, candidate.tree, ...parents);
  if (pull.commits > 1) object(first, tree, pr.base);
  if (strategy === "rebase") object(rewritten, tree, pr.base);
  function advance() {
    const tip = "f".repeat(size);
    ref.object.sha = tip;
    const diff = { status: "ahead", ahead_by: 1, behind_by: 0, base_commit: { sha: commit },
      merge_base_commit: { sha: commit }, commits: [{ sha: tip }] };
    responses.set(root + "/compare/" + commit + "..." + tip, diff);
    return diff;
  }
  const get: CheckGet = async path => {
    if (!responses.has(path)) throw Error("Unrecorded GET");
    return structuredClone(responses.get(path));
  };
  return { pull, get, responses, commit, mergedAt, linked, ref, result, head, root, advance };
}
