import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprint } from "./security-action-storage.ts";
import { reconcileUsage, usageTotals, type UsageRecord } from "./usage-accounting.ts";

function request(n: number, change: Partial<UsageRecord> = {}): UsageRecord {
  return {
    version: 1, binding: "ffffffff-1234-4abc-8888-123456789abc", at: Date.UTC(2026, 11, 15, 12, n),
    initiator: { user: "alice" }, payer: "project", operation: "ask", outcome: "received", runtime: "api",
    request: fingerprint(["request", n]), session: fingerprint(["session", n]), attempt: fingerprint(["attempt", n]),
    repo: "example/catalogue", issue: 17, project: "catalogue", offerings: ["south", "north"], offering: "north",
    deployment: "pilot-1", revision: fingerprint("approved-v1"), ...change,
  };
}

const shared = { project: "maps", repo: "example/maps", offerings: ["south"], offering: "south" };
const pending = request(6, { outcome: "pending" });
const late: UsageRecord = { ...pending, outcome: "received", units: { input: 60, output: 6 },
  charge: { kind: "confirmed", currency: "USD", micros: 900 } };
const ambiguous = request(2, { initiator: { user: "bob" }, units: { input: 20, output: 3 },
  charge: { kind: "confirmed", currency: "USD", micros: 4000 } });
delete ambiguous.offering;
const statement = [
  request(1, { units: { input: 10, cacheRead: 4, cacheWrite: 1, output: 2 },
    charge: { kind: "confirmed", currency: "EUR", micros: 1234 } }),
  ambiguous,
  request(3, { ...shared, initiator: { mandate: "scheduled-1" }, operation: "model", payer: "organisation",
    units: { input: 30, output: 4, other: [{ unit: "searches", count: 3 }] },
    charge: { kind: "credit", currency: "EUR", micros: 400 } }),
  request(4, { units: { input: 40, output: 5 }, payer: "personal",
    charge: { kind: "estimate", currency: "USD", micros: 2000, tariff: "standard.v2" } }),
  request(5, { outcome: "failed", initiator: { user: "bob" } }),
  pending,
  request(7, { session: pending.session, units: { input: 70, cacheRead: 1, output: 7 },
    charge: { kind: "confirmed", currency: "USD", micros: 500 } }),
  request(8, { runtime: "legacy", units: { input: 80, output: 8 } }),
  request(9, { ...shared, runtime: "local", units: { input: 90, output: 9, other: [{ unit: "searches", count: 1 }] } }),
  request(10, { ...shared, runtime: "subscription", units: { input: 100, output: 10 } }),
  request(11, { units: { input: 110, output: 11 }, charge: { kind: "confirmed", currency: "USD", micros: 0 } }),
];
const eur = { currency: "EUR", confirmed: 1234, credits: 400, estimates: [] };
const usd = { currency: "USD", confirmed: 4500, estimates: [{ tariff: "standard.v2", micros: 2000 }] };

test("#305 a fixed statement counts the dispatched retry, preserves a lost reply and reconciles late evidence once", () => {
  const first = reconcileUsage([...statement, statement[0]]);
  const units = { input: 550, output: 59, cacheRead: 5, cacheWrite: 1, other: [{ unit: "searches", count: 4 }] };
  const expected = { requests: 11, observed: 9, pending: 1, unavailable: 1, excluded: 3,
    missingCharges: 1, pendingCharges: 1, unallocated: 1, units, amounts: [eur, usd] };
  assert.deepEqual(usageTotals(first), expected);
  assert.equal(first.filter(row => row.session === pending.session).length, 2);
  assert.deepEqual(reconcileUsage([...first, ...statement].reverse()), first);
  const final = reconcileUsage([late, ...statement, ...first, late, pending]);
  assert.deepEqual(usageTotals(final), { ...expected, pending: 0, pendingCharges: 0, observed: 10,
    units: { ...units, input: 610, output: 65 }, amounts: [eur, { ...usd, confirmed: 5400 }] });
  assert.deepEqual(reconcileUsage([...first, late]), final);
  assert.deepEqual(usageTotals(first), expected);
});

