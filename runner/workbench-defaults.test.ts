import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fingerprint } from "./security-action-storage.ts";
import { a, b, adoptionFixture } from "./security-adoption-fixture.ts";
import { defaultInbox, projectDefault } from "./workbench-defaults.ts";
import { enqueueDefault, parseDefaultRequest, type DefaultRequest } from "./workbench-defaults-inbox.ts";

const east = fingerprint(["model", "east"]), west = fingerprint(["model", "west"]);
function fixture(t: TestContext) {
  const x = adoptionFixture(t), { cfg, load, root } = x;
  const secret = randomUUID();
  mkdirSync(join(root, "admin"), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, "admin", "secret"), secret, { mode: 0o600 });
  const active = new Map([[a, [east, west]], [b, [west]]]);
  const inbox = () => defaultInbox(load, (actor, project) => {
    assert.equal(actor, "owner");
    return active.get(project) ?? [];
  });
  const status = (r: DefaultRequest) => inbox().view("owner", r.project, r.requestId)?.result?.status;
  const state = (project = a) => projectDefault(cfg, project);
  const command = (choice: string | null, project = a): DefaultRequest =>
    ({ project, choice, expected: state(project).expected, requestId: randomUUID() });
  const enqueue = (r: DefaultRequest) => assert.ok(enqueueDefault(cfg, "owner", r));
  const decide = (r: DefaultRequest) => {
    enqueue(r);
    inbox().tick();
    return status(r);
  };
  const records = () => readdirSync(join(root, "workbench-sessions"), { recursive: true, withFileTypes: true })
    .filter(row => row.isFile()).map(row => join(row.parentPath, row.name));
  return { ...x, secret, active, inbox, status, state, command, enqueue, decide, records };
}

test("#303 AC-1 only a current project owner may propose a default from that project's eligible activations", t => {
  const { cfg, command, state, inbox, decide, enqueue } = fixture(t);
  const r = command(east);
  for (const [actor, project] of [["operator", a], ["contributor", a], ["auditor", a], ["partial", b]]) {
    assert.equal(inbox().view(actor, project), undefined);
    assert.equal(enqueueDefault(cfg, actor, command(east, project)), false);
  }
  for (const patch of [{ actor: "owner" }, { choice: "west" }, { choice: false }, { account: "personal" },
    { project: "../escape" }, { requestId: "request" }, { expected: "new" }, { action: "activate" }])
    assert.equal(parseDefaultRequest({ ...r, ...patch }), undefined);
  assert.equal(decide(command(east, b)), "unavailable");
  assert.equal(decide({ ...r, project: b, choice: west }), "stale");
  assert.equal(state(b).choice, undefined);
  const next = command(east);
  enqueue(next);
  assert.equal(state().choice, undefined);
  assert.equal(inbox().view("owner", a, next.requestId)?.result, undefined);
  inbox().tick();
  assert.equal(state().choice, east);
  assert.equal(inbox().view("author", a, next.requestId)?.result, undefined);
  assert.equal(decide(command(west, b)), "saved");
  assert.equal(state(b).choice, west);
  assert.equal(state().choice, east);
});

test("#303 AC-1/3 competing tabs, activation withdrawal, lost replies and restart cannot silently replace a default", t => {
  const { cfg, active, command, decide, state, inbox, enqueue, status } = fixture(t);
  const first = command(east), tab = command(west);
  enqueue(first);
  enqueue(first);
  inbox().tick();
  const after = state();
  assert.equal(decide(tab), "stale");
  assert.deepEqual(state(), after);
  assert.equal(enqueueDefault(cfg, "owner", { ...first, choice: west }), false);
  assert.equal(enqueueDefault(cfg, "author", first), false);
  const replacement = command(west);
  enqueue(replacement);
  active.set(a, []);
  inbox().tick();
  assert.equal(status(replacement), "unavailable");
  assert.equal(inbox().view("owner", a)?.configured, true);
  assert.equal(state().choice, east);
  active.set(a, [west]);
  assert.equal(decide(replacement), "unavailable");
  assert.equal(decide(command(west)), "saved");
  assert.equal(state().choice, west);
  active.clear();
  assert.equal(decide(command(null)), "cleared");
  assert.equal(state().choice, undefined);
  assert.equal(decide(first), "saved");
  assert.equal(state().choice, undefined);
  assert.notEqual(state().expected, first.expected);
});

