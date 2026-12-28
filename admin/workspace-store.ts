// The reviewed host copy is the only runtime source of workspace grants.
// Keep the active document self-contained. Each read sees one complete revision.
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../runner/config.ts";
import { inspectMap, previewChanges, validateMap, type WorkspaceMap } from "./workspace-map.ts";

type Host = Pick<Config, "dataDir" | "repos">;
type Proposal = { previous: string | null; rollbackOf: string | null; repos: string[]; map: WorkspaceMap };
type Activation = Proposal & {
  revision: string;
  activatedAt: string;
  actor: string;
  review: string;
  approval: string;
};

const directory = (cfg: Host) => join(cfg.dataDir, "workspace-map");
const activePath = (cfg: Host) => join(directory(cfg), "active.json");
const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);

// Bind approval to the full validated proposal, its base and repository inventory.
// A rollback to identical content from a different base needs fresh approval.
function approvalFor({ previous, rollbackOf, repos, map }: Proposal) {
  return createHash("sha256").update(JSON.stringify({ previous, rollbackOf, repos, map })).digest("hex");
}

function readRecord(path: string, currentRepos?: string[]): Activation {
  if (!lstatSync(path).isFile()) throw new Error("Expected a regular workspace record");
  const record: Activation = JSON.parse(readFileSync(path, "utf8"));
  if (!validId(record.revision) || (record.previous !== null && !validId(record.previous))
      || (record.rollbackOf !== null && !validId(record.rollbackOf)) || !record.actor || !record.review
      || !record.activatedAt || record.approval !== approvalFor(record)) {
    throw new Error("Invalid workspace activation record");
  }
  // For a live decision, reject detached bindings. Privileged inspection
  // must still work against the original inventory so the map can be repaired.
  record.map = validateMap(record.map, currentRepos ?? record.repos);
  return record;
}

export function activeWorkspace(cfg: Host): { revision: string; map: WorkspaceMap } {
  const { revision, map } = readRecord(activePath(cfg), cfg.repos);
  return { revision, map };
}

/**
 * The active map as it was reviewed, including repositories that were detached since. Only for deciding whether a policy
 * covers a repository: one detached repository must not leave that question open for all others. Grants use activeWorkspace.
 */
export function recordedWorkspace(cfg: Host): { revision: string; map: WorkspaceMap } {
  const { revision, map } = readRecord(activePath(cfg));
  return { revision, map };
}

function archived(cfg: Host, id: string): Activation {
  if (!validId(id)) throw new Error("Expected a previous workspace revision UUID");
  const record = readRecord(join(directory(cfg), id + ".json"));
  if (record.revision !== id) throw new Error("Workspace revision mismatch");
  return record;
}

// A removed project ID can be reused, including by rolling back a map. Only
// an uninterrupted run of the same organisation and project identifies the
// same plans. One walk per active revision, regardless of the number of plans.
// Cache identity only, never roles or other authorisation facts.
type Generations = { dir: string; revision: string; ids: ReadonlyMap<string, string> };
const cache = new Map<"project" | "context", Generations>();
function namedGenerations(cfg: Host, revision: string, kind: "project" | "context"): ReadonlyMap<string, string> {
  const dir = directory(cfg);
  const generations = cache.get(kind);
  if (generations?.revision === revision && generations.dir === dir) return generations.ids;
  let record = readRecord(activePath(cfg), cfg.repos);
  if (record.revision !== revision) throw new Error("Workspace changed");
  const org = record.map.organisation.id;
  const names = (map: WorkspaceMap) => new Set((kind === "project" ? map.projects :
    [map.organisation, ...map.offerings]).map(p => p.id));
  const pending = names(record.map);
  const ids = new Map<string, string>();
  const seen = new Set([revision]);
  while (record.previous && pending.size) {
    if (seen.has(record.previous)) throw new Error("Invalid workspace history");
    seen.add(record.previous);
    const before = archived(cfg, record.previous);
    if (before.map.organisation.id !== org) break;
    const previous = names(before.map);
    for (const id of pending) {
      if (!previous.has(id)) {
        ids.set(id, record.revision);
        pending.delete(id);
      }
    }
    record = before;
  }
  for (const id of pending) ids.set(id, record.revision);
  cache.set(kind, { dir, revision, ids });
  return ids;
}

export const projectGenerations = (cfg: Host, revision: string) => namedGenerations(cfg, revision, "project");
export const contextGenerations = (cfg: Host, revision: string) => namedGenerations(cfg, revision, "context");

function writeRecord(path: string, record: Activation) {
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(record) + "\n", { mode: 0o600, flag: "wx", flush: true });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function inspectWorkspace(cfg: Host, id?: string) {
  const record = id === undefined ? readRecord(activePath(cfg)) : archived(cfg, id);
  const { repos, ...details } = record;
  const current = new Set(cfg.repos.map(r => r.toLowerCase()));
  return {
    ...details, ...inspectMap(record.map, cfg.repos),
    detached: repos.filter(repo => !current.has(repo.toLowerCase())),
  };
}

export type WorkspaceSource = { draft: unknown } | { rollback: string };

function propose(cfg: Host, source: WorkspaceSource) {
  // Only an absent store is a first installation. A missing active file in
  // an existing store must never turn an old first-install approval into a valid one.
  const before = lstatSync(directory(cfg), { throwIfNoEntry: false }) ? readRecord(activePath(cfg)) : null;
  const raw = "draft" in source ? source.draft : archived(cfg, source.rollback).map;
  const next: Proposal = {
    previous: before?.revision ?? null,
    rollbackOf: "rollback" in source ? source.rollback : null,
    repos: [...cfg.repos].sort(),
    map: validateMap(raw, cfg.repos),
  };
  return { before, next, approval: approvalFor(next) };
}

export function previewWorkspace(cfg: Host, source: WorkspaceSource) {
  const { before, next, approval } = propose(cfg, source);
  const repos = [...new Set([...(before?.repos ?? []), ...next.repos])];
  return {
    previous: next.previous, rollbackOf: next.rollbackOf, approval,
    proposed: next.map, ...inspectMap(next.map, next.repos),
    changes: previewChanges(before?.map ?? null, next.map, repos),
  };
}

export function activateWorkspace(cfg: Host, source: WorkspaceSource, approval: string, review: string, actor: string) {
  if (!actor || !review || !/^[A-Za-z0-9][A-Za-z0-9._/#-]{0,127}$/.test(review)) {
    throw new Error("Provide a review reference such as CHANGE-42");
  }
  const dir = directory(cfg);
  const lock = join(cfg.dataDir, ".workspace-activating");
  mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
  // Serialise the base check, archival and publication. Readers never need this lock.
  mkdirSync(lock, { mode: 0o700 });
  try {
    const { before, next, approval: expected } = propose(cfg, source);
    if (approval !== expected) throw new Error("Stale or incorrect approval. Preview the change again.");
    const record: Activation = {
      ...next, revision: randomUUID(), activatedAt: new Date().toISOString(), actor, review, approval,
    };
    if (before) {
      writeRecord(join(dir, before.revision + ".json"), before);
      writeRecord(activePath(cfg), record);
    } else {
      // Publish the first record and its directory together.
      const initial = join(lock, "initial");
      mkdirSync(initial, { mode: 0o700 });
      writeRecord(join(initial, "active.json"), record);
      renameSync(initial, dir);
    }
    const { revision, activatedAt, previous, rollbackOf } = record;
    return { revision, activatedAt, previous, rollbackOf, actor, review, approval };
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
