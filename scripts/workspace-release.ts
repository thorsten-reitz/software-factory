// Manual, isolated #233 rehearsal. No server, factory handover, rollout,
// repo publication, automatic retries or general-purpose prompt entry.
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { appendReceipt } from "../runner/action-history.ts";
import { anthropicModel, type AnthropicSettings } from "../runner/anthropic-model.ts";
import { loadConfig, type Config } from "../runner/config.ts";
import { assistanceRevision } from "../runner/foss-assistance.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { inspectReleaseLegacy } from "../runner/workbench-release-legacy.ts";
import { releasePilot } from "../runner/workbench-release-pilot.ts";
import {
  concurrentLegacy, installedRevision, liveEvidence, privateJson, record, releaseStatus,
  observationRef, openedRun, requireRelease, reserveRun, stagingHost, verifiedCalls,
} from "../runner/workbench-release.ts";

function saveObservation(dir: string, kind: "assistant" | "legacy", result: unknown) {
  const run = openedRun(dir), service = fingerprint("workbench-release/v1");
  const { request, descriptor } = observationRef(run, kind, result);
  requireRelease(appendReceipt({ dataDir: run.dataDir } as Config, {
    operation: "control", kind: "observed", reason: "verification", at: Date.now(),
    item: run.item, projects: [], actor: service, service, correlation: request, attempt: request,
    request, policy: fingerprint(assistanceRevision), evidence: descriptor, scope: run.host, descriptor,
  }, request, descriptor));
  record(dir, kind, result);
}

async function live(dir: string, repo: string, settingsFile: string) {
  requireRelease(stdin.isTTY && stdout.isTTY && !process.env.SF_WORKBENCH_LEGACY_READ_TOKEN);
  const cfg = loadConfig(), { host, target } = stagingHost(cfg, repo);
  const revision = installedRevision();
  const approved = fingerprint(privateJson(settingsFile));
  const settings = () => {
    const s: AnthropicSettings = privateJson(settingsFile);
    requireRelease(fingerprint(s) === approved && stagingHost(cfg, repo).host === host &&
      s.deployment === "staging" && s.target === target &&
      s.audience === "engine-team" && s.tools.includes("search") && s.tools.includes("read"));
    return s;
  };
  const adapter = anthropicModel(settings);
  const catalogue = adapter.catalogue();
  requireRelease(catalogue?.deployment === "staging");
  const ui = createInterface({ input: stdin, output: stdout });
  ui.once("SIGINT", () => process.exit(130)); // An interrupted send stays held.
  const confirm = async (prompt: string, phrase: string) =>
    requireRelease(await ui.question(prompt + " Type " + phrase + " to continue.\n") === phrase);
  try {
    await confirm("Authorise up to 16 billable " + catalogue.model + " calls with the fixed synthetic tasks and Git guides?", "SEND");
    requireRelease(installedRevision() === revision && fingerprint(adapter.catalogue()) === fingerprint(catalogue));
    reserveRun(dir, cfg);
    process.env.TMPDIR = dir;
    const pilot = releasePilot(settings);
    const at = Date.now();
    record(dir, "started", { host, revision, repo, at, item: pilot.item, dataDir: pilot.dataDir });
    const proof = await pilot.exercise(async (step, turn) => {
      const file = "review-" + (step + 1);
      record(dir, file, turn);
      // No provider text goes to the terminal. Inspect the private file
      // in a plain text viewer before making the local document decision.
      const review = "Inspect " + file + ".json including the quoted passages and operation reference.";
      if (!step) await confirm(review + " Submit the separate Legacy issue now. Wait at least a second after factory:new.", "SUBMITTED");
      else if (step === 3) await confirm(review + " Accept the first draft change and reject the second?", "ACCEPT 1 REJECT 2");
      else await confirm(review, "CONTINUE");
      requireRelease(installedRevision() === revision && fingerprint(adapter.catalogue()) === fingerprint(catalogue));
    });
    verifiedCalls(pilot.dataDir, proof);
    saveObservation(dir, "assistant", proof);
  } finally { ui.close(); }
}

async function verify(dir: string, issue: string, pr: string, head: string) {
  requireRelease(!process.env.SF_WORKBENCH_ANTHROPIC_KEY && /^[1-9]\d*$/.test(issue) && /^[1-9]\d*$/.test(pr));
  const cfg = loadConfig();
  const { revision, host, repo, binding, assistant } = liveEvidence(dir);
  const sameHost = () => installedRevision() === revision && stagingHost(cfg, repo).host === host;
  requireRelease(sameHost());
  const legacy = await inspectReleaseLegacy(cfg, { repo, issue: Number(issue), pr: Number(pr), head });
  requireRelease(legacy && sameHost() && liveEvidence(dir).binding === binding);
  saveObservation(dir, "legacy", { binding, legacy: concurrentLegacy(legacy, assistant.calls) });
}

async function main() {
  const [mode, dir, ...args] = process.argv.slice(2);
  requireRelease(dir);
  if (mode !== "--status") {
    requireRelease(process.platform === "linux" && !process.env.CI && !process.env.GITHUB_ACTIONS);
    if (mode === "--live" && args.length === 2) await live(dir, args[0], args[1]);
    else if (mode === "--verify-legacy" && args.length === 3) await verify(dir, args[0], args[1], args[2]);
    else throw Error();
  } else requireRelease(!args.length);
  console.log(JSON.stringify(releaseStatus(dir)));
}

if (import.meta.main) main().catch(() => {
  console.error("Rehearsal incomplete. Check staging, access, private settings, evidence and the run directory. " +
    "Preserve all records and investigate any possible send before taking further action.");
  process.exitCode = 1;
});
