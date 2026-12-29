// One observation per dispatched request, never a technical reservation. The
// host verifies the workspace binding and source before accepting a statement.
import { isDeepStrictEqual } from "node:util";
import { REPO_NAME } from "./config.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { deploymentId } from "./model-deployment-contract.ts";
import type { UsageCharge, UsageDetail, UsageTotals, UsageUnits } from "./usage-contract.ts";
import { credentialFree } from "./workbench-credential-check.ts";

export type UsageRecord = UsageDetail & {
  version: 1; binding: string; initiator: { user: string } | { mandate: string };
};

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid or inconsistent usage evidence");
}
const fields = (row: object, required: string[], optional: string[] = []) => row && typeof row === "object" &&
  Object.getPrototypeOf(row) === Object.prototype && required.every(k => Object.hasOwn(row, k)) &&
  Object.entries(row).every(([k, v]) => v !== undefined && (required.includes(k) || optional.includes(k)));
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const digest = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const name = (s: string) => typeof s === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(s);

function validate(row: UsageRecord) {
  check(fields(row, ["version", "binding", "initiator", "request", "session", "attempt", "at", "operation",
    "repo", "issue", "project", "offerings", "deployment", "revision", "payer", "runtime", "outcome"],
    ["offering", "units", "charge"]));
  const { initiator, binding, units, charge, offerings, offering } = row;
  check(row.version === 1 && typeof binding === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(binding) &&
    [row.request, row.session, row.attempt, row.revision].every(digest) && count(row.at) && row.at <= 8640000000000000 &&
    deploymentId(row.deployment) && ["ask", "edit", "model"].includes(row.operation) &&
    ["organisation", "project", "personal", "unknown"].includes(row.payer) &&
    ["api", "legacy", "local", "subscription"].includes(row.runtime) && ["pending", "received", "failed"].includes(row.outcome));
  check(initiator && typeof initiator === "object" && ("user" in initiator ?
    fields(initiator, ["user"]) && typeof initiator.user === "string" && GITHUB_LOGIN.test(initiator.user) &&
      initiator.user === initiator.user.toLowerCase() :
    fields(initiator, ["mandate"]) && deploymentId(initiator.mandate) && row.payer !== "personal"));
  check(typeof row.repo === "string" && REPO_NAME.test(row.repo) && count(row.issue) && row.issue > 0 &&
    name(row.project) && Array.isArray(offerings) && new Set(offerings).size === offerings.length &&
    [...offerings].every(name) && (offering === undefined || offerings.includes(offering)));
  if (units !== undefined) {
    check(fields(units, ["input", "output"], ["cacheRead", "cacheWrite", "other"]) &&
      [units.input, units.output].every(count) && (units.cacheRead === undefined || count(units.cacheRead)) &&
      (units.cacheWrite === undefined || count(units.cacheWrite)));
    const { other } = units;
    if (other !== undefined) check(Array.isArray(other) && other.length <= 3 &&
      [...other].every(o => fields(o, ["unit", "count"]) && ["images", "seconds", "searches"].includes(o.unit) && count(o.count)) &&
      new Set(other.map(o => o.unit)).size === other.length);
  }
  if (charge !== undefined) check(row.runtime === "api" && charge &&
    fields(charge, ["kind", "currency", "micros"], charge.kind === "estimate" ? ["tariff"] : []) &&
    typeof charge.currency === "string" && /^[A-Z]{3}$/.test(charge.currency) && count(charge.micros) &&
    (charge.kind === "estimate" ? deploymentId(charge.tariff) : ["confirmed", "credit"].includes(charge.kind)));
  check(credentialFree(Buffer.from(JSON.stringify(row))));
}

