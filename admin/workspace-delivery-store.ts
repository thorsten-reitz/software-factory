// A project index contains only summaries and pointers. A revision is also
// the durable receipt for one actor's request. Neither is a runner action.
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { regular } from "../runner/archive-files.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";

type Criterion = { id: string; text: string; human: boolean };
type Plan = { name: string; kind: "release" | "outcome"; target: string; owner: string; criteria: Criterion[] };
type Change = Plan & { requestId: string; base: number; id?: string; reopen: boolean };
export type Summary = Pick<Plan, "name" | "kind"> & {
  id: string; revision: number; state: "planned" | "completed"; assessedAt?: string;
};
type Snapshot = Summary & Plan & { assessment: number; at: string; actor: string };
export type Detail = Snapshot & { history: Snapshot[] };
type Result = { delivery: Detail; replayed: boolean; conflict?: boolean };
type Head = Summary & { created: string; head: string };
type Revision = {
  project: string; generation: string; mapRevision: string;
  key: string; digest: string; previous: string | null; snapshot: Snapshot;
};

export class DeliveryError extends Error {
  readonly code: "invalid" | "replay" | "not-found";
  constructor(code: DeliveryError["code"]) {
    super(code);
    this.code = code;
  }
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const uuid = (s: unknown) => typeof s === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
const digest = (s: unknown) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const login = (s: unknown) => typeof s === "string" && GITHUB_LOGIN.test(s);
const date = (s: unknown) => typeof s === "string" && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
const text = (s: unknown, max: number) =>
  typeof s === "string" && !!s.trim() && s.length <= max && !/[\x00-\x08\x0b-\x1f\x7f]/.test(s);
const exact = (value: object, keys: string[]) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
const named = (s: Pick<Plan, "kind" | "name">) =>
  (s.kind === "release" || s.kind === "outcome") && text(s.name, 160) && !/[\n\t]/.test(s.name);
const plan = (p: Plan) => named(p) && text(p.target, 1000) && login(p.owner) &&
  Array.isArray(p.criteria) && p.criteria.length > 0 && p.criteria.length <= 50 &&
  p.criteria.every(c => exact(c, ["id", "text", "human"]) && uuid(c.id) && text(c.text, 500) && typeof c.human === "boolean") &&
  new Set(p.criteria.map(c => c.id)).size === p.criteria.length;

function change(input: unknown): Change {
  const c = input as Change;
  if (!c || !exact(c, ["requestId", "base", "reopen", "name", "kind", "target", "owner", "criteria",
      ...(c.base === 0 ? [] : ["id"])]) || !uuid(c.requestId) || !Number.isSafeInteger(c.base) || c.base < 0 ||
      (c.base !== 0 && !uuid(c.id)) || typeof c.reopen !== "boolean" || (c.reopen && !c.base) || !plan(c))
    throw new DeliveryError("invalid");
  // Canonical field order for retries, independent of JSON key order.
  return {
    requestId: c.requestId, base: c.base, id: c.id, reopen: c.reopen, name: c.name.trim(),
    kind: c.kind, target: c.target.trim(), owner: c.owner,
    criteria: c.criteria.map(({ id, text, human }) => ({ id, text: text.trim(), human })),
  };
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid delivery store");
}

function summary(s: Summary): Summary {
  const { id, revision, kind, name, state, assessedAt } = s;
  check(uuid(id) && named(s) && Number.isSafeInteger(revision) && revision > 0 &&
    (state === "planned" || state === "completed") && (assessedAt === undefined || date(assessedAt)));
  return { id, revision, kind, name, state, ...(assessedAt && { assessedAt }) };
}

const indexLimit = 16 * 1024 * 1024;
const read = (path: string, limit: number) => JSON.parse(regular(path, limit).data.toString("utf8"));
const write = (path: string, data: string) => writeFileSync(path, data, { flag: "wx", mode: 0o600, flush: true });

export function deliveryStore(dataDir: string, project: string, generation: string) {
  // A reintroduced project ID starts a new namespace, even after a rollback.
  check(uuid(generation) && /^[a-z0-9][a-z0-9._-]*$/.test(project));
  const root = join(dataDir, "workspace-deliveries");
  const dir = join(root, hash([project, generation]));
  const index = join(dir, "index.json");
  function heads(): Head[] {
    for (const path of [root, dir]) {
      const st = lstatSync(path, { throwIfNoEntry: false });
      if (!st) return [];
      check(st.isDirectory());
    }
    const value = read(index, indexLimit);
    check(value.project === project && value.generation === generation && Array.isArray(value.rows));
    const rows: Head[] = value.rows.map((s: Head) => {
      check(digest(s.created) && digest(s.head));
      return { ...summary(s), created: s.created, head: s.head };
    });
    check(new Set(rows.map(r => r.id)).size === rows.length);
    return rows;
  }

  function record(key: string): Revision {
    check(digest(key));
    const r: Revision = read(join(dir, key + ".json"), 256 * 1024);
    const s = r.snapshot;
    check(r.project === project && r.generation === generation && uuid(r.mapRevision) && r.key === key &&
      digest(r.digest) && (r.previous === null || digest(r.previous)) && plan(s) && date(s.at) &&
      login(s.actor) && Number.isSafeInteger(s.assessment) && s.assessment > 0 && s.assessment <= s.revision);
    // Keep private receipt data and any future host fields out of history.
    r.snapshot = { ...summary(s), target: s.target, owner: s.owner, criteria: s.criteria,
      assessment: s.assessment, actor: s.actor, at: s.at };
    return r;
  }

  function load(row: Head, receipt?: string) {
    let key: string | null = row.head, found = false;
    const history: Snapshot[] = [];
    while (key) {
      const { snapshot, previous } = record(key);
      check(snapshot.id === row.id && snapshot.kind === row.kind && snapshot.revision === row.revision - history.length);
      if (!previous) check(key === row.created);
      if (key === receipt) found = true;
      history.push(snapshot);
      key = previous;
    }
    const current = history.shift()!;
    check(history.length + 1 === row.revision && isDeepStrictEqual(summary(current), summary(row)));
    return { delivery: { ...current, history: history.reverse() }, found };
  }

  function detail(id: string): Detail | undefined {
    if (!uuid(id)) return;
    const row = heads().find(r => r.id === id);
    return row && load(row).delivery;
  }

  function save(actor: string, mapRevision: string, input: unknown, recheck: (owner: string) => void,
                archive?: (prior: Detail) => boolean): Result {
    check(login(actor) && uuid(mapRevision));
    const c = change(input), key = hash([actor.toLowerCase(), c.requestId]);
    // Serialise writers with host map activation. Readers use the old index
    // until one atomic rename makes the new revision and receipt visible.
    const lock = join(dataDir, ".workspace-activating");
    mkdirSync(lock, { mode: 0o700 });
    try {
      const rows = heads();
      const file = key + ".json";
      if (lstatSync(join(dir, file), { throwIfNoEntry: false })) {
        const saved = record(key);
        const row = rows.find(r => r.id === saved.snapshot.id);
        const replay = row && load(row, key);
        // A crash between the two renames can leave an unpublished file.
        // Only a revision reachable from the current index took effect.
        if (replay?.found) {
          if (saved.digest !== hash(c)) throw new DeliveryError("replay");
          return { delivery: replay.delivery, replayed: true };
        }
      }
      // Even if a file was lost, a repeated creation must never silently
      // duplicate an existing plan whose head has since moved on.
      check(!rows.some(r => r.created === key || r.head === key));
      const row = rows.find(r => r.id === c.id);
      if (c.id && !row) throw new DeliveryError("not-found");
      const prior = row && load(row).delivery;
      if (prior && prior.revision !== c.base) return { delivery: prior, replayed: false, conflict: true };
      const assessed = c.reopen && prior?.state !== "completed";
      if ((prior && prior.kind !== c.kind) || (assessed && !archive)) throw new DeliveryError("invalid");

      const reset = !prior || c.reopen || prior.target !== c.target || !isDeepStrictEqual(prior.criteria, c.criteria);
      const snapshot: Snapshot = {
        id: prior?.id ?? randomUUID(), revision: c.base + 1, actor, at: new Date().toISOString(),
        name: c.name, kind: c.kind, target: c.target, owner: c.owner, criteria: c.criteria,
        assessment: (prior?.assessment ?? 0) + Number(reset), state: reset ? "planned" : prior.state,
        ...(!reset && prior.assessedAt && { assessedAt: prior.assessedAt }),
      };
      const head = { ...summary(snapshot), created: row?.created ?? key, head: key };
      if (row) rows[rows.indexOf(row)] = head;
      else rows.push(head);
      const next = JSON.stringify({ project, generation, rows });
      check(Buffer.byteLength(next) <= indexLimit);
      const revision: Revision = { project, generation, mapRevision, key, digest: hash(c), previous: row?.head ?? null, snapshot };
      const staging = join(lock, "pending");
      mkdirSync(staging, { mode: 0o700 });
      write(join(staging, file), JSON.stringify(revision));
      write(join(staging, "index.json"), next);
      recheck(c.owner);
      // Scoped evidence never goes in the shared plan index. Retain the
      // prior assessment privately before publishing its reopened successor.
      if (assessed && prior && !archive!(prior)) return { delivery: prior, replayed: false, conflict: true };
      if (!lstatSync(dir, { throwIfNoEntry: false })) {
        mkdirSync(root, { recursive: true, mode: 0o700 });
        renameSync(staging, dir);
      } else {
        renameSync(join(staging, file), join(dir, file));
        renameSync(join(staging, "index.json"), index);
      }
      const history = prior?.history ?? [];
      if (prior) {
        const { history: _, ...earlier } = prior;
        history.push(earlier);
      }
      return { delivery: { ...snapshot, history }, replayed: false };
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }
  return { list: () => heads().map(summary), detail, save };
}
