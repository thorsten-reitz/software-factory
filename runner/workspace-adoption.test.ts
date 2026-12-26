import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import { historyScope } from "../admin/workspace-links.ts";
import { adoption } from "./security-adoption.ts";
import { a, b, c, ra, rb, repo, adoptionFixture, disclosure } from "./security-adoption-fixture.ts";

const origin = "https://factory.example.org";
const privateData = /private-purpose|private-queue-reference|private-audience|PRIVATE-ROAD-RULE|example:disclosure-decisions|person-[12]|fictional-reader|fictional\/distribution|BEGIN PUBLIC KEY/;

async function setup(t: TestContext) {
  const f = adoptionFixture(t);
  const first = await f.stage();
  const sample = disclosure(first);
  const settings = { strict: false, fail: false };
  const load = () => {
    const cfg = f.load();
    if (settings.strict) delete cfg.policySources!.service.allowAuthorSignoff;
    return cfg;
  };
  const options = { now: f.now, samples: () => {
    if (settings.fail) throw new Error("private-audience");
    return [sample];
  } };
  const handle = createHandler(load, undefined, async () => [], undefined, undefined, options);
  const host = adoption(load, options);
  const path = (login = "owner", project = a, revision = f.revision) =>
    "/workspace/adoption?" + new URLSearchParams({ project, revision, scope: historyScope(login, revision) });
  async function request(login: string, path: string, expected: number, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (login) headers.set("x-forwarded-user", login);
    const response = await handle(new Request(origin + path, { ...init, headers }));
    assert.equal(response.status, expected);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.text();
    assert.doesNotMatch(body, privateData);
    if (login === "partial") for (const hidden of [repo, rb, b]) assert.ok(!body.includes(hidden));
    return body;
  }
  const review = async (login = "owner", project = a) =>
    JSON.parse(await request(login, path(login, project), 200));
  const post = (view: { token: string; review: string }, decision = "approve") => ({
    method: "POST", headers: { origin, "content-type": "application/json", "x-csrf-token": view.token },
    body: JSON.stringify({ decision, review: view.review }),
  });
  return { ...f, first, sample, settings, host, path, request, review, post };
}

test("#167 Projects offers a named review only to owners of managed projects and scopes every direct read", async t => {
  const { request, path, review, post, first } = await setup(t);
  const projects = "/workspace?view=projects";
  const html = await request("owner", projects, 200);
  assert.equal(html.match(/class="adoption-open"/g)?.length, 2);
  assert.match(html, /aria-label="Review security policy [^"]*off-engine"/);
  assert.match(html, /src="\/workspace\/adoption.js"/);
  assert.ok(!html.includes(first.commit));
  assert.doesNotMatch(await request("owner", "/workspace?view=work", 200), /adoption-open|adoption\.js/);
  const limited = await request("partial", projects + "&lang=de&theme=navy", 200);
  assert.equal(limited.match(/class="adoption-open"/g)?.length, 1);
  assert.match(limited, /aria-label="Sicherheitsrichtlinie prüfen [^"]*off-engine"/);
  const script = await request("owner", "/workspace/adoption.js", 200);
  assert.doesNotThrow(() => new Function(script));
  for (const role of ["auditor", "contributor"])
    assert.doesNotMatch(await request(role, projects, 200), /adoption-open|adoption\.js/);

  const full = await review();
  assert.equal(full.candidate, first.commit);
  assert.ok(!full.impact.hidden && full.impact.complete);
  assert.ok(full.impact.rows.some((r: { repo: string }) => r.repo === repo));
  assert.ok(!JSON.stringify(full).includes(rb));
  const partial = await review("partial");
  assert.ok(partial.impact.hidden && partial.impact.complete);
  assert.ok(partial.impact.rows.some((r: { repo: string }) => r.repo === ra));
  assert.equal((await review("owner", c)).status, "none");
  for (const login of ["", "operator", "auditor", "contributor", "unknown", "partial"]) {
    const url = path(login, b);
    await request(login, url, 403);
    await request(login, url, 403, post(full));
  }
});

test("#167 decisions bind the signed-in owner, project, origin, CSRF proof and current workspace revision", async t => {
  const { request, path, review, post, publish, draft, host } = await setup(t);
  const owner = await review();
  const peer = await review("author");
  const other = await review("owner", b);
  const init = post(owner);
  await request("author", path(), 409);
  await request("author", path("author"), 403, init);
  await request("author", path("author"), 412, post({ ...peer, review: owner.review }));
  await request("owner", path("owner", b), 403, init);
  await request("owner", path("owner", b), 412, post({ ...other, review: owner.review }));
  for (const changes of [{ origin: "" }, { origin: "https://other.invalid" }, { "x-csrf-token": "" }])
    await request("owner", path(), 403, { ...init, headers: { ...init.headers, ...changes } });
  await request("owner", path(), 403, { method: "PUT" });
  await request("owner", path(), 400, { ...init, headers: { ...init.headers, "content-type": "text/plain" } });
  for (const suffix of ["&project=" + a, "&login=owner", "&source=service", "&decision=approve"])
    await request("owner", path() + suffix, 400);
  for (const body of ["{", "x".repeat(513), post(owner, "activate").body,
    JSON.stringify({ ...JSON.parse(init.body), candidate: owner.candidate })])
    await request("owner", path(), 400, { ...init, body });
  draft.memberships = draft.memberships.filter(m => m.login !== "author");
  publish();
  await request("owner", path(), 409, init);
  await request("author", path("author"), 403, post(peer));
  assert.deepEqual(host.history(a), []);
  assert.deepEqual(host.history(b), []);
});

