// Historical reader only. Re-opening an old publication cannot make it the
// current implementation or attest to a later revision of the same PR.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { acceptanceEvidence, acceptanceStage, acceptanceStore } from "./acceptance-store.ts";
import { registration, sessionKey, sessionLimited } from "./agent-limits.ts";
import { publicationChecks } from "./check-build.ts";
import { currentConfig, type Config } from "./config.ts";
import type { Execution, Observation } from "./engineering-contract.ts";
import { engineeringFacts } from "./engineering-evidence.ts";
import type { EngineeringOrigin } from "./engineering-origin.ts";
import { readFossAccess } from "./foss-access.ts";
import { pullRevision } from "./publication-effects.ts";
import { publicationStore, type PublicationRecord } from "./publication-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { issueScope } from "./security-work-item.ts";
import { engineeringReadable } from "./supervised-pickup.ts";
import { queue, type Job } from "./supervised-queue.ts";
import { reportStore } from "./supervised-report-store.ts";

export type Attempt = {
  phase: "build" | "accept"; rework: number; actor: string; session: string; attempt: string;
  head: string; base: string; tree: string; specification: string; policy: string;
  result: "built" | "accepted" | "rework" | "failed" | "unresolved";
  at: number; expiresAt: number; references: string[];
};

const same = (a: unknown, b: unknown) => fingerprint([a]) === fingerprint([b]);
const identity = (s: string) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(s);
const digest = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);

function attempt(origin: EngineeringOrigin, publication: PublicationRecord, rework: number, actor: string,
    result: Attempt["result"], originals: Observation[]): Attempt {
  const { execution } = originals[0].check;
  return { phase: result === "built" ? "build" : "accept", rework, actor,
    session: sessionKey(execution.session), attempt: fingerprint(execution.attempt),
    head: publication.head, base: publication.target.base, tree: publication.tree,
    specification: origin.specification.pin, policy: origin.policy, result,
    at: Math.max(...originals.map(o => o.observedAt)), expiresAt: Math.min(...originals.map(o => o.expiresAt)),
    references: originals.map(fingerprint) };
}

// A completed pickup binds the checked publication to the verifier's own
// private journal. The published report alone cannot supply a decision.
function independent(cfg: Config, job: Job, p: PublicationRecord, rework: number) {
  const { origin, execution, confirmed } = job;
  const saved = acceptanceStore(cfg,execution).read(), record = saved?.value;
  if (saved?.version !== 2 || !record?.stage || !p.pull || !p.reference || !confirmed ||
      record.origin !== fingerprint(origin) || record.publication !== p.reference || record.checked !== p.checked ||
      !same(record.execution,execution) || !same(record.build,p.execution) || record.returns !== rework ||
      execution.session === p.execution.session || execution.attempt === p.execution.attempt ||
      record.builder !== p.target.identity || record.assessor !== p.assessor || !identity(record.assessor) ||
      record.assessor.toLowerCase() === record.builder.toLowerCase() || fingerprint(record) !== confirmed.reference) return;
  const { stage, examples, limit, count, worker, checked } = record;
  if (!digest(worker) || !Number.isSafeInteger(limit) || limit < rework || !Number.isSafeInteger(count) || count > 64 ||
      !examples.length || examples.length > count || stage !== "failed" && examples.length !== count ||
      new Set(examples.map(e => e.scenario)).size !== examples.length ||
      stage !== acceptanceStage(examples.map(e => e.observation.result),rework,limit) ||
      confirmed.outcome !== (stage === "accepted" ? "passed" : stage === "rework" ? "rework" : "failed")) return;
  const change = { origin, candidate: { tree:p.tree,commit:p.head }, pr:pullRevision(p.pull) };
  const facts = engineeringFacts(acceptanceEvidence(cfg,origin.actor,record))?.facts;
  if (!facts || facts.length !== examples.length || examples.some(({ scenario, observation:o },i) => {
    const c = o.check, f = facts[i];
    const raw = o.result === "success" ? "matched" : o.result === "failure" ? "mismatch" :
      o.result === "missing" ? "interrupted" : undefined;
    return !digest(scenario) || o.raw !== raw || !same(o.change,change) || c.kind !== "acceptance" ||
      !c.control.startsWith("acceptance-") ||
      c.producer !== record.assessor || c.revision !== p.head || !same(c.execution,execution) ||
      c.attempt !== execution.attempt || c.source !== fingerprint([checked,worker,scenario]) ||
      c.run !== fingerprint([execution,p.reference,scenario]) || f.reference !== fingerprint(o) ||
      f.result !== o.result && !(f.result === "stale" && Date.now() >= o.expiresAt);
  })) return;
  const row = attempt(origin,p,rework,record.assessor,stage,examples.map(e => e.observation));
  return { row, grant:record.grantRevision };
}

