// Human navigation over a bounded snapshot, rebuilt on each request. A link
// can join two already visible objects. It never triggers a fetch or a grant.
import { membershipsFor } from "../admin/workspace-map.ts";
import { currentConfig, type Config } from "./config.ts";
import { boundWatch, stillCurrent, watchScope, type WatchScope } from "./context-watch-access.ts";
import { passageReference, watchFileId, type PassageRef } from "./context-watch-passage.ts";
import { watchStore, type WatchState } from "./context-watch-store.ts";
import type { ContextSource, WatchReader, WatchTarget } from "./context-watch.ts";
import { setupWorkspace } from "./project-setup-access.ts";
import { sourceContent, underRoot, validQuery } from "./workbench-source-content.ts";

export type NotebookReader = WatchReader & {
  list?(source: ContextSource, target: WatchTarget, commit: string, limit?: number): Promise<{
    paths: string[]; partial: boolean;
    // Optional host-only batch result. An adapter returning just the paths
    // will receive exact document reads instead.
    contents?: Map<string, string>; changes?: Map<string, string>;
  }>;
};

const kinds = ["document", "mission", "values", "okr", "decision", "requirement", "evidence"] as const;
const states = ["approved", "draft", "superseded", "unknown"] as const;
type Metadata = {
  title: string; kind: typeof kinds[number]; owner?: string; changed?: string;
  state: typeof states[number]; classification?: string;
};
export type NotebookDocument = Metadata & {
  key: string; scope: string; repo: string; root: string; reference: PassageRef;
  links: string[]; offerings: string[]; supersedes: string[]; match: boolean; propose: boolean;
};
export type Notebook = {
  scopes: { id: string; name: string; kind: "organisation" | "offering" }[];
  projects: { id: string; name: string; offerings: string[] }[];
  documents: NotebookDocument[]; partial: boolean;
};

const full = (root: string, path: string) => root ? root + "/" + path : path;
const unique = (ids: string[]) => [...new Set(ids)];

// Support a small documented subset of Markdown, without executing HTML,
// parsing arbitrary YAML, or interpreting examples as graph declarations.
function parse(text: string, path: string) {
  const lines = text.split(/\r\n?|\n/);
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  const fields = new Map<string, string>();
  if (end > 0 && end <= 32) {
    for (const line of lines.splice(0, end + 1)) {
      const pair = /^([a-z]+):(.{0,512})$/.exec(line);
      if (pair) fields.set(pair[1], fields.has(pair[1]) ? "" : pair[2].trim());
    }
  }
  const targets: string[] = [];
  let title = "", fence = "", partial = false;
  for (const line of lines) {
    const block = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (block?.startsWith(fence) && line.trim() === block) fence = "";
      continue;
    }
    if (block) { fence = block; continue; }
    if (/^(    |\t)/.test(line)) continue;
    if (!title) title = /^ {0,3}# +(.{1,220})/.exec(line)?.[1].trim() ?? "";
    const prose = line.replace(/\x60[^\x60]*\x60/g, "");
    for (const match of prose.matchAll(/(?<!!)\[[^\[\]]{0,256}\]\((?:<([^>]{1,512})>|([^\s()]{1,512}))\)/g)) {
      if (targets.length >= 128) { partial = true; break; }
      targets.push(match[1] ?? match[2]);
    }
    if (partial) break;
  }
  const changed = fields.get("changed");
  const metadata: Metadata = {
    title: title || path,
    kind: kinds.find(k => k === fields.get("kind")) ?? "document",
    owner: fields.get("owner") || undefined,
    changed: changed && /^\d{4}-\d\d-\d\d$/.test(changed) && Number.isFinite(Date.parse(changed)) &&
      new Date(changed).toISOString().startsWith(changed) ? changed : undefined,
    state: states.find(s => s === fields.get("state")) ?? "unknown",
    classification: fields.get("classification") || undefined,
  };
  return { metadata, targets, supersedes: fields.get("supersedes"), partial };
}

