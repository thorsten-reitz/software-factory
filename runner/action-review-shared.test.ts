import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { registerSession } from "./agent-limits.ts";
import { itemId, type ReviewRule, type ReviewView } from "./action-reviews.ts";
import { actionFixture } from "./security-action-fixture.ts";
import { actionService } from "./security-actions.ts";
import { a, b, repo, adoptionFixture } from "./security-adoption-fixture.ts";
import { derivativeRecord, resolveProvenance, sourceRef, type Handling } from "./security-provenance.ts";
import { guide } from "./security-source-fixture.ts";
import { inspectHistory } from "./action-history.ts";
import { fingerprint } from "./security-action-events.ts";

const key = "example-model";
const scope = { repo, issue: 42, projects: [a, b] };
const team: Handling = {
  categories: ["internal"], obligations: ["team-only"], audiences: ["engine-team"], destinations: ["example-review-space"],
};

function withheld(view: ReviewView | undefined) {
  if (!view) return;
  assert.equal(view.status, "blocked");
  assert.equal(view.payload, undefined);
  assert.equal(view.digest, undefined);
  assert.equal(view.reference, undefined);
  assert.deepEqual(view.sources, []);
  assert.deepEqual(view.categories, []);
}

async function shared(t: TestContext, redaction = false) {
  const f = await actionFixture(t), bare = adoptionFixture(t);
  // Both the preparer and requester are owners in both projects. Neither
  // qualifies as an independent reviewer of their own request.
  for (const row of bare.draft.memberships) if (row.login === "contributor") row.role = "owner";
  const binding = bare.publish();
  const cfg = { ...bare.cfg, policySources: {}, securityProfiles: { mode: "off" as const },
    allowedUsers: ["owner", "contributor", "author", "partial"] };
  const { host, facts, documents } = f, r = facts.record;
  Object.assign(r, { binding, repo, initiator: { user: "contributor" } });
  registerSession(cfg, { session: r.session, repo, issue: 42, owner: "contributor" });
  facts.evidence = [];
  facts.root = documents.attach("shared-guide", guide, team, undefined, scope);
  facts.target = { audience: r.audience!, routine: false, publication: true, visibility: "private" };
  const rule: ReviewRule = { revision: "v1", expiresAt: f.now() + 360000, exclusions: [],
    require: redaction ? "redaction" : "exact", preparer: "author" };
  host.load = () => cfg;
  host.lookup = () => facts;
  host.review = { rule: () => rule, inspect: () => true };
  const service = actionService(host);
  const { provider, process } = service.reviews([key]);
  const decisions = (login = "owner") => provider.list(login, repo);
  const detail = (id: string, login = "owner") => provider.detail(login, repo, 42, id);
  function approve(project: string) {
    const row = decisions().find(d => d.project === project);
    assert.ok(row);
    const view = detail(row.id);
    assert.ok(view?.reference);
    assert.equal(provider.submit("owner", repo, 42, row.id, view.reference, "approve"), true);
    process();
    assert.equal(detail(row.id)?.status, "approved");
  }
  return { ...f, service, provider, decisions, detail, approve, rule };
}

test("#181 one owner of two projects confirms each separately, including after a duplicate proposal", async t => {
  const f = await shared(t);
  for (let i = 0; i < 2; i++) assert.equal((await f.service.dispatch(key)).status, "review");
  const rows = f.decisions();
  assert.deepEqual(rows.map(row => row.project).sort(), [a, b]);
  assert.ok(rows.every(row => row.status === "pending"));
  const [first, other] = rows;
  const view = f.detail(first.id);
  assert.ok(view?.reference);
  assert.equal(view.payload, guide);
  assert.equal(f.provider.submit("owner", repo, 42, other.id, view.reference, "approve"), false);
  for (const login of ["partial", "auditor", "author", "contributor"]) {
    assert.deepEqual(f.decisions(login), []);
    assert.equal(f.detail(first.id, login), undefined);
    assert.equal(f.provider.submit(login, repo, 42, first.id, view.reference, "approve"), false);
  }
  f.approve(a);
  assert.equal((await f.service.dispatch(key)).status, "review");
  assert.equal(f.received.length, 0);
  f.approve(b);
  assert.equal(f.received.length, 0);
  assert.equal((await f.service.dispatch(key)).status, "allow");
  assert.deepEqual(f.received.map(r => Buffer.from(r.payload).toString()), [guide]);
  assert.ok(rows.every(row => f.detail(row.id)?.status === "confirmed"));
});

test("#181 revoked inspection or source access blocks the reviewer and the previously approved send", async t => {
  for (const grant of ["source", "inspection"]) {
    const f = await shared(t);
    assert.equal((await f.service.dispatch(key)).status, "review");
    const { id } = f.decisions()[0];
    const ref = f.detail(id)!.reference!;
    const revoke = () => {
      if (grant === "source") f.host.visible = () => false;
      else f.host.review!.inspect = () => false;
    };
    revoke();
    withheld(f.detail(id));
    assert.equal(f.provider.submit("owner", repo, 42, id, ref, "approve"), false);
    f.host.visible = () => true;
    f.host.review!.inspect = () => true;
    f.approve(a);
    f.approve(b);
    revoke();
    assert.equal((await f.service.dispatch(key)).status, "deny");
    assert.equal(f.received.length, 0);
  }
});

