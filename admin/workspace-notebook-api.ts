// Human reads, local drafts and follow-ups. Only the proposal queue can
// request publication. A search hit, old pin or assistant output grants nothing.
import { scan } from "../runner/archive-files.ts";
import type { Config } from "../runner/config.ts";
import { notebookImpact, parseNotebookDocument, readNotebook, type NotebookReader } from "../runner/context-notebook.ts";
import { proposalEnabled, proposalStatus, reviewProposal } from "../runner/context-proposal.ts";
import { boundWatch, watchScope } from "../runner/context-watch-access.ts";
import { githubWatchReader } from "../runner/context-watch-github.ts";
import { watchedPassage, type PassageRef } from "../runner/context-watch-passage.ts";
import { watchStore } from "../runner/context-watch-store.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { sourceContent, validQuery } from "../runner/workbench-source-content.ts";
import { postAllowed, readWorkspaceJson, csrfToken } from "./request-protection.ts";
import { workspaceShellAccess } from "./workspace-access.ts";
import { lineChanges } from "./workspace-notebook-diff.ts";
import { notebookStore } from "./workspace-notebook-store.ts";

const fail = (status: number, error: string) => ({ status, body: { error } });
const invalid = fail(400, "invalid"), hidden = fail(404, "not-found"), denied = fail(403, "denied");
const stale = fail(412, "stale"), unavailable = fail(503, "unavailable");
function plain(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}
function fullReference(ref: unknown): ref is PassageRef {
  return plain(ref) && Object.keys(ref).length === 6 && ["id","binding","commit","path","digest","seal"]
    .every(k => typeof ref[k] === "string" && ref[k].length <= 240);
}

