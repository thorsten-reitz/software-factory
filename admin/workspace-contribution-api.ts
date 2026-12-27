// Only a currently verified item in an authorised repository can contribute.
// Look up GitHub identities in batches, independently of the actionable queue.
import type { Config } from "../runner/config.ts";
import { checkedEffects } from "../runner/shell.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import type { workspacePrincipal } from "./workspace-access.ts";
import { workLinks, type Target } from "./workspace-links.ts";
import { safeTitle, type QueueSources } from "./workspace-queue.ts";
import { ScopeError } from "./workspace-scope-error.ts";
import { projectGenerations } from "./workspace-store.ts";
import { deliveryStore } from "./workspace-delivery-store.ts";
import { contributionSources, type ContributionSource } from "./workspace-contribution-sources.ts";
import {
  contributionStore, linked, sourceKey, uuid, validSource, validRevision, type Association, type LinkChange,
} from "./workspace-contribution-store.ts";

type Member = NonNullable<ReturnType<typeof workspacePrincipal>>;
type Current = (revision: string) => { cfg: Config; member: Member };
type Reader = NonNullable<QueueSources["contributions"]>;
type Input = LinkChange & { ref: string };
const notFound = (): never => { throw new ScopeError("not-found"); };
const invalid = { status: 400, body: { error: "invalid" } };

function change(value: unknown): value is Input {
  const c = value as Input;
  return !!c && typeof c === "object" && !Array.isArray(c) && Object.keys(c).length === 6 &&
    uuid(c.requestId) && Number.isSafeInteger(c.base) && c.base >= 0 &&
    Number.isSafeInteger(c.planRevision) && c.planRevision > 0 && typeof c.ref === "string" &&
    typeof c.sourceRevision === "string" && (c.action === "link" || c.action === "unlink");
}

function permitted(member: Member, project: string) {
  return new Map(member.repositories.filter(r => r.projects.includes(project)).map(r => [r.repo.toLowerCase(), r]));
}

function checkTarget(target: Target, generation: string) {
  if ((target.type !== "issue" && target.type !== "pr") || !target.number ||
      (target.binding && target.binding.generation !== generation)) return notFound();
  return target.number;
}

// Also used for the item side of a delivery bookmark. An old number is
// only a lookup hint. Verify the returned repository and object separately.
export async function resolveContribution(cfg: Config, repo: string, generation: string, target: Target,
                                          verify: () => void, read: Reader = contributionSources) {
  const number = checkTarget(target, generation);
  const { sources, incomplete } = await checkedEffects(verify, () => read(cfg, repo, [number])).finally(verify);
  if (!sources.length && incomplete) throw new ScopeError("unavailable");
  const source = sources[0];
  if (sources.length !== 1 || !validSource(source) || source.repo !== repo || source.number !== number ||
      source.type !== target.type || source.sourceId !== target.id || !validRevision(source.type, source.sourceRevision) ||
      (target.binding && source.repoId !== target.binding.repoId)) return notFound();
  return source;
}

type Lookup = { repo: string; numbers?: number[] };
async function batches(requests: Lookup[], read: (query: Lookup) => ReturnType<Reader>) {
  const records = new Map<string, ContributionSource>();
  let incomplete = false;
  for (let i = 0; i < requests.length; i += 4) {
    const group = requests.slice(i, i + 4);
    const replies = await Promise.all(group.map(async query => {
      try { return await read(query); }
      catch (error) {
        if (error instanceof ScopeError) throw error;
        return { incomplete: true, sources: [] };
      }
    }));
    for (const [n, { sources, incomplete: partial }] of replies.entries()) {
      const { repo, numbers } = group[n];
      const requested = numbers && new Set(numbers);
      incomplete ||= partial;
      for (const s of sources) {
        if (!validSource(s) || s.repo !== repo || !validRevision(s.type, s.sourceRevision) ||
            (requested && !requested.has(s.number))) { incomplete = true; continue; }
        records.set(sourceKey(s), s);
      }
    }
  }
  return { records, incomplete };
}

