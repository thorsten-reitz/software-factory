// Each author has a separate private index. An alternative does not touch
// the document or its conversation until a reviewed promotion is published.
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { regular } from "../runner/archive-files.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { fingerprint, syncDirectory } from "../runner/security-action-storage.ts";
import { canonicalJSON } from "../runner/security-catalogue.ts";
import { digest } from "../runner/security-manifest.ts";
import { contextStore, contributors, derived, type Pin } from "./workspace-context-store.ts";
import { sourceKey, uuid, validRevision } from "./workspace-contribution-store.ts";
import {
  DocumentError, documentStore, experimentRequestKey, validDocumentText, type BoundProject, type DocumentIdentity,
} from "./workspace-document-store.ts";
import { ScopeError } from "./workspace-scope-error.ts";

type Decision = {
  actor: string; revision: string; at: string; policy: string; version: number;
  action: "fork" | "edit" | "discard" | "promote";
  previousVersion?: number; review?: string; resolve?: boolean;
};
type Origin = {
  id: string; label: string; base: number; sourceRevision: string; projects: BoundProject[]; pins: Pin[];
};
export type Experiment = Origin & {
  policy: string; version: number; history: Decision[]; status: "active" | "discarded" | "promoted";
  promotedVersion?: number;
};
type Change = {
  id: string; requestId: string; request: string; revision: string; policy: string;
  projects: BoundProject[]; version: number;
};
export type ExperimentChange = Change & (
  { action: "fork"; label: string; base: number; pins: Pin[] } |
  { action: "edit"; text: string } | { action: "discard" }
);
export type PromotionChange = Change & {
  action: "promote"; base: number; pins: Pin[]; review: string; resolve: boolean;
};
type Verify = (row: Experiment) => void;
type Stored = Origin & { baseReceipt: string; events: (Decision & { key: string; request: string; content?: string })[] };
const limit = 16 * 1024 * 1024;
export class ExperimentFull extends Error {}
export const validExperimentLabel = (v: unknown): v is string => typeof v === "string" && v.length > 0 &&
  v.length <= 80 && v.trim() === v && v.isWellFormed() && !/[\0-\x1f\x7f]/.test(v);
const hash = (v: string) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const stale = (): never => { throw new ScopeError("stale"); };
function check(ok: unknown): asserts ok {
  if (!ok) throw new ScopeError("unavailable");
}
function guarded<T>(run: () => T): T {
  try { return run(); }
  catch (e) {
    if (e instanceof ScopeError || e instanceof DocumentError || e instanceof ExperimentFull) throw e;
    throw new ScopeError("unavailable");
  }
}
function union(projects: BoundProject[]) {
  const all = new Map<string, BoundProject>();
  for (const { id, generation } of projects) {
    check(/^[a-z0-9][a-z0-9._-]*$/.test(id) && uuid(generation));
    all.set(id + "/" + generation, { id, generation });
  }
  return [...all.values()];
}

