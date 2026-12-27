// The index is bidirectional. Only the requested, authorised associations
// need their history opened. No titles, bookmarks, credentials or grants.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { regular } from "../runner/archive-files.ts";
import { REPO_NAME } from "../runner/config.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { shaOf, sourceTime } from "../runner/jobs.ts";
import { ScopeError } from "./workspace-scope-error.ts";
import type { ContributionSource } from "./workspace-contribution-sources.ts";

type GitHubSource = Pick<ContributionSource, "repo" | "repoId" | "type" | "number" | "sourceId">;
export type SpecSource = { repo: string; repoId: string; type: "spec"; number: null; sourceId: string };
type Source = GitHubSource | SpecSource;
export type Association = {
  delivery: string; source: Source; events: string[];
  // A concurrent editor can observe the same transition. Acknowledge their
  // request too without adding a second actor or transition to the history.
  duplicates?: { key: string; request: string }[];
};
export type LinkChange = {
  action: "link" | "unlink"; requestId: string; planRevision: number; base: number; sourceRevision: string;
};
type Event = Pick<LinkChange, "action" | "planRevision" | "sourceRevision"> & {
  version: number; actor: string; at: string;
};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const digest = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
export const uuid = (s: unknown): s is string =>
  typeof s === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
const nodeId = (s: unknown) => typeof s === "string" && /^[^\s\x00-\x1f\x7f]{1,256}$/.test(s);
export const validSource = (s: Source): s is GitHubSource => s && typeof s.repo === "string" && REPO_NAME.test(s.repo) &&
  (s.type === "issue" || s.type === "pr") && nodeId(s.repoId) && nodeId(s.sourceId) &&
  Number.isSafeInteger(s.number) && s.number > 0 && s.number <= 2147483647;
const validSpec = (s: Source) => s && s.type === "spec" && s.number === null && digest(s.sourceId) &&
  typeof s.repo === "string" && REPO_NAME.test(s.repo) && nodeId(s.repoId);
export const validRevision = (type: Source["type"], revision: string) => typeof revision === "string" &&
  (type === "spec" ? /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(revision) : !!(type === "pr" ? shaOf(revision) : sourceTime(revision)));

function identity({ repo, repoId, type, number, sourceId }: Source) {
  return { repo: repo.toLowerCase(), repoId, type, number, sourceId };
}
export const sourceKey = (s: Source) => JSON.stringify(identity(s));
const edgeKey = (delivery: string, s: Source) => JSON.stringify([delivery, identity(s)]);
const operation = (version: number) => version % 2 ? "link" : "unlink";
export const linked = (edge?: Association) => !!edge && operation(edge.events.length) === "link";

function check(ok: unknown): asserts ok {
  if (!ok) throw new ScopeError("unavailable");
}
const limit = 16 * 1024 * 1024;
const read = (path: string, max: number) => JSON.parse(regular(path, max).data.toString("utf8"));
const write = (path: string, data: string) => writeFileSync(path, data, { flag: "wx", mode: 0o600, flush: true });