export async function contributionRequest(current: Current, req: Request, params: URLSearchParams,
    secret: (cfg: Config) => string, read: Reader = contributionSources) {
  const revision = params.get("revision"), project = params.get("project");
  const ids = [...new Set(params.getAll("delivery"))];
  const q = params.get("q")?.trim().toLowerCase(), repo = params.get("repo"), ref = params.get("ref");
  const write = req.method === "POST";
  if (!write && req.method !== "GET") throw new ScopeError("denied");
  if (!revision || !project || ids.length > 50 || !ids.every(uuid) ||
      [...params.keys()].some(k => k !== "delivery" &&
        (!["revision", "project", "ref", "repo", "q"].includes(k) || params.getAll(k).length !== 1)) ||
      (q !== undefined && (q.length > 200 || ref !== null)) || (repo !== null && q === undefined) ||
      (write && (params.size !== 3 || ids.length !== 1)) || (!ids.length && !ref) ||
      (ids.length > 1 && (q !== undefined || ref !== null))) return invalid;

  const { cfg, member } = current(revision);
  const { login } = member;
  const grant = member.memberships.find(p => p.id === project);
  if (!grant) return notFound();
  const generation = projectGenerations(cfg, revision).get(project)!;
  const plans = deliveryStore(cfg.dataDir, project, generation);
  const store = contributionStore(cfg.dataDir, project, generation);
  const links = workLinks(() => secret(cfg));
  const access = permitted(member, project);
  const delivery = ids[0];
  const key = (host: Config) => secret(host) + "/workspace/contributions/v1/" + revision + "/" + project + "/" + delivery;
  const editable = grant.role !== "auditor" && [...access.values()].some(r => r.answer);
  const response = (body: object) => ({ status: 200, body: { login, revision, project, ...body } });

  function checked(targetRepo?: string) {
    const now = current(member.revision);
    if (now.cfg.dataDir !== cfg.dataDir || now.cfg.label !== cfg.label || now.member.login !== login ||
        !now.member.memberships.some(p => p.id === project)) throw new ScopeError("scope-changed");
    if (write && (!postAllowed(now.cfg, req, key(now.cfg), login) || !editable)) throw new ScopeError("denied");
    if (targetRepo) {
      const binding = permitted(now.member, project!).get(targetRepo.toLowerCase());
      if (!binding) return notFound();
      if (write && !binding.answer) throw new ScopeError("denied");
    }
    return now.cfg;
  }
  function catalogue() {
    const all = new Map(plans.list().map(plan => [plan.id, plan]));
    if (ids.some(id => !all.has(id))) return notFound();
    return all;
  }
  function locate(bookmark: string) {
    const target = links.resolve(bookmark);
    if (!target || target.project !== project || (write && !target.binding)) return notFound();
    checkTarget(target, generation);
    const scope = access.get(target.repo);
    if (!scope) return notFound();
    return { target, repo: scope.repo };
  }
  function row(source: ContributionSource, edge?: Association) {
    const { repo, repoId, number, type, sourceId, sourceRevision, terminal } = source;
    const [context] = links.linksFor([project!], repo, type, number, sourceId, { repoId, generation });
    return {
      repo, number, type, sourceRevision, terminal, ref: context.ref,
      title: safeTitle(source.title, repo + "#" + number),
      linked: linked(edge), editable: editable && !!access.get(repo.toLowerCase())?.answer,
      version: edge?.events.length ?? 0, history: edge ? store.history(edge) : [],
    };
  }

  if (write) {
    checked();
    const input = await readWorkspaceJson(req, 8192).catch(() => undefined);
    if (!change(input)) return invalid;
    const target = locate(input.ref);
    catalogue();
    const source = await resolveContribution(cfg, target.repo, generation, target.target, () => checked(target.repo), read);
    const recheck = () => {
      checked(target.repo);
      return catalogue().get(delivery)!.revision;
    };
    recheck();
    const result = store.save(login, revision, delivery, source, input, recheck);
    if ("collision" in result) return { status: 422, body: { error: "replay" } };
    const item = row(source, result.edge);
    return response({ delivery, planRevision: recheck(), item, replayed: result.replayed });
  }

  catalogue();
  const visible = () => store.index().filter(e => access.has(e.source.repo) &&
    (!ids.length || ids.includes(e.delivery)) && (ids.length < 2 || linked(e)));
  const search = q !== undefined || ref !== null;
  let records: Map<string, ContributionSource>, incomplete = false;
  if (ref !== null) {
    const target = locate(ref);
    const selected = await resolveContribution(cfg, target.repo, generation, target.target, () => checked(target.repo), read);
    const key = sourceKey(selected);
    if (!delivery) {
      const currentPlans = catalogue();
      const deliveries = visible().filter(e => currentPlans.has(e.delivery) && linked(e) && sourceKey(e.source) === key)
        .map(e => ({ ...currentPlans.get(e.delivery), history: store.history(e) }));
      checked();
      return response({ deliveries, count: deliveries.length, incomplete: false });
    }
    records = new Map([[key, selected]]);
  } else {
    const requests: Lookup[] = [];
    if (q !== undefined) {
      if (repo !== null && !access.has(repo.toLowerCase())) return notFound();
      const number = /^#?(\d+)$/.exec(q)?.[1];
      if (number && (+number < 1 || +number > 2147483647)) return invalid;
      for (const binding of access.values()) {
        if (repo === null || binding.repo.toLowerCase() === repo.toLowerCase())
          requests.push({ repo: binding.repo, numbers: number ? [+number] : undefined });
      }
    } else {
      const wanted = new Map<string, Set<number>>();
      for (const { source } of visible()) {
        if (!wanted.has(source.repo)) wanted.set(source.repo, new Set());
        wanted.get(source.repo)!.add(source.number);
      }
      for (const [key, numbers] of wanted) requests.push({ repo: access.get(key)!.repo, numbers: [...numbers] });
    }
    // A large selection may need several GraphQL requests in one repo.
    // Recheck before each page and again after acquiring app credentials.
    ({ records, incomplete } = await batches(requests, async ({ repo, numbers }) =>
      checkedEffects(() => checked(repo), () => read(cfg, repo, numbers))));
  }

  checked();
  const latest = catalogue();
  // Reload after provider I/O so a concurrent unlink cannot reappear as
  // active. A link created during lookup may need a further targeted read.
  const associations = new Map<string, Association[]>();
  for (const edge of visible()) {
    const key = sourceKey(edge.source);
    if (!associations.has(key)) associations.set(key, []);
    associations.get(key)!.push(edge);
    if (!search && !records.has(key)) incomplete = true;
  }
  const items = [];
  for (const [id, source] of records) {
    const matches = associations.get(id);
    if (!matches && !search) continue;
    const item = row(source, ids.length === 1 ? matches?.[0] : undefined);
    if (q && !/^#?\d+$/.test(q) && ![item.title, item.repo, "#" + item.number].join(" ").toLowerCase().includes(q)) continue;
    if (ids.length > 1) {
      const contributions = matches!.map(edge => ({
        delivery: edge.delivery, version: edge.events.length, history: store.history(edge),
      }));
      const { history, version, ...common } = item;
      items.push({ ...common, editable: false, linked: true, contributions });
    } else items.push(item);
  }
  checked();
  return response({
    ...(ids.length === 1 ? { delivery, planRevision: latest.get(delivery)!.revision,
      ...(editable && { token: csrfToken(key(cfg), login) }) } : {}),
    repositories: [...access.values()].map(r => r.repo), items, incomplete,
    count: items.filter(item => item.linked).length,
  });
}
