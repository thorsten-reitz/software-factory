import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadConfig } from "../runner/config.ts";
import { adminSecret, createHandler } from "./main.ts";
import type { ContributionSource } from "./workspace-contribution-sources.ts";
import { deliveryStore } from "./workspace-delivery-store.ts";
import { recordingHandover } from "./workspace-handover-fixture.ts";
import { sessionFixture } from "./workspace-session-fixture.ts";
import { workLinks } from "./workspace-links.ts";
import type { WorkspaceMap } from "./workspace-map.ts";
import { activateWorkspace, previewWorkspace } from "./workspace-store.ts";

const origin = "https://factory.example.org", r = "off/R", s = "off/S";
const at = "2026-10-11T13:00:00.000Z";
function fixture(t: TestContext, extra: string[] = [], withHandovers = false) {
  const root = mkdtempSync(join(tmpdir(), "sf-contributions-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "config.json");
  writeFileSync(file, JSON.stringify({
    dataDir: join(root, "data"), repos: [r, s, ...extra],
    admin: { domain: "factory.example.org", users: ["operator"], workspace: { enabled: true } },
  }));
  const cfg = loadConfig(file);
  const draft: WorkspaceMap = {
    organisation: { id: "off", name: "OFF", defaults: { language: "en", theme: "light" } },
    offerings: [{ id: "validate", name: "Validation" }, { id: "publish", name: "Publishing" }],
    projects: [
      { id: "roads", name: "Roads", offerings: ["validate", "publish"], primary: "validate", repositories: cfg.repos },
      { id: "shared", name: "Shared", offerings: [], repositories: [s] },
    ],
    memberships: [
      ...["roads", "shared"].flatMap(project => [
        { login: "editor", project, role: "contributor" as const },
        { login: "owner", project, role: "owner" as const },
        { login: "audit", project, role: "auditor" as const },
      ]),
      { login: "mixed", project: "roads", role: "contributor" },
      { login: "mixed", project: "shared", role: "auditor" },
      { login: "narrow", project: "roads", role: "contributor" },
    ],
  };
  const publish = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "OFF-194", "host").revision;
  const revision = publish();
  const plan = (name: string, project = "roads", id?: string) =>
    deliveryStore(cfg.dataDir, project, revision).save("owner", revision, {
      requestId: randomUUID(), base: id ? 1 : 0, ...(id && { id }), kind: "release", name, owner: "owner", target: "v1",
      reopen: false, criteria: [{ id: randomUUID(), text: "Verify roads", human: true }],
    }, () => {}).delivery.id;
  const one = plan("First"), two = plan("Second"), other = plan("Other", "shared");
  const sources: ContributionSource[] = [
    { repo: r, repoId: "repo-R", sourceId: "issue-R4", number: 4, type: "issue", title: "Older work", sourceRevision: at },
    { repo: r, repoId: "repo-R", sourceId: "issue-R7", number: 7, type: "issue", title: "Publish", sourceRevision: at },
    { repo: s, repoId: "repo-S", sourceId: "issue-S7", number: 7, type: "issue", title: "Topology", sourceRevision: at, terminal: "closed" },
    { repo: r, repoId: "repo-R", sourceId: "pull-R8", number: 8, type: "pr", title: "Fix", sourceRevision: "a".repeat(40) },
  ];
  const recording = recordingHandover("roads", revision, "shared", sources);
  const reads: [string, string?][] = [];
  const calls: [string, number[] | undefined][] = [], queue: string[] = [];
  const state = { fail: "", offline: false, emptyRecent: false, after: () => {}, peak: 0, running: 0 };
  const service = (load = () => cfg) => createHandler(load, undefined, async () => assert.fail("unexpected overview"), {
    handovers: withHandovers ? recording.provider : undefined,
    observeSessionRead: (kind, id) => reads.push([kind, id]),
    contributions: async (_, repo, numbers) => {
      calls.push([repo, numbers]);
      state.peak = Math.max(state.peak, ++state.running);
      await Promise.resolve();
      state.running--;
      if (repo === state.fail) throw new Error("Provider diagnostics");
      const rows = sources.filter(f => f.repo === repo && (numbers ? numbers.includes(f.number) : !state.emptyRecent));
      state.after();
      return { sources: rows, incomplete: false };
    },
    read: async (_, repo) => {
      queue.push(repo);
      if (state.offline) throw new Error("Queue unavailable");
      return sources.filter(f => f.repo === repo && !f.terminal)
        .map(f => ({ ...f, stage: "review", assignment: [], since: at }));
    },
  });
  const handle = service();
  async function call(login: string, suffix: string, status = 200, options: RequestInit = {}, rev = revision, serve = handle) {
    const headers = new Headers(options.headers);
    headers.set("x-forwarded-user", login);
    const url = origin + "/workspace/" + (suffix.startsWith("&") ? "contributions?revision=" + rev + suffix : suffix);
    const result = await serve(new Request(url, { ...options, headers }));
    const body = await result.json();
    assert.equal(result.status, status, JSON.stringify(body));
    assert.equal(result.headers.get("cache-control"), "no-store");
    return body;
  }
  const path = (id = one, project = "roads") => "&project=" + project + "&delivery=" + id;
  const work = (ref: string, rev = revision) => "work?revision=" + rev + "&ref=" + ref;
  const pick = async (login = "editor", id = one, number = 7) => call(login, path(id) + "&q=" + number);
  const send = (login: string, page: any, change: object, status = 200, headers = {}, serve = handle) =>
    call(login, path(page.delivery, page.project), status, {
      method: "POST", headers: { origin, "content-type": "application/json", "x-csrf-token": page.token, ...headers },
      body: JSON.stringify(change),
    }, revision, serve);
  return { cfg, draft, publish, revision, service, state, calls, queue, plan, one, two, other, sources, call, path, work, pick, send, recording, reads };
}

function change(page: any, repo = r, action = "link") {
  const { ref, version, sourceRevision } = page.items.find(item => item.repo === repo);
  return { requestId: randomUUID(), ref, base: version, action, sourceRevision, planRevision: page.planRevision };
}

test("#194 two repositories, two offerings, multiple deliveries and a verified closed item outside My Work", async t => {
  const { call, path, work, pick, send, one, two, other, sources, calls, queue, state, revision } = fixture(t);
  assert.deepEqual((await call("editor", path())).items, []);
  assert.deepEqual(calls, []);
  const page = await pick();
  assert.deepEqual(page.items.map(i => [i.repo, i.number, i.linked]), [[r, 7, false], [s, 7, false]]);
  const a = change(page), b = change(page, s);
  await send("editor", page, a);
  await send("editor", page, b);
  const second = await pick("owner", two);
  await send("owner", second, change(second));
  assert.equal((await call("editor", path(other, "shared"))).count, 0);
  assert.equal((await pick("editor", one, 4)).items[0].linked, false);
  calls.length = 0;
  const combined = await call("editor", path() + "&delivery=" + two + "&delivery=" + one);
  assert.deepEqual(calls, [[r, [7]], [s, [7]]]);
  assert.deepEqual(queue, []);
  assert.equal(combined.count, 2);
  assert.deepEqual(combined.items.map(i => i.contributions.map(c => c.delivery)), [[one, two], [one]]);
  assert.doesNotMatch(JSON.stringify(combined), /issue-R7|issue-S7|repo-R|repo-S|Older work|requestId/);
  const closed = (await call("editor", work(b.ref))).selection;
  assert.equal(closed.item.reason, "closed");
  assert.equal(closed.item.repo, s);
  assert.deepEqual(queue, []);
  const list = await call("editor", "work?revision=" + revision);
  const ref = list.items.find(i => i.repo === r && i.number === 7).contexts[0].ref;
  const refreshed = (await call("editor", path() + "&ref=" + ref)).items[0];
  assert.notEqual(refreshed.ref, a.ref);
  assert.equal(refreshed.linked, true);
  assert.equal((await call("editor", work(refreshed.ref))).selection.ref, refreshed.ref);
  sources[1].title = "Renamed";
  sources[1].sourceRevision = "2026-10-13T16:00:00.000Z";
  state.offline = true;
  const detail = await call("editor", work(a.ref));
  assert.equal(detail.selection.item.title, "Renamed");
  assert.equal(detail.selection.item.group, "history");
  assert.equal(detail.incomplete, true);
  const reverse = await call("editor", "&project=roads&ref=" + ref);
  assert.deepEqual(reverse.deliveries.map(p => p.id), [one, two]);
  assert.equal(reverse.deliveries[0].history[0].sourceRevision, at);
  const latest = await pick();
  await send("editor", latest, change(latest, r, "unlink"));
  assert.equal((await call("editor", path())).count, 1);
  assert.deepEqual((await call("editor", "&project=roads&ref=" + ref)).deliveries.map(p => p.id), [two]);
  assert.deepEqual((await call("editor", path())).items[0].history.map(e => e.action), ["link", "unlink"]);
});

test("#194 duplicate clients, retries after restart, inverse changes, stale PR and plan versions", async t => {
  const { call, path, pick, send, service, sources, one, plan, cfg } = fixture(t);
  const page = await pick("editor", one, 8);
  const first = change(page), second = change(page);
  const duplicate = await Promise.all([first, second].map(c => send("editor", page, c)));
  assert.deepEqual(duplicate.map(d => d.replayed).sort(), [false, true]);
  const updated = await pick("owner", one, 8);
  const unlink = change(updated, r, "unlink");
  const replies = await Promise.all([unlink, change(updated, r, "unlink")].map(c => send("owner", updated, c)));
  assert.ok(replies.every(d => !d.item.linked && d.item.version === 2));
  const replay = await send("editor", page, { ...first, ref: updated.items[0].ref }, 200, {}, service());
  assert.equal(replay.replayed, true);
  assert.equal(replay.item.linked, false);
  const late = await send("editor", page, second);
  assert.ok(late.replayed && !late.item.linked);
  await send("editor", page, { ...second, base: 2 }, 422);
  assert.deepEqual(replay.item.history.map(e => [e.actor, e.version]), [["editor", 1], ["owner", 2]]);
  assert.ok(replay.item.history.every(e => Date.parse(e.at) && e.planRevision === 1));
  await send("editor", page, { ...first, base: 2 }, 422);
  await send("editor", page, change(page), 412);
  const latest = await pick("editor", one, 8);
  sources[3].sourceRevision = "b".repeat(40);
  await send("editor", latest, change(latest), 412);
  const fresh = await pick("editor", one, 8);
  plan("Revised", "roads", one);
  await send("editor", fresh, change(fresh), 412);
  const list = await call("editor", path());
  assert.equal(list.planRevision, 2);
  assert.equal(list.count, 0);
  assert.equal(list.items[0].history[0].sourceRevision, "a".repeat(40));
  assert.deepEqual(readdirSync(cfg.dataDir).sort(), ["admin", "workspace-contributions", "workspace-deliveries", "workspace-map"]);
  const root = join(cfg.dataDir, "workspace-contributions");
  const folder = join(root, readdirSync(root)[0]);
  const contents = readdirSync(folder).map(name => readFileSync(join(folder, name), "utf8")).join("");
  for (const privateValue of [first.ref, first.requestId, page.token, "Fix", "First"]) assert.ok(!contents.includes(privateValue));
});

test("#194 scope filters searches, counts, history, bookmarks and write controls before disclosure", async t => {
  const { call, path, pick, send, calls, work, state, draft, publish } = fixture(t);
  const page = await pick();
  await send("editor", page, change(page, s));
  const mixed = await pick("mixed");
  assert.deepEqual(mixed.items.map(i => i.editable), [true, false]);
  await send("mixed", mixed, change(mixed, s, "unlink"), 403);
  await send("mixed", mixed, change(mixed));
  const audit = await call("audit", path());
  assert.equal(audit.count, 2);
  assert.equal(audit.token, undefined);
  assert.ok(audit.items.every(i => !i.editable));
  await send("audit", page, change(page), 403);
  await call("operator", path(), 403);
  const ref = change(page, s).ref;
  for (const login of ["narrow", "owner", "narrow"]) {
    const broad = login === "owner";
    calls.length = 0;
    const list = await call(login, path());
    const results = await call(login, path() + "&q=topo");
    assert.equal(list.count, broad ? 2 : 1);
    assert.equal(results.items.length, broad ? 1 : 0);
    if (!broad) {
      assert.deepEqual(calls, [[r, [7]], [r, undefined]]);
      assert.doesNotMatch(JSON.stringify([list, results]), /off\/S|Topology|editor|closed/);
      assert.equal(list.incomplete, false);
    }
  }
  let active = "";
  state.after = () => {
    state.after = () => {};
    draft.memberships = draft.memberships.filter(m => m.login !== "editor" || m.project !== "shared");
    draft.projects[0].primary = "publish";
    active = publish();
  };
  assert.deepEqual(await call("editor", path(), 409), { error: "scope-changed" });
  calls.length = 0;
  const absent = await call("editor", work("unknown", active), 404);
  for (const url of [work(ref, active), "&project=roads&ref=" + ref, path() + "&ref=" + ref, path() + "&repo=off/S&q=7"])
    assert.deepEqual(await call("editor", url, 404, {}, active), absent);
  assert.deepEqual(calls, []);
  const narrow = await call("editor", path(), 200, {}, active);
  assert.deepEqual(narrow.repositories, [r]);
  assert.equal(narrow.count, 1);
  assert.doesNotMatch(JSON.stringify(narrow), /off\/S|Topology|closed/);
});

test("#194 verify the original object, kind, parent and project, even on retries and deep links", async t => {
  const { call, path, pick, send, work, other, sources, cfg } = fixture(t);
  const page = await pick();
  const input = change(page);
  await send("editor", page, input);
  const otherPage = await call("editor", path(other, "shared"));
  await send("editor", otherPage, input, 404);
  await call("editor", path(other), 404);
  const links = workLinks(() => adminSecret(cfg));
  for (const type of ["draft", "review", "pr"] as const) {
    const ref = links.linksFor(["roads"], r, type, 7, "issue-R7")[0].ref;
    await call("editor", path() + "&ref=" + ref, 404);
  }
  const original = sources[1];
  for (const replacement of [
    { sourceId: "different" }, { repoId: "reused" }, { number: 44 }, { repo: s },
    { type: "pr" as const, sourceRevision: "b".repeat(40) },
  ]) {
    sources[1] = { ...original, ...replacement };
    await call("editor", work(input.ref), 404);
    await send("editor", page, input, 404);
    await call("editor", "&project=roads&ref=" + input.ref, 404);
    const list = await call("editor", path());
    assert.equal(list.incomplete, true);
    assert.equal(list.count, 0);
    assert.deepEqual(list.items, []);
  }
  sources[1] = original;
  assert.equal((await call("editor", path())).count, 1);
});

test("#285 evidence links pin the assessed head even if the queue changes during opening", async t => {
  const { cfg, revision, sources, state, call, work, draft, publish } = fixture(t);
  const pr = sources[3], head = pr.sourceRevision, later = "b".repeat(40);
  const links = workLinks(() => adminSecret(cfg));
  const ref = (pin?: string) => links.linksFor(["roads"], pr.repo, pr.type, pr.number, pr.sourceId,
    { repoId: pr.repoId, generation: revision, head: pin })[0].ref;
  const pinned = ref(head), ordinary = ref();
  const selected = async (id: string) => (await call("audit", work(id))).selection.item;
  assert.equal((await selected(pinned)).sourceRevision, head);
  const { assessmentPin } = await call("audit", "&project=roads&ref=" + ordinary);
  assert.equal(assessmentPin.head, head);
  assert.equal((await selected(assessmentPin.ref)).sourceRevision, head);
  // The first read returns the original object, but a newer queue row cannot
  // silently become its replacement. This includes a non-actionable PR.
  for (const replacement of [{ sourceRevision: later }, { sourceId: "replacement" }]) {
    state.after = () => { sources[3] = { ...pr, ...replacement }; };
    await call("audit", work(pinned), 412);
    sources[3] = pr;
  }
  state.after = () => {};
  sources[3] = { ...pr, sourceRevision: later };
  await call("audit", work(pinned), 412);
  await call("audit", work(assessmentPin.ref), 412);
  await call("audit", "&project=roads&ref=" + pinned, 412);
  assert.equal((await selected(ordinary)).sourceRevision, later);
  sources[3] = { ...pr, terminal: "merged" };
  assert.equal((await selected(pinned)).sourceRevision, head);
  draft.memberships = draft.memberships.filter(m => m.login !== "audit" || m.project !== "roads");
  await call("audit", work(pinned, publish()), 404);
});

test("#194 reject forged requests and recheck effective grants during lookup and under the commit lock", async t => {
  const { cfg, call, path, pick, send, service, state, calls, draft, publish, two } = fixture(t);
  const page = await pick(), input = change(page, s);
  calls.length = 0;
  await send("owner", page, input, 403);
  await send("editor", { ...page, delivery: two }, input, 403);
  await send("editor", page, input, 403, { origin: "https://untrusted.example.org" });
  await send("editor", page, input, 400, { "content-type": "text/plain" });
  for (const extra of [{ actor: "owner" }, { project: "roads" }, { action: "start" }, { state: "completed" },
                       { ref: "x".repeat(9000) }, { requestId: null }, { base: -1 }])
    await send("editor", page, { ...input, ...extra }, 400);
  for (const suffix of ["&q=7&repo=off/R&repo=off/S", "&q=7&ref=abc", "&q=0", "&login=owner"])
    await call("editor", path() + suffix, 400);
  assert.deepEqual(calls, []);
  const locked = service(() => existsSync(join(cfg.dataDir, ".workspace-activating"))
    ? { ...cfg, admin: { ...cfg.admin!, workspace: { enabled: false } } } : cfg);
  await send("editor", page, input, 403, {}, locked);
  state.after = () => {
    state.after = () => {};
    draft.memberships.find(m => m.login === "editor" && m.project === "shared")!.role = "auditor";
    publish();
  };
  await send("editor", page, input, 409);
  assert.ok(!existsSync(join(cfg.dataDir, "workspace-contributions")));
});

test("#194 bound concurrency, deduplicate per repository and keep unrelated links during a provider outage", async t => {
  const { call, path, pick, send, state, calls, queue, one } = fixture(t, ["off/t", "off/u", "off/v"]);
  const page = await pick();
  assert.equal(state.peak, 4);
  await send("editor", page, change(page));
  await send("editor", page, change(page, s));
  const pr = await pick("editor", one, 8);
  await send("editor", pr, change(pr));
  calls.length = 0;
  state.fail = s;
  const results = await call("editor", path());
  assert.deepEqual(calls, [[r, [7, 8]], [s, [7]]]);
  assert.equal(results.incomplete, true);
  assert.equal(results.count, 2);
  assert.doesNotMatch(JSON.stringify(results), /Provider diagnostics|Topology/);
  assert.deepEqual(queue, []);
});

function specChange(page: any, repo: string, revision = "v1", action = "link") {
  const { ref, version, sourceRevision } = page.specifications.find(row => row.repo === repo && row.sourceRevision === revision);
  return { requestId: randomUUID(), ref, sourceRevision, base: version, planRevision: page.planRevision, action };
}

test("#195 follow both #7s, including a closed issue, without copying an issue association or submitting work", async t => {
  const { cfg, call, path, work, calls, send, queue, recording, other } = fixture(t, [], true);
  const page = await call("editor", path() + "&q=check");
  assert.equal(page.count, 0);
  assert.deepEqual(page.items, []);
  assert.deepEqual(page.specifications.map(i => [i.repo, i.sourceRevision, i.issue?.number]),
    [[r, "v1", 7], [r, "v2", undefined], [s, "v1", 7]]);
  const first = specChange(page, r);
  await send("editor", page, first);
  await send("editor", page, specChange(page, s));
  recording.replay();
  recording.refs[0].title = "Renamed check";
  calls.length = 0;
  const list = await call("editor", path());
  assert.deepEqual(calls, [[r, [7]], [s, [7]]]);
  assert.deepEqual(queue, []);
  assert.equal(list.count, 2);
  assert.deepEqual(list.items.map(i => [i.repo, i.direct, i.via[0].title]),
    [[r, false, "Renamed check"], [s, false, "Topology check"]]);
  assert.equal((await call("editor", path() + "&q=renamed")).count, 1);
  assert.equal((await call("editor", path(other, "shared"))).count, 0);
  const closed = list.specifications.find(i => i.repo === s).issue;
  assert.equal((await call("editor", work(closed.ref))).selection.item.reason, "closed");
  const reverse = await call("audit", "&project=roads&ref=" + closed.ref);
  assert.equal(reverse.count, 1);
  assert.deepEqual(reverse.deliveries[0].via, [{ title: "Topology check", repo: s, sourceRevision: "v1" }]);
  const fromSpec = await call("editor", "&project=roads&ref=" + first.ref);
  assert.equal(fromSpec.deliveries[0].history[0].sourceRevision, "v1");
  assert.equal((await send("editor", page, first)).item.history.length, 1);
  assert.doesNotMatch(JSON.stringify([page, list, reverse, fromSpec]), /OFF_HANDOVER_SENTINEL|HANDOVER-10|features\/|issue-[RS]7|recordDigest|descriptor|commit|request|evidence/);
  assert.deepEqual(readdirSync(cfg.dataDir).sort(), ["admin", "workspace-deliveries", "workspace-map", "workspace-specification-links"]);
  const root = join(cfg.dataDir, "workspace-specification-links"), dir = join(root, readdirSync(root)[0]);
  const stored = readdirSync(dir).map(name => readFileSync(join(dir, name), "utf8")).join("");
  assert.doesNotMatch(stored, /OFF_HANDOVER_SENTINEL|HANDOVER-10|features\/|issue-[RS]7|Road check|Topology|descriptor|commit|evidence/);
  assert.ok(!stored.includes(first.ref) && !stored.includes(page.token));
});

test("#195 late confirmation follows the exact submitted revision and cannot restore an unlinked path", async t => {
  const { call, path, send, recording, two, service } = fixture(t, [], true);
  const first = await call("editor", path() + "&q=road");
  const second = await call("owner", path(two) + "&q=road");
  const pending = specChange(first, r, "v2");
  await send("editor", first, specChange(first, r));
  await send("editor", first, pending);
  await send("owner", second, specChange(second, r, "v2"));
  const before = await call("editor", path());
  assert.equal(before.count, 2);
  assert.deepEqual(before.items.map(i => i.number), [7]);
  await send("editor", before, specChange(before, r, "v2", "unlink"));
  recording.confirm();
  recording.replay();
  const retry = await send("editor", first, pending, 200, {}, service());
  assert.ok(retry.replayed && !retry.item.linked);
  const current = await call("editor", path());
  assert.equal(current.count, 1);
  assert.deepEqual(current.items.map(i => [i.number, i.via[0].sourceRevision]), [[7, "v1"]]);
  assert.deepEqual(current.specifications[1].history.map(h => h.action), ["link", "unlink"]);
  assert.equal(current.specifications[1].issue, undefined);
  const later = await call("owner", path(two));
  assert.deepEqual(later.items.map(i => [i.number, i.via[0].sourceRevision]), [[4, "v2"]]);
  const reverse = await call("editor", "&project=roads&ref=" + later.items[0].ref);
  assert.deepEqual(reverse.deliveries.map(d => d.id), [two]);
});

test("#195 removing either path preserves independent attributions and counts each issue once across plans", async t => {
  const { call, path, pick, send, one, two, calls } = fixture(t, [], true);
  const page = await call("editor", path() + "&q=");
  const spec = specChange(page, r);
  await send("editor", page, spec);
  const first = await pick();
  assert.ok(first.items[0].linked && !first.items[0].direct);
  await send("editor", first, { ...change(first), requestId: spec.requestId }, 422);
  await send("editor", first, change(first));
  const second = await pick("editor", two);
  await send("editor", second, change(second));
  calls.length = 0;
  const both = await call("editor", path() + "&delivery=" + two);
  assert.deepEqual(calls, [[r, [7]]]);
  assert.equal(both.count, 1);
  assert.deepEqual(both.items[0].contributions.map(c => [c.delivery, c.direct, c.via.length]), [[one, true, 1], [two, true, 0]]);
  const current = await call("editor", path());
  assert.equal(current.count, 1);
  await send("editor", current, change(current, r, "unlink"));
  const indirect = await call("editor", path());
  assert.equal(indirect.count, 1);
  assert.deepEqual(indirect.items.map(i => [i.direct, i.via.length]), [[false, 1]]);
  await send("editor", indirect, change(indirect));
  await send("editor", indirect, specChange(indirect, r, "v1", "unlink"));
  const direct = await call("editor", path());
  assert.equal(direct.count, 1);
  assert.deepEqual(direct.items.map(i => [i.direct, i.via.length]), [[true, 0]]);
  const reverse = await call("editor", "&project=roads&ref=" + direct.items[0].ref);
  assert.equal(reverse.count, 2);
  assert.doesNotMatch(JSON.stringify(reverse), /Road check/);
});

test("#195 check source, observation, destination identity and shared grants separately after lookups", async t => {
  const { cfg, call, path, send, state, sources, calls, recording, publish, draft, service } = fixture(t, [], true);
  const page = await call("editor", path() + "&q=topology");
  const input = specChange(page, s);
  const mixed = await call("mixed", path() + "&q=topology");
  await send("mixed", mixed, specChange(mixed, s), 403);
  await send("editor", page, { ...input, sourceRevision: "v2" }, 412);
  await send("editor", page, { ...input, issue: { number: 7 } }, 400);
  recording.access.source = () => !existsSync(join(cfg.dataDir, ".workspace-activating"));
  await send("editor", page, input, 404, {}, service());
  assert.ok(!existsSync(join(cfg.dataDir, "workspace-specification-links")));
  recording.access.source = () => true;
  await send("editor", page, input);
  const linked = await call("editor", path());
  const reverse = "&project=roads&ref=" + linked.items[0].ref;
  const fromSpec = "&project=roads&ref=" + input.ref;
  sources[2].sourceId = "other-issue";
  const replaced = await call("editor", path());
  assert.ok(replaced.incomplete && !replaced.specifications[0].issue);
  assert.deepEqual(replaced.items, []);
  sources[2].sourceId = "issue-S7";
  state.after = () => { recording.access.decision = () => false; };
  const noDecision = await call("editor", path());
  assert.equal(noDecision.specifications[0].issue, undefined);
  assert.deepEqual(noDecision.items, []);
  assert.equal((await call("editor", reverse)).count, 0);
  recording.access.decision = () => true;
  state.after = () => { recording.access.source = login => login !== "editor"; };
  const noSource = await call("editor", path());
  assert.deepEqual([noSource.count, noSource.incomplete, noSource.items, noSource.specifications], [0, false, [], []]);
  assert.equal((await call("editor", reverse)).count, 0);
  assert.deepEqual(await call("editor", fromSpec, 404), { error: "not-found" });
  await send("editor", page, input, 404);
  assert.equal((await call("owner", path())).count, 1);
  recording.access.source = () => true;
  let revision = "";
  state.after = () => {
    state.after = () => {};
    draft.memberships = draft.memberships.filter(m => m.login !== "editor" || m.project !== "shared");
    revision = publish();
  };
  assert.deepEqual(await call("editor", path(), 409), { error: "scope-changed" });
  calls.length = 0;
  for (const suffix of [path(), path() + "&q=topology"]) {
    const denied = await call("editor", suffix, 200, {}, revision);
    assert.equal(denied.count, 0);
    assert.doesNotMatch(JSON.stringify(denied), /Topology|off\/S|closed|v1/);
  }
  for (const suffix of [reverse, fromSpec]) await call("editor", suffix, 404, {}, revision);
  assert.ok(calls.every(([repo]) => repo === r));
});

test("#195 an old destination outside recent results stays scoped to its permitted specification", async t => {
  const { call, path, send, calls, state, recording } = fixture(t, [], true);
  state.emptyRecent = true;
  const query = path() + "&repo=off/R&q=road";
  const page = await call("editor", query);
  assert.deepEqual(calls, [[r, undefined], [r, [7]]]);
  assert.deepEqual(page.items, []);
  assert.equal(page.specifications[0].issue.number, 7);
  calls.length = 0;
  let decisions = 0;
  recording.access.decision = () => { decisions++; return true; };
  await send("editor", page, specChange(page, r));
  assert.deepEqual(calls, []);
  assert.equal(decisions, 0);
  state.after = () => {
    if (calls.length === 2) recording.access.source = () => false;
  };
  const revoked = await call("editor", query);
  assert.deepEqual([revoked.items, revoked.specifications, revoked.count, revoked.incomplete], [[], [], 0, false]);
  assert.equal(calls.length, 2);
});

async function histories(t: TestContext) {
  const f = fixture(t, [], true);
  for (const item of f.sources) if (item.type === "issue") item.issueSince = "2020-01-01T00:00:00Z";
  const data = sessionFixture(f.cfg.dataDir, r, s);
  const page = await f.call("editor", f.path() + "&q=check");
  for (const repo of [r, s]) await f.send("editor", page, specChange(page, repo));
  const direct = await f.pick();
  await f.send("editor", direct, change(direct));
  const url = (id = f.one, rev = f.revision) => "delivery-sessions?revision=" + rev + f.path(id);
  assert.deepEqual(f.reads, []);
  f.calls.length = 0;
  return { ...f, ...data, url };
}

const counts = (row: any) => [row.sessionCount, row.attemptCount, row.incomplete];
const item = (page: any, repo: string) => page.items.find(i => i.repo === repo);

test("#196 pre-existing histories, Resume and Retry across two #7s, one scan and scoped detail", async t => {
  const { url, call, work, reads, calls, queue, parent, retry, road, unassigned, cfg } = await histories(t);
  const page = await call("editor", url());
  assert.deepEqual(counts(page), [3, 4, false]);
  assert.deepEqual(calls.sort(), [[r, [7]], [s, [7]]]);
  assert.deepEqual(queue, []);
  assert.deepEqual(reads.map(([kind]) => kind), ["pass", ...Array(4).fill("metadata")]);
  assert.equal(page.items.length, 2);
  const [build] = item(page, r).sessions, [check, fresh] = item(page, s).sessions;
  assert.deepEqual([build, check, fresh].map(row => [row.phase, row.status, row.attemptCount, row.retryOf]), [
    ["build", "completed", 2, undefined], ["check", "failed", 1, undefined], ["check", "completed", 1, check.id],
  ]);
  assert.equal(new Set([build.id, check.id, fresh.id]).size, 3);
  reads.length = 0;
  const detail = await call("editor", url() + "&session=" + build.id);
  assert.equal(reads.filter(([k]) => k === "pass").length, 1);
  assert.deepEqual(reads.filter(([k]) => k === "attempt"), [["attempt", road.sessionId], ["attempt", road.sessionId]]);
  assert.equal(detail.selection.id, build.id);
  assert.deepEqual(detail.selection.attempts.map(a => [a.sequence, a.outcome]), [[1, "interrupted"], [2, "completed"]]);
  const child = await call("editor", url() + "&session=" + fresh.id);
  assert.deepEqual(child.selection.attempts.map(a => [a.sequence, a.outcome]), [[1, "completed"]]);
  assert.deepEqual(reads.at(-1), ["attempt", retry.sessionId]);
  const raw = JSON.stringify([page, detail, child]);
  for (const row of [road, parent, retry, unassigned]) assert.ok(!raw.includes(row.sessionId));
  assert.ok(!raw.includes(JSON.stringify(cfg.dataDir).slice(1, -1)));
  assert.doesNotMatch(raw, /OFF_PRIVATE|OFF_HANDOVER|receipt|evidence|nativeId|taskDigest|token|export|prompt|transcript|Older work/i);
  const link = item(page, s).ref;
  assert.equal((await call("editor", work(link))).selection.item.reason, "closed");
  assert.equal(item(await call("editor", url()), s).sessions[1].id, fresh.id);
});

test("#196 deduplicate paths and deliveries, follow later sessions and remove the last route", async t => {
  const { call, url, path, pick, send, one, two, store, reads } = await histories(t);
  const second = await pick("editor", two);
  await send("editor", second, change(second));
  const both = await call("editor", url() + "&delivery=" + two + "&delivery=" + one);
  assert.deepEqual(counts(both), [3, 4, false]);
  assert.deepEqual(both.deliveries.map(counts), [[3, 4, false], [1, 2, false]]);
  assert.equal(reads.filter(([k]) => k === "pass").length, 1);
  const original = item(both, r).sessions[0].id;
  const later = store.create({ repo: r, issue: 7, phase: "accept", role: "checker", originalMode: "new",
    driver: "test", model: "OFF_PRIVATE_MODEL", effort: "default" }, "OFF_PRIVATE_TASK");
  store.recordAttempt(later.sessionId, { schemaVersion: 1, sessionId: later.sessionId, attempt: "next",
    outcome: "running", startedAt: new Date().toISOString(), imageDigest: "sha256:" + "a".repeat(64), cliVersion: "test" },
    "OFF_PRIVATE_PROMPT");
  const direct = await pick();
  await send("editor", direct, change(direct, r, "unlink"));
  const indirect = await call("editor", url());
  assert.deepEqual(counts(indirect), [4, 5, false]);
  assert.ok(item(indirect, r).sessions.some(row => row.phase === "accept" && row.status === "active"));
  const page = await call("editor", path());
  await send("editor", page, specChange(page, r, "v1", "unlink"));
  assert.deepEqual(counts(await call("editor", url())), [2, 2, false]);
  await call("editor", url() + "&session=" + original, 404);
  assert.deepEqual(counts(await call("editor", url(two) + "&session=" + original)), [2, 3, false]);
});

test("#196 a locator cannot extend access, grant operations or survive a change of scope during lookup", async t => {
  const { call, url, draft, publish, state, calls, reads, road } = await histories(t);
  const page = await call("editor", url());
  const id = item(page, s).sessions[0].id;
  const select = "&session=" + id;
  for (const login of ["mixed", "audit", "owner"]) {
    assert.deepEqual(counts(await call(login, url())), [3, 4, false]);
    await call(login, url() + select, 404);
  }
  await call("operator", url(), 403);
  await call("editor", url() + select, 403, { method: "POST" });
  await call("editor", url() + "&session=" + road.sessionId, 404);
  for (const suffix of ["&q=OFF_PRIVATE", "&action=resume", "&export=1", select + select])
    await call("editor", url() + suffix, 400);
  assert.ok(!reads.some(([k]) => k === "attempt"));
  reads.length = 0;
  let active = "";
  state.after = () => {
    state.after = () => {};
    draft.memberships = draft.memberships.filter(m => m.login !== "editor" || m.project !== "shared");
    active = publish();
  };
  assert.deepEqual(await call("editor", url() + select, 409), { error: "scope-changed" });
  assert.deepEqual(reads, []);
  calls.length = 0;
  const current = url(undefined, active);
  const narrow = await call("editor", current);
  assert.deepEqual(counts(narrow), [1, 2, false]);
  assert.doesNotMatch(JSON.stringify(narrow), /off\/S|Topology|retryOf/);
  const absent = await call("editor", current + "&session=" + "a".repeat(64), 404);
  assert.deepEqual(await call("editor", current + select, 404), absent);
  assert.ok(calls.every(([repo]) => repo === r));
  assert.ok(!reads.some(([k]) => k === "attempt"));
});

test("#196 old, ambiguous, unverified and unavailable issue identities never inherit sessions or imply zero", async t => {
  const { call, url, sources, state, recording } = await histories(t);
  const road = sources[1], original = { ...road };
  for (const patch of [{ issueSince: undefined }, { issueSince: "2099-01-01T00:00:00Z" },
    { sourceId: "replaced" }, { repoId: "other-repository" }, { type: "pr" as const, sourceRevision: "b".repeat(40) }]) {
    Object.assign(road, original, patch);
    const page = await call("editor", url());
    assert.deepEqual(counts(page), [null, null, true]);
    assert.ok(!item(page, r)?.sessions.length);
    assert.equal(item(page, s).sessionCount, 2);
  }
  Object.assign(road, original);
  sources.push({ ...road, sourceId: "ambiguous" });
  const ambiguous = await call("editor", url());
  assert.deepEqual(counts(ambiguous), [null, null, true]);
  assert.ok(!item(ambiguous, r)?.sessions.length);
  sources.pop();
  sources.push({ ...road, issueSince: "2010-11-10T00:00:00Z" });
  assert.equal(item(await call("editor", url()), r).sessionCount, null);
  sources.pop();
  state.fail = s;
  assert.deepEqual(counts(await call("editor", url())), [null, null, true]);
  state.fail = "";
  state.after = () => { recording.access.source = (_, repo) => repo !== s; };
  const hidden = await call("editor", url());
  assert.deepEqual(counts(hidden), [1, 2, false]);
  assert.doesNotMatch(JSON.stringify(hidden), /off\/S|Topology|retryOf/);
});

test("#196 unknown counts stay scoped, missing parents leave no link and broken attempts fail privately", async t => {
  const { call, url, two, pick, send, store, parent, road } = await histories(t);
  const second = await pick("editor", two);
  await send("editor", second, change(second));
  const page = await call("editor", url());
  const [previous, fresh] = item(page, s).sessions;
  const manifest = join(store.path(parent.sessionId), "session.json");
  for (const patch of [{ localDays: 0 }, { status: "invalid" }]) {
    writeFileSync(manifest, JSON.stringify({ ...parent, ...patch }));
    // Retention alone hides nothing. Only a merge makes the session expire.
    if (patch.localDays === 0) {
      assert.deepEqual(item(await call("editor", url() + "&delivery=" + two), s).sessions.map(row => row.id), [previous.id, fresh.id]);
      writeFileSync(join(store.path(parent.sessionId), "merged"), "merged\n");
    }
    const partial = await call("editor", url() + "&delivery=" + two);
    assert.deepEqual(counts(partial), [null, null, true]);
    assert.deepEqual(partial.deliveries.map(counts), [[null, null, true], [1, 2, false]]);
    assert.equal(item(partial, s).sessionCount, null);
    assert.deepEqual(item(partial, s).sessions.map(row => row.id), [fresh.id]);
    assert.ok(!JSON.stringify(partial).includes(previous.id));
    assert.doesNotMatch(JSON.stringify(partial), /retryOf|parentSessionId|OFF_PRIVATE/);
    await call("editor", url() + "&session=" + previous.id, 404);
  }
  writeFileSync(join(store.path(road.sessionId), "attempts", road.attempts[0], "attempt.json"), "OFF_PRIVATE");
  const unavailable = await call("editor", url() + "&session=" + item(page, r).sessions[0].id, 503);
  assert.deepEqual(unavailable, { error: "unavailable" });
  assert.equal((await call("editor", url() + "&session=" + fresh.id)).selection.attempts.length, 1);
});

test("#196 PR-only delivery has no issue lookups or session reads", async t => {
  const { url, two, pick, send, calls, reads, call } = await histories(t);
  const page = await pick("editor", two, 8);
  await send("editor", page, change(page));
  calls.length = 0;
  assert.deepEqual(counts(await call("editor", url(two))), [0, 0, false]);
  assert.deepEqual([calls, reads], [[], []]);
});

test("an item unlinked before it disappeared leaves the delivery complete, a linked one does not", async t => {
  const { call, path, pick, send, sources } = fixture(t);
  const page = await pick();
  await send("editor", page, change(page));
  const removed = sources.splice(1, 1)[0];
  assert.equal((await call("editor", path())).incomplete, true);
  sources.splice(1, 0, removed);
  const linked = await call("editor", path());
  await send("editor", linked, change(linked, r, "unlink"));
  sources.splice(1, 1);
  const list = await call("editor", path());
  assert.deepEqual([list.count, list.incomplete], [0, false]);
});
