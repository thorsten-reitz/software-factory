import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { createHandler } from "../admin/main.ts";
import { inspectHistory } from "./action-history.ts";
import { fingerprint } from "./security-action-storage.ts";
import { a, b, ra, rb, repo, adoptionFixture } from "./security-adoption-fixture.ts";
import { policyWorkItem } from "./security-work-item.ts";
import type { UsageRecord } from "./usage-accounting.ts";
import type { UsageSelection } from "./usage-contract.ts";
import { usageEvidence, type UsageStatement } from "./usage-evidence.ts";
import { usageReport } from "./usage-report.ts";
import { readUsage, type UsageQuery } from "./workbench-bridge.ts";
import { syntheticMessages } from "./workbench-registration-fixture.ts";
import { installation } from "./workbench-service-fixture.ts";

const month = "2026-01", when = Date.parse(month + "-01T00:00:00.000Z");
const mine = { scope: "mine", month } as const;
const project = { scope: "project", month, id: a } as const;
const offering = { scope: "offering", month, id: "off" } as const;
function fixture(t: TestContext) {
  const x = adoptionFixture(t);
  const row = (id: number, extra: Partial<UsageRecord> = {}): UsageRecord => ({
    version: 1, binding: x.revision, initiator: { user: "contributor" }, session: fingerprint("session-" + id),
    attempt: fingerprint("attempt-" + id), request: fingerprint("request-" + id), deployment: "alpha",
    revision: fingerprint("registration"), outcome: "received", operation: "ask", runtime: "api", payer: "organisation",
    at: when, issue: 42, repo: ra, project: a, offerings: ["off", "roads"], offering: "off",
    charge: { currency: "EUR", micros: 20, kind: "confirmed" }, units: { input: 25, output: 12 }, ...extra,
  });
  const ambiguous = row(2, { initiator: { user: "author" }, payer: "personal" });
  delete ambiguous.offering;
  const observations = [
    row(1), ambiguous, row(3, { project: b, repo: rb, initiator: { mandate: "nightly" } }),
    row(4, { at: when - 1 }), row(5, { at: Date.UTC(2026, 1, 1) }),
    row(6, { repo, offering: "roads", runtime: "subscription" }),
  ];
  delete observations[5].charge;
  const statement: UsageStatement = { version: 1, observations, adjustments: [] };
  const query = (actor: string, selection: UsageSelection = mine): UsageQuery =>
    ({ kind: "usage", actor, revision: x.revision, selection });
  return { ...x, statement, query, row };
}

test("#305 personal detail and monthly project and offering totals enforce current, complete scope on every read", t => {
  const x = fixture(t);
  assert.equal(usageEvidence(x.cfg, x.statement, true).fresh, true);
  assert.equal(usageEvidence(x.cfg, x.statement, true).fresh, false);
  const read = (actor: string, target: UsageSelection) => usageReport(x.load, x.query(actor, target), Date.UTC(2026, 2, 1));
  const self = read("contributor", mine)!;
  assert.deepEqual(self.scopes, [{ scope: "mine" }]);
  assert.equal(self.details!.length, 2);
  assert.equal(self.totals.excluded, 1);
  assert.deepEqual(self.details!.map(d => d.repo).sort(), [ra, repo].sort());
  assert.equal(read("owner", mine)!.details!.length, 0);
  assert.equal(read("author", mine)!.details!.length, 1);
  assert.equal(read("contributor", project), undefined);
  for (const actor of ["operator", "auditor", "stranger"]) assert.equal(read(actor, mine), undefined);
  const summary = read("owner", project)!;
  assert.equal(summary.totals.requests, 3);
  assert.equal(summary.totals.unallocated, 1);
  assert.equal(summary.totals.amounts[0].confirmed, 40);
  assert.doesNotMatch(JSON.stringify(summary), /contributor|author|details|attempt|session|deployment|nightly|personal|alpha|off-demo/);
  const off = read("owner", offering)!;
  assert.equal(off.totals.requests, 2);
  assert.equal(off.totals.amounts[0].confirmed, 40);
  assert.equal(off.incomplete, true);
  assert.equal(read("owner", { ...offering, id: "roads" })!.totals.requests, 1);
  assert.equal(read("partial", project)!.totals.requests, 2); // no access to the shared repository
  const empty = read("partial", { ...project, month: "2025-05" })!;
  assert.equal(empty.totals.requests, 0);
  assert.equal(empty.incomplete, true);
  assert.equal(read("partial", offering), undefined);
  assert.equal(read("partial", { ...project, id: b }), undefined);
  assert.equal(read("partial", project)!.scopes.some(s => s.scope === "offering"), false);
  assert.equal(read("owner", { ...mine, month: "2026-13" }), undefined);
  assert.equal(read("owner", { ...mine, month: "2026-04" }), undefined);
  assert.equal(usageReport(x.load, { ...x.query("owner"), user: "author" } as UsageQuery), undefined);
  assert.equal(read("owner", { ...project, login: "author" } as UsageSelection), undefined);
  const old = x.query("owner", project);
  x.draft.memberships.find(m => m.login === "owner" && m.project === a)!.role = "contributor";
  const revision = x.publish();
  assert.equal(usageReport(x.load, old), undefined);
  assert.equal(usageReport(x.load, { ...old, revision }), undefined);
  assert.equal(usageReport(x.load, { ...old, revision, selection: offering }), undefined);
  assert.equal(usageReport(x.load, { ...x.query("contributor"), revision })!.details!.length, 2);
});

