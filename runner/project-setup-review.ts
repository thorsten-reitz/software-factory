import { workspacePrincipal } from "../admin/workspace-access.ts";
import { documentRequest } from "../admin/workspace-document-api.ts";
import { historyScope } from "../admin/workspace-links.ts";
import { permittedRepositories, type WorkspaceMap } from "../admin/workspace-map.ts";
import type { QueueSources } from "../admin/workspace-queue.ts";
import { previewWorkspace } from "../admin/workspace-store.ts";
import { currentConfig, type Config } from "./config.ts";
import { listed, type WatchReader } from "./context-watch.ts";
import { githubWatchReader } from "./context-watch-github.ts";
import { watchedPassage } from "./context-watch-passage.ts";
import { inspect } from "./export-safety.ts";
import { requireSetup, SetupError, type SetupAccess } from "./project-setup-access.ts";
import { projectSetupPolicy } from "./project-setup-policy.ts";
import { projectSetupRepositories, type RepositoryBootstrap, type SetupRepositories } from "./project-setup-repo.ts";
import { setupProject, setupStore, signSetup, type SetupJob } from "./project-setup-store.ts";
import type { Brief, SetupDraft, SetupPreview } from "./project-setup-types.ts";
import { fingerprint } from "./security-action-storage.ts";

export type SetupServices = {
  repositories?: SetupRepositories; refresh?: () => Promise<void>;
  watches?: WatchReader; queue?: QueueSources; grantRevision?: (repo: string) => string | undefined;
};
const fields = ["purpose", "users", "outcome", "constraints", "sensitivity", "responsibilities", "exclusions"] as const;
const text = (x: unknown, max = 2000) => typeof x === "string" && x.length <= max && !/[\x00-\x08\x0b-\x1f\x7f]/.test(x);
export function only(v: unknown, keys: readonly string[]): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).every(k => keys.includes(k));
}
const subset = (v: string[], allowed: string[]) => Array.isArray(v) &&
  new Set(v).size === v.length && v.every(s => allowed.includes(s));

export function validateSetup(access: SetupAccess, input: unknown, complete: boolean): asserts input is SetupDraft {
  const d = input as SetupDraft;
  requireSetup(d && text(d.name, 100) && !/[\r\n\t]/.test(d.name) && (!complete || d.name.trim()));
  try { inspect(d.name, "name"); } catch { throw new SetupError("invalid"); }
  if (d.kind === "offering") {
    requireSetup(only(d, ["kind", "name", "id"]) && access.offerIds.includes(d.id), "denied");
    return;
  }
  const scope = access.scopes.find(p => p.id === d.id);
  requireSetup(d.kind === "project" && scope, "denied");
  const existing = access.map.projects.find(p => p.id === d.id);
  requireSetup(only(d, ["kind", "id", "name", "primary", "attach", "create", "delivery",
    ...existing ? [] : ["owner", "members", "brief", "offerings", "source"]]));
  requireSetup(d.attach === undefined || subset(d.attach, scope.attach), "denied");
  requireSetup(d.create === undefined || scope.create.includes(d.create), "denied");
  requireSetup(d.delivery === undefined || ["service", "component", "non-service"].includes(d.delivery));
  if (complete && (d.create || d.attach?.length)) requireSetup(d.delivery);
  const offerings = existing?.offerings ?? d.offerings ?? [];
  if (existing) {
    requireSetup(d.name === existing.name && existing.repositories.every(r => access.permitted.includes(r.toLowerCase())), "denied");
    if (complete) requireSetup(d.attach?.length || d.create || d.primary && d.primary !== existing.primary);
  } else {
    requireSetup(subset(offerings, scope.offerings) && subset(offerings, access.offerings.map(o => o.id)), "denied");
    requireSetup(d.owner === undefined && !complete || scope.owners.includes(d.owner!), "denied");
    requireSetup(!d.brief && !complete || only(d.brief, fields) && fields.every(f =>
      d.brief![f] === undefined && !complete || text(d.brief![f]) && (!complete || d.brief![f]!.trim())));
    try { for (const value of Object.values(d.brief ?? {})) inspect(value, "brief"); }
    catch { throw new SetupError("invalid"); }
    const members = d.members ?? [];
    requireSetup(Array.isArray(members) && members.every(m => only(m, ["login", "role"]) &&
      scope.members.some(opt => opt.login === m.login && opt.roles.includes(m.role))) &&
      new Set([d.owner, ...members.map(m => m.login)]).size === members.length + 1, "denied");
    if (d.source !== undefined) {
      const s = d.source;
      requireSetup(only(s, ["document", "version"]) && text(s.document, 2048) && Number.isSafeInteger(s.version) && s.version > 0 ||
        only(s, ["reference"]) && only(s.reference, ["id", "binding", "commit", "path", "digest", "seal", "start", "end"]) &&
        typeof s.reference.seal === "string");
    }
  }
  requireSetup(d.primary === undefined ? !complete || existing || offerings.length <= 1 : offerings.includes(d.primary));
}

