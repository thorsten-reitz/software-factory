// Manual edits remain on the host. Resolve the exact original issue or PR
// before serving even a historical body, independently of queue membership.
import type { Config } from "../runner/config.ts";
import { sameRevision } from "../runner/issue-revision.ts";
import type { ProvenanceRecord } from "../runner/security-provenance.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import type { workspacePrincipal } from "./workspace-access.ts";
import { resolveContribution } from "./workspace-contribution-api.ts";
import { contributionSources } from "./workspace-contribution-sources.ts";
import { sourceKey, uuid, validRevision } from "./workspace-contribution-store.ts";
import {
  documentStore, DocumentError, validDocumentText, type BoundProject, type DocumentChange, type DocumentState,
} from "./workspace-document-store.ts";
import { contextStore, contributors, derived, type Pin } from "./workspace-context-store.ts";
import { contextSources } from "./workspace-context-sources.ts";
import { historyScope, workLinks, type Target } from "./workspace-links.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { ScopeError } from "./workspace-scope-error.ts";
import { projectGenerations } from "./workspace-store.ts";

type Member = NonNullable<ReturnType<typeof workspacePrincipal>>;
export type Current = (revision: string) => { cfg: Config; member: Member };
const invalid = { status: 400, body: { error: "invalid" } };
const hidden = (): never => { throw new ScopeError("not-found"); };
export const documentSources = (cfg: Config, repo: string, numbers?: number[]) =>
  contributionSources(cfg, repo, numbers, undefined, false, true);

function change(value: unknown, type: "issue" | "pr"): value is DocumentChange {
  const c = value as DocumentChange;
  return !!c && typeof c === "object" && !Array.isArray(c) && Object.keys(c).length === 5 &&
    uuid(c.requestId) && Number.isSafeInteger(c.base) && c.base >= 0 && typeof c.repin === "boolean" &&
    validRevision(type, c.sourceRevision) && validDocumentText(c.text);
}

export function documentAccess(current: Current, cfg: Config, member: Member, secret: (cfg: Config) => string,
                               target: Target, write: boolean) {
  const key = secret(cfg), revision = member.revision;
  const { project, repo } = target;
  const permitted = (m: Member) => m.repositories.find(r => r.repo.toLowerCase() === repo && r.projects.includes(project)) ?? hidden();
  const access = permitted(member);
  const generations = projectGenerations(cfg, revision);
  const generation = generations.get(project) ?? hidden();
  const projects = access.projects.map(id => ({ id, generation: generations.get(id) ?? hidden() }));

  // The original sharing restrictions survive removal of a repository from
  // another project. Reusing that project's old name grants no access.
  function grant(m: Member, original: BoundProject[], name: string) {
    const source = m.repositories.find(r => r.repo.toLowerCase() === name && r.projects.includes(project));
    if (!source) return;
    let editable = source.answer;
    for (const p of original) {
      const role = m.memberships.find(g => g.id === p.id)?.role;
      if (!role || generations.get(p.id) !== p.generation) return;
      if (role === "auditor") editable = false;
    }
    return { repo: source.repo, editable, projects: source.projects.map(id => ({ id, generation: generations.get(id)! })) };
  }
  function check(original: BoundProject[] = [], inherited: Pin[] = []) {
    const now = current(member.revision);
    if (now.cfg.dataDir !== cfg.dataDir || now.cfg.label !== cfg.label || now.cfg.admin?.domain !== cfg.admin?.domain ||
        secret(now.cfg) !== key) throw new ScopeError("scope-changed");
    let allowed = grant(now.member, original, repo)?.editable ?? hidden();
    for (const pin of inherited) {
      const source = grant(now.member, pin.projects, pin.origin.repo);
      if (!source) return hidden();
      allowed &&= source.editable;
    }
    if (write && !allowed) throw new ScopeError("denied");
    return allowed;
  }

  return { access, generation, projects, check, grant: (pin: Pin) => grant(member, pin.projects, pin.origin.repo),
    lookup: (name: string) => grant(member, [], name.toLowerCase()) };
}

