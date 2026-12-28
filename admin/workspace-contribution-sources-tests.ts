import assert from "node:assert/strict";
import { test } from "node:test";
import type { Config } from "../runner/config.ts";
import { REVISION_FIELDS } from "../runner/issue-revision.ts";
import { githubTarget } from "../runner/shell.ts";
import { contributionSources } from "./workspace-contribution-sources.ts";

const repo = "OFF-Demo/R", repository = { nameWithOwner: repo.toLowerCase(), id: "R_1" };
const cfg = { repos: [repo], label: "factory" } as Config;
const at = "2026-12-27T09:21:10.000Z", sha = "a".repeat(40);
const issue = (number: number) => ({
  __typename: "Issue", number, repository, id: "I_" + number, title: "Road " + number,
  state: "OPEN", createdAt: at, lastEditedAt: null, content: { nodes: [] }, issueDependenciesSummary: { totalBlockedBy: 0 },
});
const pr = { __typename: "PullRequest", number: 8, repository, id: "PR_8", title: "Review", headRefOid: sha, pullState: "MERGED" };
const result = (fields: object, errors?: object[]) => JSON.stringify({ data: { repository: { ...repository, ...fields } }, errors });
const page = (nodes: unknown[], hasNextPage = false) => ({ nodes, pageInfo: { hasNextPage } });

test("#204 document lookup recognises completed issues and rejects partial label data", async () => {
  const read = (names: string[], totalCount = names.length) => contributionSources(cfg, repo, [7], async args => {
    const query = args.find(s => s.startsWith("query="))!;
    assert.match(query, /labels\(first: 100\)/);
    assert.doesNotMatch(query.replaceAll(REVISION_FIELDS, ""), /mutation|timeline|comments|body/);
    return result({ item0: { ...issue(7), labels: { totalCount, nodes: names.map(name => ({ name })) } } });
  }, false, true);
  assert.equal((await read(["factory", "factory:done"])).sources[0].terminal, "completed");
  assert.equal((await read([])).sources[0].terminal, undefined);
  assert.deepEqual(await read(["factory"], 2), { incomplete: true, sources: [] });
});

