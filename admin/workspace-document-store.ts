// One private document per project lifetime and verified GitHub object.
// The index publishes metadata and retry receipts together. Opening an old
// revision reads just that body, never every draft in a project.
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { regular } from "../runner/archive-files.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { fingerprint, syncDirectory } from "../runner/security-action-storage.ts";
import { canonicalJSON } from "../runner/security-catalogue.ts";
import { digest } from "../runner/security-manifest.ts";
import type { ProvenanceRecord, SourceRef } from "../runner/security-provenance.ts";
import { sourceKey, uuid, validRevision, validSource } from "./workspace-contribution-store.ts";
import { ScopeError } from "./workspace-scope-error.ts";

export type DocumentIdentity = {
  project: string; generation: string; repo: string; repoId: string; number: number; type: "issue" | "pr"; sourceId: string;
};
export type BoundProject = { id: string; generation: string };
export type DocumentChange = { base: number; requestId: string; text: string; sourceRevision: string; repin: boolean };
export type DocumentVersion = { version: number; sourceRevision: string; author: string; at: string };
export type DocumentState = {
  projects: BoundProject[]; document: DocumentVersion & { text: string }; history: DocumentVersion[];
};
type StoredLineage = Omit<ProvenanceRecord, "inputs"> & { inputs: string };
type Entry = DocumentVersion & { key: string; request: string; mapRevision: string; repin: boolean; lineage?: StoredLineage };
type Index = { projects: BoundProject[]; entries: Entry[]; inputs?: Record<string, SourceRef[]> };

export class DocumentError extends Error {
  readonly code: "replay";
  constructor(code: "replay") {
    super(code);
    this.code = code;
  }
}

const bodyLimit = 256 * 1024, indexLimit = 16 * 1024 * 1024;
export const validDocumentText = (value: unknown): value is string => typeof value === "string" &&
  !/[\0\ud800-\udfff]/u.test(value) && Buffer.byteLength(value) <= bodyLimit;
const projectId = (v: unknown) => typeof v === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(v);
const hash = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const login = (v: unknown) => typeof v === "string" && GITHUB_LOGIN.test(v);
const metadata = ({ version, author, at, sourceRevision }: Entry) => ({ version, author, at, sourceRevision });

function check(ok: unknown): asserts ok {
  if (!ok) throw new ScopeError("unavailable");
}

// Every revision retains the restrictions of all previous inputs. This
// also makes the current head sufficient to authorise a historical read.
function checkInputs(refs: SourceRef[], previous: SourceRef[] = []) {
  check(Array.isArray(refs) && refs.length > 0 && refs.length <= 256);
  const seen = new Set<string>();
  for (const ref of refs) {
    check(ref && Object.keys(ref).length === 4 && hash(ref.id) && hash(ref.fingerprint) &&
      hash(ref.recordDigest) && typeof ref.revision === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(ref.revision));
    seen.add(fingerprint(ref));
  }
  check(seen.size === refs.length && previous.every(ref => seen.has(fingerprint(ref))));
}

function headLineage(index: Index): ProvenanceRecord | undefined {
  const row = index.entries.at(-1)?.lineage;
  return row && { ...row, inputs: index.inputs![row.inputs] };
}

function union(projects: BoundProject[]) {
  const all = new Map<string, BoundProject>();
  for (const { id, generation } of projects) {
    check(projectId(id) && uuid(generation));
    all.set(id + "/" + generation, { id, generation });
  }
  return [...all.values()];
}