export function experimentStore(dataDir: string, item: DocumentIdentity, actor: string) {
  check(GITHUB_LOGIN.test(actor));
  const document = documentStore(dataDir, item), context = contextStore(dataDir, item);
  const owner = actor.toLowerCase();
  const binding = fingerprint(["workspace-experiments/v1", item.project, item.generation, sourceKey(item), owner]);
  const branch = (id: string) => fingerprint([binding, id]);
  const root = join(dataDir, "workspace-experiments"), dir = join(root, binding);
  const encode = (stored: Stored[]) => canonicalJSON({ binding, stored, digest: fingerprint([binding, stored]) });
  const path = join(dir, "index.json");
  function index(): Stored[] {
    for (const folder of [root, dir]) {
      const info = lstatSync(folder, { throwIfNoEntry: false });
      if (!info) return [];
      check(info.isDirectory());
    }
    const raw = regular(path, limit, true).data.toString("utf8");
    const { stored }: { stored: Stored[] } = JSON.parse(raw);
    check(Array.isArray(stored) && stored.length && raw === encode(stored));
    return stored;
  }

  // Join the private alternatives to this owner's promotion receipts, using
  // only the shared document index as the commit point for a promotion.
  function load() {
    const stored = index();
    const documents = document.experimentHistory(actor);
    const promotions = new Map(documents.promotions.map(p => [p.branch, p]));
    check(promotions.size === documents.promotions.length);
    const rows = new Map<string, Experiment>();
    const receipts = new Map<string, { id: string; request: string }>();
    for (const { baseReceipt, events, ...origin } of stored) {
      const { id, base, projects } = origin;
      check(uuid(id) && !rows.has(id) && validExperimentLabel(origin.label) && Number.isSafeInteger(base) && base > 0 &&
        hash(baseReceipt) && baseReceipt === documents.bases[base - 1] && validRevision(item.type, origin.sourceRevision) &&
        Array.isArray(origin.pins) && Array.isArray(events) && events.length &&
        union(projects).length === projects.length && projects.some(p => p.id === item.project && p.generation === item.generation));
      const history = events.map(({ key, request, content, ...h }, i) => {
        check(hash(key) && !receipts.has(key) && hash(request) && h.version === i + 1 && h.actor.toLowerCase() === owner &&
          uuid(h.revision) && hash(h.policy) && new Date(h.at).toISOString() === h.at &&
          (i === 0 ? h.action === "fork" : h.action === "edit" || h.action === "discard" && i === events.length - 1) &&
          (h.action === "discard" ? content === undefined : !!content && hash(content)));
        receipts.set(key, { id, request });
        return h;
      });
      const promoted = promotions.get(branch(id));
      const discarded = history.at(-1)!.action === "discard";
      if (promoted) {
        check(!discarded && !receipts.has(promoted.key) && promoted.snapshot === fingerprint({ ...origin, baseReceipt, events }) &&
          promoted.sourceRevision === origin.sourceRevision && promoted.version > base);
        const { author, at, revision, policy, review, resolve } = promoted;
        history.push({ action: "promote", actor: author, at, revision, policy, review, resolve,
          version: history.length + 1, previousVersion: promoted.version - 1 });
        receipts.set(promoted.key, { id, request: promoted.request });
        promotions.delete(branch(id));
      }
      rows.set(id, { ...origin, version: history.length, history, policy: history[0].policy,
        status: promoted ? "promoted" : discarded ? "discarded" : "active",
        ...(promoted && { promotedVersion: promoted.version }) });
    }
    check(!promotions.size);
    function prior(requestId: string, request: string) {
      const receipt = receipts.get(experimentRequestKey(actor, requestId));
      if (!receipt) return;
      if (receipt.request !== request) throw new DocumentError("replay");
      return rows.get(receipt.id)!;
    }
    return { rows, prior, stored, bases: documents.bases };
  }

  function content(row: Stored) {
    const event = row.events.findLast(e => e.content)!;
    const bytes = regular(join(dir, event.key + ".md"), 256 * 1024, true).data.toString("utf8");
    check(validDocumentText(bytes) && digest(bytes) === event.content);
    return bytes;
  }
  const list = () => guarded(() => [...load().rows.values()]);
  const receipt = (requestId: string, request: string) => guarded(() => load().prior(requestId, request));
  const text = (row: Experiment) => guarded(() => {
    const { rows, stored } = load();
    if (rows.get(row.id)?.version !== row.version) return stale();
    return content(stored.find(s => s.id === row.id)!);
  });

  function validate(input: Change) {
    check(uuid(input.id) && uuid(input.requestId) && hash(input.request) && hash(input.policy) &&
      uuid(input.revision) && input.projects.some(p => p.id === item.project && p.generation === item.generation));
  }
  function active(archive: ReturnType<typeof load>, input: Change) {
    const row = archive.rows.get(input.id);
    if (!row || row.status !== "active" || row.version !== input.version) return stale();
    return { row, record: archive.stored.find(s => s.id === row.id)! };
  }
  function save(input: ExperimentChange, verify: Verify) {
    return guarded(() => {
      validate(input);
      const lock = join(dataDir, ".workspace-activating"), stage = join(lock, "experiment");
      mkdirSync(lock, { mode: 0o700 });
      try {
        const archive = load(), prior = archive.prior(input.requestId, input.request);
        if (prior) { verify(prior); return prior; }
        const { action, id, request, revision, policy } = input;
        const key = experimentRequestKey(actor, input.requestId);
        let record: Stored, bytes: string | undefined;
        if (action === "fork") {
          check(validExperimentLabel(input.label));
          if (input.version !== 0 || archive.rows.has(id)) return stale();
          const source = document.read(undefined, (_, lineage) => contributors(input.pins, lineage));
          if (!source || source.document.version !== input.base ||
              fingerprint(input.pins) !== fingerprint(context.read().pins)) return stale();
          const projects = union([...input.projects, ...source.projects, ...input.pins.flatMap(p => p.projects)]);
          record = { id, label: input.label, base: input.base, baseReceipt: archive.bases[input.base - 1],
            sourceRevision: source.document.sourceRevision,
            projects, pins: input.pins, events: [] };
          archive.stored.push(record);
          bytes = source.document.text;
        } else {
          const current = active(archive, input);
          verify(current.row);
          record = current.record;
          record.projects = union([...record.projects, ...input.projects]);
          if (action === "edit") bytes = input.text;
          else check(action === "discard");
        }
        if (action !== "discard") check(validDocumentText(bytes));
        const file = key + ".md", options = { mode: 0o600, flag: "wx", flush: true };
        record.events.push({ action, version: record.events.length + 1, actor, at: new Date().toISOString(), revision,
          policy, key, request, ...(bytes !== undefined && { content: digest(bytes) }) });
        const encoded = encode(archive.stored);
        if (Buffer.byteLength(encoded) > limit) throw new ExperimentFull();
        mkdirSync(stage, { mode: 0o700 });
        if (bytes !== undefined) writeFileSync(join(stage, file), bytes, options);
        writeFileSync(join(stage, "index.json"), encoded, options);
        syncDirectory(stage);
        mkdirSync(root, { recursive: true, mode: 0o700 });
        const { events, baseReceipt: _, ...origin } = record;
        verify({ ...origin, policy: events[0].policy, version: events.length, status: "active", history: events });
        if (archive.stored.length === 1 && events.length === 1) {
          renameSync(stage, dir);
          syncDirectory(root);
        } else {
          if (bytes !== undefined) renameSync(join(stage, file), join(dir, file));
          syncDirectory(dir);
          renameSync(join(stage, "index.json"), path);
          syncDirectory(dir);
        }
        return load().rows.get(id)!;
      } finally { rmSync(lock, { recursive: true, force: true }); }
    });
  }

  function promote(input: PromotionChange, verify: Verify) {
    return guarded(() => {
      validate(input);
      check(hash(input.review) && typeof input.resolve === "boolean");
      const archive = load(), prior = archive.prior(input.requestId, input.request);
      if (prior) { verify(prior); return prior; }
      const { row, record } = active(archive, input);
      if (input.base < row.base || input.resolve !== (input.base !== row.base) ||
          fingerprint(row.pins) !== fingerprint(input.pins)) return stale();
      const body = content(record), snapshot = fingerprint(record);
      const projects = union([...row.projects, ...input.projects]);
      const result = document.save(actor, input.revision, projects, {
        base: input.base, requestId: input.requestId, sourceRevision: row.sourceRevision, text: body, repin: false,
      }, (scope, lineage) => {
        // This callback runs under the same lock as edits and discards. A
        // competing writer cannot change the approved version before commit.
        const fresh = load(), replay = fresh.prior(input.requestId, input.request);
        if (replay) { verify(replay); return; }
        if (fingerprint(active(fresh, input).record) !== snapshot ||
            fingerprint(context.read().pins) !== fingerprint(row.pins)) return stale();
        contributors(input.pins, lineage);
        verify({ ...row, projects: union([...projects, ...scope]) });
      }, () => derived(item, input.pins, "document", String(input.base + 1), body), undefined, {
        branch: branch(input.id), snapshot, request: input.request, policy: input.policy,
        review: input.review, resolve: input.resolve,
      });
      if (result.conflict) return stale();
      return load().rows.get(input.id)!;
    });
  }
  return { list, receipt, text, save, promote };
}
