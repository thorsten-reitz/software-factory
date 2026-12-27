// Trusted catalogue for a single, preconfigured execution plan. Only the
// read-only catalogue is attached to a workspace. The host owns tick() and
// the existing execution runner, including review processing and observation.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { contextStore, contributors, type Pin } from "../admin/workspace-context-store.ts";
import { sourceKey } from "../admin/workspace-contribution-store.ts";
import { documentStore, type DocumentIdentity, type DocumentState } from "../admin/workspace-document-store.ts";
import { projectGenerations } from "../admin/workspace-store.ts";
import { workspaceSecurity } from "../admin/workspace-security.ts";
import { recordingAgent } from "./agent-calls.ts";
import { owns, registration, sessionKey } from "./agent-limits.ts";
import { reviewStore } from "./action-review-store.ts";
import type { Config } from "./config.ts";
import { executionRunner, type ExecutionHost } from "./execution-runner.ts";
import {
  blockRun, currentEffects, interruption, loadRun, projectExecutions, recordHolds, runKey, viewRun, workbenchRequests,
  type Run, type WorkbenchIntent,
} from "./execution-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { ActionRecord } from "./security-actions.ts";
import { localPolicy } from "./security-local.ts";
import { digest } from "./security-manifest.ts";
import { policyWorkItem } from "./security-work-item.ts";

export type Target = {
  generation: string; repoId: string; sourceId: string;
  // Explicitly released display material, never a path to open or a prompt.
  file: string; preview?: string;
  current: () => boolean;
  currentPins?: (pins: readonly Pin[]) => boolean;
};
export type WorkbenchCatalogue = ReturnType<typeof workbenchExecution>["catalogue"];

export function draftBinding(item: DocumentIdentity, doc: DocumentState["document"], context: string, policy: string) {
  return fingerprint([item, doc.version, doc.sourceRevision, digest(doc.text), context, policy]);
}

function required(ok: unknown): asserts ok {
  if (!ok) throw Error("Workbench plan unavailable");
}

const kinds = { source: "read", "read-issue": "tool", "write-note": "effect", model: "proposal" } as const;
const safe = (id: string | undefined) => id && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id) ? id : undefined;

// The scheduler must be able to repeat the same checks independently of the
// HTTP request, even after a restart or a change to another project's grants.
export function workbenchScope(host: ExecutionHost, first: ActionRecord, target: Target) {
  const cfg = host.load();
  const { project, repo, issue, binding, sourceRevision } = first;
  required(first.initiator.user && first.operation === "source-read");
  const actor = first.initiator.user;
  const item: DocumentIdentity = { project, repo: repo.toLowerCase(), number: issue, type: "issue",
    generation: target.generation, repoId: target.repoId, sourceId: target.sourceId };
  const document = documentStore(cfg.dataDir, item), context = contextStore(cfg.dataDir, item);
  const policy = workspaceSecurity(host.load, actor, (scope, action, preview) =>
    localPolicy(host.load(), { now: host.now })(scope, action, preview));

  function matches(config: Config, reader: string, revision: string, identity: DocumentIdentity) {
    if (config.dataDir !== cfg.dataDir || config.agentExecution?.deployment !== "test" || binding !== revision ||
        reader.toLowerCase() !== actor.toLowerCase() || identity.project !== item.project ||
        identity.generation !== item.generation || sourceKey(identity) !== sourceKey(item)) return false;
    const session = registration(config, sessionKey(first.session));
    return !!session && owns(config, session, reader, revision);
  }

  function currentDraft() {
    const fresh = host.load();
    required(fresh.dataDir === cfg.dataDir && fresh.agentExecution?.deployment === "test" && target.current());
    const member = workspacePrincipal(fresh, actor), session = registration(fresh, sessionKey(first.session));
    required(member?.revision === binding && session && owns(fresh, session, actor, binding));
    const generations = projectGenerations(fresh, binding);
    const snapshot = context.read();
    const bound = (p: {id: string; generation: string}) => generations.get(p.id) === p.generation &&
      member.memberships.some(g => g.id === p.id && g.role !== "auditor");
    const permitted = (name: string) => member.repositories.some(r => r.repo.toLowerCase() === name &&
      r.projects.includes(project) && r.answer);
    required(generations.get(project) === item.generation && permitted(item.repo) && snapshot.projects.every(bound));
    if (snapshot.pins.length) required(snapshot.pins.every(p => permitted(p.origin.repo) && p.projects.every(bound)) &&
      target.currentPins?.(snapshot.pins));
    const state = document.read(undefined, (projects, lineage) => {
      required(projects.every(bound));
      contributors(snapshot.pins, lineage);
    });
    required(state && state.document.sourceRevision === sourceRevision);
    const decision = policy.resolve({ revision: binding, project, repo, action: "edit-offline",
      workItem: policyWorkItem(repo, "issue", issue) });
    required(decision.ready || decision.mode === "off" && !decision.reasons.length);
    return draftBinding(item, state.document, context.version(snapshot), decision.policyRevision);
  }
  return { actor, item, currentDraft, matches };
}