export function documentStore(dataDir: string, identity: DocumentIdentity) {
  const { project, generation, type } = identity;
  check(projectId(project) && uuid(generation) && validSource(identity));
  const binding = fingerprint(["workspace-document/v1", project, generation, sourceKey(identity)]);
  const documentId = fingerprint(["document", project, generation, sourceKey(identity)]);
  // Each save binds its own exact bytes. Many autosaves can share the
  // same immutable list of contributors without repeating it in the index.
  const stamp = (version: number, fingerprint: string, inputs: string): StoredLineage => ({
    format: "factory-source/v1", kind: "note", id: documentId, revision: String(version), authority: "workspace",
    scope: { repo: identity.repo.toLowerCase(), issue: identity.number, projects: [project] },
    handling: { categories: [], obligations: ["workspace-only", "review-required"], audiences: [], destinations: [] },
    fingerprint, inputs,
  });
  const root = join(dataDir, "workspace-documents"), dir = join(root, binding);
  const path = join(dir, "index.json");
  const bound = (scope: BoundProject[]) => scope.some(p => p.id === project && p.generation === generation);
  const encode = (index: Index) => canonicalJSON({ binding, index, digest: fingerprint([binding, index]) });
  const request = (key: string, base: number, revision: string, repin: boolean, text: string) =>
    fingerprint([binding, key, base, revision, repin, text]);

  function load(): Index | undefined {
    for (const folder of [root, dir]) {
      const info = lstatSync(folder, { throwIfNoEntry: false });
      if (!info) return;
      check(info.isDirectory());
    }
    // A missing or damaged index inside an existing document is not an
    // invitation to start over and overwrite the committed history.
    const raw = regular(path, indexLimit, true).data.toString("utf8");
    const { index }: { index: Index } = JSON.parse(raw);
    check(Array.isArray(index.projects) && bound(index.projects) && Array.isArray(index.entries) && index.entries.length);
    const keys = new Set<string>();
    const inputs: Record<string, SourceRef[]> = {};
    let last: string | undefined;
    const entries = index.entries.map((row, i) => {
      const { key, request, mapRevision, repin, at } = row;
      check(hash(key) && !keys.has(key) && hash(request) && uuid(mapRevision) && typeof repin === "boolean" &&
        row.version === i + 1 && login(row.author) && validRevision(type, row.sourceRevision) &&
        typeof at === "string" && Number.isFinite(Date.parse(at)) && new Date(at).toISOString() === at &&
        (!i || repin || row.sourceRevision === index.entries[i - 1].sourceRevision));
      keys.add(key);
      let lineage;
      if (row.lineage) {
        const id = row.lineage.inputs;
        check(hash(id) && hash(row.lineage.fingerprint) && index.inputs);
        if (id !== last) {
          const refs = index.inputs[id];
          check(Array.isArray(refs) && !inputs[id] && fingerprint(refs) === id);
          checkInputs(refs, last ? inputs[last] : []);
          inputs[id] = refs;
          last = id;
        }
        lineage = stamp(row.version, row.lineage.fingerprint, id);
      } else check(!last);
      return { ...metadata(row), key, request, mapRevision, repin, ...(lineage && { lineage }) };
    });
    // #204 indexes without any pinned source retain their original encoding.
    const clean = { projects: union(index.projects), entries, ...(last && { inputs }) };
    check(raw === encode(clean));
    return clean;
  }

  function state(index: Index, row: Entry): DocumentState {
    const text = regular(join(dir, row.key + ".md"), bodyLimit, true).data.toString("utf8");
    check(validDocumentText(text) && request(row.key, row.version - 1, row.sourceRevision, row.repin, text) === row.request);
    if (row.lineage) check(row.lineage.fingerprint === digest(text));
    return { projects: index.projects, document: { ...metadata(row), text }, history: index.entries.map(metadata) };
  }

  function read(version?: number, recheck?: (scope: BoundProject[], lineage?: ProvenanceRecord) => void): DocumentState | undefined {
    if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) return;
    try {
      const index = load();
      if (!index) return;
      recheck?.(index.projects, headLineage(index));
      const row = index.entries[(version ?? index.entries.length) - 1];
      return row && state(index, row);
    } catch (error) {
      if (error instanceof ScopeError) throw error;
      throw new ScopeError("unavailable");
    }
  }

  function save(author: string, mapRevision: string, projects: BoundProject[], input: DocumentChange,
                recheck: (scope: BoundProject[], lineage?: ProvenanceRecord) => void,
                derive?: () => ProvenanceRecord | undefined): { state: DocumentState; replayed: boolean; conflict?: boolean } {
    const { requestId, base, text, sourceRevision, repin } = input;
    check(login(author) && uuid(mapRevision) && uuid(requestId) && Number.isSafeInteger(base) && base >= 0 &&
      validDocumentText(text) && validRevision(type, sourceRevision) && typeof repin === "boolean" && bound(projects));
    const key = fingerprint([author.toLowerCase(), requestId]);
    const receipt = request(key, base, sourceRevision, repin, text);
    const lock = join(dataDir, ".workspace-activating");
    try { mkdirSync(lock, { mode: 0o700 }); }
    catch { throw new ScopeError("unavailable"); }
    try {
      const index: Index = load() ?? { projects: [], entries: [] };
      const scope = union([...index.projects, ...projects]);
      const head = index.entries.at(-1);
      const inherited = headLineage(index);
      recheck(scope, inherited);
      const previous = index.entries.find(e => e.key === key);
      if (previous && previous.request !== receipt) throw new DocumentError("replay");
      if (!head && base) throw new ScopeError("stale");
      if (head) {
        const current = state(index, head);
        if (previous) return { state: current, replayed: true };
        if (base !== head.version || (!repin && head.sourceRevision !== sourceRevision))
          return { state: current, replayed: false, conflict: true };
      }

      const lineage = derive?.();
      let packed;
      if (lineage) {
        checkInputs(lineage.inputs, inherited?.inputs);
        const id = fingerprint(lineage.inputs);
        check(!index.inputs?.[id] || id === head?.lineage?.inputs);
        packed = stamp(base + 1, digest(text), id);
        check(canonicalJSON({ ...lineage, inputs: id }) === canonicalJSON(packed));
        (index.inputs ??= {})[id] = lineage.inputs;
      } else check(!inherited);
      const row = { version: base + 1, author, sourceRevision, at: new Date().toISOString(), key, request: receipt,
        mapRevision, repin, ...(packed && { lineage: packed }) };
      const next = { ...index, projects: scope, entries: [...index.entries, row] };
      const encoded = encode(next);
      check(Buffer.byteLength(encoded) <= indexLimit);
      const staging = join(lock, "document"), file = key + ".md";
      mkdirSync(staging, { mode: 0o700 });
      const options = { flag: "wx", mode: 0o600, flush: true };
      writeFileSync(join(staging, file), text, options);
      writeFileSync(join(staging, "index.json"), encoded, options);
      syncDirectory(staging);
      if (!head) mkdirSync(root, { recursive: true, mode: 0o700 });
      recheck(scope, lineage);
      if (!head) {
        renameSync(staging, dir);
        syncDirectory(root);
      } else {
        // A crash before the second rename can leave a body with no index
        // entry. A retry replaces that orphan and publishes exactly once.
        renameSync(join(staging, file), join(dir, file));
        syncDirectory(dir);
        renameSync(join(staging, "index.json"), path);
        syncDirectory(dir);
      }
      return { state: { projects: scope, document: { ...metadata(row), text }, history: next.entries.map(metadata) },
        replayed: false };
    } catch (error) {
      if (error instanceof ScopeError || error instanceof DocumentError) throw error;
      throw new ScopeError("unavailable");
    } finally { rmSync(lock, { recursive: true, force: true }); }
  }
  return { read, save, projects: () => load()?.projects ?? [] };
}
