// Private, reviewed evidence for one complete receiver. A provider name,
// model label or advertised region is never proof of operational control.
import { credentialFree } from "./workbench-credential-check.ts";

export const deploymentProfiles = ["strict-eu/v1", "self-hosted/v1"] as const;
export type DeploymentProfile = typeof deploymentProfiles[number];
export type DeploymentTarget = {
  deploymentId: string; registration: string; provider: string; model: string; runtime: string;
  account: string; accountRevision: string; destination: string; audience: string;
  operation: "ask" | "edit" | "engineering"; tools: string[];
  // A #299 preset also pins these two declarations. Verify them against
  // independent evidence rather than deriving a region from the endpoint.
  operator?: string; locations?: string[];
};
type Review<T> = {
  value: T; evidence: string; reviewer: string; revision: number;
  reviewedAt: number; expiresAt: number; approved: boolean;
};
export type DeploymentService = {
  id: string; kind: "model" | "runtime" | "tool" | "dependency";
  processing: Review<string[]>; storage: Review<string[]>;
  operator: Review<{ id: string; country: string }>; jurisdiction: Review<string[]>;
  access: Review<string[]>; hosting: Review<"self" | "hosted">; retentionDays: Review<number>;
  onward: Review<{ services: string[]; subprocessors: string[]; logs: string[]; telemetry: string[] }>;
};
export type DeploymentFacts = {
  version: 1; target: DeploymentTarget; selfOperator: string; services: DeploymentService[];
};

// Frozen v1 country sets. Unknown codes, region labels and placeholders
// cannot demonstrate a location, even for a purely self-operated route.
const eu = new Set("AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE".split(" "));
const countries = new Set((
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP " +
  "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS " +
  "MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU " +
  "RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ " +
  "UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" "));

const exact = (v: object, keys: string[]) => !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
// Match the registry's alias grammar without importing the Admin request
// parser into the lower-level engineering and policy modules.
const alias = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(s);
const identity = (s: string) => alias(s) && !/^(unknown|unspecified)$/i.test(s);
const digest = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const time = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000;
const list = (a: string[], valid: (s: string) => boolean) => Array.isArray(a) && a.length <= 256 &&
  new Set(a).size === a.length && [...a].every(valid);
const locations = (a: string[], empty = false) => list(a, v => countries.has(v)) && (empty || a.length > 0);

export function validDeploymentTarget(t: DeploymentTarget) {
  const declared = t && (t.operator !== undefined || t.locations !== undefined);
  return exact(t, ["deploymentId", "registration", "provider", "model", "runtime", "account", "accountRevision",
    "destination", "audience", "operation", "tools", ...(declared ? ["operator", "locations"] : [])]) &&
    [t.deploymentId, t.provider, t.model, t.runtime, t.account, t.destination, t.audience].every(alias) &&
    digest(t.registration) && digest(t.accountRevision) && ["ask", "edit", "engineering"].includes(t.operation) &&
    Array.isArray(t.tools) && list([t.destination, t.runtime, ...t.tools], alias) &&
    (!declared || identity(t.operator!) && locations(t.locations!)) && credentialFree(Buffer.from(JSON.stringify(t)));
}

function reviewed(row: Review<unknown>, now: number, seen: Set<string>) {
  if (!exact(row, ["value", "evidence", "reviewer", "revision", "reviewedAt", "expiresAt", "approved"]) ||
      row.approved !== true || !identity(row.evidence) || !identity(row.reviewer) || seen.has(row.evidence) ||
      !Number.isSafeInteger(row.revision) || row.revision < 1 ||
      !time(row.reviewedAt) || !time(row.expiresAt) || row.reviewedAt > now || row.expiresAt <= now) return false;
  seen.add(row.evidence);
  return true;
}

function approvedService(s: DeploymentService, facts: DeploymentFacts, profiles: DeploymentProfile[],
    now: number, seen: Set<string>) {
  if (!exact(s, ["kind", "id", "processing", "storage", "operator", "jurisdiction", "access", "hosting", "retentionDays", "onward"]) ||
      !alias(s.id) || ![s.processing, s.storage, s.operator, s.jurisdiction, s.access, s.hosting, s.retentionDays, s.onward]
        .every(row => reviewed(row, now, seen))) return false;
  const { value: operator } = s.operator, { value: onward } = s.onward;
  if (!exact(operator, ["id", "country"]) || !identity(operator.id) || !countries.has(operator.country) ||
      !locations(s.processing.value) || !locations(s.storage.value, true) || !locations(s.jurisdiction.value) ||
      !locations(s.access.value, true) || !["self", "hosted"].includes(s.hosting.value) ||
      !Number.isSafeInteger(s.retentionDays.value) || s.retentionDays.value < 0 ||
      !exact(onward, ["services", "subprocessors", "logs", "telemetry"]) ||
      !Object.values(onward).every(ids => list(ids, alias))) return false;
  if (s.kind === "model" && facts.target.operator !== undefined &&
      (operator.id !== facts.target.operator || s.processing.value.length !== facts.target.locations!.length ||
       !facts.target.locations!.every(country => s.processing.value.includes(country)))) return false;
  // The pinned Model Hub receiver is operated by IONOS. A contradictory
  // review cannot convert this endpoint into a self-hosted deployment.
  if (s.id === facts.target.destination && facts.target.provider === "ionos" &&
      s.id === "ionos-chat" && s.hosting.value !== "hosted") return false;
  if (profiles.includes("strict-eu/v1") && ![operator.country, ...s.processing.value, ...s.storage.value,
    ...s.jurisdiction.value, ...s.access.value].every(country => eu.has(country))) return false;
  if (profiles.includes("self-hosted/v1") && (s.hosting.value !== "self" || operator.id !== facts.selfOperator))
    return false;
  return true;
}

// The caller matches the observed target, checks the approved self-operator
// identity and binds these records into the action's policy revision.
export function eligibleFacts(facts: DeploymentFacts, profiles: DeploymentProfile[], now: number): boolean {
  try {
    if (!time(now) || !Array.isArray(profiles) || ![...profiles].every(p => deploymentProfiles.includes(p)) ||
        !exact(facts, ["version", "target", "selfOperator", "services"]) || facts.version !== 1 ||
        !validDeploymentTarget(facts.target) || !identity(facts.selfOperator) ||
        !Array.isArray(facts.services) || !facts.services.length || facts.services.length > 256 ||
        !credentialFree(Buffer.from(JSON.stringify(facts)))) return false;
    const services = new Map<string, DeploymentService>(), seen = new Set<string>();
    for (const s of facts.services) {
      if (services.has(s.id) || !approvedService(s, facts, profiles, now, seen)) return false;
      services.set(s.id, s);
    }
    const visited = new Set<string>(), pending = new Set<string>();
    function visit(id: string, kind: DeploymentService["kind"]): boolean {
      const s = services.get(id);
      if (!s || s.kind !== kind || pending.has(id)) return false;
      if (visited.has(id)) return true;
      pending.add(id);
      for (const next of Object.values(s.onward.value).flat()) if (!visit(next, "dependency")) return false;
      pending.delete(id);
      visited.add(id);
      return true;
    }
    const { destination, runtime, tools } = facts.target;
    return visit(destination, "model") && visit(runtime, "runtime") &&
      tools.every(tool => visit(tool, "tool")) && visited.size === services.size;
  } catch { return false; }
}