// Reconcile in either order, including after a restart. Keep estimates and
// provider evidence apart until the end so a late replay cannot mask a
// conflicting earlier observation or downgrade a provider-confirmed amount.
export function reconcileUsage(rows: UsageRecord[]): UsageRecord[] {
  type Entry = { identity: Omit<UsageRecord, "units" | "charge" | "outcome">; outcome: UsageRecord["outcome"];
    units?: UsageUnits; estimate?: UsageCharge; provider?: UsageCharge };
  const entries = new Map<string, Entry>();
  for (const row of rows) {
    validate(row);
    const { outcome, units, charge, offering, ...identity } = structuredClone(row);
    identity.offerings.sort();
    const entry: Entry = entries.get(row.request) ?? { identity, outcome };
    const { offering: assigned, ...original } = entry.identity;
    check(isDeepStrictEqual(original, identity));
    // A reviewed attribution can fill a gap, never move an existing charge
    // or multiply it across the links used for navigation.
    if (offering) {
      check(!assigned || assigned === offering);
      entry.identity.offering = offering;
    }
    if (outcome !== "pending") {
      check(entry.outcome === "pending" || entry.outcome === outcome);
      entry.outcome = outcome;
    }
    if (units) {
      units.other?.sort((a, b) => a.unit.localeCompare(b.unit));
      check(!entry.units || isDeepStrictEqual(entry.units, units));
      entry.units = units;
    }
    if (charge) {
      const source = charge.kind === "estimate" ? "estimate" : "provider";
      check(!entry[source] || isDeepStrictEqual(entry[source], charge));
      entry[source] = charge;
    }
    entries.set(row.request, entry);
  }
  return [...entries.values()].map(({ identity, outcome, units, estimate, provider }) => {
    const charge = provider ?? estimate;
    return { ...identity, outcome, ...(units && { units }), ...(charge && { charge }) };
  }).sort((a, b) => a.at - b.at || a.request.localeCompare(b.request));
}

function add(a: number | undefined, b: number) {
  const sum = (a ?? 0) + b;
  check(count(sum));
  return sum;
}

// Call with the authorised subset of a reconciled statement. No member,
// session, request, account, or deployment dimensions enter owner totals.
export function usageTotals(rows: UsageDetail[]): UsageTotals {
  const totals: UsageTotals = { requests: rows.length, observed: 0, unavailable: 0, pending: 0,
    units: { input: 0, output: 0 }, missingCharges: 0, pendingCharges: 0, excluded: 0, unallocated: 0, amounts: [] };
  for (const { outcome, units, charge, offering, runtime } of rows) {
    if (!offering) totals.unallocated++;
    if (units) {
      totals.observed++;
      for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) {
        if (units[key] !== undefined) totals.units[key] = add(totals.units[key], units[key]);
      }
      for (const { unit, count } of units.other ?? []) {
        const other = (totals.units.other ??= []);
        const item = other.find(o => o.unit === unit);
        if (item) item.count = add(item.count, count);
        else other.push({ unit, count });
      }
    } else if (outcome === "pending") totals.pending++;
    else totals.unavailable++;
    if (runtime !== "api") totals.excluded++;
    else if (!charge) {
      if (outcome === "pending") totals.pendingCharges++;
      else totals.missingCharges++;
    } else {
      const { currency, micros } = charge;
      let amount = totals.amounts.find(a => a.currency === currency);
      if (!amount) {
        amount = { currency, estimates: [] };
        totals.amounts.push(amount);
      }
      if (charge.kind === "estimate") {
        const estimate = amount.estimates.find(e => e.tariff === charge.tariff);
        if (estimate) estimate.micros = add(estimate.micros, micros);
        else amount.estimates.push({ tariff: charge.tariff, micros });
      } else if (charge.kind === "confirmed") amount.confirmed = add(amount.confirmed, micros);
      else amount.credits = add(amount.credits, micros);
    }
  }
  totals.units.other?.sort((a, b) => a.unit.localeCompare(b.unit));
  totals.amounts.sort((a, b) => a.currency.localeCompare(b.currency));
  for (const a of totals.amounts) a.estimates.sort((x, y) => x.tariff.localeCompare(y.tariff));
  return totals;
}
