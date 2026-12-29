// Private operator registry for direct inference. Neither the
// operator's files nor the credential resolver cross the service boundary.
import { createHmac } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { regular } from "./archive-files.ts";
import { installedAnthropic, validMessagesKey, type MessagesProfile } from "./anthropic-model.ts";
import type { ContinuationSettings } from "./execution-scope.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { installedIonos, isLiveIonos, type IonosProfile } from "./ionos-model.ts";
import type { IonosReport, Report } from "./model-deployment-measure.ts";
import type { Funding } from "./inference-funding.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { credentialFree } from "./workbench-credential-check.ts";
import { askPrompts, maxAskCalls } from "./workbench-pilot-input.ts";
import { modelAdapter, type ModelProvider, type ModelTool } from "./workbench-model.ts";

export type Deployment = MessagesProfile & {
  deploymentId: string; deployment: "staging" | "production"; target: string;
  provider: "anthropic"; protocol: "messages"; runtime: "direct"; audience: string;
  account: string; accountLabel: string; members: string[];
  credentialRef: "workbench-api-key"; credentialVersion: string;
};
export type IonosDeployment = IonosProfile & Pick<Deployment,
  "deploymentId" | "account" | "accountLabel" | "members" | "credentialVersion" | "runtime"> & {
  provider: "ionos"; protocol: "chat-completions"; credentialRef: "workbench-ionos-key";
};
export type DirectDeployment = Deployment | IonosDeployment;
type Measurement = { receipt: string; input: number; output: number };
export type MeasurementReport = {
  suite: "workbench-live/v1"; candidate: string; testedAt: number; ask: Measurement; edit: Measurement;
};
export type Qualification = MeasurementReport & { reviewer: string; expiresAt: number; proof: string };
export type ReviewedTest = Report & Pick<Qualification, "reviewer" | "expiresAt" | "proof">;
export type RegisteredModel = {
  // Only the host can resolve the pre-bound shared IONOS account. Never
  // substitute the Anthropic vault or acquire a caller-supplied transport.
  ionosSender?: () => ModelProvider["send"] | undefined;
  placement?: { operator: string; locations: string[] };
  accountRevision?: string;
  encoding?: () => Pick<ModelProvider, "limits" | "tools" | "encode"> | undefined;
  funding?: Funding;
  adapter: ReturnType<typeof modelAdapter>; catalogue: ModelProvider["registration"];
  deploymentId: string; account: string; accountLabel: string; settings: ContinuationSettings;
  members: string[]; tools: ModelTool[]; parameters: MessagesProfile["settings"];
};
export function registeredSummary(model: RegisteredModel) {
  const { catalogue, deploymentId, account, accountLabel, settings, tools, parameters } = model;
  return structuredClone({ catalogue, deploymentId, account, accountLabel, settings, tools, parameters,
    ...(model.funding && { funding: model.funding.summary }) });
}

export type RegistrationOptions = { file: string; credentials?: string; port?: number; now?: () => number };
type Snapshot = {
  models: RegisteredModel[]; reason: "ready" | "credential" | "registration" | "qualification" | "policy"; rejected: number;
};
const exact = (v: object, keys: string[]) => v && Object.getPrototypeOf(v) === Object.prototype &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const id = (s: string) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(s);
const login = (s: string) => typeof s === "string" && GITHUB_LOGIN.test(s);
const hash = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);

function valid(d: DirectDeployment, key: string) {
  const raw = JSON.stringify(d);
  if (!credentialFree(Buffer.from(raw)) || raw.includes(key) || raw.includes(digest(key))) return false;
  return exact(d, ["deploymentId", "deployment", "target", "provider", "protocol", "runtime", "audience", "account",
    "accountLabel", "members", "credentialRef", "credentialVersion", "model", "settings"]) &&
    [d.deploymentId, d.target, d.audience, d.account, d.credentialVersion].every(id) &&
    ["staging", "production"].includes(d.deployment) && d.runtime === "direct" &&
    (d.provider === "anthropic" && d.protocol === "messages" && d.credentialRef === "workbench-api-key" ||
      d.provider === "ionos" && d.protocol === "chat-completions" && d.credentialRef === "workbench-ionos-key") &&
    typeof d.accountLabel === "string" &&
    /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,79}$/u.test(d.accountLabel) &&
    Array.isArray(d.members) && d.members.length > 0 && d.members.length <= 512 && d.members.every(login) &&
    new Set(d.members.map(m => m.toLowerCase())).size === d.members.length;
}

// The measured proof is distinct from the offline preflight fingerprint.
// Bind the test results to this instance of the credential, without putting
// its digest in the registry. Review and expiry are operator decisions.
export function measurementProof({ suite, candidate, testedAt, ask, edit }: MeasurementReport, key: string) {
  return createHmac("sha256", key).update("workbench-measurement/v1\0")
    .update(fingerprint([suite, candidate, testedAt, ask, edit])).digest("hex");
}

