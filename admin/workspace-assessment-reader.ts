// One delivery and one evidence batch per request. Only this projection can
// reach the workspace. No receipt, provider diagnostic or unverified subject
// is copied into the result.
import type { Config } from "../runner/config.ts";
import { independentReviewer } from "../runner/action-reviews.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { checkedEffects } from "../runner/shell.ts";
import { csrfToken } from "./request-protection.ts";
import { workspacePrincipal } from "./workspace-access.ts";
import { assessmentStore, type Archive, type Decision } from "./workspace-assessment-store.ts";
import {
  observation, validBatch, ruleCurrent, type AssessmentScope, type AssessmentBatch,
  type Requirement, type Subject, type State, type Rule, type CheckDetail,
} from "./workspace-assessment.ts";
import { deliveryStore } from "./workspace-delivery-store.ts";
import { contributionStore, linked, sourceKey, validSource, validRevision } from "./workspace-contribution-store.ts";
import { contributionSources } from "./workspace-contribution-sources.ts";
import { contributionPaths, specificationLinks } from "./workspace-specification-links.ts";
import { workLinks } from "./workspace-links.ts";
import { safeTitle, type QueueSources } from "./workspace-queue.ts";
import { ScopeError } from "./workspace-scope-error.ts";

type Member = NonNullable<ReturnType<typeof workspacePrincipal>>;
type Check = CheckDetail & {
  kind: Subject["kind"]; state: State; subject?: string; observedAt?: string;
  ref?: string; record?: string; delivery?: string;
};
type Row = {
  id: string; state: State | "pending"; human: boolean; observedAt?: string; checks: Check[];
  history: Pick<Decision, "actor" | "at" | "choice">[]; choices?: Decision["choice"][]; stamp?: string;
};
type Pin = Pick<Decision, "binding" | "evidence" | "policy" | "scope">;
const latest = (rows: { observedAt?: string }[]) => rows.flatMap(r => r.observedAt ?? []).sort().at(-1);
const summary = (rows: { state: Row["state"] }[]) => rows.some(r => r.state === "failed") ? "failed" :
  rows.length && rows.every(r => r.state === "confirmed") ? "confirmed" : "unknown";
const unknown = ({ id, human }: AssessmentScope["plan"]["criteria"][number]): Row =>
  ({ id, human, state: "unknown", checks: [], history: [] });

