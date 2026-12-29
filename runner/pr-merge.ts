// A merged PR, a Git commit and its destination ref are independent reads.
// Neither an approval nor the temporary refs/pull/<n>/merge SHA is a merge.
import { validSource } from "../admin/workspace-contribution-store.ts";
import type { CheckGet } from "./check-provider.ts";
import { validWatchBranch } from "./context-watch.ts";
import type { Change } from "./engineering-contract.ts";
import { validOrigin } from "./engineering-origin.ts";
import { fingerprint } from "./security-action-storage.ts";

type Strategy = "merge" | "squash" | "rebase" | "linear";
export type MergeObservation =
  | { state: "open" | "closed" | "unavailable" }
  | { state: "stale"; currentHead?: string; currentBase?: string }
  | { state: "merged"; strategy: Strategy; branch: string; base: string; head: string;
      commit: string; mergedAt: number; original: string };

type Side = { repo: { id: number; node_id: string; full_name: string }; sha: string; ref: string };
type Pull = {
  id: number; node_id: string; number: number; state: string; base: Side; head: Side;
  merged: boolean; merged_at: string | null; merge_commit_sha: string | null; commits: number;
};
type Commit = { sha: string; tree: string; parents: string[] };

const moved = Symbol("revision changed");
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const oid = (v: unknown, length: number): v is string =>
  typeof v === "string" && v.length === length && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v);
function verify(ok: unknown): asserts ok {
  if (!ok) throw Error("Unverified merge");
}

async function ancestry(pr: NonNullable<Change["pr"]>, tree: string, result: string, count: number, get: CheckGet) {
  const { base, head } = pr;
  const graph = new Map<string, Commit>();
  async function read(sha: string) {
    const prior = graph.get(sha);
    if (prior) return prior;
    const row = await get("/repos/" + pr.repo + "/git/commits/" + sha) as {
      sha: string; tree: { sha: string }; parents: { sha: string }[];
    };
    verify(row.sha === sha && oid(row.tree.sha, head.length) && Array.isArray(row.parents) &&
      row.parents.every(p => oid(p.sha, head.length) && p.sha !== sha));
    const commit = { sha, tree: row.tree.sha, parents: row.parents.map(p => p.sha) };
    graph.set(sha, commit);
    return commit;
  }

  const reviewed = await read(head), actual = await read(result);
  verify(reviewed.tree === tree && actual.tree === tree);
  let strategy: Strategy;
  if (actual.parents.length === 2) {
    verify(actual.parents[0] === base && actual.parents[1] === head);
    strategy = "merge";
  } else {
    // For rewritten SHAs, require complete, bounded, linear chains ending
    // at the reviewed base. A rebase must reproduce every intermediate tree.
    verify(positive(count) && count <= 32);
    async function series(commit: Commit) {
      const trees: string[] = [];
      for (;;) {
        verify(commit.parents.length === 1 && trees.length < count);
        trees.push(commit.tree);
        if (commit.parents[0] === base) return trees;
        commit = await read(commit.parents[0]);
      }
    }
    const before = await series(reviewed), after = await series(actual);
    verify(before.length === count);
    if (head === result || count === 1) {
      // An unchanged tip or a single rewritten commit cannot identify
      // which GitHub button was used. The destination is still provable.
      strategy = "linear";
    } else if (after.length === 1) {
      strategy = "squash";
    } else {
      verify(after.length === count && after.every((value, i) => before[i] === value));
      strategy = "rebase";
    }
  }
  return { strategy, graph: [...graph.values()] };
}