// The operator records the independent test of this exact candidate. A
// change to the key, endpoint, settings, audience or test invalidates approval.
const measured = (m: Measurement) => exact(m, ["receipt", "input", "output"]) && hash(m.receipt) &&
  Number.isSafeInteger(m.input) && m.input > 0 && Number.isSafeInteger(m.output) && m.output > 0;

function qualified(q: Qualification, candidate: string, now: number, key: string) {
  return exact(q, ["suite", "candidate", "reviewer", "testedAt", "expiresAt", "ask", "edit", "proof"]) &&
    q.suite === "workbench-live/v1" && q.candidate === candidate && login(q.reviewer) &&
    Number.isSafeInteger(q.testedAt) && q.testedAt > 0 && q.testedAt <= now &&
    Number.isSafeInteger(q.expiresAt) && q.expiresAt > now &&
    measured(q.ask) && measured(q.edit) && q.ask.receipt !== q.edit.receipt && q.proof === measurementProof(q, key);
}

function credential(directory = process.env.CREDENTIALS_DIRECTORY, ionos = false) {
  if (!directory || !isAbsolute(directory)) throw Error("Credential unavailable");
  const bytes = regular(join(directory, ionos ? "workbench-ionos-key" : "workbench-api-key"), ionos ? 8194 : 512, true).data;
  return bytes.toString("utf8").replace(/\r?\n$/, "");
}

function read(file: string) {
  if (!isAbsolute(file)) throw Error("Registration unavailable");
  return JSON.parse(regular(file, 256 * 1024, true).data.toString("utf8"));
}

// Local, offline preflight for one private candidate, within the credential
// unit. A fingerprint alone is never a qualification or an activation.
export function candidateRevision(file: string) {
  return candidateProvider(file)?.registration.revision;
}

export function measuredCandidate(file: string, report: MeasurementReport) {
  const key = credential();
  const provider = candidateProvider(file, key);
  if (!provider || provider.registration.revision !== report.candidate) throw Error("Candidate changed");
  return { ...report, proof: measurementProof(report, key) };
}

function candidateProvider(file: string, key = credential()) {
  const candidate: Deployment = read(file);
  if (candidate.provider !== "anthropic" || !valid(candidate, key)) return;
  const provider = installedAnthropic(candidate, key);
  if (provider) provider.attribution = { deploymentId: candidate.deploymentId, account: candidate.account };
  return provider;
}

// Callable only by the separately invoked synthetic staging measurement.
// Neither the installed service nor the browser accepts a candidate.
export function measurementAdapter(file: string, expected: string, target: string) {
  return modelAdapter(() => {
    const provider = candidateProvider(file);
    if (provider?.registration.revision === expected && provider.registration.deployment === "staging" &&
        provider.registration.target === target && provider.registration.routes.model?.audience === "engine-team") return provider;
  });
}

// Only the assistant may resolve a reviewed transport. Keep key material
// within this module and its adapter, even during qualification.
export function reviewedMessages(deployment: Deployment, credentials?: string, port?: number, metadata?: object) {
  const key = credential(credentials);
  // The reviewed alias and location fields can also reach the operator
  // view. Apply the private credential exclusion to the entire projection.
  const raw = JSON.stringify(metadata ?? {});
  if (deployment.provider !== "anthropic" || !valid(deployment, key) || raw.includes(key) || raw.includes(digest(key))) return;
  const provider = installedAnthropic(deployment, key, port);
  if (!provider) return;
  provider.attribution = { deploymentId: deployment.deploymentId, account: deployment.account };
  return {
    provider,
    sign: (report: Report) => report.suite === "workbench-live/v1" ? measurementProof(report, key) : "",
    verify: (q: ReviewedTest, candidate: string, now: number) =>
      q.suite === "workbench-live/v1" && qualified(q, candidate, now, key),
  };
}