export async function documentRequest(current: Current, req: Request, params: URLSearchParams,
                                      secret: (cfg: Config) => string, sources: QueueSources = {}) {
  const write = req.method === "POST";
  if (!write && req.method !== "GET") throw new ScopeError("denied");
  const revision = params.get("revision"), ref = params.get("ref"), scope = params.get("scope");
  const raw = params.get("version"), version = raw === null ? undefined : Number(raw);
  if (!revision || !ref || !scope || params.size !== (raw === null ? 3 : 4) ||
      (raw !== null && (write || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(version)))) return invalid;
  const { cfg, member } = current(revision);
  const { login } = member;
  if (scope !== historyScope(login, revision)) return hidden();
  const key = secret(cfg);
  const target = workLinks(() => key).resolve(ref);
  if (!target || (target.type !== "issue" && target.type !== "pr")) return hidden();
  const { project, repo } = target;
  const { access, generation, projects, check, grant } = documentAccess(current, cfg, member, secret, target, write);
  let input: DocumentChange | undefined;
  if (write) {
    if (!access.answer || !req.headers.get("x-csrf-token") || req.headers.get("origin") !== "https://" + cfg.admin?.domain)
      throw new ScopeError("denied");
    // A byte of plain text can take six bytes as a JSON escape.
    const body = await readWorkspaceJson(req, 6 * 256 * 1024 + 1024).catch(() => undefined);
    if (!change(body, target.type)) return invalid;
    input = body;
    check();
  }
  const source = await resolveContribution(cfg, access.repo, generation, target, () => check(),
    sources.contributions ?? documentSources);
  const { sourceRevision, repoId, sourceId, type, number } = source;
  const tokenKey = key + "/workspace/document/v1/" + JSON.stringify([revision, project, generation, sourceKey(source)]);
  if (write && !postAllowed(cfg, req, tokenKey, login)) throw new ScopeError("denied");
  const identity = { project, generation, repo, repoId, sourceId, type, number };
  const store = documentStore(cfg.dataDir, identity);
  const context = contextStore(cfg.dataDir, identity);
  const snapshot = context.read();
  const verify = () => check([...snapshot.projects, ...store.projects()]);
  verify();
  const pins = snapshot.pins.filter(pin => grant(pin));
  const { rows, failed, requirePin } = await contextSources(cfg, sources, pins, grant, verify);
  // A source GitHub could not answer for right now is not a missing one. Retry instead of locking the editor.
  if (pins.some(pin => !rows.has(sourceKey(pin.origin)) && failed.has(pin.origin.repo))) throw new ScopeError("unavailable");
  const canEdit = pins.every(pin => grant(pin)?.editable && rows.has(sourceKey(pin.origin)));
  let allowed = true;
  const recheck = (original: BoundProject[], lineage?: ProvenanceRecord) => {
    if (context.version(context.read()) !== context.version(snapshot)) throw new ScopeError("unavailable");
    const inherited = contributors(snapshot.pins, lineage);
    allowed = check([...snapshot.projects, ...original], inherited);
    inherited.forEach(requirePin);
  };

  // Saved before revisions followed the content. Show and accept the live
  // revision, but keep the stored pin until someone accepts a real change.
  const known = (pin?: string) => sameRevision(type, pin, sourceRevision);
  const shown = (doc: DocumentState["document"]) => known(doc.sourceRevision) ? { ...doc, sourceRevision } : doc;
  function respond(state?: DocumentState, conflict?: "version" | "source", replayed?: boolean) {
    const editor = check([...snapshot.projects, ...state?.projects ?? []]) && allowed && canEdit;
    const editable = editor && !source.terminal;
    return { status: conflict ? 412 : 200, body: {
      login, revision, project, ref, sourceRevision, editable,
      ...(state && !version && { assistant: true }),
      ...(state && !version && editor && pins.length === snapshot.pins.length && { experiments: true }),
      ...(state && !version && sources.workbench && cfg.agentExecution?.deployment === "test" && { run: true }),
      ...(state && !version && sources.continuation && cfg.agentExecution?.deployment === "test" && { continuation: true }),
      anchor: historyScope(scope!, ref + "/" + (state?.document.version ?? 0)),
      ...(editable && { token: csrfToken(tokenKey, login) }),
      document: state ? shown(state.document) : { version: 0, text: "", sourceRevision }, history: state?.history ?? [],
      ...(conflict && { conflict }), ...(replayed && { replayed }),
    } };
  }
  if (!input || source.terminal || sourceRevision !== input.sourceRevision) {
    const state = store.read(version, recheck);
    if (version && !state) return hidden();
    return respond(state, input ? "source" : undefined);
  }
  try {
    const pin = input.repin ? undefined : store.read(undefined, recheck)?.document.sourceRevision;
    const change = pin && known(pin) ? { ...input, sourceRevision: pin } : input;
    const { state, conflict, replayed } = store.save(login, revision, projects, change, recheck, () => {
      // Capture the full authorised lineage under the same lock as the
      // document write, even if a reference was detached before autosave.
      check(projects, pins);
      pins.forEach(requirePin);
      return derived(identity, pins, "document", String(input!.base + 1), input!.text);
    });
    return respond(state, conflict ? (state.document.version === input.base ? "source" : "version") : undefined, replayed);
  } catch (error) {
    if (error instanceof DocumentError) return { status: 422, body: { error: error.code } };
    // A restored host can legitimately be missing the browser's base.
    if (error instanceof ScopeError && error.message === "stale") return respond(undefined, "version");
    throw error;
  }
}
