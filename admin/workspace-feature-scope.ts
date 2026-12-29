import { currentConfig, type Config } from "../runner/config.ts";
import type { ChangeDiff } from "../runner/change-requirements.ts";
import { githubWatchReader } from "../runner/context-watch-github.ts";
import type { WatchReader } from "../runner/context-watch.ts";
import { featureEnabled, type FeatureRepository, type FeatureTarget } from "../runner/feature-repository.ts";
import type { FeatureHandover } from "../runner/feature-handover.ts";
import type { FeatureSnapshot } from "../runner/feature-specification.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import type { Evidence } from "../runner/security-evidence.ts";
import { localPolicy } from "../runner/security-local.ts";
import { resolvePolicy } from "../runner/security-policy.ts";
import { issueScope, policyWorkItem } from "../runner/security-work-item.ts";
import type { SpecEvaluator } from "../runner/spec-assessment.ts";
import { engineeringStatus } from "../runner/workbench-routing.ts";
import { workspacePrincipal } from "./workspace-access.ts";
import { deliveryStore } from "./workspace-delivery-store.ts";
import { featureDrafts, type DecisionPointer, type FeatureScope } from "./workspace-feature-store.ts";
import { notebookDecision } from "./workspace-notebook-ask.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { activeWorkspace, projectGenerations } from "./workspace-store.ts";

type EvidenceRequest = {
  target: FeatureTarget; revision: string; workItem: string; inputs: Record<string,string>; projects: string[];
};
export type FeatureServices = {
  repository?: FeatureRepository;
  // Registered host lookups only. No evaluator, evidence or receiver is
  // selected by the browser. The runner owns dispatch and reconciliation.
  evaluator?(target: FeatureTarget, snapshot: FeatureSnapshot): SpecEvaluator | undefined;
  // A registered implementation reader supplies a complete path delta,
  // including additions and both sides of renames. Never take it from the form.
  changeDiff?(target: FeatureTarget, snapshot: FeatureSnapshot, path: string): ChangeDiff | undefined;
  evidence?(request: EvidenceRequest): Evidence[];
  handover?: Pick<FeatureHandover, "preview" | "status" | "request">;
};
export type FeatureOptions = { queue?: QueueSources; watches?: WatchReader };
export function targets(cfg: Config, login: string) {
  if (!cfg.featureRepositories) return [];
  const actor = login.toLowerCase(), member = workspacePrincipal(cfg, actor);
  if (!member) return [];
  return member.repositories.flatMap(({repo,projects,answer}) => !answer ? [] : projects.flatMap(project => {
    const target = { actor, project, repo };
    if (!featureEnabled(cfg, target)) return [];
    return [{ project, repo, name: member.memberships.find(m => m.id === project)!.name,
      slot: fingerprint(["feature-target/v1", target, member.revision]) }];
  }));
}

export function featureContext(cfg: Config, target: FeatureTarget) {
  const { actor, project, repo } = target;
  const member = workspacePrincipal(cfg, actor);
  const grant = member?.repositories.find(r => r.repo === repo && r.projects.includes(project));
  if (!member || !grant?.answer || !featureEnabled(cfg, target)) return;
  const revision = member.revision, generations = projectGenerations(cfg, revision);
  const peers: [string,string][] = grant.projects.map(p => [p, generations.get(p)!]);
  if (!peers.every(([,g]) => !!g)) return;
  const generation = generations.get(project)!, repoId = cfg.featureRepositories![repo].repoId;
  const scope: FeatureScope = { actor, project, repo, generation, repoId, peers };
  const store = featureDrafts(cfg, scope), deliveries = deliveryStore(cfg.dataDir, project, generation);
  const stamp = (c: Config) => fingerprint([c.dataDir,c.admin?.domain,c.securityProfiles,c.featureRepositories?.[repo],
    c.policySources,c.enforcePolicies,c.repos,c.label,c.agentExecution?.deployment,c.contextSources]);
  const start = stamp(cfg);
  function current(next = currentConfig(cfg)) {
    return stamp(next) === start && workspacePrincipal(next, actor)?.revision === revision && featureEnabled(next, target);
  }
  const route = engineeringStatus(cfg, repo);
  return { cfg, target, scope, revision, generation, repoId, store, deliveries, current, route };
}
export type Context = NonNullable<ReturnType<typeof featureContext>>;