// Distinct evidence domain and closed schema. The mode follows the actual
// transport. A draft, simulated test or Messages receipt cannot set it.
export function reviewedIonos(deployment: IonosDeployment, credentials?: string, port?: number, metadata?: object) {
  const key = credential(credentials, true);
  const raw = JSON.stringify(metadata ?? {});
  if (deployment.provider !== "ionos" || !valid(deployment, key) || raw.includes(key) || raw.includes(digest(key))) return;
  const provider = installedIonos(deployment, key, port);
  if (!provider) return;
  const mode = isLiveIonos(provider) ? "live" : "test";
  if ((port === undefined) !== (mode === "live")) return;
  provider.attribution = { deploymentId: deployment.deploymentId, account: deployment.account };
  function proof({ suite, candidate, testedAt, ask, destination, model, provider, mode, calls }: IonosReport) {
    return createHmac("sha256", key).update("ionos-qualification/v1\0")
      .update(fingerprint([suite, candidate, testedAt, ask, destination, model, provider, mode, calls])).digest("hex");
  }
  return {
    provider,
    sign: (report: Report) => report.suite === "ionos-ask/v1" ? proof(report) : "",
    verify: (q: ReviewedTest, candidate: string, now: number) =>
      exact(q, ["suite", "candidate", "testedAt", "calls", "ask", "mode", "provider", "model", "destination",
        "reviewer", "expiresAt", "proof"]) && q.suite === "ionos-ask/v1" && q.mode === mode &&
      q.provider === "ionos" && q.destination === "ionos-chat" && q.model === deployment.model &&
      Number.isSafeInteger(q.calls) && q.calls >= 2 * askPrompts.length && q.calls <= maxAskCalls &&
      q.candidate === candidate && login(q.reviewer) && measured(q.ask) &&
      Number.isSafeInteger(q.testedAt) && q.testedAt > 0 && q.testedAt <= now &&
      Number.isSafeInteger(q.expiresAt) && q.expiresAt > now && q.proof === proof(q),
  };
}

export function legacySnapshot({ file, credentials, port, now = Date.now }: RegistrationOptions) {
  type Row = { provider: ModelProvider; deployment: Deployment; qualification: Qualification };
  const rows: Row[] = [];
  const ambiguous = new Set<string>();
  const result = (reason: Snapshot["reason"], rejected = 0) => ({ rows, reason, rejected, ambiguous });
  let entries: (Deployment & { qualification: Qualification })[];
  try { entries = read(file); } catch { return result("registration"); }
  if (!Array.isArray(entries) || !entries.length || entries.length > 8) return result("registration");
  let key: string;
  try { key = credential(credentials); } catch { return result("credential", entries.length); }
  if (!validMessagesKey(key, port)) return result("credential", entries.length);
  const candidates: Row[] = [];
  let reason: Snapshot["reason"] = "registration";
  for (const entry of entries) {
    try {
      const { qualification, ...deployment } = entry;
      if (deployment.provider !== "anthropic" || !valid(deployment, key)) continue;
      const provider = installedAnthropic(deployment, key, port);
      if (!provider) continue;
      const candidate = provider.registration.revision;
      if (!qualified(qualification, candidate, now(), key)) {
        reason = "qualification";
        continue;
      }
      const { deploymentId, account } = deployment;
      provider.registration.revision = fingerprint(["installed-messages/v1", candidate, qualification]);
      provider.attribution = { deploymentId, account };
      candidates.push({ provider, deployment, qualification });
    } catch { /* A malformed entry cannot break a different deployment. */ }
  }
  // Reject ambiguous valid IDs together. A malformed sibling has no vote.
  const ids = candidates.map(c => c.deployment.deploymentId);
  for (const id of ids) if (ids.indexOf(id) !== ids.lastIndexOf(id)) ambiguous.add(id);
  rows.push(...candidates.filter(row => !ambiguous.has(row.deployment.deploymentId)));
  return result(rows.length ? "ready" : reason, entries.length - rows.length);
}

export function installedModels(options: RegistrationOptions) {
  return registeredModels(() => legacySnapshot(options));
}

export function registeredModels(load: () => {
  rows: { provider: ModelProvider; deployment: DirectDeployment; placement?: RegisteredModel["placement"] }[];
  reason: Snapshot["reason"]; rejected: number;
}) {
  return (): Snapshot => {
    const { rows, reason, rejected } = load();
    const models = rows.map(({ provider, deployment, placement }) => {
      const { deploymentId, account, accountLabel, members, model, settings } = deployment;
      const { registration: catalogue, tools } = provider;
      const revision = catalogue.revision;
      // Reopen the private registry and systemd credential at every use.
      // An old adapter cannot silently acquire a replacement deployment.
      const resolve = () => load().rows.find(row => row.provider.registration.revision === revision)?.provider;
      const adapter = modelAdapter(resolve);
      // Share only the reviewed protocol and limits with a separately
      // approved account. Never pass along the operator's sender.
      const encoding = () => {
        const current = resolve();
        if (current) return { limits: current.limits, tools: current.tools, encode: current.encode };
      };
      return { adapter, encoding, catalogue, deploymentId, account, accountLabel, tools, parameters: settings,
        ...(deployment.provider === "ionos" && { ionosSender: () => resolve()?.send }),
        ...(placement && { placement }), accountRevision: fingerprint([account, deployment.credentialRef, deployment.credentialVersion]),
        members: members.map(m => m.toLowerCase()),
        settings: { provider: catalogue.provider, model, driver: deployment.protocol,
          effort: "effort" in settings && settings.effort || "normal" } };
    });
    return { models, reason, rejected };
  };
}