// Approve a pointer only. Never take a document body, a GitHub path from a
// URL, or an assistant's generated grant as a project field.
export async function verifySource(cfg: Config, actor: string, access: SetupAccess, key: string,
                                   d: SetupDraft, services: SetupServices) {
  const source = d.source;
  if (!source) return;
  if ("reference" in source) {
    requireSetup(services.watches || cfg.agentExecution?.deployment !== "test", "unavailable");
    const ref = source.reference;
    const passage = await watchedPassage(cfg, services.watches ?? githubWatchReader(cfg), key, actor, ref);
    const offering = cfg.contextSources?.[ref.id]?.offering;
    requireSetup(passage && (!offering || d.offerings?.includes(offering)), "denied");
    return fingerprint(passage.reference);
  }
  const { revision } = access;
  const params = new URLSearchParams({ revision, scope: historyScope(actor, revision), ref: source.document,
    version: String(source.version) });
  const result = await documentRequest(() => {
    const live = currentConfig(cfg), member = workspacePrincipal(live, actor);
    requireSetup(member?.revision === revision, "denied");
    return { cfg: live, member };
  }, new Request("https://workspace.invalid/workspace/document"), params, () => key, services.queue);
  requireSetup(result.status === 200 && "document" in result.body && result.body.document.version === source.version, "denied");
  return fingerprint(result.body.document);
}

export const repoFailure = (e: unknown) => e instanceof Error &&
  /^repository-(access|owner|collision|changed|pending|unavailable|registration)$/.test(e.message) ? e.message : "unavailable";

export function repoService(cfg: Config, services: SetupServices) {
  requireSetup(services.repositories || cfg.agentExecution?.deployment !== "test", "unavailable");
  return services.repositories ?? projectSetupRepositories(cfg);
}

export async function reviewSetup(cfg: Config, actor: string, access: SetupAccess, key: string,
                                  d: SetupDraft, services: SetupServices, job?: SetupJob) {
  validateSetup(access, d, true);
  const source = await verifySource(cfg, actor, access, key, d, services);
  const draft: WorkspaceMap = structuredClone(access.map);
  const additions = [...d.attach ?? [], ...d.create ? [d.create] : []];
  const register = additions.filter(r => !listed(cfg.repos, r));
  const repos = [...cfg.repos, ...register];
  const project = draft.projects.find(p => p.id === d.id);
  if (d.kind === "offering") draft.offerings.push({ id: d.id, name: d.name });
  else if (project) {
    project.repositories.push(...additions);
    if (d.primary) project.primary = d.primary;
  } else {
    const { facts } = access.scopes.find(s => s.id === d.id)!;
    draft.projects.push({ id: d.id, name: d.name, primary: d.primary, repositories: additions,
      offerings: d.offerings ?? [], policyFacts: facts });
    draft.memberships.push({ login: d.owner!, project: d.id, role: "owner" },
      ...d.members?.map(m => ({ ...m, project: d.id })) ?? []);
  }
  const workspace = previewWorkspace({ dataDir: cfg.dataDir, repos }, { draft });
  requireSetup((workspace.previous ?? "initial") === access.revision, "stale");
  const map = workspace.proposed;
  const projectPolicy = (fresh: Config) => projectSetupPolicy(fresh, { map, revision: "proposed" },
    d.kind === "offering" ? "" : d.id, actor, { catalogue: services.queue?.assistance, grantRevision: services.grantRevision });
  const policy = projectPolicy(cfg);
  const checkPolicy = (fresh: Config) => requireSetup(fingerprint(projectPolicy(fresh)) === fingerprint(policy), "stale");
  const preview: SetupPreview = {
    policy, attach: [], blockers: [...(register.length ? policy.blockers : policy.mappingBlockers)],
    shared: workspace.changes.repositories.filter(r => r.after.length > 1)
      .map(r => ({ repo: r.repo, gained: r.gained.length, lost: r.lost.length })),
    access: map.memberships.filter(g => g.project === d.id).map(({ login, role }) => ({ login, role,
      repositories: permittedRepositories(map, login, repos).filter(r => r.projects.includes(d.id)).map(r => r.repo) })),
    steps: ["review", ...d.create ? ["provision"] : [], ...register.length ? ["register"] : [], "activate", "admission"],
  };
  let bootstrap: RepositoryBootstrap | undefined;
  for (const repo of d.attach ?? []) {
    try {
      const inspected = await repoService(cfg, services).inspect(actor, repo);
      requireSetup(inspected.repo === repo, "stale");
      const registering = job?.register.includes(repo);
      preview.attach.push(registering ? { ...inspected, registered: false, paused: false } : inspected);
    } catch (e) { preview.blockers.push(repoFailure(e)); }
  }
  if (d.create) {
    const previous = project && setupProject(cfg, setupStore(cfg, key).jobs(), access.revision, d.id);
    const brief = previous ? previous.brief : d.brief as Brief, owner = previous ? previous.owner : d.owner;
    if (!brief || !owner) preview.blockers.push("brief-required");
    else {
      bootstrap = { repo: d.create, name: d.name, brief, owner, kind: d.delivery! };
      try { preview.create = await repoService(cfg, services).preflight(actor, bootstrap, job?.checkpoint); }
      catch (e) { preview.blockers.push(repoFailure(e)); }
    }
  }
  checkPolicy(currentConfig(cfg));
  const review = signSetup(key, "review", [actor, access.revision, d, source, workspace.approval, fingerprint(cfg), preview]);
  return { review, workspace, bootstrap, register, preview, checkPolicy };
}