export async function sourceNote(c: Context, secret: string, options: FeatureOptions, origin: DecisionPointer) {
  const { cfg, generation, revision, target: { actor, project } } = c;
  if (!options.queue?.notebook || !options.watches && cfg.agentExecution?.deployment === "test") return;
  const source = await notebookDecision(cfg, options.watches ?? githubWatchReader(cfg), secret, options.queue,
    { actor, project, generation, references: origin.references }, revision, origin.version);
  if (!source || source.binding !== origin.binding || !c.current()) return;
  const { decision, example, references } = source.note;
  return { decision, example, references };
}

// The private decision and example are a reading aid. There is no implicit
// transfer into either of the public files or the factory issue.
export function privateMaterial(note: Awaited<ReturnType<typeof sourceNote>>, content: string) {
  if (!note) return false;
  const normalize = (s: string) => s.normalize("NFKC").replace(/\s+/g," ").trim().toLowerCase();
  const body = normalize(content);
  return [note.example, note.decision].some(s => {
    const phrase = normalize(s);
    return phrase.length >= 8 ? body.includes(phrase) :
      content.split(/\r?\n/).some(line => normalize(line.replace(/^[-*] /,"")) === phrase);
  }) ||
    note.references.some(r => content.includes(r.seal) || content.includes(r.digest));
}

// For the built-in FOSS profile the explicit owner confirmation covers
// these precise bytes and the reviewed repository audience. Other project
// owners and managed measures need their own current host records.
export function publicationReview(c: Context, snapshot: FeatureSnapshot, work: number, change: {
    path: string; spec: string; index: string }, approvedAt: number, services?: FeatureServices) {
  const { cfg, revision, target, scope: { peers } } = c;
  const { repo, actor } = target;
  const workItem = policyWorkItem(repo, "specification", work);
  const scope = { ...issueScope(activeWorkspace(cfg).map, revision, repo, work), workItem };
  const inputs = {
    operation: "specification-review", sourceRevision: snapshot.head, resource: repo,
    audience: "repository:" + snapshot.repoId, destination: "github-pull-requests",
    grantRevision: fingerprint([revision, peers, cfg.featureRepositories![repo]]),
    payloadDigest: fingerprint([change.path,change.spec,"features/INDEX.md",change.index]),
  };
  const request = { target, revision, workItem, inputs, projects: scope.projects.map(p => p.id) };
  const evidence: Evidence[] = services?.evidence?.(structuredClone(request)) ?? [];
  const policy = localPolicy(cfg)(scope,"send");
  const decide = (action: "send" | "review-access", records: Evidence[]) =>
    resolvePolicy(scope,action,{ ...policy, author: actor, inputs, evidence: records },cfg.securityProfiles,
      false,{ usesModel:false, usesTool:false });
  const foss = decide("send", evidence).projects.filter(p => p.mode === "foss");
  const ownerReviews: Evidence[] = foss.flatMap(({ id: project }) => {
    const row = scope.projects.find(p => p.id === project);
    if (!row?.owners.some(login => login.toLowerCase() === actor)) return [];
    return [["FOSS-DISCLOSURE","disclosure-review"],["FOSS-ACCESS","access-review"]].map(([id,source]) => ({
      project, measure:{ id,revision:1 }, source, kind:"manual-review" as const, result:"passed" as const,
      projectRevision:"FOSS:1", reviewer:actor, at:approvedAt, bindingRevision:revision, workItem, repo, inputs,
    }));
  });
  const decisions = (["send","review-access"] as const).map(action => decide(action, [...evidence,...ownerReviews]));
  return {
    ready: decisions.every(d => d.ready), policyRevision: fingerprint(decisions.map(d => d.policyRevision)),
    audience: inputs.audience, scope: fingerprint([scope,inputs]),
    approvals: decisions.flatMap(d => d.checks.map(r => ({ action:d.action,measure:r.measure.id,verified:r.verified }))),
    evidence: fingerprint(decisions.map(d => d.checks)),
  };
}