test("#305 HTTP rejects parameter tricks, stale authorisation and other users' detail before returning a report", async t => {
  const x = fixture(t);
  usageEvidence(x.cfg, x.statement, true);
  let reads = 0, revoke = false;
  const handler = createHandler(x.load, undefined, undefined, { usage: async query => {
    reads++;
    const report = usageReport(x.load, query);
    if (revoke) {
      x.draft.memberships = x.draft.memberships.filter(m => m.login !== "owner");
      x.publish();
    }
    return report;
  } });
  const get = (params: string, actor = "owner", method = "GET") =>
    handler(new Request("https://factory.example.org/workspace/usage" + params,
      { method, headers: { "x-forwarded-user": actor } }));
  const target = "?scope=project&id=" + a + "&month=" + month;
  for (const query of ["&login=author", "&actor=contributor", "&member=author", "&repo=test", "&account=pilot",
    "&export=csv", "&since=2026-01-02", "&scope=mine", "&%69d=" + b, "&request=abc", "&details=true", "&tariff=v2"])
    assert.equal((await get(target + query)).status, 403);
  assert.equal((await get(target, "owner", "POST")).status, 403);
  assert.equal((await get(target, "contributor")).status, 403);
  assert.equal((await get("?scope=mine&month=" + month + "&id=" + a)).status, 403);
  assert.equal((await get("", "operator")).status, 403);
  assert.equal(reads, 0);
  const report = await get(target);
  assert.equal(report.headers.get("cache-control"), "no-store");
  assert.equal(report.status, 200);
  assert.doesNotMatch(await report.text(), /author|details|contributor|attempt|alpha|off-demo/);
  assert.equal((await (await get("?scope=mine&month=" + month, "Contributor")).json()).details.length, 2);
  revoke = true;
  assert.equal((await get(target)).status, 403);
  assert.equal((await get(target)).status, 403);
  assert.equal(reads, 3);
});

test("#305 offline statements validate before append and fail closed after loss of witnessed evidence", t => {
  const x = fixture(t);
  const statement = join(x.root, "statement.json");
  const run = (data: unknown, ...args: string[]) => {
    writeFileSync(statement, JSON.stringify(data), { mode: 0o600 });
    return spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/factory-usage.ts", import.meta.url)), statement, ...args],
      { encoding: "utf8", env: { ...process.env, FACTORY_CONFIG: join(x.root, "config.json") } });
  };
  const marker = "Do not persist this text";
  const invalid = run({ ...x.statement, observations: [{ ...x.row(1), prompt: marker }] }, "--record");
  assert.equal(invalid.status, 1);
  assert.doesNotMatch(invalid.stdout + invalid.stderr, /persist|contributor|off-demo/);
  for (const observations of [
    [x.row(99, { repo: rb })],
    [x.row(99, { offerings: ["off"] })],
    [x.row(99, { charge: { currency: "EUR", kind: "confirmed", micros: Number.MAX_SAFE_INTEGER } }), x.row(2)],
  ]) assert.throws(() => usageEvidence(x.cfg, { ...x.statement, observations }, true));
  assert.throws(() => usageEvidence(x.cfg, { ...x.statement,
    adjustments: [{ request: fingerprint("unknown"), outcome: "received" }] }, true));
  assert.match(run(x.statement).stdout, /validated/);
  assert.deepEqual(usageEvidence(x.cfg).rows, []);
  assert.match(run(x.statement, "--record").stdout, /recorded/);
  assert.match(run(x.statement, "--record").stdout, /already/);
  assert.equal(usageEvidence(x.cfg).rows.length, 6);
  const root = join(x.root, "workbench-sessions");
  const dirs = readdirSync(root);
  assert.equal(dirs.length, 1);
  rmSync(join(root, dirs[0]), { recursive: true });
  assert.throws(() => usageEvidence(x.cfg));
  assert.equal(usageReport(x.load, x.query("owner", project)), undefined);
});

