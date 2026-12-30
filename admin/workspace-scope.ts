// Project, repository and issue reads for the workspace. A reader retains only
// the authenticated login and data sources, never a grant or a previous result.
import { policyWorkItem } from "../runner/security-work-item.ts";
import { assistanceStatus, engineeringStatus } from "../runner/workbench-routing.ts";
import type { Config } from "../runner/config.ts";
import { adoption, type BaselineStatus } from "../runner/security-adoption.ts";
import { readRunnerState } from "../runner/control.ts";
import { trustedByRunner } from "../runner/issues.ts";
import { appFor } from "../runner/github-app.ts";
import { describeActions, kinds, reachable } from "./workspace-actions.ts";
import { answerTarget } from "../runner/answer-request.ts";
import { answerForm, answerRequest, type Submit } from "./workspace-answer.ts";
import { readClarification } from "./workspace-clarification.ts";
import { itemHistory, type HistoryQuery } from "./workspace-history.ts";
import { historyScope, selectionFor, workLinks } from "./workspace-links.ts";
import { workspaceSecurity, type PolicyLoad, type ActionSelection } from "./workspace-security.ts";
import { ScopeError } from "./workspace-scope-error.ts";
import { workspacePrincipal } from "./workspace-access.ts";
import { preferenceState } from "./workspace-preference-api.ts";
import { perspectiveRequest } from "./workspace-perspective-api.ts";
import { deliveryRequest } from "./workspace-delivery-api.ts";
import { assessmentRequest } from "./workspace-assessment-api.ts";
import { documentRequest, documentSources } from "./workspace-document-api.ts";
import { contextRequest } from "./workspace-context-api.ts";
import { experimentRequest } from "./workspace-experiment-api.ts";
import { assistantRequest } from "./workspace-assistant-api.ts";
import { contributionRequest, resolveContribution } from "./workspace-contribution-api.ts";
import { projectGenerations } from "./workspace-store.ts";
import { historicalFact } from "./workspace-work-facts.ts";
import { collectWork, historicalItem, projectWork, scopedPrEvidence, type QueueSources } from "./workspace-queue.ts";
import { workspaceFacts, type WorkspaceFacts } from "./workspace-facts.ts";
import { csrfToken, postAllowed } from "./request-protection.ts";
import { requestLimit } from "../runner/agent-limits.ts";
import { projectExecutions, requestExecutionStop } from "../runner/execution-scope.ts";
import { reviewDetail, type Submission } from "./workspace-review.ts";

type Member = NonNullable<ReturnType<typeof workspacePrincipal>>;
type Repository = Member["repositories"][number];
type Action = "read" | "answer";
type Target = { project: string; repo: string; issue: number };
type Inspection = { kind: string; stamp: string; scope: string; history?: HistoryQuery; review?: Submission; submit?: Submit; policy?: { project: string; preview: boolean; selection?: ActionSelection } };
type Filter = { project?: string; repo?: string; q?: string; revision?: string };

export { ScopeError };

// The map already resolved all linked roles. A positive answer here describes
// eligibility only. Posting still requires the runner's final checks (#151).
function answerReason(cfg: Config, runnerLogin: string | undefined, login: string, repo: Repository, clarification: boolean) {
  if (!repo.answer) return "read-only";
  if (!trustedByRunner(cfg, login, repo.repo, runnerLogin)) return "runner-trust";
  return clarification ? "allowed" : "no-clarification";
}

function repository(member: Member, target: Pick<Target, "project" | "repo">) {
  const match = member.repositories.find(r => r.repo === target.repo && r.projects.includes(target.project));
  if (!match) throw new ScopeError("not-found");
  return match;
}

