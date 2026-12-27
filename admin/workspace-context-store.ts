// Each item has a private context. Detaching a reference changes the visible
// set, never the immutable contributor records underlying a saved derivative.
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { regular } from "../runner/archive-files.ts";
import { fingerprint, syncDirectory } from "../runner/security-action-storage.ts";
import { canonicalJSON } from "../runner/security-catalogue.ts";
import { derivativeRecord, sourceRecord, sourceRef, type ProvenanceRecord } from "../runner/security-provenance.ts";
import { sourceKey, uuid, validRevision, validSource } from "./workspace-contribution-store.ts";
import type { BoundProject, DocumentIdentity } from "./workspace-document-store.ts";
import { ScopeError } from "./workspace-scope-error.ts";

type Origin = Omit<DocumentIdentity, "project" | "generation">;
export type Pin = {
  origin: Origin; projects: BoundProject[]; pinned: string | null; versions: ProvenanceRecord[];
};
type Notes = { decisions: string; question: string; lineage?: ProvenanceRecord };
type Receipt = { id: string; request: string; actor: string; at: string; revision: string };
type Index = { projects: BoundProject[]; pins: Pin[]; notes: Notes; receipts: Receipt[] };
export type ContextChange = { base: string; requestId: string } & (
  { action: "notes"; decisions: string; question: string } |
  { action: "pin" | "repin" | "remove"; source: string; sourceRevision: string }
);
export const validNote = (s: unknown): s is string =>
  typeof s === "string" && s.length <= 4000 && s.isWellFormed() && !s.includes("\0");
export class ContextCollision extends Error {}
const limit = 8 * 1024 * 1024;
const check = (ok: unknown) => { if (!ok) throw new ScopeError("unavailable"); };
const stale = () => { throw new ScopeError("stale"); };
const hash = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);

function union(projects: BoundProject[]) {
  const set = new Map<string, BoundProject>();
  for (const p of projects) {
    check(/^[a-z0-9][a-z0-9._-]*$/.test(p.id) && uuid(p.generation));
    set.set(p.id + "/" + p.generation, { id: p.id, generation: p.generation });
  }
  return [...set.values()];
}

// GitHub supplies identity and revision metadata only. Never infer a data
// classification from the project, the title or the visibility of the repo.
const handling = { categories: [], obligations: ["workspace-only", "review-required"], audiences: [], destinations: [] };
const scope = (item: DocumentIdentity) => ({ repo: item.repo.toLowerCase(), issue: item.number, projects: [item.project] });
function capture(item: DocumentIdentity, origin: Origin, revision: string) {
  return sourceRecord({
    id: fingerprint(["context-source/v1", sourceKey(origin)]), authority: "github", revision,
    scope: scope(item), handling, content: canonicalJSON([sourceKey(origin), revision]),
  });
}
export function derived(item: DocumentIdentity, pins: Pin[], kind: "document" | "notes", revision: string, content: string) {
  const inputs = pins.flatMap(pin => pin.versions.map(sourceRef));
  if (!inputs.length) return;
  return derivativeRecord({
    kind: "note", id: fingerprint([kind, item.project, item.generation, sourceKey(item)]), revision, authority: "workspace",
    scope: scope(item), handling, content, inputs,
  });
}

// A pin's original projects and the current repository grant are both
// required. A removed pin may still restrict older notes and later copies.
export function contributors(pins: Pin[], lineage: Pick<ProvenanceRecord, "inputs"> | undefined) {
  if (!lineage) return [];
  const byRef = new Map(pins.flatMap(pin => pin.versions.map(row => [sourceRef(row).recordDigest, pin] as const)));
  return [...new Set(lineage.inputs.map(ref => {
    const pin = byRef.get(ref.recordDigest);
    if (!pin) throw new ScopeError("unavailable");
    return pin;
  }))];
}

