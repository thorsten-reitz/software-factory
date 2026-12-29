// Private release evidence. No config switches, rollout, label or PR writes.
// A skipped or unverified observation is never promoted by an offline result.
import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { hasReceipt, inspectHistory } from "./action-history.ts";
import { regular } from "./archive-files.ts";
import { currentConfig, FACTORY_DIR, REPO_NAME, type Config } from "./config.ts";
import { assistanceRevision } from "./foss-assistance.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";
import { ra } from "./security-adoption-fixture.ts";
import { fixtureModel } from "./workbench-model-fixture.ts";
import type { inspectReleaseLegacy } from "./workbench-release-legacy.ts";
import type { releasePilot } from "./workbench-release-pilot.ts";
import { inventory, pilotGit } from "./workbench-release-sources.ts";
import { engineeringStatus } from "./workbench-routing.ts";

type Assistant = Awaited<ReturnType<ReturnType<typeof releasePilot>["exercise"]>>;
type Legacy = NonNullable<Awaited<ReturnType<typeof inspectReleaseLegacy>>>;
const sha = (v: unknown) => typeof v === "string" && /^[a-f0-9]{40}$/.test(v);
const hash = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const time = (v: number) => Number.isSafeInteger(v) && v > 0 && v <= Date.now();
export function requireRelease(ok: unknown): asserts ok {
  if (!ok) throw Error("Release evidence unavailable");
}

export function stagingHost(snapshot: Config, repo: string) {
  const cfg = currentConfig(snapshot), deployment = cfg.agentExecution;
  const route = engineeringStatus(cfg, repo);
  requireRelease(deployment?.deployment === "staging" && REPO_NAME.test(repo) && cfg.repos.includes(repo) &&
    route.mode === "legacy" && route.reason === "legacy");
  const { dev, ino } = lstatSync(cfg.dataDir);
  const host = fingerprint([hostname(), realpathSync.native(cfg.dataDir), dev, ino, deployment.target,
    repo, cfg.enforcePolicies, cfg.securityProfiles]);
  return { host, target: deployment.target };
}

export function installedRevision() {
  const head = pilotGit(FACTORY_DIR, ["rev-parse", "--verify", "HEAD"]).toString().trim();
  requireRelease(sha(head) && !pilotGit(FACTORY_DIR, ["status", "--porcelain", "--untracked-files=no"]).length);
  return head;
}

export function privateDirectory(path: string) {
  const stat = lstatSync(path);
  requireRelease(isAbsolute(path) && resolve(path) === realpathSync.native(path) && stat.isDirectory() &&
    (process.platform === "win32" || stat.uid === process.getuid!() && !(stat.mode & 0o077)));
}
export function privateJson(path: string) {
  requireRelease(isAbsolute(path) && resolve(path) === realpathSync.native(path));
  return JSON.parse(regular(path, 1024 * 1024, true).data.toString("utf8"));
}
export function reserveRun(dir: string, cfg: Config) {
  requireRelease(resolve(dir) === dir);
  privateDirectory(dirname(dir));
  for (const root of [FACTORY_DIR, cfg.dataDir]) {
    const path = relative(realpathSync.native(root), resolve(dir));
    requireRelease(path.startsWith(".." + (process.platform === "win32" ? "\\" : "/")) || isAbsolute(path));
  }
  mkdirSync(dir, { mode: 0o700 });
  syncDirectory(dirname(dir));
  privateDirectory(dir);
}
export function record(dir: string, name: string, value: unknown) {
  privateDirectory(dir);
  requireRelease(/^[a-z0-9-]+$/.test(name));
  writeFileSync(join(dir, name + ".json"), JSON.stringify(value, null, 2) + "\n",
    { flag: "wx", mode: 0o600, flush: true });
  syncDirectory(dir);
}

export function openedRun(dir: string) {
  privateDirectory(dir);
  const { revision, host, repo, dataDir, at, item } = privateJson(join(dir, "started.json"));
  requireRelease(sha(revision) && hash(host) && hash(item) && typeof repo === "string" && REPO_NAME.test(repo) && time(at) &&
    typeof dataDir === "string" && dirname(dataDir) === dir && /^sf-adoption-[a-zA-Z0-9]+$/.test(basename(dataDir)));
  privateDirectory(dataDir);
  return { revision, host, repo, dataDir, at, item };
}

// Seal each observation against the run's existing witness. A copied or
// edited JSON report alone cannot promote a recording or settle a hold.
type Observation = "assistant" | "legacy";
export function observationRef(run: ReturnType<typeof openedRun>, kind: Observation, result: unknown) {
  const request = fingerprint(["workbench-release/v1", kind, run]);
  return { request, descriptor: fingerprint([request, result]) };
}
function observation(dir: string, kind: Observation) {
  const run = openedRun(dir), result = privateJson(join(dir, kind + ".json"));
  const { request, descriptor } = observationRef(run, kind, result);
  requireRelease(hasReceipt({ dataDir: run.dataDir } as Config, request, descriptor));
  return result;
}