async function proposedRedaction(t: TestContext) {
  const f = await shared(t, true);
  const { facts, documents, rule, host, service } = f, r = facts.record;
  const content = "Road network reviewed.";
  const original = documents.attach("customer-terms", "Keep the OFF_CUSTOMER_SENTINEL private.", {
    categories: ["customer"], obligations: ["customer-terms"], audiences: ["case-team"], destinations: ["private-room"],
  }, undefined, scope);
  const row = derivativeRecord({ id: "edited-terms", kind: "redaction", scope, authority: "library",
    revision: "2", content, inputs: [original], handling: team });
  documents.registry.set(row.id, row);
  documents.live.set(row.id, { ...row, access: true });
  facts.root = sourceRef(row);
  r.payload = Buffer.from(content);
  r.operation = "edit-offline";
  delete r.model;
  delete r.provider;
  delete r.destination;
  delete r.audience;
  delete facts.target;
  rule.independent = false; // Redaction still requires independent reviewers.
  rule.redaction = team;
  const resolve = (ref = facts.root) => resolveProvenance({
    ...host.lineage(r), refs: [ref], scope, target: "build", audience: "engine-team", destination: "example-review-space",
    review: service.redaction(key),
  });
  return { ...f, content, resolve, original };
}

test("#181 a separately reviewed derivative can narrow inherited handling without clearing its parents or authorising publication", async t => {
  const f = await proposedRedaction(t);
  assert.equal(f.resolve().status, "deny");
  assert.equal((await f.service.dispatch(key)).status, "review");
  assert.deepEqual(f.decisions("contributor"), []);
  assert.deepEqual(f.decisions("author"), []);
  const { id } = f.decisions()[0];
  assert.equal(f.detail(id)?.payload, f.content);
  const visible = f.host.visible;
  f.host.visible = (_, ref) => ref.id !== f.original.id;
  withheld(f.detail(id));
  f.host.visible = visible;
  f.approve(a);
  assert.equal(f.resolve().status, "deny");
  f.approve(b);
  assert.equal((await f.service.dispatch(key)).status, "allow");
  assert.equal(f.received.length, 0);
  const allowed = f.resolve();
  assert.equal(allowed.status, "allow");
  assert.deepEqual(allowed.handling, team);
  assert.ok(allowed.refs.some(ref => ref.recordDigest === f.original.recordDigest));
  assert.equal(f.resolve(f.original).status, "deny");
  const send = structuredClone(f.facts);
  Object.assign(send.record, { operation: "transfer", request: "publish", destination: "example-review-space", audience: "engine-team" });
  send.target = { audience: "engine-team", routine: false, publication: true, visibility: "private" };
  const publisher = actionService({ ...f.host, lookup: () => send,
    review: { inspect: () => true, rule: () => ({ revision: "v2", expiresAt: f.rule.expiresAt + 100_000, exclusions: [], require: "exact" }) },
    lineage: r => ({ ...f.host.lineage(r), review: f.service.redaction(key) }),
  });
  const pending = await publisher.dispatch("publish");
  assert.equal(pending.status, "review");
  assert.equal(pending.validUntil, new Date(f.rule.expiresAt).toISOString());
  assert.equal(f.received.length, 0);
  // This obligation was already present on the derivative. Changing the
  // original invalidates the proof even if the effective union is identical.
  f.documents.live.get(f.original.id)!.flags = { obligations: ["team-only"] };
  assert.equal(f.resolve().status, "deny");
});

test("#181 an original source or an absent redaction permission cannot be used to lower restrictions", async t => {
  for (const missing of ["derivative", "policy"]) {
    const f = await proposedRedaction(t);
    if (missing === "derivative") f.facts.root = f.documents.attach("replacement", f.content, team, undefined, scope);
    else delete f.rule.redaction;
    assert.equal((await f.service.dispatch(key)).status, "deny");
    assert.deepEqual(f.decisions(), []);
    assert.equal(f.received.length, 0);
  }
});

test("#183 independent redaction decisions cover both projects without a publication receipt", async t => {
  const f = await proposedRedaction(t);
  const history = () => inspectHistory(f.host.load(), itemId(f.facts.record), f.now());
  assert.equal((await f.service.dispatch(key)).status, "review");
  f.approve(a);
  assert.equal(f.resolve().status, "deny");
  f.approve(b);
  assert.equal((await f.service.dispatch(key)).status, "allow");
  assert.equal(f.received.length, 0);
  const { status, rows } = history();
  assert.equal(status, "verified");
  assert.deepEqual(rows.map(e => e.kind), ["pending", "review", "approved", "approved", "allowed"]);
  for (const row of rows) {
    assert.deepEqual([...row.projects].sort(), [fingerprint(a), fingerprint(b)].sort());
    assert.equal(row.operation, "edit-offline");
  }
  assert.doesNotMatch(JSON.stringify(rows), /OFF_CUSTOMER_SENTINEL|Road network reviewed|customer-terms|private-room|off-demo/);
});
