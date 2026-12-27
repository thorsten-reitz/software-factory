// Private decision history and assessment snapshots. Never copy these to
// the plan index. The current reader may have access to only part of a plan.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { regular } from "../runner/archive-files.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { fingerprint, syncDirectory } from "../runner/security-action-storage.ts";
import { canonicalJSON } from "../runner/security-catalogue.ts";
import { uuid } from "./workspace-contribution-store.ts";
import { ScopeError } from "./workspace-scope-error.ts";

export type Decision = {
  criterion: string; assessment: number; revision: number; actor: string;
  choice: "accept" | "refuse" | "withdraw"; at: string;
  binding: string; policy: string; evidence: string; scope: string; request: string; digest: string;
};
export type Archive = {
  assessment: number; revision: number; at: string; scope: string; digest: string; complete: boolean;
  criteria: { id: string; state: "confirmed" | "pending" | "failed" | "unknown"; evidence?: string }[];
};
type History = { decisions: Decision[]; previous: Archive[] };
const limit = 8 * 1024 * 1024;
const hash = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const only = (row: object, fields: string) => Object.keys(row).every(key => fields.split(" ").includes(key));
function check(ok: unknown): asserts ok {
  if (!ok) throw new ScopeError("unavailable");
}
function valid(row: Decision | Archive) {
  return Number.isSafeInteger(row.assessment) && row.assessment > 0 &&
    Number.isSafeInteger(row.revision) && row.revision >= row.assessment &&
    typeof row.at === "string" && Number.isFinite(Date.parse(row.at)) && new Date(row.at).toISOString() === row.at &&
    hash(row.scope) && hash(row.digest);
}
function validate(data: History) {
  check(only(data, "decisions previous") && Array.isArray(data.decisions) && Array.isArray(data.previous));
  const requests = new Set<string>(), revisions = new Set<number>();
  for (const row of data.decisions) {
    check(only(row, "criterion assessment revision actor choice at binding policy evidence scope request digest") &&
      valid(row) && uuid(row.criterion) && typeof row.actor === "string" && GITHUB_LOGIN.test(row.actor) &&
      ["accept", "refuse", "withdraw"].includes(row.choice) && [row.binding, row.policy, row.evidence, row.request].every(hash) &&
      !requests.has(row.request));
    requests.add(row.request);
  }
  for (const row of data.previous) {
    check(only(row, "assessment revision at scope digest complete criteria") && valid(row) &&
      !revisions.has(row.revision) && typeof row.complete === "boolean" && Array.isArray(row.criteria) &&
      row.criteria.length > 0 && row.criteria.length <= 50 && row.criteria.every(c =>
        only(c, "id state evidence") && uuid(c.id) && (c.evidence === undefined || hash(c.evidence)) &&
        ["confirmed", "pending", "failed", "unknown"].includes(c.state) && (!row.complete || c.state === "confirmed")) &&
      new Set(row.criteria.map(c => c.id)).size === row.criteria.length);
    revisions.add(row.revision);
  }
}

export function assessmentStore(dataDir: string, project: string, generation: string, delivery: string, synthetic: boolean) {
  check(/^[a-z0-9][a-z0-9._-]*$/.test(project) && uuid(generation) && uuid(delivery) && typeof synthetic === "boolean");
  const root = join(dataDir, synthetic ? "workspace-synthetic-assessments" : "workspace-assessments");
  const binding = fingerprint(["delivery-assessment/v1", project, generation, delivery, synthetic]);
  const dir = join(root, binding), path = join(dir, "index.json");
  const encode = (data: History) => canonicalJSON({ binding, data, digest: fingerprint([binding, data]) });

  function read(): History {
    for (const folder of [root, dir]) {
      const info = lstatSync(folder, { throwIfNoEntry: false });
      if (!info) return { decisions: [], previous: [] };
      check(info.isDirectory());
    }
    // An existing directory with a missing or damaged index is never empty.
    const bytes = regular(path, limit, true).data.toString("utf8");
    const { data } = JSON.parse(bytes);
    validate(data);
    check(bytes === encode(data));
    return data;
  }

  // The caller holds the shared map/plan lock and removes its staging
  // directory on exit. An interrupted write cannot publish half a history.
  function publish(data: History, recheck: () => void) {
    validate(data);
    const bytes = encode(data);
    check(Buffer.byteLength(bytes) <= limit);
    const lock = join(dataDir, ".workspace-activating");
    check(lstatSync(lock).isDirectory());
    const staging = join(lock, randomUUID()), file = join(staging, "index.json");
    mkdirSync(staging, { mode: 0o700 });
    writeFileSync(file, bytes, { flag: "wx", mode: 0o600, flush: true });
    syncDirectory(staging);
    const initial = !lstatSync(dir, { throwIfNoEntry: false });
    if (initial) mkdirSync(root, { recursive: true, mode: 0o700 });
    recheck();
    if (initial) renameSync(staging, dir);
    else renameSync(file, path);
    syncDirectory(initial ? root : dir);
  }

  function append(row: Decision, recheck: () => void) {
    const data = read();
    data.decisions.push(row);
    publish(data, recheck);
  }
  function archive(row: Archive, recheck: () => void) {
    const data = read();
    // A failed plan publication may have staged this same revision. The
    // caller only exposes a snapshot once its successor plan is committed.
    data.previous = data.previous.filter(old => old.revision !== row.revision);
    data.previous.push(row);
    publish(data, recheck);
  }
  return { read, append, archive };
}