export async function assessmentReader(cfg: Config, scope: AssessmentScope, sources: QueueSources,
                                       secret: string, current: () => Member) {
  const { login, revision, project, generation, plan } = scope;
  const provider = sources.assessments;
  const synthetic = provider?.synthetic === true;
  const store = assessmentStore(cfg.dataDir, project, generation, plan.id, synthetic);
  const plans = deliveryStore(cfg.dataDir, project, generation);
  const context = fingerprint([project, generation, revision, plan.id, synthetic]);
  const seal = (value: unknown) => csrfToken(secret + "/assessment/v1/" + fingerprint([context, value]), login);
  const links = workLinks(() => secret);
  const member = current();
  const repos = new Map(member.repositories.filter(r => r.projects.includes(project)).map(r => [r.repo.toLowerCase(), r]));
  function archiveScope(s:AssessmentScope) {
    const base = fingerprint([context, [...repos.keys()].sort()]);
    if (!provider?.archiveScope) return base;
    const original = provider.archiveScope(s);
    return original && fingerprint([base,original]);
  }

  // Re-read the attribution index after asynchronous lookups and under the
  // plan writer lock. A selected subject needs its original active path.
  function paths() {
    const filter = (kind: "github" | "spec") => contributionStore(cfg.dataDir, project, generation, kind).index()
      .filter(e => e.delivery === plan.id && linked(e) && repos.has(e.source.repo));
    const direct = filter("github"), edges = sources.handovers ? filter("spec") : [];
    const { refs } = specificationLinks(sources.handovers, login, project, generation, repos).read(edges);
    return contributionPaths(direct, edges, refs);
  }
  const verified = new Map<string,string>();
  function attributed(routes:ReturnType<typeof paths>,b:AssessmentBatch,item:NonNullable<Subject["item"]>) {
    return routes.has(sourceKey(item)) || provider?.attributed?.(scope,b,item) === true;
  }
  async function verifyItems(b: AssessmentBatch) {
    const wants = new Map<string, Set<number>>();
    const allowed = new Map<string,boolean>();
    const routes = paths();
    for (const { subject: { item }, criterion } of b.requirements) {
      if (!item || !attributed(routes,b,item) || !repos.has(item.repo.toLowerCase())) continue;
      if (!allowed.has(criterion)) allowed.set(criterion,provider!.access(scope,b,criterion,login) !== "deny");
      if (!allowed.get(criterion)) continue;
      if (!wants.has(item.repo)) wants.set(item.repo, new Set());
      wants.get(item.repo)!.add(item.number);
    }
    const read = sources.contributions ?? contributionSources;
    const entries = [...wants];
    for (let i = 0; i < entries.length; i += 4) {
      await Promise.all(entries.slice(i, i + 4).map(async ([repo, numbers]) => {
        try {
          const page = await checkedEffects(current, () => read(cfg, repo, [...numbers]));
          if (page.incomplete) return;
          for (const n of numbers) {
            const rows = page.sources.filter(s => s.repo === repo && n === s.number);
            if (rows.length === 1 && validSource(rows[0]) && validRevision(rows[0].type, rows[0].sourceRevision))
              verified.set(sourceKey(rows[0]),rows[0].sourceRevision);
          }
        } catch (error) { if (error instanceof ScopeError) throw error; }
      }));
    }
  }
  let batch: AssessmentBatch | undefined;
  if (provider && provider.dataDir === cfg.dataDir && typeof provider.synthetic === "boolean") {
    try {
      const page = await provider.read(scope);
      current();
      if (page && validBatch(scope, provider, page) && provider.current(scope, page) === true) {
        batch = page;
        if (page.requirements.some(r => r.subject.item)) await verifyItems(page);
      }
    } catch (error) {
      if (error instanceof ScopeError) throw error;
      batch = undefined;
    }
  }
  current();

  function evaluate() {
    current();
    const now = Date.now(), pins = new Map<string, Pin>();
    const { decisions, previous } = provider ? store.read() : { decisions: [], previous: [] };
    const earlier = previous.flatMap(row => {
      const prior = plan.history[row.revision - 1], next = plan.history[row.revision] ?? plan;
      if (prior?.assessment !== row.assessment || next.assessment !== row.assessment + 1 ||
          !provider?.retained || provider.dataDir !== cfg.dataDir) return [];
      const old = { ...prior, history: plan.history.slice(0, row.revision - 1) };
      const historic = { ...scope, plan: old };
      if (row.scope !== archiveScope(historic) || provider.retained(historic, row.digest) !== true) return [];
      return [{ at: row.at, assessment: row.assessment, complete: row.complete }];
    });
    function available(b: AssessmentBatch) {
      return validBatch(scope, provider!, b) && provider!.current(scope, b) === true;
    }
    const b = batch && available(batch) ? batch : undefined;
    const routes = b?.requirements.some(r => r.subject.item) ? paths() : new Map();
    const targets = new Map<string, ReturnType<typeof plans.detail>>([[plan.id, plan]]);
    const actors = new Map<string, Member | null>([[login, member]]);
    const permitted = (reader: Member, rows: Requirement[], decide: boolean) => rows.every(({ subject: s }) =>
      !s.repo || reader.repositories.some(r => r.repo === s.repo && r.projects.includes(project) && (!decide || r.answer)));
    function eligible(reader: string, rule: Rule, rows: Requirement[]) {
      if (!actors.has(reader)) actors.set(reader, workspacePrincipal(cfg, reader));
      const who = actors.get(reader);
      const role = who?.memberships.find(m => m.id === project)?.role;
      return !!who && who.revision === revision && !!role && role !== "auditor" &&
        (role === "owner" || plan.owner.toLowerCase() === reader.toLowerCase()) &&
        permitted(who, rows, true) && (!rule.independent ||
          independentReviewer(reader, rule.initiator, rule.service, rule.preparer) &&
          !rule.initiators?.some(actor => actor.toLowerCase() === reader.toLowerCase())) &&
        provider!.access(scope, b!, rule.criterion, reader) === "decide";
    }
    let partial = !b;
    const criteria = plan.criteria.map((c): Row => {
      const unavailable = () => { partial = true; return unknown(c); };
      if (!b) return unavailable();
      const rows = b.requirements.filter(r => r.criterion === c.id);
      const rule = b.rules.find(r => r.criterion === c.id)!;
      const policyReady = ruleCurrent(rule, scope, b, rows, now);
      if (!rows.length || !permitted(member, rows, false) || (!policyReady && !provider!.detail) ||
          !["read", "decide"].includes(provider!.access(scope, b, c.id, login))) return unavailable();
      if (rule.decisions?.some(d => !repos.get(d.repo.toLowerCase())?.projects.every(id =>
        d.projects.some(p => p.id === id)))) return unavailable();
      const proof: unknown[] = [], checks: Check[] = [];
      for (const r of rows) {
        const s = r.subject, item = s.item;
        const detail = provider!.detail?.(scope,b,r);
        const head = item?.type === "pr" ? detail?.revision : undefined;
        if (item && (!attributed(routes,b,item) || !verified.has(sourceKey(item)) ||
            head && head !== verified.get(sourceKey(item)))) return unavailable();
        const observed = observation(r, b.facts, rule, now);
        const { fact, observedAt } = observed;
        // A held policy in one repository cannot grant completion or hide
        // a separate permitted observation in another repository.
        const ready = policyReady || !!rule.decisions && !!s.repo && ruleCurrent({
          ...rule,decisions:rule.decisions.filter(d => d.repo === s.repo &&
            (d.action === "verify-change" || s.kind === "release" || s.kind === "deployment")),
        },scope,b,[r],now);
        const state = ready || s.kind === "progress" ? observed.state : "unknown";
        if (s.delivery) {
          if (!targets.has(s.delivery)) targets.set(s.delivery, plans.detail(s.delivery));
          const release = targets.get(s.delivery);
          if (release?.kind !== "release" || release.target !== s.target) return unavailable();
          if (s.delivery !== plan.id && (!fact || provider!.original?.(scope, release, fact) !== true)) return unavailable();
        }
        const label = [s.name, s.repo, s.target, s.environment].filter(Boolean).join(" · ");
        const ref = item && links.linksFor([project], item.repo, item.type, item.number, item.sourceId,
          { repoId: item.repoId, generation, ...(head && { head }) })[0].ref;
        const raw = detail?.raw ?? fact?.result;
        const reason = !ready && s.kind !== "progress" ? "policy" : detail?.reason ?? (state === "failed" ? "failed" :
          state === "unknown" ? "missing" : undefined);
        checks.push({ kind: s.kind, state, subject: safeTitle(label, s.repo ?? c.text),
          ...(detail && { ...detail,raw,reason,policy:detail.policy ?? rule.policy }),
          observedAt:observedAt ?? detail?.observedAt, ref, record: fact && csrfToken(secret + "/delivery-record/" +
            fingerprint([revision, project, generation, synthetic, fact.record]), login),
          ...(s.delivery && s.delivery !== plan.id && { delivery: s.delivery }) });
        if (s.kind !== "progress") {
          const subject = fact && provider!.decisionSubject?.(b,r);
          proof.push(subject ? [r,subject,fact.result] :
            [r, fact?.record, fact?.evidence, fact?.result, fact?.observedAt, fact?.expiresAt]);
        }
      }
      const required = checks.filter(check => check.kind !== "progress");
      const human = c.human || rule.human;
      const row: Row = { id: c.id, human, state: policyReady ? summary(required) : "unknown",
        checks, observedAt: latest(checks), history: [] };
      if (!human || row.state !== "confirmed") return row;
      const evidence = fingerprint(proof);
      const policy = { ...rule, decisions: rule.decisions?.map(d => d.policyRevision) };
      const binding = fingerprint([b.binding, c.id, context, policy, evidence]);
      const pin = { scope: context, binding, evidence, policy: rule.policy };
      pins.set(c.id, pin);
      const events = decisions.filter(d => d.criterion === c.id && d.assessment === plan.assessment &&
        d.scope === context && d.binding === binding && d.evidence === evidence && d.policy === rule.policy);
      const last = events.at(-1);
      // A withdrawn or no longer eligible decision never reveals or revives
      // an older acceptance. Check the deciding person independently.
      row.history = events.filter(d => eligible(d.actor, rule, rows)).map(({ actor, choice, at }) => ({ actor, choice, at }));
      const active = last && last.choice !== "withdraw" && Date.parse(last.at) <= now && eligible(last.actor, rule, rows);
      row.state = !active ? "pending" : last.choice === "accept" ? "confirmed" : "failed";
      if (eligible(login, rule, rows)) {
        if (!active) row.choices = ["accept", "refuse"];
        else if (last.actor.toLowerCase() === login.toLowerCase()) row.choices = ["withdraw"];
        if (row.choices) row.stamp = seal(["choice", binding, plan.revision, last?.request]);
      }
      return row;
    });
    const checks = criteria.flatMap(c => c.checks);
    function facet(kind: Subject["kind"]) {
      const rows = checks.filter(c => c.kind === kind);
      if (partial || kind === "deployment" && checks.some(c => c.awaitingDeployment)) return "unknown";
      return rows.length ? summary(rows) : "na";
    }
    current();
    const complete = !partial && criteria.every(c => c.state === "confirmed");
    function stage(key:"review"|"tested"|"merge") {
      const rows = checks.flatMap(c => c[key] ? [{ state:c[key]! }] : []);
      if (partial) return "unknown";
      return rows.length ? summary(rows) : plan.kind === "outcome" ? "na" : "unknown";
    }
    const view = {
      login, project, revision, delivery: plan.id, planRevision: plan.revision, assessment: plan.assessment,
      synthetic, complete, observedAt: latest(criteria), criteria, previous: earlier,
      progress: facet("progress"), release: facet("release"), deployment: facet("deployment"),
      ...(provider?.detail && { review:stage("review"),tested:stage("tested"),merge:stage("merge") }),
      outcome: plan.kind === "outcome" ? summary(criteria) : "na",
    };
    return { view, pins, decisions };
  }

  function archive() {
    const { view, pins } = evaluate();
    if (!view.complete || !batch) return false;
    const access = archiveScope(scope);
    if (!access) return false;
    const snapshot: Archive = {
      assessment: plan.assessment, revision: plan.revision, scope: access, at: new Date().toISOString(),
      digest: fingerprint(batch), complete: true, criteria: view.criteria.map(({ id, state }) =>
        ({ id, state, evidence: pins.get(id)?.evidence })),
    };
    store.archive(snapshot, () => {
      if (!evaluate().view.complete) throw new ScopeError("stale");
    });
    return true;
  }
  return { evaluate, store, archive };
}