test("#305 removing and recreating a project cannot expose old sessions under the reused name", t => {
  const x = fixture(t);
  usageEvidence(x.cfg, x.statement, true);
  const original = structuredClone(x.draft);
  x.draft.projects = x.draft.projects.filter(p => p.id !== a);
  x.draft.memberships = x.draft.memberships.filter(m => m.project !== a);
  x.publish();
  Object.assign(x.draft, original);
  const revision = x.publish();
  for (const [actor, selection] of [["contributor", mine], ["owner", project]] as const) {
    const view = usageReport(x.load, { ...x.query(actor, selection), revision })!;
    assert.equal(view.totals.requests, 0);
  }
});

test("#305 installed receipts, disjoint cache counts, lost reply and settlement survive restart without sending again",
  { timeout: 120000 }, async t => {
    const x = await installation(t);
    const handler = createHandler(() => x.cfg, undefined, undefined, { usage: q => readUsage(q, x.path) });
    const get = async () => {
      const res = await handler(new Request("https://factory.example.org/workspace/usage",
        { headers: { "x-forwarded-user": x.actor } }));
      assert.equal(res.status, 200);
      return res.json();
    };
    assert.equal((await get()).totals.requests, 0);
    x.respond((body, res) => res.writeHead(200, { "content-type": "text/event-stream" })
      .end(syntheticMessages(body, { cache: true })));
    await x.ask(await x.page(), "Never copy my instruction into the report");
    assert.equal((await get()).totals.requests, 0);
    await x.chat().call();
    const report = await get();
    assert.equal(report.totals.requests, 2);
    assert.equal(report.totals.unallocated, 2);
    assert.equal(report.totals.missingCharges, 2);
    assert.deepEqual(report.totals.amounts, []);
    assert.deepEqual(report.totals.units, { input: 80, output: 24, cacheRead: 16, cacheWrite: 6 });
    assert.equal((await x.status()).usage[0].input, 102);
    const journal = inspectHistory(x.cfg, fingerprint(policyWorkItem(x.repo, "issue", x.item.number)));
    const dispatches = journal.rows.filter(r => r.kind === "dispatch" && r.operation === "model");
    for (const detail of report.details) {
      assert.ok(dispatches.some(r => r.request === detail.request && r.attempt === detail.attempt));
      assert.equal(detail.deployment, x.primary.deploymentId);
      assert.equal(detail.repo, x.repo);
      assert.equal(detail.issue, x.item.number);
      assert.deepEqual(detail.offerings, ["off", "roads"]);
      assert.equal(detail.offering, undefined);
      assert.equal(detail.operation, "ask");
      assert.equal(detail.payer, "unknown");
    }
    assert.doesNotMatch(JSON.stringify(report), /Never copy|Match endpoints|Local matches|coverage|credential|pilot|providerRef/);
    await x.control(await x.page(), "collect");
    x.respond((_, res) => res.destroy());
    await x.ask(await x.page(), "Lost delivery");
    await x.chat().call();
    const lost = await get();
    assert.equal(lost.totals.requests, 3);
    assert.equal(lost.totals.pending, 1);
    assert.equal(lost.totals.pendingCharges, 1);
    const pending = lost.details.find((d: UsageRecord) => d.outcome === "pending");
    const statement: UsageStatement = { version: 1, observations: [], adjustments: [
      { request: pending.request, outcome: "received", units: { input: 4, output: 2 },
        charge: { kind: "confirmed", currency: "EUR", micros: 900 } },
      { request: report.details[0].request, offering: "roads", charge: { kind: "confirmed", currency: "USD", micros: 0 } },
    ] };
    await x.chat().stop();
    assert.ok(usageEvidence(x.cfg, statement, true).fresh);
    assert.throws(() => usageEvidence(x.cfg, { version: 1, observations: [],
      adjustments: [{ request: report.details[0].request, offering: "off" }] }, true));
    await x.restartAssistant();
    const reconciled = await get();
    assert.equal(reconciled.totals.requests, 3);
    assert.equal(reconciled.totals.pending, 0);
    assert.equal(reconciled.totals.missingCharges, 1);
    assert.equal(reconciled.totals.unallocated, 2);
    assert.equal(reconciled.details.find((r: UsageRecord) => r.request === report.details[0].request).offering, "roads");
    assert.equal(reconciled.totals.amounts[0].confirmed, 900);
    assert.equal(reconciled.totals.amounts[1].confirmed, 0);
    assert.equal((await x.page()).live.pending.status, "uncertain");
    assert.equal(x.sends.length, 3);
  });
