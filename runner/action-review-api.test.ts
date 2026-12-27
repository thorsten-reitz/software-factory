import assert from "node:assert/strict";
import { test } from "node:test";
import { createHandler } from "../admin/main.ts";
import { historyScope } from "../admin/workspace-links.ts";
import type { WorkItem } from "../admin/workspace-queue.ts";
import { reviewFixture } from "./action-review-fixture.ts";
import type { ReviewProvider, ReviewView } from "./action-reviews.ts";
import { adoptionFixture, a, b, repo } from "./security-adoption-fixture.ts";

function client(handle: (req: Request) => Promise<Response>, revision: string, login = "owner") {
  const origin = "https://factory.example.org";
  const scope = historyScope(login, revision);
  const get = (suffix = "") => handle(new Request(origin + "/workspace/work?revision=" + revision + suffix,
    { headers: { "x-forwarded-user": login } }));
  async function read(suffix = "") {
    const res = await get(suffix);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    return res.json();
  }
  const rows = async (): Promise<WorkItem[]> => (await read()).items.filter((item: WorkItem) => item.reason === "approval");
  const panel = async (ref: string) => (await read("&ref=" + ref)).selection;
  function send(ref: string, token: string, choice = "approve", options: {
    body?: string; headers?: Record<string, string>; query?: string;
  } = {}) {
    const url = origin + "/workspace/review?" + new URLSearchParams({ revision, scope, ref }) + (options.query ?? "");
    return handle(new Request(url, { method: "POST", headers: {
      "x-forwarded-user": login, "content-type": "application/json", "x-csrf-token": token, origin, ...options.headers,
    }, body: options.body ?? JSON.stringify({ choice }) }));
  }
  return { get, rows, panel, send };
}

test("#181 My Work lists a decision without its payload and binds the choice to an eligible reviewer and item", async t => {
  const f = await reviewFixture(t);
  const c = client(f.handle, f.revision);
  const rows = await c.rows();
  const row = rows.find(r => r.approval === "exact" && r.number === 42)!;
  assert.equal(row.group, "decisions");
  assert.deepEqual(row.projects, [a]);
  assert.doesNotMatch(JSON.stringify(rows), /payload|reference|session-42|approve|OFF_CUSTOMER_SENTINEL/);
  const { ref } = row.contexts[0];
  const { review, item, source } = await c.panel(ref);
  assert.equal(source, "review");
  assert.equal(item.key, row.key);
  assert.equal(review.kind, "exact");
  assert.equal(review.status, "pending");
  assert.equal(review.reference, undefined);
  assert.equal(review.id, undefined);
  assert.match(review.approve, /^[a-f0-9]{64}$/);
  assert.notEqual(review.approve, review.refuse);
  assert.equal(review.payload, "OFF network check complete.\n");
  assert.equal(review.visibility, "private");
  assert.equal(review.audience, "engine-team");
  for (const name of ["auditor", "contributor", "author"]) {
    const other = client(f.handle, f.revision, name);
    assert.deepEqual(await other.rows(), []);
    assert.equal((await other.get("&ref=" + ref)).status, 404);
    assert.equal((await other.send(ref, review.approve)).status, 404);
  }
  const visible = f.host.visible;
  f.host.visible = (login, source) => login !== "owner" && visible(login, source);
  assert.equal((await c.get("&ref=" + ref)).status, 404);
  assert.equal((await c.send(ref, review.approve)).status, 404);
  f.host.visible = visible;
  assert.equal((await c.send(ref, review.refuse)).status, 403);
  assert.equal((await c.send(ref, review.approve, "refuse")).status, 403);
  for (const headers of [{ origin: "https://elsewhere.example" }, { "content-type": "text/plain" }, { "x-csrf-token": "" }])
    assert.equal((await c.send(ref, review.approve, "approve", { headers })).status, 403);
  for (const body of ['{"approved":true}', '{"choice":"approve","choice":"refuse"}',
    '{"choice":"approve","audience":"public"}', '{"choice":"approve","owner":"owner"}', "x".repeat(200)])
    assert.equal((await c.send(ref, review.approve, "approve", { body })).status, 403);
  for (const query of ["&ref=" + ref, "&recipient=public", "&scope=elsewhere"])
    assert.equal((await c.send(ref, review.approve, "approve", { query })).status, 404);
  assert.equal((await c.panel(ref)).review.status, "pending");

  // Treat the first response as lost. A second click cannot enqueue a new
  // decision. Only processing on the host makes an approval effective.
  const clicks = await Promise.all([c.send(ref, review.approve), c.send(ref, review.approve)]);
  assert.deepEqual(clicks.map(r => r.status).sort(), [202, 412]);
  assert.equal((await c.panel(ref)).review.status, "submitted");
  assert.ok(!(await c.rows()).some(r => r.key === row.key));
  f.process();
  const result = (await c.panel(ref)).review;
  assert.equal(result.status, "approved");
  assert.equal(result.approve, undefined);
  assert.equal(result.refuse, undefined);
  assert.equal((await c.send(ref, review.refuse, "refuse")).status, 412);
  assert.deepEqual(f.agent.receipts(), []);
  assert.equal((await f.agent.dispatch(f.key)).status, "allow");
  assert.equal(f.agent.receipts().length, 1);
  assert.equal((await c.panel(ref)).review.status, "confirmed");
});

