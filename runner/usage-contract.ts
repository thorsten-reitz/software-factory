// #305. Only this projection may leave the reporting service. Amounts are
// non-negative millionths of a currency unit. A credit reduces confirmed spend.
// Input here excludes cached tokens. The enforcement counters remain inclusive.
export type UsageUnits = { input: number; output: number; cacheRead?: number; cacheWrite?: number;
  other?: { unit: "searches" | "images" | "seconds"; count: number }[] };
export type UsageCharge = { kind: "confirmed" | "credit"; currency: string; micros: number } |
  { kind: "estimate"; currency: string; micros: number; tariff: string };
export type UsageDetail = {
  request: string; session: string; attempt: string; at: number; operation: "ask" | "edit" | "model";
  repo: string; issue: number; project: string; offerings: string[]; offering?: string;
  deployment: string; revision: string; payer: "organisation" | "project" | "personal" | "unknown";
  runtime: "api" | "local" | "subscription" | "legacy"; outcome: "received" | "failed" | "pending";
  units?: UsageUnits; charge?: UsageCharge;
};
export type UsageTotals = {
  requests: number; observed: number; unavailable: number; pending: number; units: UsageUnits;
  missingCharges: number; pendingCharges: number; excluded: number; unallocated: number;
  amounts: { currency: string; confirmed?: number; credits?: number; estimates: { tariff: string; micros: number }[] }[];
};
export type UsageScope = { scope: "mine" } | { scope: "project" | "offering"; id: string };
export type UsageSelection = UsageScope & { month: string };
export type UsageReport = UsageSelection & {
  scopes: (UsageScope & { name?: string })[]; totals: UsageTotals; incomplete: boolean;
  details?: UsageDetail[];
};