test("#305 additional associations grant no second attribution and owner totals contain no identifying dimensions", () => {
  const rows = reconcileUsage(statement);
  const north = usageTotals(rows.filter(r => r.offering === "north"));
  const south = usageTotals(rows.filter(r => r.offering === "south"));
  assert.equal(north.requests, 7);
  assert.equal(south.requests, 3);
  assert.equal(north.requests + south.requests + usageTotals(rows).unallocated, rows.length);
  assert.deepEqual(north.amounts, [{ currency: "EUR", confirmed: 1234, estimates: [] }, { ...usd, confirmed: 500 }]);
  assert.deepEqual(south.amounts, [{ currency: "EUR", credits: 400, estimates: [] }]);
  assert.deepEqual(rows.find(r => r.request === ambiguous.request)?.offerings, ["north", "south"]);
  assert.doesNotMatch(JSON.stringify([north, south]), /alice|bob|scheduled-1|example|pilot-1|session|attempt|initiator|deployment/);
  assert.deepEqual(reconcileUsage([{ ...ambiguous, offerings: [] }])[0].offerings, []);
  const assigned = { ...ambiguous, offering: "south" };
  assert.deepEqual(reconcileUsage([assigned, ambiguous]), reconcileUsage([ambiguous, assigned]));
  assert.equal(reconcileUsage([assigned, ambiguous])[0].offering, "south");
  assert.throws(() => reconcileUsage([assigned, { ...ambiguous, offering: "north" }]));
});

test("#305 unknown, known zero, estimates by revision and provider confirmations cannot overwrite each other on replay", () => {
  const estimate = statement[3], zero = statement[10];
  assert.deepEqual(usageTotals([estimate]).amounts, [{ currency: "USD", estimates: usd.estimates }]);
  assert.deepEqual(usageTotals([zero]).amounts, [{ currency: "USD", confirmed: 0, estimates: [] }]);
  assert.equal(usageTotals([zero]).missingCharges, 0);
  const revised = request(13, { charge: { kind: "estimate", currency: "USD", micros: 3500, tariff: "standard.v3" } });
  assert.deepEqual(usageTotals([revised, estimate, request(14, { charge: estimate.charge })]).amounts,
    [{ currency: "USD", estimates: [{ tariff: "standard.v2", micros: 4000 }, { tariff: "standard.v3", micros: 3500 }] }]);
  const paid = { ...estimate, charge: zero.charge };
  assert.deepEqual(reconcileUsage([estimate, paid, estimate]), [reconcileUsage([paid])[0]]);
  assert.throws(() => reconcileUsage([estimate, paid, { ...estimate, charge: revised.charge }]));
});

test("#305 inconsistent or unscoped evidence, inline content and precision loss stop the report", () => {
  for (const change of [
    { outcome: "failed" }, { at: late.at + 1 }, { session: statement[0].session }, { initiator: { user: "bob" } },
    { units: { input: 61, output: 6 } }, { charge: statement[0].charge }, { offering: "elsewhere" }, { project: "other" },
  ]) assert.throws(() => reconcileUsage([late, { ...late, ...change } as UsageRecord]));
  for (const change of [
    { version: 2 }, { binding: "new" }, { repo: "https://example.test" }, { initiator: { user: "alice", mandate: "job" } },
    { initiator: { mandate: "job" }, payer: "personal" }, { request: "unknown" }, { prompt: "hello" }, { providerRef: "raw" },
    { units: { input: 1, output: 2, text: "source" } }, { units: { input: 1, output: 2, cacheRead: -1 } },
    { units: { input: 1, output: 2, other: [{ unit: "images", count: 2 }, { unit: "images", count: 1 }] } },
    { charge: { currency: "USD", micros: 10, kind: "estimate" } },
    { charge: { ...late.charge, micros: 0.25 } }, { charge: { ...late.charge, currency: "eur" } },
    { charge: { ...late.charge, kind: "estimate", tariff: "sk-" + "x".repeat(16) } },
    { runtime: "local" }, { runtime: "subscription" }, { runtime: "legacy" },
  ]) assert.throws(() => reconcileUsage([{ ...late, ...change } as UsageRecord]));
  const high = Number.MAX_SAFE_INTEGER;
  assert.throws(() => usageTotals([late, request(15, { units: { input: high, output: 1 } })]));
  assert.throws(() => usageTotals([late, request(15, { charge: { kind: "confirmed", currency: "USD", micros: high } })]));
});