export function contextStore(dataDir: string, item: DocumentIdentity) {
  const binding = fingerprint(["workspace-context/v1", item.project, item.generation, sourceKey(item)]);
  const root = join(dataDir, "workspace-context"), dir = join(root, binding), path = join(dir, "context.json");
  const encode = (index: Index) => canonicalJSON({ binding, index, digest: fingerprint([binding, index]) });
  // An opaque CAS value conveys neither the number of edits nor any link IDs.
  const version = (index: Index) => fingerprint([binding, index.receipts.at(-1)?.request ?? "empty"]);
  function read(): Index {
    try {
      for (const folder of [root, dir]) {
        const info = lstatSync(folder, { throwIfNoEntry: false });
        if (!info) return { projects: [], pins: [], notes: { decisions: "", question: "" }, receipts: [] };
        check(info.isDirectory());
      }
      const raw = regular(path, limit, true).data.toString("utf8");
      const { index }: { index: Index } = JSON.parse(raw);
      check(raw === encode(index) && index.projects.some(p => p.id === item.project && p.generation === item.generation));
      union(index.projects);
      const { receipts, pins, notes } = index;
      check(receipts.length && receipts.every(r => hash(r.id) && hash(r.request) && uuid(r.revision)));
      check(new Set(receipts.map(r => r.id)).size === receipts.length);
      check(validNote(notes.decisions) && validNote(notes.question));
      check(new Set(pins.map(p => sourceKey(p.origin))).size === pins.length);
      for (const { origin, projects, pinned, versions } of pins) {
        check(validSource(origin) && projects.length && union(projects).length === projects.length && versions.length);
        check(pinned === null || versions.some(v => v.revision === pinned));
        for (const v of versions) check(validRevision(origin.type, v.revision) &&
          sourceRef(capture(item, origin, v.revision)).recordDigest === sourceRef(v).recordDigest);
      }
      contributors(pins, notes.lineage);
      return index;
    } catch { throw new ScopeError("unavailable"); }
  }

  function save(actor: string, revision: string, projects: BoundProject[], change: ContextChange,
                target: { origin: Origin; projects: BoundProject[]; current: string } | undefined,
                verify: (index: Index) => Pin[]) {
    const lock = join(dataDir, ".workspace-activating");
    try { mkdirSync(lock, { mode: 0o700 }); }
    catch { throw new ScopeError("unavailable"); }
    try {
      const index = read(), visible = verify(index);
      const id = fingerprint([actor.toLowerCase(), change.requestId]);
      const request = fingerprint([binding, id, change]);
      const receipt = index.receipts.find(r => r.id === id);
      if (receipt) {
        if (request !== receipt.request) throw new ContextCollision();
        return { index, replayed: true };
      }
      if (change.base !== version(index)) return stale();
      if (change.action === "notes") {
        const { decisions, question } = change;
        const lineage = derived(item, visible, "notes", request, canonicalJSON([decisions, question]));
        index.notes = { decisions, question, ...(lineage && { lineage }) };
      } else {
        if (!target || target.current !== change.sourceRevision) return stale();
        const { origin, current } = target;
        let pin = index.pins.find(p => sourceKey(p.origin) === sourceKey(origin));
        if (pin && !visible.includes(pin)) throw new ScopeError("not-found");
        if (change.action === "pin" ? !!pin?.pinned : !pin?.pinned) return stale();
        if (!pin) {
          pin = { origin, projects: [], pinned: null, versions: [] };
          index.pins.push(pin);
        }
        pin.projects = union([...pin.projects, ...target.projects]);
        if (change.action === "remove") pin.pinned = null;
        else {
          if (pin.pinned === current) return stale();
          if (!pin.versions.some(v => v.revision === current)) pin.versions.push(capture(item, origin, current));
          pin.pinned = current;
        }
        if (index.pins.filter(p => p.pinned).length > 32 ||
            index.pins.reduce((n, p) => n + p.versions.length, 0) > 256) throw new ScopeError("unavailable");
      }
      index.projects = union([...index.projects, ...projects]);
      index.receipts.push({ id, request, actor, revision, at: new Date().toISOString() });
      const bytes = encode(index);
      check(Buffer.byteLength(bytes) <= limit);
      const stage = join(lock, "context"), file = join(stage, "context.json");
      mkdirSync(stage, { mode: 0o700 });
      writeFileSync(file, bytes, { mode: 0o600, flag: "wx", flush: true });
      syncDirectory(stage);
      mkdirSync(root, { recursive: true, mode: 0o700 });
      verify(index);
      if (index.receipts.length === 1) {
        renameSync(stage, dir);
        syncDirectory(root);
      } else {
        renameSync(file, path);
        syncDirectory(dir);
      }
      return { index, replayed: false };
    } finally { rmSync(lock, { recursive: true, force: true }); }
  }
  return { read, version, save };
}