export function workspaceReader(currentConfig: () => Config, login: string | null, read: WorkspaceFacts = workspaceFacts,
                                loadPolicy?: PolicyLoad) {
  const security = workspaceSecurity(currentConfig, login, loadPolicy);
  function current(revision?: string) {
    const cfg = currentConfig();
    const member = workspacePrincipal(cfg, login);
    if (!member) throw new ScopeError("denied");
    if (revision !== undefined && revision !== member.revision) throw new ScopeError("scope-changed");
    return { cfg, member };
  }

  // Check again after the asynchronous work. A role change or a newly shared
  // repository must invalidate even an in-flight response from a warm source.
  function refresh(revision: string, label: string) {
    const checked = current(revision);
    if (checked.cfg.label !== label) throw new ScopeError("scope-changed");
    return { ...checked, runnerLogin: readRunnerState(checked.cfg).login };
  }

  async function projects(filter: Filter = {}, catalogue?: QueueSources["assistance"]) {
    const { cfg, member } = current(filter.revision);
    const q = filter.q?.trim().toLowerCase();
    const matches = (text: string) => !q || text.toLowerCase().includes(q);
    if (filter.project !== undefined && !member.memberships.some(p => p.id === filter.project))
      throw new ScopeError("not-found");
    if (filter.repo !== undefined) repository(member, { project: filter.project ?? "", repo: filter.repo });

    // Filter within the permitted catalogue. Query each repository at most
    // once per request, even when two visible projects both reference it.
    const selected = member.memberships.flatMap(({ id, name }) => {
      if (filter.project !== undefined && id !== filter.project) return [];
      const visible = member.repositories.filter(r => r.projects.includes(id)
        && (filter.repo === undefined || filter.repo === r.repo));
      if (!matches(id) && !matches(name) && !visible.some(r => matches(r.repo))) return [];
      return [{ id, name, visible }];
    });
    const repos = [...new Set(selected.flatMap(p => p.visible.map(r => r.repo)))];
    const counts = new Map<string, { open: number; clarifications: number }>();
    for (let i = 0; i < repos.length; i += 4) {
      await Promise.all(repos.slice(i, i + 4).map(async repo => {
        try {
          const issues = await read(cfg, repo);
          counts.set(repo, { open: issues.length, clarifications: issues.filter(issue => issue.clarification).length });
        } catch { /* Without counts the repository is unavailable below. The others stay, and no error text gets out. */ }
      }));
    }
    const fresh = refresh(member.revision, cfg.label);
    // Read the signed-in member's projects only, including experiments with
    // no visible repository yet. A failed status check grants no authority
    // and does not break the existing repository and issue overview.
    let baselines: Map<string, BaselineStatus> | undefined;
    if (selected.length) {
      try { baselines = adoption(currentConfig).baselines(member.revision, selected.map(p => p.id)); }
      catch { /* No private validation errors in the workspace. */ }
      current(member.revision);
    }
    const checkedAt = Date.now();
    const engineering = new Map(repos.map(repo => [repo, engineeringStatus(fresh.cfg, repo)]));
    const projects = selected.map(({ id, name, visible }) => {
      const total = { open: 0, clarifications: 0 };
      const repositories = visible.map(({ repo }) => {
        const scope = repository(fresh.member, { project: id, repo });
        const work = counts.get(repo);
        const route = engineering.get(repo);
        if (!work) return { repo, engineering: route, actions: ["read"], reason: "unavailable" };
        total.open += work.open;
        total.clarifications += work.clarifications;
        const reason = answerReason(fresh.cfg, fresh.runnerLogin, member.login, scope, work.clarifications > 0);
        return { repo, engineering: route, counts: work, actions: reason === "allowed" ? ["read", "answer"] : ["read"], reason };
      });
      const actions = repositories.some(r => r.reason === "allowed") ? ["read", "answer"] : ["read"];
      // Only this member's own repositories were read, so the mark never hints at one they cannot see.
      const incomplete = visible.some(r => !counts.has(r.repo));
      const assistance = assistanceStatus(fresh.cfg, catalogue, { member: fresh.member, project: id });
      const card = { id, name, counts: total, ...(incomplete && { incomplete }), actions, repositories, assistance };
      if (!baselines) return { ...card, baseline: { status: "unavailable", checkedAt } };
      const baseline = baselines.get(id);
      if (!baseline) return card;
      const { status, at, effectiveAt, expiresAt } = baseline;
      return { ...card, baseline: { status, at, effectiveAt, expiresAt, checkedAt } };
    });
    return { login: member.login, revision: member.revision, projects };
  }

  // A queued consumer supplies the original target and observed revision,
  // then calls this immediately before use. No client-provided binding list.
  async function item(target: Target, action: Action, revision?: string) {
    const { cfg, member } = current(revision);
    const { project, repo, issue } = target;
    if (!Number.isSafeInteger(issue) || issue <= 0 || (action !== "read" && action !== "answer"))
      throw new ScopeError("not-found");
    repository(member, { project, repo });
    const issues = await read(cfg, repo);
    const fresh = refresh(member.revision, cfg.label);
    const binding = repository(fresh.member, { project, repo });
    const work = issues.find(i => i.number === issue);
    if (!work) throw new ScopeError("not-found");
    const reason = action === "read" ? "allowed" : answerReason(fresh.cfg, fresh.runnerLogin, member.login, binding, work.clarification);
    return {
      action, allowed: reason === "allowed", reason, revision: member.revision,
      scope: { project, repo, issue, organisation: member.organisation, projects: binding.projects, offerings: binding.offerings },
      clarification: work.clarification,
    };
  }

  async function work(secret: (cfg: Config) => string, revision?: string, sources: QueueSources = {}, ref?: string,
                      inspection?: Inspection, workbench = false) {
    const { cfg, member } = current(revision);
    if (inspection && (!ref || !revision || inspection.scope !== historyScope(member.login, member.revision)))
      throw new ScopeError("not-found");
    const links = workLinks(() => secret(cfg));
    const target = ref === undefined ? null : links.resolve(ref);
    if (workbench && (!revision || (target?.type !== "issue" && target?.type !== "pr"))) throw new ScopeError("not-found");
    if (target?.type === "spec" || (ref !== undefined && !target)) throw new ScopeError("not-found");
    if (inspection?.policy && target?.project !== inspection.policy.project) throw new ScopeError("not-found");
    if (inspection?.history && (target?.type !== "issue" || target.project !== inspection.history.project))
      throw new ScopeError("not-found");
    // Preserve the configured spelling when passing a verified locator to GitHub.
    const lookup = target && {
      project: target.project, repo: member.repositories.find(r => r.repo.toLowerCase() === target.repo)?.repo ?? "",
    };
    const selectedRepo = lookup ? repository(member, lookup) : undefined;
    if (target?.type === "review") {
      if (!selectedRepo || !ref || !sources.reviews || (inspection && !inspection.review)) throw new ScopeError("not-found");
      return reviewDetail(cfg, member, selectedRepo, links.linksFor, ref, target, sources.reviews, secret(cfg), inspection?.review);
    }
    if (inspection?.review) throw new ScopeError("not-found");
    // A contribution locator also pins the repository node and project
    // lifetime. Check those even when the item appears in the live queue.
    const reference = target && (target.binding || workbench) && selectedRepo
      ? await resolveContribution(cfg, selectedRepo.repo, projectGenerations(cfg, member.revision).get(target.project)!,
          target, () => repository(current(member.revision).member, lookup!),
          sources.contributions ?? (workbench ? documentSources : undefined)) : undefined;
    // A Workbench bookmark must survive the item leaving My Work. Seal the
    // verified repository node and project lifetime just like a delivery link.
    const requestedRef = workbench && target && !target.binding && reference ? ref : undefined;
    if (requestedRef && target && reference) {
      ref = links.linksFor([target.project], target.repo, target.type, target.number, target.id,
        { repoId: reference.repoId, generation: projectGenerations(cfg, member.revision).get(target.project)! })[0].ref;
    }
    const snapshotOnly = (incomplete: boolean): Awaited<ReturnType<typeof collectWork>> => ({
      facts: new Map(), incomplete, drafts: [], draftsAvailable: false, draftTarget: false, reviews: undefined,
    });
    const inputs = reference?.terminal ? snapshotOnly(false)
      : reference ? await collectWork(cfg, member, sources, selectedRepo).catch(() => snapshotOnly(true))
      : await collectWork(cfg, member, sources, inspection ? selectedRepo : undefined);
    const fresh = refresh(member.revision, cfg.label);
    // A push or replacement can land between the identity lookup and the queue
    // read. Never substitute another head or fall back to the earlier snapshot.
    const head = target?.binding?.head;
    if (head !== undefined && reference && !reference.terminal) {
      const rows = (inputs.facts.get(reference.repo) ?? []).filter(f => f.number === reference.number);
      if (rows.length > 1 || rows.some(f => f.type !== "pr" || f.sourceId !== reference.sourceId || f.sourceRevision !== head))
        throw new ScopeError("stale");
    }
    const queue = projectWork(fresh.member, scope =>
      answerReason(fresh.cfg, fresh.runnerLogin, fresh.member.login, scope, true) === "allowed", inputs, links.linksFor, !!target, target?.project);
    if (!lookup || !target || ref === undefined) return queue;
    const scope = repository(fresh.member, lookup);
    const selection = selectionFor(queue.items, inputs.facts, target, ref);
    const { login, revision: active, projects, incomplete } = queue;
    const response = { login, revision: active, projects, incomplete, ...(requestedRef && { requestedRef }),
      ...(!inspection && preferenceState(fresh.cfg, fresh.member, lookup.project)) };
    // The same projection drives presentation and a separate inspection.
    // Nothing from the browser can supply a destination, principal or role.
    const present = async (selected: NonNullable<typeof selection> | {
      ref: string; project: string; source: "github"; item: ReturnType<typeof historicalItem>; related: never[];
    }, authority: typeof fresh) => {
      const binding = repository(authority.member, lookup);
      const item = selected.item;
      if (head !== undefined && item.sourceRevision !== head) throw new ScopeError("stale");
      if (!inspection && item.group === "history" && item.type === "pr" && item.sourceRevision &&
          (item.reason === "merged" || item.reason === "closed")) {
        try {
          const evidence = scopedPrEvidence(authority.cfg,sources,login,{
            repo:binding.repo,repoId:reference?.repoId,pr:item.number,sourceId:target.id,
            head:item.sourceRevision,project:target.project,revision:active,
          });
          const history = evidence?.history;
          if (history && (item.reason === "merged" ? !!history.landed :
              history.state === "closed" && !history.landed))
            Object.assign(item,{ evidence });
        } catch { /* The verified source link remains available without its private history. */ }
      }
      const trusted = answerReason(authority.cfg, authority.runnerLogin, login, binding, true) === "allowed";
      const destinations = sources.destinations ?? { reply: { reachable: true, accepts: ["issue"] as const } };
      const actions = describeActions(selected, { login, revision: active, contributor: binding.answer, trusted }, destinations);
      if (!inspection) return { ...response, selection: selected, actions };
      const action = actions.find(a => a.kind === inspection.kind);
      if (!action || inspection.stamp !== action.stamp) throw new ScopeError("stale");
      if (inspection.history) {
        if (!target.number || !selected.item.sourceRevision) throw new ScopeError("not-found");
        const result = itemHistory(authority.cfg, login, active, binding.repo, target.number, inspection.history);
        return { ...result, login, revision: active, stamp: action.stamp, ...lookup };
      }
      if (inspection.policy) {
        // Reuse the signed-in user's freshly rebuilt Continue stamp only for
        // freshness. Inspecting policy never opens a clarification or a draft.
        const { sourceRevision } = selected.item;
        if (!sourceRevision) throw new ScopeError("unavailable");
        // Stable across display projects and reissued bookmarks. Keep the
        // account-bound draft key private and separate equal repository numbers.
        const key = target.type === "draft" ? target.id : target.number;
        if (!key) throw new ScopeError("not-found");
        const workItem = policyWorkItem(target.repo, target.type, key);
        const result = security.inspect({ ...lookup, revision: active, workItem }, inspection.policy.preview, sourceRevision, inspection.policy.selection);
        const history = !inspection.policy.preview && target.type === "issue" && target.number
          ? itemHistory(currentConfig(), login, active, binding.repo, target.number) : undefined;
        return { ...result, stamp: action.stamp, ...(history && { history }) };
      }
      const result = { login, revision: active, action };
      if (action.target !== "clarification" || !target.number) return result;

      const trust = (state: typeof fresh) => JSON.stringify([
        state.runnerLogin, state.cfg.allowedUsers, appFor(state.cfg, binding.repo),
        trusted && reachable(destinations, "reply", "issue"),
      ]);
      const before = trust(authority);
      const readQuestion = sources.clarification ?? readClarification;
      const question = await readQuestion(authority.cfg, binding.repo, target.number);
      const after = refresh(active, cfg.label);
      repository(after.member, lookup);
      if (before !== trust(after)) throw new ScopeError("stale");
      if (!question) return {
        ...result, action: { ...action, target: null, eligible: false, reason: "question-unavailable" },
      };
      if (question.sourceId !== target.id || question.sourceRevision !== action.sourceRevision) throw new ScopeError("stale");
      const { text, comment } = question;
      const reply = trusted && reachable(destinations, "reply", "issue");
      const context = reply && answerTarget(after.cfg, after.member, lookup.project, binding.repo, target.number, question);
      let answer;
      if (context && question.details) {
        if (inspection.submit) inspection.submit(after.cfg, context, question.details);
        else answer = answerForm(after.cfg, secret(after.cfg), context, question.details);
      }
      return { ...result, question: { text, comment, reply }, answer };
    };
    if (selection && !reference?.terminal) return present(selection, fresh);

    // An open source need not be actionable. A verified issue or PR outside
    // the queue is still a navigable, read-only record.
    if (reference) {
      const item = historicalItem(scope, { ...reference, assignment: null, since: null }, links.linksFor);
      item.contexts.find(c => c.project === target.project)!.ref = ref;
      return present({ ref, project: target.project, source: "github", item, related: [] }, fresh);
    }

    // At most one additional read, only for a previously issued GitHub link
    // in an eligible repository. Never turn a partial result into a deletion.
    if (!inputs.facts.has(scope.repo)) throw new ScopeError("unavailable");
    if (target.type !== "draft" && target.number) {
      const readHistory = sources.historical ?? historicalFact;
      const record = await readHistory(fresh.cfg, scope.repo, target.type, target.number);
      const checked = refresh(active, cfg.label);
      const currentScope = repository(checked.member, lookup);
      if (record?.terminal && record.sourceId === target.id && record.number === target.number && record.type === target.type) {
        const item = historicalItem(currentScope, record, links.linksFor);
        item.contexts.find(c => c.project === target.project)!.ref = ref;
        return present({ ref, project: target.project, source: "github", item, related: [] }, checked);
      }
    }
    throw new ScopeError(incomplete ? "unavailable" : "not-found");
  }

  function projectSecurity(project: string, repo: string, revision: string, scope: string, preview: boolean, selection?: ActionSelection) {
    const { member } = current(revision);
    if (scope !== historyScope(member.login, revision)) throw new ScopeError("not-found");
    return security.inspect({ project, repo, revision }, preview, undefined, selection);
  }

  function deliveries(req: Request, params: URLSearchParams, secret: (cfg: Config) => string, sources: QueueSources = {}) {
    if (new URL(req.url).pathname === "/workspace/delivery-assessment")
      return assessmentRequest(current, req, params, secret, sources);
    return deliveryRequest(current, req, params, secret, sources);
  }

  function contributions(req: Request, params: URLSearchParams, secret: (cfg: Config) => string, sources?: QueueSources) {
    return contributionRequest(current, req, params, secret, sources);
  }

  function document(req: Request, params: URLSearchParams, secret: (cfg: Config) => string, sources?: QueueSources) {
    if (["/workspace/assistant", "/workspace/conversation", "/workspace/run", "/workspace/continuation",
        "/workspace/model-default"].includes(new URL(req.url).pathname))
      return assistantRequest(current, req, params, secret, security, sources);
    if (new URL(req.url).pathname === "/workspace/experiment")
      return experimentRequest(current, req, params, secret, security, sources);
    if (new URL(req.url).pathname === "/workspace/context")
      return contextRequest(current, req, params, secret, security, sources);
    return documentRequest(current, req, params, secret, sources);
  }

  return { projects, item, work, projectSecurity, deliveries, contributions, document };
}