export async function notebookRequest(load: () => Config, req: Request, secret: (cfg: Config) => string,
                                      adapter?: NotebookReader) {
  try {
    const post = req.method === "POST";
    if ((!post && req.method !== "GET") || new URL(req.url).search) return invalid;
    const body = post ? await readWorkspaceJson(req, 600 * 1024).catch(() => undefined) : undefined;
    const cfg = load(), member = workspaceShellAccess(cfg, req);
    if (!member) return denied;
    const { login, revision } = member;
    const key = secret(cfg), csrf = key + "/workspace/notebook/v1/" + revision;
    if (post && !postAllowed(cfg, req, csrf, login)) return denied;
    if (!adapter && cfg.agentExecution?.deployment === "test" && cfg.contextSources) return unavailable;
    const reader = adapter ?? githubWatchReader(cfg);
    const store = notebookStore(cfg.dataDir, login);
    const snapshot = (c: Config) => fingerprint([c.dataDir, c.contextSources, c.contextProposals, c.repos,
      c.githubApps, c.policySources, c.admin?.domain, c.agentExecution?.deployment, c.infisical]);
    const catalogue = snapshot(cfg);
    function current() {
      const next = load();
      return snapshot(next) === catalogue && workspaceShellAccess(next, req)?.revision === revision && secret(next) === key;
    }
    const result = (data: object, status = 200) => current() ? { status, body: { login, revision, ...data } } : stale;
    const fields = (...names: string[]) => plain(body) && Object.keys(body).every(k => ["action","revision",...names].includes(k));
    if (post && (!plain(body) || body.revision !== revision)) return stale;
    if (!post || plain(body) && body.action === "search") {
      const query = plain(body) ? body.query : "";
      if (post && (!fields("query") || query !== "" && !validQuery(query as string))) return invalid;
      // Include old pins even when the new head removed their paths. Only
      // bindings verified in the very same snapshot are eligible.
      const visible = new Set<string>();
      const graph = await readNotebook(cfg, reader, key, login, query as string, visible);
      const pins = store.pins(), flags = store.conflicts();
      return result({ graph, token: csrfToken(csrf, login), pins: pins.filter(p => visible.has(p.binding)),
        flags: flags.filter(f => visible.has(f.left.binding) && visible.has(f.right.binding)) });
    }

    if (!plain(body) || !fullReference(body.reference)) return invalid;
    const { action, reference: ref, other, version, text, reason, confirmation } = body;
    if (other !== undefined && !fullReference(other)) return invalid;
    const access = async (pin: PassageRef, actor: string) => {
      const scope = watchScope(cfg, pin.id, actor);
      if (!scope?.read || scope.revision !== revision) return;
      const permission = await reader.permission(scope.source, actor);
      const state = watchStore(cfg, pin.id).read();
      if ((permission !== "read" && permission !== "write") || !state || !boundWatch(scope, state) ||
          state.binding !== pin.binding || !["current","updated"].includes(state.health)) return;
      return { scope: scope.scope.id, repo: scope.source.repo, root: state.target.root, head: state.commit,
        propose: scope.propose && permission === "write", enabled: proposalEnabled(cfg, pin.id) };
    };
    const read = (pin: PassageRef) => watchedPassage(cfg, reader, key, login, pin);
    const left = await read(ref);
    if (!left) return hidden;
    if (action === "open" || action === "flag") {
      const right = other ? await read(other) : undefined;
      if (other && !right) return hidden;
      if (action === "flag") {
        if (!fields("reference","other","assignee") || !other || other.seal === ref.seal ||
            typeof body.assignee !== "string" || !GITHUB_LOGIN.test(body.assignee)) return invalid;
        const assignee = body.assignee.toLowerCase();
        if (!(await Promise.all([access(ref, assignee), access(other, assignee), access(ref, login), access(other, login)]))
            .every(Boolean)) return hidden;
        if (!current()) return stale;
        store.flag(ref, other, assignee);
        return result({ flagged: true });
      }
      if (!fields("reference","other")) return invalid;
      const proposal = proposalEnabled(cfg, ref.id) ? await proposalStatus(cfg, reader, key, login, ref) : undefined;
      const [a, b] = await Promise.all([access(ref, login), other && access(other, login)]);
      if (!a || other && !b) return hidden;
      const describe = (doc: typeof left, info: typeof a) =>
        ({ ...info, ...parseNotebookDocument(doc.text, doc.path), reference: doc.reference, text: doc.text });
      return result({ left: describe(left, a), right: right && b ? describe(right, b) : undefined,
        edit: a.propose ? store.draft(ref) : undefined, proposal,
        changes: right && other?.binding === ref.binding && other.path === ref.path ?
          lineChanges(left.text, right.text) : undefined });
    }
    if (action === "pin") {
      if (!fields("reference")) return invalid;
      if (!current()) return stale;
      store.pin(ref);
      return result({ saved: true });
    }
    if (typeof action !== "string" || !["save","discard","preview","confirm"].includes(action) ||
        typeof version !== "string" || !fields("reference","version",
          ...action === "save" ? ["text","reason"] : action === "confirm" ? ["confirmation"] : [])) return invalid;
    const source = await access(ref, login);
    if (!source?.propose) return hidden;
    if (!current()) return stale;
    if (action === "discard" || action === "save") {
      if (action === "discard") return store.edit(ref, version) ? result({ discarded: true }) : stale;
      if (typeof text !== "string" || typeof reason !== "string" || !text.isWellFormed() || !reason.isWellFormed() ||
          reason.length > 1000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(reason)) return invalid;
      try {
        sourceContent({ kind: "file", path: ref.path, mode: "100644", bytes: Buffer.from(text) });
        scan(Buffer.from(text + "\n" + reason));
      } catch { return invalid; }
      const edit = store.edit(ref, version, { text, reason: reason.trim() });
      if (!edit) return stale;
      store.pin(ref);
      return result({ edit });
    }
    const saved = store.draft(ref);
    if (saved.version !== version || source.head !== ref.commit || !saved.draft) return stale;
    const draft = saved.draft;
    if (!draft.reason || draft.text === left.text || action === "confirm" &&
        (typeof confirmation !== "string" || !confirmation || !source.enabled)) return invalid;
    const graph = await readNotebook(cfg, reader, key, login);
    if (!graph.documents.some(d => d.reference.seal === ref.seal)) return stale;
    const impact = notebookImpact(graph, ref, draft.text);
    const affected = graph.documents.filter(d => impact.affected.includes(d.key))
      .map(d => ({ title: d.title, repo: d.repo, root: d.root, reference: d.reference }));
    const input = { ...draft, reference: ref, impact: fingerprint([impact, affected, version]) };
    if (!current() || store.draft(ref).version !== version) return stale;
    const outcome = source.enabled ? await reviewProposal(cfg, reader, key, login, input,
      typeof confirmation === "string" ? confirmation : undefined,
      () => current() && store.draft(ref).version === version) : undefined;
    if (source.enabled && !outcome || store.draft(ref).version !== version) return stale;
    if (action === "confirm") return outcome && "status" in outcome ? result({ proposal: outcome }, 202) : stale;
    // Proposal review can itself take several network round trips. Do not
    // expose a now-inaccessible neighbour's title or a stale impact preview.
    const related = new Map([ref, ...affected.map(d => d.reference)].map(pin => [pin.id, pin]));
    if (!(await Promise.all([...related.values()].map(async pin =>
      (await access(pin, login))?.head === pin.commit))).every(Boolean)) return stale;
    return result({ impact: { ...impact, affected }, changes: lineChanges(left.text, draft.text),
      confirmation: outcome && "confirmation" in outcome ? outcome.confirmation : undefined });
  } catch { return unavailable; }
}
