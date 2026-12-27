// Manual edits remain on the host. Resolve the exact original issue or PR
// before serving even a historical body, independently of queue membership.
import type { Config } from "../runner/config.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import type { workspacePrincipal } from "./workspace-access.ts";
import { resolveContribution } from "./workspace-contribution-api.ts";
import { contributionSources } from "./workspace-contribution-sources.ts";
import { sourceKey, uuid, validRevision } from "./workspace-contribution-store.ts";
import {
  documentStore, DocumentError, validDocumentText, type BoundProject, type DocumentChange, type DocumentState,
} from "./workspace-document-store.ts";
import { historyScope, workLinks } from "./workspace-links.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { ScopeError } from "./workspace-scope-error.ts";
import { projectGenerations } from "./workspace-store.ts";

type Member = NonNullable<ReturnType<typeof workspacePrincipal>>;
type Current = (revision: string) => { cfg: Config; member: Member };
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
  const permitted = (m: Member) => m.repositories.find(r => r.repo.toLowerCase() === repo && r.projects.includes(project)) ?? hidden();
  const access = permitted(member);
  const generations = projectGenerations(cfg, revision);
  const generation = generations.get(project) ?? hidden();
  const projects = access.projects.map(id => ({ id, generation: generations.get(id) ?? hidden() }));

  // The original sharing restrictions survive removal of a repository from
  // another project. Reusing that project's old name grants no access.
  function check(original: BoundProject[] = []) {
    const now = current(member.revision);
    if (now.cfg.dataDir !== cfg.dataDir || now.cfg.label !== cfg.label || now.cfg.admin?.domain !== cfg.admin?.domain ||
        secret(now.cfg) !== key) throw new ScopeError("scope-changed");
    let allowed = permitted(now.member).answer;
    for (const p of original) {
      const grant = now.member.memberships.find(m => m.id === p.id);
      if (!grant || generations.get(p.id) !== p.generation) return hidden();
      if (grant.role === "auditor") allowed = false;
    }
    if (write && !allowed) throw new ScopeError("denied");
    return allowed;
  }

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
  const store = documentStore(cfg.dataDir, { project, generation, repo, repoId, sourceId, type, number });

  function respond(state?: DocumentState, conflict?: "version" | "source", replayed?: boolean) {
    const editable = check(state?.projects) && !source.terminal;
    return { status: conflict ? 412 : 200, body: {
      login, revision, project, ref, sourceRevision, editable,
      ...(editable && { token: csrfToken(tokenKey, login) }),
      document: state?.document ?? { version: 0, text: "", sourceRevision }, history: state?.history ?? [],
      ...(conflict && { conflict }), ...(replayed && { replayed }),
    } };
  }
  if (!input || source.terminal || sourceRevision !== input.sourceRevision) {
    const state = store.read(version, check);
    if (version && !state) return hidden();
    return respond(state, input ? "source" : undefined);
  }
  try {
    const { state, conflict, replayed } = store.save(login, revision, projects, input, check);
    return respond(state, conflict ? (state.document.version === input.base ? "source" : "version") : undefined, replayed);
  } catch (error) {
    if (error instanceof DocumentError) return { status: 422, body: { error: error.code } };
    // A restored host can legitimately be missing the browser's base.
    if (error instanceof ScopeError && error.message === "stale") return respond(undefined, "version");
    throw error;
  }
}