export function parseNotebookDocument(text: string, path = "") {
  return parse(text, path).metadata;
}

function related(book: Notebook, doc: NotebookDocument, parsed: ReturnType<typeof parse>) {
  const links: string[] = [], offerings: string[] = [], supersedes: string[] = [], unresolved: string[] = [];
  function resolve(raw: string) {
    let target: string;
    try { target = decodeURI(raw.split("#", 1)[0]); } catch { return; }
    if (target.startsWith("context:")) {
      return book.documents.find(d => "context:" + d.reference.id + "/" + d.reference.path === target);
    }
    // Relative links may ascend to the watch root but never above it.
    if (!target || target.startsWith("/")) return;
    const parts = doc.reference.path.split("/").slice(0, -1);
    for (const part of target.split("/")) {
      if (part === "..") { if (!parts.pop()) return; }
      else if (part !== ".") parts.push(part);
    }
    const path = parts.join("/");
    return book.documents.find(d => d.reference.id === doc.reference.id && d.reference.path === path);
  }
  for (const raw of parsed.targets) {
    if (raw.startsWith("#") || /^(https?:|mailto:)/i.test(raw)) continue;
    if (raw.startsWith("offering:")) {
      const id = raw.slice("offering:".length);
      if (book.scopes.some(s => s.kind === "offering" && s.id === id)) offerings.push(id);
      else unresolved.push(raw);
    } else {
      const target = resolve(raw);
      if (target) links.push(target.key);
      else unresolved.push(raw);
    }
  }
  if (parsed.supersedes) {
    const prior = resolve(parsed.supersedes);
    if (prior && prior.key !== doc.key) supersedes.push(prior.key);
    else unresolved.push(parsed.supersedes);
  }
  // A declaration is one-way. It cannot rewrite another decision's state.
  return { links: unique(links), offerings: unique(offerings), supersedes, unresolved: unique(unresolved) };
}

type Grant = {
  id: string; scope: WatchScope; state?: WatchState; permission: "read" | "write";
};

async function inspect(reader: NotebookReader, secret: string, grant: Grant, query: string, limit: number) {
  const { id, scope, state, permission } = grant;
  const { source } = scope;
  type Row = { doc: NotebookDocument; parsed: ReturnType<typeof parse> };
  const rows: Row[] = [];
  if (!state || state.removed) return { rows, partial: false };
  if (!boundWatch(scope, state) || !state.commit || !["current", "updated"].includes(state.health) || !limit)
    return { rows, partial: true };
  const { target, commit, binding } = state;
  const batch = reader.list ? await reader.list(source, target, commit, limit) :
    { paths: ["README.md"], partial: true, contents: undefined, changes: undefined };
  let partial = batch.partial || batch.paths.length > limit;
  for (const path of unique(batch.paths.slice(0, limit))) {
    const key = full(target.root, path);
    if (!underRoot(key, target.root) || !/\.(md|markdown)$/i.test(path)) { partial = true; continue; }
    const bytes = batch.contents ? batch.contents.get(path) : await reader.document(source, target, commit, path);
    if (bytes === undefined) { partial = true; continue; }
    const { text, digest } = sourceContent({ kind: "file", path: key, mode: "100644", bytes: Buffer.from(bytes) });
    const parsed = parse(text, path);
    partial ||= parsed.partial;
    const { metadata } = parsed;
    const match = !query || [source.repo, key, metadata.kind, text].some(value => value.toLowerCase().includes(query));
    rows.push({ parsed, doc: {
      ...metadata, changed: batch.changes?.get(path) ?? metadata.changed,
      key: watchFileId(binding, key), scope: scope.scope.id, repo: source.repo, root: target.root,
      reference: passageReference(secret, { id, binding, commit, path }, digest),
      links: [], offerings: [], supersedes: [], match, propose: scope.propose && permission === "write",
    } });
  }
  return { rows, partial };
}