async function readChoice(req: Request) {
  if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return;
  const reader = req.body?.getReader();
  if (!reader) return;
  let bytes = Buffer.alloc(0);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (bytes.length + value.length > 128) {
      await reader.cancel();
      return;
    }
    bytes = Buffer.concat([bytes, value]);
  }
  // One opaque choice. No principal, session, parent, scope or new rule.
  return bytes.toString();
}

export async function workspaceQuery(currentConfig: () => Config, req: Request, url: URL, read: WorkspaceFacts,
                                     secret: (cfg: Config) => string, queue?: QueueSources, loadPolicy?: PolicyLoad) {
  const reader = workspaceReader(currentConfig, req.headers.get("x-forwarded-user"), read, loadPolicy);
  const param = (key: string) => {
    const values = url.searchParams.getAll(key);
    if (values.length > 1) throw new ScopeError("not-found");
    return values[0] as string | undefined;
  };
  try {
    if (["/workspace/document", "/workspace/context", "/workspace/experiment", "/workspace/assistant",
        "/workspace/conversation", "/workspace/run", "/workspace/continuation", "/workspace/model-default"].includes(url.pathname))
      return await reader.document(req, url.searchParams, secret, queue);
    if (url.pathname === "/workspace/deliveries" || url.pathname === "/workspace/delivery-assessment")
      return await reader.deliveries(req, url.searchParams, secret, queue);
    if (url.pathname === "/workspace/contributions" || url.pathname === "/workspace/delivery-sessions")
      return await reader.contributions(req, url.searchParams, secret, queue);
    if (url.pathname.startsWith("/workspace/answer/")) {
      return await answerRequest(currentConfig, req, url, secret, (input, submit) =>
        reader.work(secret, input.revision, queue, input.ref, {
          kind: "continue", stamp: input.stamp, scope: input.scope, submit,
        }));
    }
    const project = param("project"), repo = param("repo"), revision = param("revision");
    if (["/workspace/perspectives","/workspace/scenario","/workspace/measurements","/workspace/specialists","/workspace/changes"].includes(url.pathname)) {
      const ref = param("ref"), finding = param("finding"), original = param("original");
      const changes = url.pathname === "/workspace/changes";
      const kind = url.pathname === "/workspace/specialists" ? "specialists" :
        url.pathname === "/workspace/scenario" ? "scenario" :
        url.pathname === "/workspace/measurements" ? "measurements" : undefined;
      if (!revision || !ref || (changes || kind === "measurements") && req.method !== "GET" ||
          kind && (!finding || !/^[a-f0-9]{64}$/.test(finding)) ||
          original !== undefined && (kind !== "measurements" || !/^[a-f0-9]{64}$/.test(original)) ||
          url.searchParams.size !== (kind ? original ? 4 : 3 : 2)) throw new ScopeError("not-found");
      return await perspectiveRequest(currentConfig,req,secret,queue ?? {},revision,ref,
        () => reader.work(secret,revision,queue,ref),changes ? {kind:"changes"} : kind ? {kind,finding:finding!,original} : undefined);
    }
    if (url.pathname === "/workspace/history") {
      const ref = param("ref"), stamp = param("stamp"), scope = param("scope");
      const receipt = param("receipt"), before = param("before");
      if (req.method !== "GET" || !revision || !project || !ref || !stamp || !scope ||
          (receipt !== undefined && before !== undefined) || [receipt, before].some(v => v !== undefined && !/^[0-9a-f]{64}$/.test(v)) ||
          url.searchParams.size !== (receipt || before ? 6 : 5)) throw new ScopeError("not-found");
      const body = await reader.work(secret, revision, queue, ref, {
        kind: "continue", scope, stamp, history: { project, receipt, before },
      });
      return { status: 200, body };
    }
    if (url.pathname === "/workspace/review") {
      const ref = param("ref"), scope = param("scope");
      if (req.method !== "POST" || !revision || !ref || !scope || url.searchParams.size !== 3)
        throw new ScopeError("not-found");
      const body = await readChoice(req);
      const choice = body === '{"choice":"approve"}' ? "approve" : body === '{"choice":"refuse"}' ? "refuse" : undefined;
      if (!choice) throw new ScopeError("denied");
      const result = await reader.work(secret, revision, queue, ref, {
        kind: "review", stamp: "", scope, review: { request: req, choice },
      });
      return { status: 202, body: result };
    }
    if (["/workspace/security", "/workspace/limits", "/workspace/stop"].includes(url.pathname)) {
      const stopping = url.pathname === "/workspace/stop";
      const limit = url.pathname === "/workspace/limits";
      const ref = param("ref"), stamp = param("stamp"), scope = param("scope"), preview = param("preview");
      const allowed = ["revision", "project", "repo", "scope", "ref", "stamp", "preview", "model", "scenario"];
      const selection = { model: param("model"), scenario: param("scenario") };
      for (const option of Object.values(selection)) {
        if (option !== undefined && (!loadPolicy?.inspectAction || preview ||
            !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(option))) throw new ScopeError("not-found");
      }
      if (req.method !== (limit || stopping ? "POST" : "GET") || !revision || !project || !scope ||
          (stopping && url.searchParams.size !== 5) || (preview !== undefined && preview !== "1") ||
          [...url.searchParams.keys()].some(key => !allowed.includes(key))) throw new ScopeError("not-found");
      if (!limit && !stopping && repo && ref === undefined && stamp === undefined)
        return { status: 200, body: reader.projectSecurity(project, repo, revision, scope, preview === "1", selection) };
      if (!ref || !stamp || repo !== undefined) throw new ScopeError("not-found");
      const login = req.headers.get("x-forwarded-user");
      // A stop is scoped to a specific current item and host-generated
      // reference. The browser cannot choose a session, actor or outcome.
      const stopKey = (cfg: Config, stop: string) =>
        secret(cfg) + "/workspace/stop/v1/" + revision + "/" + ref + "/" + stamp + "/" + stop;
      const stop = stopping && /^\{"stop":"([a-f0-9]{64})"\}$/.exec(await readChoice(req) ?? "")?.[1];
      if (stopping && (!stop || !login || !postAllowed(currentConfig(), req, stopKey(currentConfig(), stop), login)))
        throw new ScopeError("denied");
      const key = (cfg: Config, review: string) =>
        secret(cfg) + "/workspace/limits/v1/" + revision + "/" + ref + "/" + stamp + "/" + review;
      const review = limit && /^\{"review":"([a-f0-9]{64})"\}$/.exec(await readChoice(req) ?? "")?.[1];
      if (limit && (!review || preview || !login || !postAllowed(currentConfig(), req, key(currentConfig(), review), login)))
        throw new ScopeError("denied");
      const body = await reader.work(secret, revision, queue, ref, {
        kind: "continue", stamp, scope, policy: { project, preview: preview === "1", selection },
      });
      if (login && !limit && !preview && "repo" in body) {
        const cfg = currentConfig(), target = workLinks(() => secret(cfg)).resolve(ref);
        if (target?.type === "issue" && target.number) {
          if (stop) {
            if (!postAllowed(cfg, req, stopKey(cfg, stop), login) ||
                !requestExecutionStop(cfg, login, revision, body.repo, target.number, stop, project)) throw new ScopeError("stale");
            return { status: 202, body: { status: "requested" } };
          }
          const rows = projectExecutions(cfg, login, revision, body.repo, target.number, project);
          if (rows.length) Object.assign(body, { executions: rows.map(row => row.stop
            ? { ...row, token: csrfToken(stopKey(cfg, row.stop), login) } : row) });
        }
      }
      if (stopping) throw new ScopeError("denied");
      if (login && "agent" in body && body.agent) {
        const cfg = currentConfig();
        const options = body.agent.calls?.flatMap(call => call.options.filter(o => !o.state)) ?? [];
        if (review) {
          const target = workLinks(() => secret(cfg)).resolve(ref);
          if (!target || target.type !== "issue" || !target.number || !options.some(o => o.review === review) ||
              !postAllowed(cfg, req, key(cfg, review), login) ||
              !requestLimit(cfg, login, revision, body.repo, target.number, review)) throw new ScopeError("stale");
          return { status: 202, body: { status: "pending" } };
        }
        for (const option of options) Object.assign(option, { token: csrfToken(key(cfg, option.review), login) });
      }
      if (limit) throw new ScopeError("denied");
      return { status: 200, body };
    }
    if (url.pathname === "/workspace/action") {
      const ref = param("ref"), kind = param("kind"), stamp = param("stamp"), scope = param("scope");
      if (!revision || !ref || !kind || !kinds.some(k => k === kind) || !stamp || !scope ||
          [...url.searchParams.keys()].some(key => !["revision", "ref", "kind", "stamp", "scope"].includes(key)))
        throw new ScopeError("not-found");
      const body = await reader.work(secret, revision, queue, ref, { kind, stamp, scope });
      return { status: 200, body };
    }
    if (url.pathname === "/workspace/work") {
      return { status: 200, body: await reader.work(secret, revision, queue, param("ref"), undefined, param("workbench") === "1") };
    }
    if (url.pathname === "/workspace/projects") {
      const body = await reader.projects({ project, repo, revision, q: param("q") }, queue?.assistance);
      return { status: 200, body };
    }
    const raw = param("issue"), action = param("action") ?? "read";
    if (!project || !repo || !raw || !/^[1-9][0-9]*$/.test(raw) || (action !== "read" && action !== "answer"))
      throw new ScopeError("not-found");
    const body = await reader.item({ project, repo, issue: Number(raw) }, action, revision);
    return { status: body.allowed ? 200 : 403, body };
  } catch (error) {
    // Unknown and out-of-scope targets are indistinguishable. Never reflect
    // identifiers or raw host, GitHub or configuration errors to the caller.
    const failure = error instanceof ScopeError ? error : new ScopeError("unavailable");
    return { status: failure.status, body: { error: failure.message } };
  }
}
