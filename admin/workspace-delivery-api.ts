// Project plans are workspace metadata. They neither confer authority nor
// initiate a runner action, inspect evidence or change a reviewed workspace.
import type { Config } from "../runner/config.ts";
import type { workspacePrincipal } from "./workspace-access.ts";
import { projectGenerations } from "./workspace-store.ts";
import { deliveryStore, DeliveryError } from "./workspace-delivery-store.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import { ScopeError } from "./workspace-scope-error.ts";
import { assessmentReader } from "./workspace-assessment-reader.ts";
import type { QueueSources } from "./workspace-queue.ts";

type Member = NonNullable<ReturnType<typeof workspacePrincipal>>;
type Current = (revision: string) => { cfg: Config; member: Member };

export async function deliveryRequest(current: Current, req: Request, params: URLSearchParams,
                                      secret: (cfg: Config) => string, sources: QueueSources = {}) {
  const fail = (status: number, error: string) => ({ status, body: { error } });
  const revision = params.get("revision"), project = params.get("project"), id = params.get("id");
  const write = req.method === "POST";
  if (!write && req.method !== "GET") throw new ScopeError("denied");
  if (!revision || (write ? !project || id !== null : project !== null && (!project || !id)) ||
      (id !== null && !project) || params.size !== (write ? 2 : project ? 3 : 1)) return fail(400, "invalid");

  const { cfg, member } = current(revision);
  const { login } = member;
  const key = (host: Config, projectId: string) =>
    secret(host) + "/workspace/deliveries/v1/" + revision + "/" + projectId;
  function checked() {
    const now = current(member.revision);
    if (now.cfg.dataDir !== cfg.dataDir || now.member.login !== login) throw new ScopeError("scope-changed");
    return now;
  }
  function result(body: object, status = 200) {
    // Even a stale comparison or a replay contains current project data.
    checked();
    return { status, body: { login, revision, ...body } };
  }

  if (project && !member.memberships.some(p => p.id === project)) throw new ScopeError("not-found");
  const ids = projectGenerations(cfg, revision);
  const store = (p: string) => deliveryStore(cfg.dataDir, p, ids.get(p)!);
  if (!project) {
    const projects = member.memberships.map(({ id, role }) => {
      try {
        const deliveries = store(id).list();
        if (role === "auditor") return { project: id, deliveries, actions: ["read"] };
        return {
          project: id, deliveries, actions: ["read", "create", "edit", "reopen"],
          owners: member.deliveryOwners(id), token: csrfToken(key(cfg, id), login),
        };
      } catch {
        return { project: id, deliveries: [], unavailable: true, actions: [] };
      }
    });
    return result({ projects });
  }
  if (!write) {
    const delivery = store(project).detail(id!);
    if (!delivery) throw new ScopeError("not-found");
    return result({ project, delivery });
  }

  // Recheck after the bounded upload and under the activation lock at
  // publication. A project grant is required even for a previously saved ID.
  function authorised(host: Config, principal: Member) {
    const owners = principal.deliveryOwners(project!);
    if (!owners.length || !postAllowed(host, req, key(host, project!), login)) throw new ScopeError("denied");
    return owners;
  }
  authorised(cfg, member);
  const input = await readWorkspaceJson(req, 192 * 1024).catch(() => undefined);
  const fresh = checked();
  authorised(fresh.cfg, fresh.member);
  if (!input) return fail(400, "invalid");
  try {
    const change = input as { id?: string; base?: number; reopen?: boolean };
    let archive;
    if (change.reopen === true && change.id && sources.assessments) {
      const prior = store(project).detail(change.id);
      if (prior && prior.revision === change.base && prior.state !== "completed") {
        const reader = await assessmentReader(cfg, {
          login, revision, project, generation: ids.get(project)!, plan: prior,
        }, sources, secret(cfg), () => {
          const now = checked();
          authorised(now.cfg, now.member);
          return now.member;
        });
        archive = reader.archive;
      }
    }
    const { delivery, replayed, conflict } = store(project).save(login, revision, input, owner => {
      const latest = checked();
      if (!authorised(latest.cfg, latest.member).includes(owner)) throw new DeliveryError("invalid");
    }, archive);
    return result({ project, delivery, replayed }, conflict ? 412 : 200);
  } catch (error) {
    if (error instanceof ScopeError && error.message === "stale") {
      const delivery = store(project).detail((input as { id: string }).id);
      if (delivery) return result({ project, delivery }, 412);
    }
    if (!(error instanceof DeliveryError)) throw error;
    return fail(error.code === "invalid" ? 400 : error.code === "replay" ? 422 : 404, error.code);
  }
}