test("#303 AC-1 permission and map revisions are rechecked at pickup and after catalogue resolution", t => {
  const { draft, publish, load, command, state, enqueue, decide, status } = fixture(t);
  const old = command(east);
  draft.projects[0].name = "Updated name";
  publish();
  assert.equal(decide(old), "stale");
  const next = command(west);
  enqueue(next);
  const archived = draft.memberships;
  const inbox = defaultInbox(load, () => {
    draft.memberships = draft.memberships.filter(m => m.login !== "owner" || m.project !== a);
    publish();
    return [west];
  });
  inbox.tick();
  assert.equal(status(next), undefined);
  assert.equal(state().choice, undefined);
  draft.memberships = archived;
  publish();
  assert.equal(status(next), "denied");
  assert.equal(decide(command(east)), "saved");
  const { projects, memberships } = draft;
  draft.projects = projects.filter(p => p.id !== a);
  draft.memberships = memberships.filter(m => m.project !== a);
  publish();
  assert.throws(() => state());
  draft.projects = projects;
  draft.memberships = memberships;
  publish();
  assert.equal(state().choice, undefined);
  assert.equal(status(next), undefined);
});

test("#303 AC-1 a queued request respects the activation fence and expires without authorising a late write", t => {
  const { root, cfg, command, state, enqueue, load, inbox, status } = fixture(t);
  const r = command(east), fence = join(root, ".activation");
  const prior = command(west);
  enqueue(r);
  defaultInbox(load, () => { writeFileSync(fence, "updating"); return [east]; }).tick();
  assert.equal(enqueueDefault(cfg, "owner", prior), false);
  assert.throws(() => state(), /unavailable/);
  unlinkSync(fence);
  assert.equal(state().choice, undefined);
  const now = Date.now() + 61000;
  t.mock.method(Date, "now", () => now);
  inbox().tick();
  assert.equal(status(r), "stale");
  assert.equal(state().choice, undefined);
});

test("#303 AC-1 untrusted inputs and loss of the witnessed suffix cannot restore a previous choice", t => {
  const { root, secret, command, decide, state, enqueue, inbox, records, status } = fixture(t);
  const tampered = command(east);
  enqueue(tampered);
  const file = join(root, "workbench-default-requests", tampered.requestId, "request.json");
  const body = JSON.parse(readFileSync(file, "utf8"));
  body.data.request.choice = west;
  writeFileSync(file, JSON.stringify(body));
  inbox().tick();
  assert.equal(status(tampered), undefined);
  assert.equal(state().choice, undefined);
  const first = command(east);
  assert.equal(decide(first), "saved");
  const [head] = records();
  const raw = readFileSync(head, "utf8");
  assert.ok(!raw.includes(secret));
  assert.doesNotMatch(raw, /owner|off-engine|credential|bearer/i);
  const [receipt] = JSON.parse(raw).value.receipts;
  assert.equal(receipt.actor, fingerprint("owner"));
  assert.equal(receipt.evidence, fingerprint(first));
  assert.ok(receipt.at > 0);
  for (const key of ["scope", "policy"]) assert.match(receipt[key], /^[a-f0-9]{64}$/);
  assert.equal(decide(command(null)), "cleared");
  unlinkSync(records().find(path => path !== head)!);
  assert.throws(() => state(), /checkpoint/);
});

test("#303 AC-1 paged decisions preserve earlier outcomes and reject replays after replacement", t => {
  const { state, command, decide } = fixture(t);
  const old = command(east);
  assert.equal(decide(old), "saved");
  for (let i = 0; i < 16; i++) assert.equal(decide(command(west)), "saved");
  const last = state();
  assert.equal(last.choice, west);
  assert.equal(decide(old), "saved");
  assert.deepEqual(state(), last);
});