// Reopen the private action journal and its independent witness. Never
// echo arbitrary strings from a report, provider or GitHub response.
export function verifiedCalls(dataDir: string, proof: Assistant) {
  requireRelease(proof.accepted === 1 && proof.rejected === 1);
  return pilotCalls(dataDir, proof);
}

// Only for the guided worker before a human reviews the two edits.
export function verifiedDraftCalls(dataDir: string, proof: Assistant) {
  requireRelease(proof.accepted === 0 && proof.rejected === 0);
  return pilotCalls(dataDir, proof);
}

function pilotCalls(dataDir: string, proof: Assistant) {
  requireRelease(proof.policy === assistanceRevision && proof.questions === 3 &&
    proof.writes === 0 && proof.disabled === true && hash(proof.item) &&
    proof.sources === inventory(join(dataDir, "guides")) && Array.isArray(proof.calls));
  const history = inspectHistory({ dataDir } as Config, proof.item);
  const dispatches = history.rows.filter(r => r.kind === "dispatch");
  requireRelease(history.status === "verified" && dispatches.length === proof.calls.length);
  const runs = new Map<string, string[]>();
  const calls = proof.calls.map((call, i) => {
    const r = dispatches[i];
    requireRelease(r.service === fingerprint("workbench-assistant"));
    if (proof.mode === "live" && r.operation === "model")
      requireRelease(r.target === fingerprint([ra, 42, "anthropic-messages", "anthropic", fixtureModel, undefined]) &&
        r.audience === fingerprint("engine-team"));
    const receipt = history.rows.find(s => s.sequence === call.receipt);
    requireRelease(hash(r.run) && hash(r.request) && hash(r.effect) && time(r.at) &&
      (r.operation === "source-read" || r.operation === "model") &&
      r.sequence === call.dispatch && r.run === call.run && r.operation === call.operation && r.at === call.at &&
      r.request === call.request && r.policy === call.policy && r.payload === call.payload && receipt?.kind === "observed" &&
      receipt.sequence > r.sequence && receipt.descriptor === r.descriptor && receipt.request === r.request &&
      receipt.attempt === r.attempt && receipt.effect === r.effect && receipt.run === r.run &&
      hash(receipt.result) && receipt.result === call.result);
    const ops = runs.get(r.run) ?? [];
    ops.push(r.operation);
    runs.set(r.run, ops);
    return { operation: r.operation, at: r.at, run: r.run, request: r.request, outcome: receipt.result };
  });
  requireRelease(runs.size === 4 && [...runs.values()].every(ops =>
    ops[0] === "model" && ops.includes("source-read") && ops.at(-1) === "model"));
  return calls;
}

export function liveEvidence(dir: string) {
  const run = openedRun(dir);
  const proof: Assistant = observation(dir, "assistant");
  requireRelease(proof.mode === "live" && proof.item === run.item && proof.provider === "anthropic" &&
    proof.model === fixtureModel && hash(proof.registration));
  const calls = verifiedCalls(run.dataDir, proof);
  requireRelease(calls[0].at >= run.at);
  const assistant = { policy: assistanceRevision, adapter: "anthropic-messages", model: fixtureModel,
    registration: proof.registration, calls, writes: 0, questions: 3, accepted: 1, rejected: 1, disabled: true };
  return { ...run, assistant, binding: fingerprint([run, assistant]) };
}

export function concurrentLegacy(legacy: Legacy, calls: ReturnType<typeof verifiedCalls>) {
  const { mode, pr, head, startedAt, finishedAt, check, build, acceptance, ci } = legacy;
  // The complete second containing GitHub's label event must fall between
  // model sends. GitHub only gives us second precision.
  requireRelease(mode === "legacy" && sha(head) && Number.isSafeInteger(pr) && pr > 0 &&
    [check, build, acceptance, ci].every(hash) && time(startedAt) && time(finishedAt) && startedAt < finishedAt &&
    calls.some(c => c.operation === "model" && c.at < startedAt) &&
    calls.some(c => c.operation === "model" && c.at >= startedAt + 1000));
  return { mode, pr, head, startedAt, finishedAt, check, build, acceptance, ci };
}

export function releaseStatus(dir: string) {
  const pending = { assistant: "pending", engineering: "pending", upgradeAndRollback: "operator review pending",
    offline: "separate CI evidence", protectedEngineering: "held" };
  if (!existsSync(dir)) return pending;
  const run = openedRun(dir);
  if (!existsSync(join(dir, "assistant.json"))) {
    const history = inspectHistory({ dataDir: run.dataDir } as Config, run.item);
    const references = [...new Set(history.rows.filter(r => r.kind === "dispatch" && hash(r.run)).map(r => r.run))];
    return { ...pending, revision: run.revision, assistant: "held for investigation", references };
  }
  const { assistant, binding } = liveEvidence(dir);
  const result = { ...pending, revision: run.revision, assistant };
  if (!existsSync(join(dir, "legacy.json"))) return result;
  const saved = observation(dir, "legacy");
  requireRelease(binding === saved.binding);
  return { ...result, engineering: concurrentLegacy(saved.legacy, assistant.calls) };
}
