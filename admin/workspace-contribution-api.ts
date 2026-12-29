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
import { contributionPaths, specificationLinks, type Path, type Spec } from "./workspace-specification-links.ts";
import { deliverySessions } from "./workspace-delivery-sessions.ts";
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
  const head = target.binding?.head;
  if (incomplete && (!sources.length || head !== undefined)) throw new ScopeError("unavailable");
  const source = sources[0];
  if (sources.length !== 1 || !validSource(source) || source.repo !== repo || source.number !== number ||
      source.type !== target.type || source.sourceId !== target.id || !validRevision(source.type, source.sourceRevision) ||
      (target.binding && source.repoId !== target.binding.repoId)) return notFound();
  if (head !== undefined && (source.type !== "pr" || source.sourceRevision !== head)) throw new ScopeError("stale");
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
        const key = sourceKey(s), previous = records.get(key);
        // A repeated identity must agree on the start of its local history.
        records.set(key, previous && previous.issueSince !== s.issueSince ? { ...s, issueSince: undefined } : s);
      }
    }
  }
  return { records, incomplete };
}

export async function contributionRequest(current: Current, req: Request, params: URLSearchParams,
    secret: (cfg: Config) => string, sources: QueueSources = {}) {
  const history = new URL(req.url).pathname === "/workspace/delivery-sessions";
  const { handovers } = sources;
  const read: Reader = sources.contributions ?? ((cfg, repo, numbers) =>
    contributionSources(cfg, repo, numbers, undefined, history));
  const revision = params.get("revision"), project = params.get("project");
  const ids = [...new Set(params.getAll("delivery"))];
  const q = params.get("q")?.trim().toLowerCase(), repo = params.get("repo"), ref = params.get("ref");
  const write = req.method === "POST";
  if (req.method !== "GET" && (history || !write)) throw new ScopeError("denied");
  const keys = history ? ["revision", "project", "session"] : ["revision", "project", "ref", "repo", "q"];
  const session = params.get("session");
  if (history && (!ids.length || (session !== null && !/^[0-9a-f]{64}$/.test(session)))) return notFound();
  if (!revision || !project || ids.length > 50 || !ids.every(uuid) ||
      [...params.keys()].some(k => k !== "delivery" && (!keys.includes(k) || params.getAll(k).length !== 1)) ||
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
  const specStore = contributionStore(cfg.dataDir, project, generation, "spec");
  const links = workLinks(() => secret(cfg));
  const access = permitted(member, project);
  const specs = specificationLinks(handovers, login, project, generation, access);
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
    if (target.type !== "spec") checkTarget(target, generation);
    const scope = access.get(target.repo);
    if (!scope) return notFound();
    return { target, repo: scope.repo };
  }
  function row(source: ContributionSource | Spec, edge?: Association) {
    const { repo, repoId, number, type, sourceId, sourceRevision } = source;
    const [context] = links.linksFor([project!], repo, type, number, sourceId, { repoId, generation });
    return {
      repo, number, type, sourceRevision, ref: context.ref,
      ...(source.type === "spec" ? { title: source.title } :
        { title: safeTitle(source.title, repo + "#" + number), terminal: source.terminal }),
      linked: linked(edge), editable: editable && !!access.get(repo.toLowerCase())?.answer,
      version: edge?.events.length ?? 0, history: edge ? (type === "spec" ? specStore : store).history(edge) : [],
    };
  }

  if (write) {
    checked();
    const input = await readWorkspaceJson(req, 8192).catch(() => undefined);
    if (!change(input)) return invalid;
    const { target, repo } = locate(input.ref);
    checked(repo);
    catalogue();
    const source = target.type === "spec" ? specs.resolve(target)
      : await resolveContribution(cfg, repo, generation, target, () => checked(repo), read);
    const recheck = () => {
      checked(repo);
      if (source.type === "spec") specs.resolve(target);
      return catalogue().get(delivery)!.revision;
    };
    recheck();
    const writer = source.type === "spec" ? specStore : store;
    const result = writer.save(login, revision, delivery, source, input, recheck);
    if ("collision" in result) return { status: 422, body: { error: "replay" } };
    const item = row(source, result.edge);
    return response({ delivery, planRevision: recheck(), item, replayed: result.replayed });
  }

  catalogue();
  const visible = (log: typeof store, rows = log.index()) => rows.filter(e => access.has(e.source.repo) &&
    (!ids.length || ids.includes(e.delivery)) && ((!history && ids.length < 2) || linked(e)) &&
    (!history || e.source.type !== "pr"));
  const specEdges = () => handovers ? visible(specStore) : [];
  const search = q !== undefined || ref !== null;
  const number = q !== undefined && /^#?(\d+)$/.exec(q)?.[1];
  if (number && (+number < 1 || +number > 2147483647)) return invalid;
  if (repo !== null && !access.has(repo.toLowerCase())) return notFound();
  const selected = ref === null ? undefined : locate(ref);
  const onlyRepo = selected?.repo ?? repo ?? undefined;
  const specQuery = number ? undefined : q;
  const records = new Map<string, ContributionSource>();
  const candidates = new Set<string>();
  let incomplete = false, selectedKey: string | undefined;

  // Keep both routes in the same set of exact lookups. The destination is
  // always checked independently, even with a verified observation receipt.
  async function collect(requests: Lookup[], discovery = false) {
    const result = await batches(requests, async ({ repo, numbers }) =>
      checkedEffects(() => checked(repo), () => read(cfg, repo, numbers)));
    for (const [id, source] of result.records) {
      records.set(id, source);
      if (discovery) candidates.add(id);
    }
    // Exact lookups are checked against the paths still visible after I/O.
    // A failure on a revoked path must not leave even an incomplete flag.
    if (discovery) incomplete ||= result.incomplete;
  }
  if (selected) {
    const { target, repo } = selected;
    if (target.type === "spec") {
      if (delivery) return notFound();
      const key = sourceKey(specs.resolve(target));
      const plans = catalogue();
      const deliveries = specEdges().filter(e => linked(e) && sourceKey(e.source) === key && plans.has(e.delivery))
        .map(e => ({ ...plans.get(e.delivery), history: specStore.history(e) }));
      checked(repo);
      return response({ deliveries, count: deliveries.length, incomplete: false });
    }
    const source = await resolveContribution(cfg, repo, generation, target, () => checked(repo), read);
    selectedKey = sourceKey(source);
    records.set(selectedKey, source);
  } else {
    if (search) {
      const requests = [...access.values()].filter(r => !repo || r.repo.toLowerCase() === repo.toLowerCase());
      await collect(requests.map(r => ({ repo: r.repo, numbers: number ? [+number] : undefined })), true);
    }
    if (!number) {
      const wanted = new Map<string, Set<number>>();
      function want(repo: string, number: number) {
        const key = repo.toLowerCase();
        if (!wanted.has(key)) wanted.set(key, new Set());
        wanted.get(key)!.add(number);
      }
      if (!search) for (const { source } of visible(store)) want(source.repo, source.number!);
      if (handovers) {
        checked();
        const edges = specEdges().filter(linked);
        const page = specs.read(edges, onlyRepo, specQuery);
        for (const { issue } of page.refs.values()) {
          if (issue && !records.has(sourceKey(issue))) want(issue.repo, issue.number);
        }
      }
      if (wanted.size) await collect([...wanted].map(([key, numbers]) =>
        ({ repo: access.get(key)!.repo, numbers: [...numbers] })));
    }
  }

  // Reload the map, associations and both independent permissions after
  // provider I/O. A response arriving after an unlink cannot restore it.
  checked();
  const latest = catalogue();
  const edges = specEdges();
  const allowed = specs.read(edges, onlyRepo);
  incomplete ||= allowed.incomplete;
  const direct = store.index();
  const paths = contributionPaths(visible(store, direct), edges, allowed.refs);
  if (history) {
    // Only live issue paths reach the session reader. Skip display history,
    // editor tokens and all of the operator recovery/export functionality.
    const view = deliverySessions({
      cfg, member, project, generation, ids, records, paths, session, secret: secret(cfg),
      known: [...direct.filter(e => access.has(e.source.repo)).map(e => e.source),
        ...[...allowed.refs.values()].flatMap(spec => spec.issue ? [spec.issue] : [])],
      incomplete, linksFor: links.linksFor, observe: sources.observeSessionRead, recheck: checked,
    });
    checked();
    return response({
      ...(ids.length === 1 && { delivery, planRevision: latest.get(delivery)!.revision }), ...view,
    });
  }
  const route = ({ direct, via }: Path) => handovers ? { direct: linked(direct), via } : {};
  if (!delivery && selectedKey) {
    const deliveries = [];
    for (const [id, { direct, via }] of paths.get(selectedKey) ?? []) {
      if (!latest.has(id) || (!linked(direct) && !via.length)) continue;
      deliveries.push({ ...latest.get(id), ...route({ direct, via }), history: direct ? store.history(direct) : [] });
    }
    checked();
    // The My Work bookmark ordinarily follows the current PR. Supply a
    // revision-bound return link only for a visit to its linked assessment.
    const source = records.get(selectedKey)!;
    const assessmentPin = source.type === "pr" ? {
      head: source.sourceRevision,
      ref: selected?.target.binding?.head ? ref : links.linksFor([project], source.repo, source.type, source.number,
        source.sourceId, { repoId: source.repoId, generation, head: source.sourceRevision })[0].ref,
    } : undefined;
    return response({ deliveries, count: deliveries.length, incomplete, assessmentPin });
  }

  // An item that was unlinked before it disappeared is history, not a gap in this delivery.
  if (!search) for (const [key, matches] of paths)
    if (!records.has(key) && [...matches.values()].some(p => linked(p.direct) || p.via.length)) incomplete = true;
  const items = [], counted = new Set<string>();
  for (const [id, source] of records) {
    if (q !== undefined && !candidates.has(id)) continue;
    const matches = paths.get(id);
    if (!matches && !search) continue;
    const { direct, via = [] } = matches?.get(delivery) ?? {};
    const item = row(source, ids.length === 1 ? direct : undefined);
    if (q && !number && ![item.title, item.repo, "#" + item.number].join(" ").toLowerCase().includes(q)) continue;
    if (ids.length > 1) {
      const contributions = [...matches!].map(([delivery, { direct, via }]) => ({
        delivery, ...route({ direct, via }), version: direct?.events.length ?? 0, history: direct ? store.history(direct) : [],
      }));
      const { history, version, ...common } = item;
      items.push({ ...common, editable: false, linked: true, contributions });
      counted.add(id);
    } else {
      const active = item.linked || via.length > 0;
      if (active) counted.add(id);
      items.push({ ...item, ...route({ direct, via }), linked: active });
    }
  }

  const specifications = [];
  if (handovers && !number && !selected) {
    const page = search ? specs.read(edges, onlyRepo, specQuery) : allowed;
    incomplete ||= page.incomplete;
    const associations = new Map<string, Association[]>();
    for (const edge of edges) {
      const key = sourceKey(edge.source);
      if (!associations.has(key)) associations.set(key, []);
      associations.get(key)!.push(edge);
    }
    for (const [key, spec] of page.refs) {
      const matches = associations.get(key);
      const active = matches?.some(linked) ?? false;
      const issue = spec.issue && (active || search) ? records.get(sourceKey(spec.issue)) : undefined;
      if (active) counted.add(issue ? sourceKey(issue) : key);
      if (spec.issue && (active || search) && !issue) incomplete = true;
      const item = row(spec, matches?.[0]);
      const result = issue && { repo: issue.repo, number: issue.number, ref: row(issue).ref };
      if (ids.length === 1) specifications.push({ ...item, issue: result });
      else if (matches) {
        const { history, version, ...common } = item;
        specifications.push({ ...common, editable: false, issue: result, contributions: matches.map(edge => ({
          delivery: edge.delivery, version: edge.events.length, history: specStore.history(edge),
        })) });
      }
    }
  }
  checked();
  return response({
    ...(ids.length === 1 ? { delivery, planRevision: latest.get(delivery)!.revision,
      ...(editable && { token: csrfToken(key(cfg), login) }) } : {}),
    repositories: [...access.values()].map(r => r.repo), items, incomplete,
    ...(handovers && { specifications }),
    count: counted.size,
  });
}
