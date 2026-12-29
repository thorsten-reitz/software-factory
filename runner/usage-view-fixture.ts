// A read-only UI statement. No deployment, account or provider is provisioned.
import { usageTotals } from "./usage-accounting.ts";
import type { UsageDetail, UsageReport, UsageSelection } from "./usage-contract.ts";

const base: UsageDetail = {
  repo: "example/catalogue", issue: 17, project: "catalogue", offerings: ["north", "south"], offering: "north",
  request: "a".repeat(64), session: "b".repeat(64), attempt: "c".repeat(64), revision: "d".repeat(64),
  at: Date.UTC(2026, 0, 12, 15), operation: "ask", deployment: "pilot-1", payer: "project", runtime: "api", outcome: "received",
  units: { input: 12, cacheRead: 5, cacheWrite: 3, output: 2, other: [{ unit: "searches", count: 4 }] },
  charge: { kind: "estimate", tariff: "pilot.v2", currency: "EUR", micros: 12345 },
};

export function usageStatement(selection: UsageSelection = { scope: "mine", month: "2026-01" }): UsageReport {
  const rows: UsageDetail[] = [
    base,
    { ...base, request: "e".repeat(64), outcome: "pending", units: undefined, charge: undefined },
    { ...base, request: "f".repeat(64), session: "0".repeat(64), runtime: "subscription", charge: undefined },
  ];
  const scopes: UsageReport["scopes"] = [{ scope: "mine" }, { scope: "project", id: "catalogue", name: "Catalogue" },
    { scope: "offering", id: "north", name: "North" }];
  if (selection.scope === "mine") return { ...selection, scopes, totals: usageTotals(rows), incomplete: true, details: rows };
  return { ...selection, scopes, totals: usageTotals([
    ...rows, { ...base, request: "1".repeat(64), charge: { currency: "USD", kind: "confirmed", micros: 9000 } },
    { ...base, request: "2".repeat(64), charge: { currency: "USD", kind: "credit", micros: 3000 } },
  ]), incomplete: true };
}