export function workbenchExecution(host: ExecutionHost, key: string, target: Target) {
  const cfg = host.load(), id = runKey(key), requests = workbenchRequests(cfg, id);
  const spec = structuredClone(host.work(key));
  required(spec.mode === "initial" && !spec.job && spec.runtime === "recording" && spec.steps.length === 3 &&
    spec.steps[0].route === "source" && ["read-issue", "write-note"].includes(spec.steps[1].route) &&
    spec.steps[2].route === "model");
  const steps = spec.steps.map(s => kinds[s.route as keyof typeof kinds]);
  const first = host.lookup(spec.steps[0].key).record;
  const { project, repo, issue, binding, sourceRevision } = first;
  const { actor, item, currentDraft, matches } = workbenchScope(host, first, target);

  // Pin the *assessed* operations, including their policy, inputs, destination,
  // identities, tool arguments and limits. Inspection can never claim a call.
  const planFor = (bases: string[]) =>
    fingerprint([id, item, spec, bases, target.file, target.preview && digest(target.preview)]);
  const specFor = (intent: WorkbenchIntent) => ({ ...spec, checkpoint: fingerprint([spec.checkpoint, intent]) });
  function inspect() {
    const bases: string[] = [], approvals: string[] = [];
    const agent = recordingAgent({ ...host, execution: {
      check(_, fresh, facts, basis, approval) {
        const r = facts.record;
        if (fresh.dataDir !== cfg.dataDir || r.initiator.user !== actor || r.service !== first.service ||
            r.project !== project || r.repo !== repo || r.issue !== issue || r.binding !== binding ||
            r.sourceRevision !== sourceRevision || r.session !== first.session || r.attempt !== first.attempt ||
            r.correlation !== first.correlation) return false;
        bases.push(basis);
        if (approval) approvals.push(approval);
        return true;
      },
      claim: () => false, recorded: async () => { throw Error("Inspection only"); },
    } }, spec.steps);
    if (!agent.ready || bases.length !== steps.length) return;
    return { plan: planFor(bases), review: approvals.length > 0 };
  }

  function work(k: string) {
    const intent = requests.read();
    // A previously read input still contributes to every later operation.
    // Include it in the runner's last check under the claim and in recheck().
    required(k === key && intent && !requests.withdrawn() && !requests.refused() &&
      fingerprint(host.work(k)) === fingerprint(spec) && currentDraft() === intent.draft && inspect()?.plan === intent.plan);
    return specFor(intent);
  }
  const runner = executionRunner({ ...host, work, queued: () => [key] });
  const stepDone = (run: Run) => {
    const ledger = currentEffects(cfg);
    let n = 0;
    for (const step of run.steps) {
      const entry = ledger.read(step.effect);
      if (!entry || !["observed", "changed"].includes(entry.state) ||
          entry.claim.request !== step.request || entry.claim.binding !== step.basis) break;
      n++;
    }
    return n;
  };

  function file(reader: string) {
    const facts = host.lookup(spec.steps[0].key);
    const row = host.lineage(facts.record).lookup(facts.root);
    if (row?.kind !== "source" || !host.visible(reader, facts.root) ||
        !/^[A-Za-z0-9_-][A-Za-z0-9._/-]{0,179}$/.test(target.file) || target.file.includes("..")) return;
    const preview = target.preview;
    return { name: target.file, revision: row.revision, bytes: facts.record.payload.length,
      ...(preview && preview.length <= 4000 && digest(preview) === facts.root.fingerprint && { preview }) };
  }

  function catalogue(config: Config, reader: string, revision: string, identity: DocumentIdentity) {
    if (!matches(config, reader, revision, identity)) return;
    const intent = requests.read(), run = loadRun(cfg, id);
    const view = run && projectExecutions(config, reader, revision, repo, issue, project)
      .find(v => v.correlation === viewRun(config, run).correlation);
    if (run && (!view || !intent)) return;
    const completed = run ? stepDone(run) : 0;
    let inspected: ReturnType<typeof inspect>;
    let released = {};
    try {
      currentDraft();
      if (fingerprint(host.work(key)) === fingerprint(spec)) inspected = inspect();
      if (inspected && (!intent || inspected.plan === intent.plan && (!run ||
          run.plan === fingerprint(specFor(intent)) && planFor(run.steps.map(s => s.basis)) === intent.plan))) {
        const tool = host.lookup(spec.steps[1].key).record, model = host.lookup(spec.steps[2].key).record;
        released = { tool: safe(tool.tool), destination: safe(model.destination),
          ...(completed > 0 && { file: file(reader) }) };
      } else inspected = undefined;
    } catch { inspected = undefined; } // Keep status and stop available without protected inputs.
    return { id, repo, intent, view, completed, sourceRevision, plan: inspected?.plan, valid: !!inspected,
      withdrawn: !!requests.withdrawn(), refused: requests.refused()?.reason,
      details: { steps, actor: reader, service: safe(first.service), review: !!inspected?.review, ...released } };
  }

  // One receiver call per runner tick. A GET, an interrupted response or
  // opening another tab is never a scheduling event.
  async function execute(intent: WorkbenchIntent) {
    let run = loadRun(cfg, id);
    if (!run) {
      try {
        if (currentDraft() !== intent.draft || inspect()?.plan !== intent.plan)
          return requests.refuse("checkpoint", host.now());
        if (!runner.queue(key)) return requests.refuse("policy", host.now());
        run = loadRun(cfg, id);
        required(run);
      } catch { return requests.refuse("unavailable", host.now()); }
    }
    if (interruption(cfg, run)) return recordHolds(cfg, run);
    const status = viewRun(cfg, run);
    if (["in-flight", "unknown", "confirmed"].includes(status.status)) return;
    // Rebuild even after approval. Replacing an adapter, file, step, grant,
    // or destination between the plan and dispatch cannot retarget a run.
    try {
      required(planFor(run.steps.map(s => s.basis)) === intent.plan && fingerprint(work(key)) === run.plan);
    } catch { return blockRun(cfg, run, "checkpoint", host.now()); }
    if (status.reason === "approval") {
      const approval = run.steps[stepDone(run)]?.approval;
      const outstanding = reviewStore(cfg.dataDir).list().some(row => row.request.scope === approval && !row.result);
      if (outstanding) { runner.recheck(); return; }
    }
    const watch = setInterval(() => {
      try { runner.recheck(); } catch { blockRun(cfg, run!, "unavailable", host.now()); }
    }, 250);
    watch.unref();
    try { await runner.dispatch(key); } finally { clearInterval(watch); }
  }
  let running = false;
  async function tick() {
    if (running || requests.refused() || requests.withdrawn()) return;
    const intent = requests.read();
    if (!intent) return;
    running = true;
    try { await execute(intent); } finally { running = false; }
  }
  return { catalogue, runner, tick };
}