test("#167 stricter settings, unavailable input, changed material or a new candidate stop confirmation", async t => {
  const { request, path, review, post, settings, sample, stage, host } = await setup(t);
  const initial = await review();
  settings.strict = true;
  const strict = await review();
  assert.equal(strict.status, "identity-required");
  assert.ok(!strict.token && !strict.review);
  await request("owner", path(), 403, post(initial));
  settings.strict = false;
  settings.fail = true;
  for (const init of [{}, post(initial)]) {
    const raw = await request("owner", path(), 503, init);
    assert.deepEqual(JSON.parse(raw), { error: "unavailable" });
  }
  settings.fail = false;
  sample.inputs.audience = "another-group";
  await request("owner", path(), 412, post(initial));
  const updated = await review();
  assert.notEqual(updated.review, initial.review);
  sample.inputs.audience = "";
  const incomplete = await review();
  assert.equal(incomplete.status, "incomplete");
  assert.ok(!incomplete.token && !incomplete.review);
  sample.inputs.audience = "another-group";
  await stage({ restricted: true });
  await request("owner", path(), 412, post(updated));
  assert.deepEqual(host.history(a), []);
});

test("#167 after an uncertain response read the confirmed decision and never double-count or reverse it", async t => {
  const { request, path, review, post, host, stage } = await setup(t);
  const approval = post(await review());
  // Discard the first reply as if it had been lost in transit.
  await request("owner", path(), 200, approval);
  const pending = await review();
  assert.equal(pending.status, "pending");
  assert.ok(pending.correlation && !pending.review && !pending.token);
  await request("owner", path(), 412, approval);
  assert.equal(host.history(a).length, 1);
  const other = path("owner", b);
  const proposal = await review("owner", b);
  await request("owner", other, 200, post(proposal, "refuse"));
  await request("owner", other, 412, post(proposal));
  assert.equal(host.history(b).length, 1);
  assert.equal(host.apply().activated, 1);
  const active = await review();
  assert.equal(active.status, "active");
  assert.equal(active.correlation, pending.correlation);
  const refused = await review("author", b);
  assert.equal(refused.status, "refused");
  assert.ok(!refused.review && !refused.token);
  await stage({ restricted: true });
  assert.equal((await review("author", b)).status, "review");
});

test("#174 scoped project setup, Security and My Work agree on the automatic decision", async t => {
  const f = adoptionFixture(t, { experiments: true });
  await f.stage({ projects: [b] });
  await f.stage({ automatic: true, restricted: true });
  const host = adoption(f.load);
  const handle = createHandler(f.load, undefined, async () => [], { read: async () => [], historical: async () => null });
  const get = async (login: string, route: string, expected = 200) => {
    const response = await handle(new Request(origin + "/workspace/" + route, { headers: { "x-forwarded-user": login } }));
    assert.equal(response.status, expected);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const raw = await response.text();
    assert.doesNotMatch(raw, privateData);
    assert.doesNotMatch(raw, /policyFacts|customerObligations|allowedData|experimentRule|requiresProfile/);
    if (login === "partial") for (const hidden of [repo, rb, b, c]) assert.ok(!raw.includes(hidden));
    return JSON.parse(raw);
  };
  const path = (login: string) => new URLSearchParams({
    project: a, revision: f.revision, scope: historyScope(login, f.revision),
  });
  const project = async (login: string) => (await get(login, "projects?project=" + a)).projects[0].baseline;
  assert.equal((await project("partial")).status, "automatic-pending");
  assert.equal(host.history(a).length, 0);
  assert.equal(host.apply().activated, 2);
  for (const login of ["owner", "contributor", "auditor", "partial"]) {
    const summary = await project(login);
    assert.equal(summary.status, "automatic");
    assert.ok(Number.isSafeInteger(summary.at) && summary.checkedAt >= summary.at);
    assert.doesNotMatch(JSON.stringify(summary), /author|reviewer|correlation|token|review|commit|digest/);
    const inspect = "security?" + path(login) + "&repo=";
    const personal = await get(login, inspect + ra);
    assert.ok(personal.actions[0].projects[0].automatic && personal.actions[0].projects[0].current);
    assert.equal(personal.actions[0].sharedHold, false);
    const preview = await get(login, inspect + ra + "&preview=1");
    assert.ok(preview.actions[0].projects[0].automatic && !preview.actions[0].projects[0].current);
    assert.ok(!preview.actions[0].reasons.includes("owner-approval-required"));
    const shared = await get(login, inspect + repo, login === "partial" ? 404 : 200);
    if (login !== "partial") {
      assert.equal(shared.actions[0].sharedHold, true);
      assert.deepEqual(shared.actions[0].projects.map((p: { automatic?: boolean }) => !!p.automatic), [true, false]);
    }
  }
  const automatic = await get("owner", "adoption?" + path("owner"));
  assert.equal(automatic.status, "automatic");
  assert.ok(!automatic.review && !automatic.token);
  await get("auditor", "adoption?" + path("auditor"), 403);
  assert.deepEqual((await get("owner", "work")).items, []);
  f.draft.projects.find(p => p.id === a)!.policyFacts!.customerObligations = true;
  f.publish();
  await get("owner", "projects?revision=" + f.revision, 409);
  assert.equal((await project("partial")).status, "owner-required");
  assert.equal(host.history(a).length, 1);
});
