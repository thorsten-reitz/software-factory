import assert from "node:assert/strict";
import { test } from "node:test";
import type { Config } from "../runner/config.ts";
import { workspaceFactsReader } from "./workspace-facts.ts";

const repo = "example/Ra";
const cfg = { repos: [repo], label: "pilot" } as Config;
const issue = (number: number, names = ["pilot"]) => ({
  number, labels: { totalCount: names.length, nodes: names.map(name => ({ name })) },
});
function page(nodes: unknown[], totalCount = nodes.length, cursor: string | null = null) {
  return { nodes, totalCount, pageInfo: { hasNextPage: cursor !== null, endCursor: cursor } };
}
function reply(issues: unknown, nameWithOwner = repo) {
  return { data: { repository: { nameWithOwner, issues } } };
}
function reader(...pages: unknown[]) {
  return workspaceFactsReader(async () => JSON.stringify(pages.shift()));
}

test("workspace facts request only open factory issues and project minimal fields across pages", async () => {
  const calls: string[][] = [];
  const read = workspaceFactsReader(async args => {
    calls.push(args);
    const data = calls.length === 1
      ? page([{ ...issue(7, ["pilot", "factory:question"]), title: "private", url: "private" }], 2, "cursor")
      : page([issue(42, ["pilot", "factory:working"])], 2);
    return JSON.stringify(reply(data, "Example/ra"));
  });
  assert.deepEqual(await read(cfg, repo), [{ number: 7, clarification: true }, { number: 42, clarification: false }]);
  assert.equal(calls.length, 2);
  for (const args of calls) {
    assert.ok(args.includes("owner=example") && args.includes("name=Ra") && args.includes("label=pilot"));
    const query = args.find(a => a.startsWith("query="))!;
    assert.match(query, /issues\(states: OPEN, labels: \[\$label\]/);
    assert.doesNotMatch(query, /title|body|comments|url|deployments|pullRequests|object\(/);
  }
  assert.ok(!calls[0].includes("after=cursor") && calls[1].includes("after=cursor"));
  assert.deepEqual(await reader(reply(page([])))(cfg, repo), []);
  await assert.rejects(read(cfg, "example/other"));
  assert.equal(calls.length, 2);
});

test("workspace facts reject partial reads, repository moves and ambiguous issue identities", async () => {
  const ok = issue(7);
  for (const bad of [
    { data: { repository: null } },
    { ...reply(page([ok])), errors: [{ message: "partial" }] },
    reply(page([ok]), "example/moved"),
    reply({ nodes: [] }),
    reply(page([null])),
    reply(page([issue(0)])),
    reply(page([issue(7, ["other"])])),
    reply(page([issue(7, ["Pilot"])])),
    reply(page([issue(7, ["pilot", "factory:working", "factory:question"])])),
    reply(page([{ ...ok, labels: { totalCount: 2, nodes: [{ name: "pilot" }] } }])),
    reply(page([ok], 2)),
    reply(page([ok], 2, "")),
  ]) await assert.rejects(reader(bad)(cfg, repo), /unavailable/);

  const start = reply(page([ok], 3, "cursor"));
  for (const next of [page([issue(8)], 2), page([issue(8)], 3, "cursor"), page([ok, issue(8)], 3)])
    await assert.rejects(reader(start, reply(next))(cfg, repo), /unavailable/);
  await assert.rejects(workspaceFactsReader(async () => { throw new Error("offline"); })(cfg, repo));
});