function reported(cfg: Config, job: Job, p: PublicationRecord, stage: Attempt["result"]) {
  const report = reportStore(cfg,job.execution).read()?.value;
  return !!job.started && !job.stopped && job.confirmed && report?.state === "published" && !report.progress &&
    (report.stage === stage || stage === "built" && report.stage === "updated") &&
    report.recipient === p.recipient && report.pull === fingerprint(pullRevision(p.pull!));
}

export function acceptanceHistory(snapshot: Config, origin: EngineeringOrigin, publication: PublicationRecord,
    login: string, visible: (login: string, reference: string) => boolean): Attempt[] | undefined {
  try {
    const cfg = currentConfig(snapshot), reader = workspacePrincipal(cfg,login), { issue } = origin;
    const pull = publication.pull;
    if (!pull || !reader?.repositories.some(r => r.repo === issue.repo && r.projects.includes(origin.project))) return;
    const q = queue(cfg), jobs = q.jobs.filter(j => j.origin.handover === origin.handover);
    const end = jobs.findIndex(j => same(j.execution,publication.execution));
    const rows: Attempt[] = [], grants = new Set<string>(), executions: Execution[] = [];
    let prior: PublicationRecord | undefined;
    // A #281 installation may have only the witnessed candidate and PR.
    // Never invent an acceptance or a missing rework predecessor for it.
    if (!jobs.length) {
      const checks = publicationChecks(cfg,origin,publication);
      if (!checks || publication.priorPull || !identity(publication.target.identity)) return;
      rows.push(attempt(origin,publication,0,publication.target.identity,"built",checks));
      executions.push(publication.execution);
    } else {
      const start = jobs.slice(0,end).findLastIndex(j => j.execution.phase === "check");
      if (end < 0 || start < 0 || jobs[start].confirmed?.outcome !== "passed" ||
          jobs[start].confirmed?.reference !== publication.checked || !same(jobs[start].origin,origin)) return;
      const last = jobs[end+1]?.execution.phase === "accept" && jobs[end+1].confirmed ? end+1 : end;
      const sessions = new Set([jobs[start].execution.session]);
      for (let i = start+1; i <= last; i++) {
        const job = jobs[i], { execution, confirmed } = job;
        const rework = Math.floor(rows.length / 2);
        if (!confirmed || !same(origin,job.origin) || job.previous !== jobs[i-1].execution.attempt ||
            sessions.has(execution.session)) return;
        sessions.add(execution.session);
        executions.push(execution);
        if (rows.length % 2 === 0) {
          if (execution.phase !== "build" || confirmed.outcome !== "passed" ||
              prior && rows.at(-1)?.result !== "rework") return;
          const p = publicationStore(cfg,execution).read()?.value;
          if (!p?.pull || !same(p.execution,execution) || !identity(p.target.identity) ||
              p.reference !== confirmed.reference || p.checked !== publication.checked ||
              p.pull.number !== pull.number || p.pull.sourceId !== pull.sourceId || p.target.baseRef !== publication.target.baseRef ||
              p.parent !== (prior?.head ?? p.target.base) || p.priorPull !== (prior && fingerprint(pullRevision(prior.pull!))) ||
              !reported(cfg,job,p,"built")) return;
          const checks = publicationChecks(cfg,origin,p);
          if (!checks) return;
          rows.push(attempt(origin,p,rework,p.target.identity,"built",checks));
          prior = p;
        } else {
          if (execution.phase !== "accept" || !prior) return;
          const decision = independent(cfg,job,prior,rework);
          if (!decision || !reported(cfg,job,prior,decision.row.result)) return;
          grants.add(decision.grant);
          rows.push(decision.row);
        }
      }
      if (!same(prior,publication)) return;
    }

    // Recheck the scoped grants after consulting the original-reference
    // authoriser. Withhold the whole chain to protect hidden counts.
    if (!rows.every(row => row.references.every(ref => visible(reader.login,ref) === true))) return;
    const live = currentConfig(snapshot), { map,revision } = activeWorkspace(live);
    const member = workspacePrincipal(live,reader.login);
    if (revision !== reader.revision || member?.revision !== revision || queue(live).version !== q.version ||
        live.agentExecution?.deployment !== origin.installation.deployment ||
        live.agentExecution.target !== origin.installation.target || !live.repos.includes(issue.repo)) return;
    const memberships = member.memberships.map(m => m.id);
    for (const execution of executions) {
      if (!engineeringReadable(live,origin,execution,memberships)) return;
      if (jobs.length) {
        const grant = registration(live,sessionKey(execution.session));
        if (!grant || grant.parent || grant.repo !== issue.repo || grant.issue !== issue.number ||
            fingerprint(grant.owner.toLowerCase()) !== origin.actor || sessionLimited(live,execution.session)) return;
      }
    }
    for (const grant of grants) {
      const access = readFossAccess(live,issueScope(map,revision,issue.repo,issue.number),grant,Date.now());
      if (!origin.projects.every(project => access.some(e => e.project === project))) return;
    }
    return rows;
  } catch { return; }
}