test("#194 current and historical sources share a typed, repository-bound lookup without queue or history scans", async () => {
  const requests: string[][] = [];
  const read = await contributionSources(cfg, repo, [7, 8, 7, 4], async args => {
    requests.push(args);
    return result({ item0: { ...issue(7), state: "CLOSED" }, item1: pr, item2: issue(4) });
  });
  assert.equal(requests.length, 1);
  const [args] = requests;
  assert.equal(githubTarget(args), repo);
  assert.deepEqual(args.slice(0, 2), ["api", "graphql"]);
  assert.deepEqual(args.filter(s => /^n\d+=/.test(s)), ["n0=7", "n1=8", "n2=4"]);
  const query = args.find(s => s.startsWith("query="))!;
  assert.equal(query.match(/issueOrPullRequest\(/g)?.length, 3);
  assert.match(query, /repository \{ id nameWithOwner \}/);
  assert.doesNotMatch(query.replaceAll(REVISION_FIELDS, ""), /mutation|timeline|body|comments|assignees|reviewRequests|issues\(|pullRequests\(/i);
  assert.deepEqual(read, { incomplete: false, sources: [
    { repo, repoId: "R_1", number: 7, type: "issue", title: "Road 7", sourceId: "I_7", sourceRevision: at, terminal: "closed" },
    { repo, repoId: "R_1", number: 8, type: "pr", title: "Review", sourceId: "PR_8", sourceRevision: sha, terminal: "merged" },
    { repo, repoId: "R_1", number: 4, type: "issue", title: "Road 4", sourceId: "I_4", sourceRevision: at },
  ] });
});

test("#196 only session lookups request the creation and last transfer dates in the same batch", async () => {
  const createdAt = "2024-01-01T00:00:00Z";
  const probe = async (transfers: unknown, since = "2019-01-01T00:00:00Z") => {
    const { sources } = await contributionSources(cfg, repo, [7, 8], async args => {
      const query = args.at(-1)!;
      assert.match(query, /timelineItems\(itemTypes: \[TRANSFERRED_EVENT\], last: 1\)/);
      assert.match(query, /on TransferredEvent \{ createdAt \}/);
      assert.doesNotMatch(query, /previousRepository|actor|body|comments/);
      return result({ createdAt: since, item0: { ...issue(7), createdAt, transfers }, item1: pr });
    }, true);
    assert.equal(sources.length, 2);
    assert.equal(sources[1].issueSince, undefined);
    return sources[0].issueSince;
  };
  const original = { pageCount: 0, nodes: [] };
  assert.equal(await probe(original), new Date(createdAt).toISOString());
  assert.equal(await probe({ pageCount: 1, nodes: [{ createdAt: at }] }), at);
  assert.equal(await probe(original, at), undefined);
  for (const invalid of [null, {}, { pageCount: 1, nodes: [] }, { pageCount: 1, nodes: [null] },
    { pageCount: 1, nodes: [{ createdAt: "2023-01-01T00:00:00Z" }] }])
    assert.equal(await probe(invalid), undefined);
});

test("#194 recent selection is bounded, redacted and independent from other repository data", async () => {
  const queries: string[] = [];
  const read = await contributionSources(cfg, repo, undefined, async args => {
    queries.push(args.join(" "));
    return result({
      issues: page([{ ...issue(4), title: "Other/Private#51" }, { ...issue(7), title: "Private blocker",
        issueDependenciesSummary: { totalBlockedBy: 1 } }], true),
      pullRequests: page([{ ...pr, title: "Review @other" }]),
    });
  });
  assert.equal(queries.length, 1);
  assert.match(queries[0], /issues\(first: 25/);
  assert.match(queries[0], /pullRequests\(first: 25/);
  assert.doesNotMatch(queries[0].replaceAll(REVISION_FIELDS, ""), /mutation|cursor|search\(|comments|body|assignees|timeline/i);
  assert.equal(read.incomplete, true);
  assert.deepEqual(read.sources.map(s => s.title), [repo + "#4", repo + "#7", repo + "#8"]);
  assert.doesNotMatch(JSON.stringify(read), /other|private|blocker/i);
  let calls = 0;
  const unexpected = async () => { calls++; return result({}); };
  assert.deepEqual(await contributionSources(cfg, repo, [], unexpected), { sources: [], incomplete: false });
  await assert.rejects(contributionSources(cfg, "unlisted/repo", [7], unexpected));
  for (const n of [0, -1, 1.5, 2 ** 31]) await assert.rejects(contributionSources(cfg, repo, [n], unexpected));
  assert.equal(calls, 0);
});

test("#194 unavailable, ambiguous and transferred targets cannot replace an authorised source", async () => {
  const read = (fields: object, errors?: object[]) =>
    contributionSources(cfg, repo, [7, 8], async () => result({ item0: issue(7), item1: pr, ...fields }, errors));
  for (const invalid of [
    { id: undefined }, { id: "bad id" }, { createdAt: "bad date" }, { lastEditedAt: undefined }, { content: null }, { __typename: "Discussion" }, { state: "MERGED" },
    { number: 9 }, { repository: null }, { repository: { ...repository, id: "R_2" } },
    { repository: { ...repository, nameWithOwner: "different/repo" } },
  ]) {
    const partial = await read({ item0: { ...issue(7), ...invalid } });
    assert.equal(partial.incomplete, true);
    assert.deepEqual(partial.sources.map(s => s.number), [8]);
  }
  assert.deepEqual((await read({ item1: { ...pr, headRefOid: null } })).sources.map(s => s.number), [7]);
  for (const mismatch of [{ nameWithOwner: "different/repo" }, { id: null }])
    assert.deepEqual(await read(mismatch), { sources: [], incomplete: true });
  const missing = await read({ item0: null }, [{ type: "NOT_FOUND", path: ["repository", "item0"] }]);
  assert.deepEqual(missing.sources.map(s => s.number), [8]);
  assert.equal(missing.incomplete, false);
  let attempts = 0;
  const retried = await contributionSources(cfg, repo, [7, 8, 4], async args => {
    if (++attempts === 1) throw new Error("gh: Could not resolve to an issue or pull request with the number of 7."); // as GitHub words it
    assert.deepEqual(args.filter(s => /^n\d+=/.test(s)), ["n0=8", "n1=4"]);
    return result({ item0: pr, item1: issue(4) });
  });
  assert.deepEqual(retried.sources.map(s => s.number), [8, 4]);
  assert.equal(attempts, 2);
  const partial = await read({}, [{ type: "FORBIDDEN", message: "private", path: ["repository", "item1"] }]);
  assert.equal(partial.incomplete, true);
  assert.deepEqual(partial.sources.map(s => s.number), [7]);
  assert.deepEqual(await read({}, [{ type: "RATE_LIMITED" }]), { sources: [], incomplete: true });
});

test("#194 batch counts follow distinct numbers, with unrelated results preserved during an outage", async () => {
  const numbers = Array.from({ length: 52 }, (_, i) => i + 1);
  for (const failure of [null, JSON.stringify({ data: null, errors: [{ type: "RATE_LIMITED" }] })]) {
    const calls: number[][] = [];
    const read = await contributionSources(cfg, repo, [...numbers, ...numbers], async args => {
      const requested = args.filter(s => /^n\d+=/.test(s)).map(s => Number(s.split("=")[1]));
      calls.push(requested);
      if (calls.length === 2) {
        if (failure === null) throw new Error("private transport failure");
        return failure;
      }
      return result(Object.fromEntries(requested.map((n, i) => ["item" + i, issue(n)])));
    });
    assert.deepEqual(calls.map(batch => batch.length), [25, 25, 2]);
    assert.equal(read.incomplete, true);
    assert.deepEqual(read.sources.map(s => s.number), [...numbers.slice(0, 25), 51, 52]);
    assert.doesNotMatch(JSON.stringify(read), /private|failure|RATE_LIMITED/);
  }
  let count = 0;
  const reused = await contributionSources(cfg, repo, numbers, async () =>
    result({ id: ++count === 1 ? repository.id : "R_2", item0: issue(1) }));
  assert.deepEqual(reused, { sources: [], incomplete: true });
});