async function onBranch(root: string, branch: string, result: string, get: CheckGet) {
  const ref = async () => {
    const row = await get(root + "/git/ref/heads/" + branch) as {
      ref: string; object: { type: string; sha: string };
    };
    verify(row.ref === "refs/heads/" + branch && row.object.type === "commit" && oid(row.object.sha, result.length));
    return row.object.sha;
  };
  const tip = await ref();
  if (tip === result) return;
  // A later push is allowed only when GitHub still proves reachability.
  const diff = await get(root + "/compare/" + result + "..." + tip) as {
    status: string; ahead_by: number; behind_by: number; base_commit: { sha: string };
    merge_base_commit: { sha: string }; commits: { sha: string }[];
  };
  verify(diff.status === "ahead" && positive(diff.ahead_by) && diff.behind_by === 0 &&
    diff.base_commit.sha === result && diff.merge_base_commit.sha === result &&
    Array.isArray(diff.commits) && diff.commits.at(-1)?.sha === tip);
  if (await ref() !== tip) throw moved;
}

export async function observeMerge(change: Change, branch: string, get: CheckGet): Promise<MergeObservation> {
  let revision: { currentHead: string; currentBase: string } | undefined;
  try {
    const { pr, origin, candidate } = change;
    verify(pr && validSource(pr) && pr.type === "pr" && validOrigin(origin) && validWatchBranch(branch));
    const { repo, repoId, number, sourceId, base, head } = pr, { issue } = origin;
    verify(issue.repo === repo && issue.repoId === repoId && issue.number !== number && issue.sourceId !== sourceId &&
      base === origin.specification.commit && head !== base && oid(head, base.length) &&
      candidate?.commit === head && oid(candidate.tree, head.length));
    const root = "/repos/" + repo;
    async function readPull() {
      const p = await get(root + "/pulls/" + number) as Pull;
      verify(positive(p.id) && p.number === number && p.node_id === sourceId &&
        [p.base.repo, p.head.repo].every(r => r.full_name === repo && r.node_id === repoId &&
          positive(r.id) && r.id === p.base.repo.id));
      if (p.base.ref !== branch) throw moved;
      verify(oid(p.base.sha, head.length) && oid(p.head.sha, head.length));
      if (p.base.sha !== base || p.head.sha !== head) {
        revision = { currentHead: p.head.sha, currentBase: p.base.sha };
        throw moved;
      }
      return p;
    }
    const linked = await get(root + "/issues/" + issue.number) as { number: number; node_id: string; pull_request?: unknown };
    verify(linked.number === issue.number && linked.node_id === issue.sourceId && !linked.pull_request);
    const pull = await readPull();
    if (pull.merged === false && pull.merged_at === null) {
      verify(pull.state === "open" || pull.state === "closed");
      if (pull.state === "open" && pr.merge && pull.merge_commit_sha !== pr.merge) throw moved;
      return { state: pull.state };
    }
    const { merge_commit_sha: commit, merged_at: at } = pull;
    verify(pull.state === "closed" && pull.merged === true && oid(commit, head.length) && commit !== base &&
      typeof at === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(at));
    const mergedAt = Date.parse(at);
    verify(positive(mergedAt) && mergedAt <= Date.now() &&
      new Date(mergedAt).toISOString() === (at.includes(".") ? at : at.replace("Z", ".000Z")));
    const { strategy, graph } = await ancestry(pr, candidate.tree, commit, pull.commits, get);
    await onBranch(root, branch, commit, get);
    const live = await readPull();
    if (live.id !== pull.id || live.base.repo.id !== pull.base.repo.id || live.state !== "closed" ||
        live.merged !== true || live.merged_at !== at || live.merge_commit_sha !== commit || live.commits !== pull.commits)
      throw moved;
    // Subsequent branch tips, delivery edits and synthetic test commits
    // may affect decisions but cannot alter the same observed Git merge.
    const original = fingerprint(["github-merge/v1", issue, repo, repoId, number, sourceId, pull.id,
      branch, base, head, commit, mergedAt, strategy, graph]);
    return { state: "merged", strategy, branch, base, head, commit, mergedAt, original };
  } catch (error) {
    return error === moved ? { state: "stale", ...revision } : { state: "unavailable" };
  }
}
