import assert from "node:assert/strict";
import { test } from "node:test";
import { issueRevision, sameRevision } from "./issue-revision.ts";

const day = (n: number) => `2026-12-0${n}T08:00:00Z`, iso = (n: number) => new Date(day(n)).toISOString();
const node = { createdAt: day(1), lastEditedAt: null, updatedAt: day(9), content: { nodes: [] } };
const event = (n: number) => ({ content: { nodes: [{ createdAt: day(n) }] } });

test("#254 only the title, body and state of an issue move its revision", () => {
  assert.equal(issueRevision(node), iso(1));
  assert.equal(issueRevision({ ...node, updatedAt: day(8) }), iso(1)); // a comment, label or assignee
  assert.equal(issueRevision({ ...node, lastEditedAt: day(3) }), iso(3));
  assert.equal(issueRevision({ ...node, ...event(4) }), iso(4)); // renamed, closed or reopened
  assert.equal(issueRevision({ ...node, lastEditedAt: day(5), ...event(4) }), iso(5));
  assert.equal(issueRevision({ ...node, lastEditedAt: day(3), ...event(4) }), iso(4));
});

test("#254 incomplete answers from GitHub never yield an older revision", () => {
  for (const partial of [null, {}, { ...node, createdAt: null }, { ...node, createdAt: "soon" }, { ...node, lastEditedAt: undefined },
    { ...node, lastEditedAt: "soon" }, { ...node, content: null }, { ...node, content: { nodes: null } },
    { ...node, content: { nodes: [null] } }, { ...node, content: { nodes: [{}] } },
    { ...node, content: { nodes: [{ createdAt: day(2) }, { createdAt: day(3) }] } }])
    assert.equal(issueRevision(partial), undefined, JSON.stringify(partial));
});

test("#254 a revision saved with the former update time stays valid until the content changes", () => {
  assert.equal(sameRevision("issue", iso(2), iso(2)), true);
  assert.equal(sameRevision("issue", iso(4), iso(2)), true);
  assert.equal(sameRevision("issue", iso(2), iso(4)), false);
  assert.equal(sameRevision("pr", "b".repeat(40), "a".repeat(40)), false);
  assert.equal(sameRevision("issue", iso(2), undefined), false);
  assert.equal(sameRevision("issue", undefined, iso(2)), false);
});
