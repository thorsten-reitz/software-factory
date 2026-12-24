import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { readRunnerState } from "./control.ts";
import { appFor } from "./github-app.ts";
import type { IssueState } from "./issues.ts";
import type { Session } from "./sessions.ts";
import { regular } from "./archive-files.ts";
import { requireValid } from "./archive-envelope.ts";

type Pause = NonNullable<IssueState["resume"]>;
const sha = /^[a-f0-9]{40}$/, digest = /^[a-f0-9]{64}$/;
const oldFields = "sessionId revision at phase count model effort attempt mode";
const fields = oldFields + " cause baseline own head fingerprint";
const extra = " version account proof";
function selected(record: object, names: string) {
  return Object.fromEntries(Object.entries(record).filter(([key]) => names.split(" ").includes(key)));
}

export function accountFor(cfg: Config, repo: string, login?: string) {
  const app = appFor(cfg, repo);
  return app ? "app:" + app.appId + ":" + app.installationId : login ? "user:" + login.toLowerCase() : undefined;
}

// Bind to this session without exporting the reusable, host-only runtime hash.
export function proofFor(id: string, binding: string) {
  requireValid(digest.test(binding), "Invalid runtime binding");
  return createHash("sha256").update(JSON.stringify([id, binding])).digest("hex");
}

export function capturePause(cfg: Config, root: string, s: Session, r: Pause) {
  // Re-backing up an imported v1 pause must preserve its original limitations.
  if (r.restored === "retry" && !r.baseline) return selected(r, oldFields);
  const binding = join(root, "runtime.sha256");
  const proof = r.restored !== "retry" && existsSync(binding)
    ? proofFor(s.sessionId, regular(binding, 65).data.toString()) : undefined;
  const base = r.baseline;
  // A checkpoint without a Git observation leaves fingerprint null. Omit it: absent evidence permits a retry only.
  const known = Object.fromEntries(Object.entries(selected(r, fields)).filter(([, value]) => value !== null));
  return { ...known, version: 2, account: accountFor(cfg, s.repo, readRunnerState(cfg).login), proof,
    baseline: base && { branch: base.branch, reports: base.reports,
      latest: base.latest && selected(base.latest, "number state"), pull: base.pull && selected(base.pull, "url base") } };
}

function only(value: object, names: string) {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every(k => names.split(" ").includes(k));
}
export function readPause(value: Pause & { version?: number; account?: string; proof?: string }, s: Session) {
  // An unversioned v1 record carries provenance only. It never acquires new runtime proof.
  const legacy = value?.version === undefined;
  requireValid((legacy || value.version === 2) && only(value, legacy ? oldFields : fields + extra), "Unsupported recovery schema");
  const { version, account, proof, ...r } = value;
  const b = r.baseline;
  requireValid(r.sessionId === s.sessionId && r.phase === s.phase && r.mode === s.originalMode &&
    r.model === s.model && (r.effort ?? "default") === s.effort && r.attempt && r.attempt === s.attempts.at(-1) &&
    typeof r.revision === "string" && digest.test(r.revision) && typeof r.at === "string" && Number.isFinite(Date.parse(r.at)) &&
    Number.isSafeInteger(r.count) && r.count > 0, "Invalid pause identity");
  requireValid((account === undefined || typeof account === "string" && /^(?:app:\d+:\d+|user:[\w-]+)$/.test(account)) &&
    [proof, r.fingerprint].every(v => v === undefined || typeof v === "string" && digest.test(v)) &&
    (r.cause === undefined || ["lost", "limit", "outage", "credentials", "model_unavailable", "uncertain_write"].includes(r.cause)) &&
    (r.head === undefined || typeof r.head === "string" && sha.test(r.head)) &&
    (r.own === undefined || Array.isArray(r.own) && r.own.length <= 2 && r.own.every(v => typeof v === "string" && sha.test(v))),
    "Invalid recovery evidence");
  requireValid(b === undefined || (only(b, "branch latest pull reports") && typeof b.reports === "string" && digest.test(b.reports) &&
    (b.branch === null || typeof b.branch === "string" && sha.test(b.branch)) &&
    (b.latest === undefined || only(b.latest, "number state") && Number.isSafeInteger(b.latest.number) &&
      ["OPEN", "CLOSED", "MERGED"].includes(b.latest.state)) &&
    (b.pull === undefined || only(b.pull, "url base") && typeof b.pull.url === "string" && typeof b.pull.base === "string")),
    "Invalid GitHub baseline");
  return { resume: r as Pause, account, proof, legacy };
}