export function contributionStore(dataDir: string, project: string, generation: string, kind: "github" | "spec" = "github") {
  check(uuid(generation));
  // Older hosts can still load every GitHub link after a rollback. The
  // separate attribution log holds only pins, never a specification index.
  const root = join(dataDir, kind === "spec" ? "workspace-specification-links" : "workspace-contributions");
  const valid = kind === "spec" ? validSpec : validSource;
  const dir = join(root, hash([project, generation]));
  const file = join(dir, "index.json");
  const binding = (edge: Association) => hash([project, generation, edgeKey(edge.delivery, edge.source)]);

  function index(): Association[] {
    for (const path of [root, dir]) {
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (!info) return [];
      check(info.isDirectory());
    }
    const data = read(file, limit);
    check(data.project === project && data.generation === generation && Array.isArray(data.edges));
    const keys = new Set<string>(), receipts = new Set<string>();
    for (const edge of data.edges) {
      check(uuid(edge.delivery) && valid(edge.source) && Array.isArray(edge.events) && edge.events.length);
      const id = edgeKey(edge.delivery, edge.source);
      check(!keys.has(id));
      keys.add(id);
      for (const key of edge.events) {
        check(digest(key) && !receipts.has(key));
        receipts.add(key);
      }
      for (const { key, request } of edge.duplicates ?? []) {
        check(digest(key) && digest(request) && !receipts.has(key));
        receipts.add(key);
      }
    }
    return data.edges;
  }

  function event(edge: Association, key: string, version: number) {
    check(digest(key));
    const record = read(join(dir, key + ".json"), 8192);
    const { actor, at, planRevision, action, sourceRevision } = record;
    check(record.key === key && record.binding === binding(edge) && digest(record.request) &&
      uuid(record.mapRevision) && record.version === version && action === operation(version) &&
      typeof actor === "string" && GITHUB_LOGIN.test(actor) && sourceTime(at) &&
      Number.isSafeInteger(planRevision) && planRevision > 0 && validRevision(edge.source.type, sourceRevision));
    return { request: record.request, entry: { action, version, actor, at, planRevision, sourceRevision } as Event };
  }
  function history(edge: Association) {
    return edge.events.map((key, i) => event(edge, key, i + 1).entry);
  }
  function receipt(key: string, edges = index()) {
    return edges.find(e => e.events.includes(key) || e.duplicates?.some(d => d.key === key));
  }

  // Recheck the plan, actor and all current repository bindings under the
  // same lock used by delivery saves and reviewed map activations.
  function save(actor: string, mapRevision: string, delivery: string, source: Source & { sourceRevision: string },
                change: LinkChange, recheck: () => number) {
    check(uuid(delivery) && uuid(mapRevision) && valid(source) && validRevision(source.type, source.sourceRevision) && GITHUB_LOGIN.test(actor));
    const { requestId, base, action, planRevision, sourceRevision } = change;
    const key = hash([actor.toLowerCase(), requestId]);
    const id = edgeKey(delivery, source);
    const request = hash([id, action, base, planRevision, sourceRevision]);
    const lock = join(dataDir, ".workspace-activating");
    mkdirSync(lock, { mode: 0o700 });
    try {
      const current = recheck();
      const edges = index();
      const original = receipt(key, edges);
      if (original) {
        const saved = original.duplicates?.find(d => d.key === key) ?? event(original, key, original.events.indexOf(key) + 1);
        if (saved.request !== request) return { collision: true } as const;
        return { edge: original, replayed: true } as const;
      }
      // Both kinds use one browser request namespace under the same lock.
      const other = contributionStore(dataDir, project, generation, kind === "spec" ? "github" : "spec");
      if (other.receipt(key)) return { collision: true } as const;
      if (current !== planRevision || source.sourceRevision !== sourceRevision) throw new ScopeError("stale");
      let edge = edges.find(e => edgeKey(e.delivery, e.source) === id);
      const version = edge?.events.length ?? 0;
      // Two clients can request the same transition against the same base.
      // Never apply an older request across a subsequent inverse transition.
      const duplicate = !!edge && operation(version) === action && (base === version || base === version - 1);
      if (!duplicate && (base !== version || action !== operation(version + 1))) throw new ScopeError("stale");
      if (edge) history(edge); // Never append to an unreadable history.
      if (!edge) {
        edge = { delivery, source: identity(source) as Source, events: [] };
        edges.push(edge);
      }
      if (duplicate) (edge.duplicates ??= []).push({ key, request });
      else edge.events.push(key);
      const next = JSON.stringify({ project, generation, edges });
      check(Buffer.byteLength(next) <= limit);
      const record = { key, request, binding: binding(edge), mapRevision, actor, at: new Date().toISOString(),
        action, version: version + 1, sourceRevision, planRevision };
      const staging = join(lock, "links");
      mkdirSync(staging, { mode: 0o700 });
      if (!duplicate) write(join(staging, key + ".json"), JSON.stringify(record));
      write(join(staging, "index.json"), next);
      if (recheck() !== planRevision) throw new ScopeError("stale");
      if (!lstatSync(dir, { throwIfNoEntry: false })) {
        mkdirSync(root, { recursive: true, mode: 0o700 });
        renameSync(staging, dir);
      } else {
        // A crash before the second rename leaves an unindexed file. Only
        // events reachable from the published index count as receipts.
        if (!duplicate) renameSync(join(staging, key + ".json"), join(dir, key + ".json"));
        renameSync(join(staging, "index.json"), file);
      }
      return { edge, replayed: duplicate } as const;
    } finally { rmSync(lock, { recursive: true, force: true }); }
  }
  return { index, history, save, receipt };
}