export async function readNotebook(cfg: Config, reader: NotebookReader, secret: string, actor: string,
    query = "", bindings?: Set<string>): Promise<Notebook> {
  if (!cfg.admin?.workspace?.enabled || query !== "" && !validQuery(query)) throw Error("Notebook unavailable");
  const { revision, map } = setupWorkspace(cfg);
  const memberships = membershipsFor(map, actor);
  const visible = new Set(memberships.flatMap(m => m.offerings.map(o => o.id)));
  if (memberships.length) visible.add(map.organisation.id);
  const book: Notebook = {
    scopes: [], documents: [], partial: false,
    projects: memberships.map(({ id, name, offerings }) => ({ id, name, offerings: offerings.map(o => o.id) })),
  };
  const grants: Grant[] = [];
  const inputs = new Map<string, ReturnType<typeof parse>>();
  const ids = revision === "initial" ? [] : Object.keys(cfg.contextSources ?? {});
  for (const id of ids) {
    const scope = watchScope(cfg, id, actor);
    if (!scope?.read || scope.revision !== revision) continue;
    const permission = await reader.permission(scope.source, actor);
    if (permission !== "read" && permission !== "write") continue;
    const grant = { id, scope, state: watchStore(cfg, id).read(), permission } satisfies Grant;
    grants.push(grant);
    visible.add(scope.scope.id);
    if (!stillCurrent(cfg, id, scope, actor)) throw Error("Context changed");
    try {
      const result = await inspect(reader, secret, grant, query.toLowerCase(), Math.min(16, 64 - book.documents.length));
      book.partial ||= result.partial;
      for (const { doc, parsed } of result.rows) {
        book.documents.push(doc);
        inputs.set(doc.key, parsed);
      }
    } catch {
      book.partial = true;
    }
  }
  // A grant checked before other sources were loaded may have been revoked
  // meanwhile. Never return an earlier result or even its count on a race.
  const checked = await Promise.all(grants.map(({ scope }) => reader.permission(scope.source, actor)));
  const live = currentConfig(cfg);
  if (!live.admin?.workspace?.enabled || setupWorkspace(live).revision !== revision ||
      !grants.every(({ id, scope, state, permission }, i) => permission === checked[i] &&
        stillCurrent(live, id, scope, actor) && watchStore(live, id).read()?.version === state?.version))
    throw Error("Context changed");
  for (const { id, name } of [map.organisation, ...map.offerings]) {
    if (visible.has(id)) book.scopes.push({ id, name, kind: id === map.organisation.id ? "organisation" : "offering" });
  }
  for (const doc of book.documents) {
    const { links, offerings, supersedes } = related(book, doc, inputs.get(doc.key)!);
    Object.assign(doc, { links, offerings, supersedes });
  }
  // Previously pinned files may since have been deleted. Reuse only
  // verified bindings here. Opening still requires watchedPassage.
  if (bindings) for (const { scope, state } of grants) {
    if (state?.commit && boundWatch(scope, state) && ["current", "updated"].includes(state.health))
      bindings.add(state.binding);
  }
  return book;
}

export function notebookImpact(book: Notebook, reference: PassageRef, text: string) {
  const doc = book.documents.find(d => d.reference.seal === reference.seal);
  if (!doc || doc.reference.commit !== reference.commit || doc.reference.binding !== reference.binding ||
      doc.reference.digest !== reference.digest || doc.reference.path !== reference.path || doc.reference.id !== reference.id ||
      reference.start !== undefined || reference.end !== undefined) throw Error("Context changed");
  const parsed = parse(text, reference.path);
  const next = related(book, doc, parsed);
  const incoming = book.documents.filter(d => d.links.includes(doc.key) || d.supersedes.includes(doc.key));
  return {
    affected: unique([...incoming.map(d => d.key), ...doc.links, ...doc.supersedes, ...next.links, ...next.supersedes])
      .filter(k => k !== doc.key),
    unresolved: next.unresolved,
    before: doc.classification ?? "", after: parsed.metadata.classification ?? "", partial: book.partial || parsed.partial,
  };
}
