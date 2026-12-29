// Trusted engineering host. A Workbench session, model answer or repository
// cannot supply a profile, a local source path, a receiver or a command.
import { activeWorkspace } from "../admin/workspace-store.ts";
import { owns, registration, sessionKey, sessionLimited } from "./agent-limits.ts";
import { scan } from "./archive-files.ts";
import type { TestCommand } from "./checkout-sandbox.ts";
import type { Execution } from "./engineering-contract.ts";
import { engineeringEligibility, fossEngineeringInputs, type RecordingRegistration } from "./engineering-eligibility.ts";
import { readFossAccess } from "./foss-access.ts";
import type { Lease, PickupHost } from "./pickup-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { Evidence } from "./security-evidence.ts";
import { digest } from "./security-manifest.ts";
import { resolveProvenance, sourceRef, type CurrentSource, type ProvenanceRecord } from "./security-provenance.ts";
import { issueScope } from "./security-work-item.ts";
import { runningPickup } from "./supervised-pickup.ts";

export type CheckoutProfile = {
  repo: string; repoId: string; commit: string; phase: Execution["phase"]; grantRevision: string;
  eligibility?: string;
  files: { path: string; source: ProvenanceRecord }[];
  edits: string[]; test?: TestCommand;
  acceptance?: { identity: string; publication: string; checked: string; image: string; timeoutMs: number };
  build?: {
    brief: string; setup: string; scanner: string; image: string; timeoutMs: number;
    checks: { name: string; path: string }[];
  };
  model?: { registration: RecordingRegistration; path: string; disclosure: Evidence[] };
  maxCalls: number; maxBytes: number;
};
export type CheckoutHost = {
  pickup: PickupHost;
  resolve(): { repository: string; profile: CheckoutProfile; receiver?: Recording } | undefined;
  current(source: ProvenanceRecord): CurrentSource | undefined;
};

export const checkoutRevision = (profile: CheckoutProfile) => fingerprint(["engineering-checkout/v1", profile]);
export const fileId = (repoId: string, path: string) => fingerprint(["engineering-file/v1", repoId, path]);

// Closed recording transport. Even a host object with the same registration
// and an added send() method cannot substitute an external provider.
type Recording = { registration: RecordingRegistration; receipts(): { request: string; bytes: number; digest: string }[] };
const recordings = new WeakMap<Recording, (request: string, payload: Uint8Array) => string>();
export function recordingModel(registration: RecordingRegistration, answer: string): Recording {
  const receipts: ReturnType<Recording["receipts"]> = [];
  if (!answer || !answer.isWellFormed() || Buffer.byteLength(answer) > 65536) throw Error("Invalid recording");
  scan(Buffer.from(answer));
  const receiver = Object.freeze({ registration: Object.freeze({ ...registration }),
    receipts: () => structuredClone(receipts) });
  recordings.set(receiver, (request, payload) => {
    receipts.push({ request, bytes: payload.byteLength, digest: digest(payload) });
    return answer;
  });
  return receiver;
}

export type Authority = NonNullable<ReturnType<typeof checkoutAuthority>>;
export function checkoutAuthority(host: CheckoutHost, lease: Lease, registered = true) {
  const run = runningPickup(host.pickup, lease), source = host.resolve();
  if (!run || !source) return;
  const { cfg, origin, worker, until } = run;
  const { repository, receiver } = source, profile = structuredClone(source.profile);
  const { repo, repoId, commit, phase, files, edits, test, grantRevision, model, maxCalls, maxBytes } = profile;
  const { session } = lease.execution, { issue, specification, projects } = origin;
  const actor = host.pickup.handover.actor, spec = host.pickup.handover.resolve();
  if (!spec || spec.grantRevision !== grantRevision || spec.ref.commit !== commit ||
      origin.route !== "recording" || worker !== checkoutRevision(profile) ||
      phase !== lease.execution.phase || repo !== issue.repo || repoId !== issue.repoId ||
      commit !== specification.commit || !Number.isSafeInteger(maxCalls) || maxCalls < 1 || maxCalls > 64 ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024 * 1024 ||
      !Array.isArray(files) || !files.length || files.length > 128 || !Array.isArray(edits) ||
      new Set(files.map(f => f.path)).size !== files.length ||
      edits.some(path => phase !== "build" || path === specification.path || !files.some(f => f.path === path))) return;
  if (files.find(f => f.path === specification.path)?.source.fingerprint !== spec.contentDigest) return;
  if (profile.acceptance && (phase !== "accept" || profile.build || model || test || edits.length)) return;
  // The engineering tool accepts one reviewed, immutable test entry point.
  // No shell, eval, flags, package scripts or command arguments from a job.
  if (test && (test.argv.length !== 3 || test.argv[0] !== "/usr/local/bin/node" || test.argv[1] !== "--test" ||
      !files.some(f => f.path === test.argv[2]) || edits.includes(test.argv[2]))) return;
  const record = receiver && recordings.get(receiver);
  if (model && (!record || fingerprint(receiver!.registration) !== fingerprint(model.registration) ||
      !files.some(f => f.path === model.path) || edits.includes(model.path) ||
      !model.disclosure.length || model.disclosure.some(e => e.measure.id !== "FOSS-DISCLOSURE" ||
        e.inputs.provider !== model.registration.provider || e.inputs.model !== model.registration.model))) return;

  const { map, revision } = activeWorkspace(cfg);
  const scope = issueScope(map, revision, repo, issue.number);
  const access = readFossAccess(cfg, scope, grantRevision, Date.now());
  if (!projects.every(project => access.some(e => e.project === project))) return;
  if (registered) {
    const row = registration(cfg, sessionKey(session));
    if (!row || row.parent || row.repo !== repo || row.issue !== issue.number ||
        !owns(cfg, row, actor, revision) || sessionLimited(cfg, session)) return;
  }

  // A file needs its own live source grant. Exclude session artefacts,
  // unclassified files and private scenarios before preparing any bytes.
  const sources = new Map<string, ProvenanceRecord>();
  for (const { path, source } of files) {
    if (source.id !== fileId(repoId, path) || source.kind !== "source" || source.artifact !== undefined ||
        source.revision !== commit) return;
    sources.set(source.id, source);
  }
  const lineage = {
    lookup: (ref: { id: string }) => sources.get(ref.id),
    current: (row: ProvenanceRecord) => host.current(structuredClone(row)),
  };
  const provenance = resolveProvenance({ ...lineage, refs: files.map(f => sourceRef(f.source)),
    target: phase, scope: { repo, issue: issue.number, projects } });
  if (provenance.status !== "allow" || !fossEngineeringInputs(provenance.handling)) return;
  // The immutable worker revision binds this wider review, including the
  // exact files. Never substitute a different recording on the same host.
  const installation = host.pickup.handover.registry?.(repo);
  if (model && installation?.coding &&
      fingerprint(installation.coding.recording) !== fingerprint(model.registration)) return;
  const placement = engineeringEligibility(cfg, scope, installation, provenance.refs, provenance.handling.deploymentRules);
  if (!placement.allowed || placement.revision !== profile.eligibility) return;
  return { cfg, origin, worker, profile, repository, receiver, record, actor, revision, access, until,
    prior: run.prior, dependencies: run.dependencies,
    lineage, handling: provenance.handling };
}