test("#181 refusal resolves from the bookmark and the same review no longer prompts", async t => {
  const f = await reviewFixture(t);
  const c = client(f.handle, f.revision);
  const item = (await c.rows()).find(r => r.approval === "exact")!;
  const { ref } = item.contexts[0];
  const { review } = await c.panel(ref);
  assert.equal((await c.send(ref, review.refuse, "refuse")).status, 202);
  f.process();
  assert.equal((await c.panel(ref)).review.status, "refused");
  assert.equal((await f.agent.dispatch(f.key)).status, "deny");
  assert.deepEqual(f.agent.receipts(), []);
  assert.ok(!(await c.rows()).some(r => r.key === item.key));
  assert.equal((await c.send(ref, review.approve)).status, 412);
});

test("#181 a changed audience removes the confirmation and does not disclose replacement content", async t => {
  const f = await reviewFixture(t);
  const c = client(f.handle, f.revision);
  const item = (await c.rows()).find(r => r.approval === "exact")!;
  const { ref } = item.contexts[0];
  const { review } = await c.panel(ref);
  f.facts.target!.audience = "different-readers";
  assert.equal((await c.send(ref, review.approve)).status, 412);
  const changed = (await c.panel(ref)).review;
  assert.ok(["blocked", "stale"].includes(changed.status));
  assert.equal(changed.payload, undefined);
  assert.equal(changed.approve, undefined);
  assert.ok(!(await c.rows()).some(r => r.key === item.key));
});

test("#181 blocked and expired bookmarks are read-only and do not reveal the earlier proposal", async t => {
  const f = await reviewFixture(t);
  const c = client(f.handle, f.revision);
  const { ref } = (await c.rows()).find(r => r.approval === "exact")!.contexts[0];
  const { review } = await c.panel(ref);
  const visible = f.host.visible;
  f.host.visible = () => false;
  for (const status of ["blocked", "expired"]) {
    if (status === "expired") {
      f.host.visible = visible;
      f.host.now = () => review.expiresAt;
    }
    const current = (await c.panel(ref)).review;
    assert.equal(current.status, status);
    assert.equal(current.payload, undefined);
    assert.equal(current.approve, undefined);
    assert.equal((await c.send(ref, review.approve)).status, 412);
    assert.deepEqual(await c.rows(), []);
  }
  assert.deepEqual(f.agent.receipts(), []);
});

test("#181 reviewers with two projects get distinct decisions despite duplicate rows and a repository outage", async t => {
  const f = adoptionFixture(t);
  const entries = [a, b].map(project => ({
    id: project === a ? "a".repeat(64) : "b".repeat(64), project, issue: 42,
    kind: "session" as const, status: "pending" as const, at: f.now(),
  }));
  let reference = "c".repeat(64);
  const received: string[] = [];
  const reviews: ReviewProvider = {
    list: (_, target) => target === repo ? [...entries, ...entries] : [],
    detail(_, target, issue, id) {
      const entry = entries.find(r => r.id === id && r.issue === issue);
      if (target === repo && entry) return { ...entry, repo, reference } as ReviewView;
    },
    submit(_, __, ___, id) { received.push(id); return true; },
  };
  const handle = createHandler(() => f.cfg, undefined, async () => [], {
    read: async () => { throw Error("GitHub unavailable"); }, reviews,
  });
  const c = client(handle, f.revision);
  const rows = await c.rows();
  assert.equal(rows.length, 2);
  const engine = rows.find(r => r.projects[0] === a)!.contexts[0].ref;
  const portal = rows.find(r => r.projects[0] === b)!.contexts[0].ref;
  const partial = client(handle, f.revision, "partial");
  assert.deepEqual(await partial.rows(), []);
  assert.equal((await partial.get("&ref=" + engine)).status, 404);
  const { approve } = (await c.panel(engine)).review;
  const second = client(handle, f.revision, "author");
  assert.equal((await second.send(engine, approve)).status, 403);
  assert.equal((await c.send(portal, approve)).status, 403);
  reference = "d".repeat(64);
  assert.equal((await c.send(engine, approve)).status, 403);
  assert.deepEqual(received, []);
  assert.equal((await c.send(engine, (await c.panel(engine)).review.approve)).status, 202);
  assert.deepEqual(received, [entries[0].id]);
});
