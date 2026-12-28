// Host-side supervised execution. No executable, endpoint, credential or
// transport is supplied by the client. Recording is the only adapter in this
// version. It cannot open a connection, post to GitHub or spawn a process.
import { registeredSession } from "./agent-limits.ts";
import type { Config } from "./config.ts";
import { actionService, type ActionHost, type ActionFacts, type ActionRecord } from "./security-actions.ts";
import { fingerprint } from "./security-action-events.ts";
import { digest } from "./security-manifest.ts";
import { resolveMandate, validExecution, type AgentJob } from "./agent-mandates.ts";
import { agentRoutes, routeStatus, type AgentRoute } from "./agent-routes.ts";

export type CallControl = (key: string, cfg: Config, facts: ActionFacts) => {
  reason?: "unsupported" | "changed" | "mandate";
  binding?: string; trigger?: AgentJob["trigger"]; grant?: string;
  // Trusted repository ACL snapshot, independent of the workspace map.
  grantRevision?: string;
};

type Host = Omit<ActionHost, "control" | "receive">;
type Plan = { key: string; route: AgentRoute }[];
type Receipt = { route: AgentRoute; request: string; bytes: number; digest: string; arguments?: string };
const recordingReceivers = new WeakSet<ActionHost["receive"]>();
export const isRecordingReceiver = (receive: ActionHost["receive"]) => recordingReceivers.has(receive);

// Pin the actual call rather than the caller's description. The host may
// refresh evidence or narrow permissions between launch and dispatch.
function bind(facts: ActionFacts, route: AgentRoute) {
  const { record, root, argumentRoot, phase, target } = facts;
  const { payload, args, ...identity } = record;
  return fingerprint({ route, identity, phase, root, argumentRoot, target,
    payload: digest(payload), args: args && digest(args) });
}

function matches(route: AgentRoute, f: ActionFacts, job?: AgentJob) {
  const r = f.record;
  if (agentRoutes[route] !== r.operation || Object.keys(r).some(k => ![
    "request", "correlation", "attempt", "session", "service", "initiator", "project", "repo", "issue", "binding",
    "sourceRevision", "operation", "payload", "provider", "model", "tool", "args", "destination", "audience",
  ].includes(k))) return false;
  // An unattended job cannot use a user report, handover or tool-write route.
  if (job) {
    if (r.initiator.job !== job.job || r.initiator.user !== undefined || r.service !== job.service ||
        r.repo !== job.repo || r.session !== job.session ||
        !["source", "model", job.job, ...(job.job === "triage" ? ["read-issue"] : [])].includes(route)) return false;
  } else if (!r.initiator.user || r.initiator.job !== undefined || route === "triage" || route === "improvement") return false;
  if (route === "write-note" || route === "read-issue") {
    // These two pure adapters understand only the current issue. No path,
    // shell, hook, extra arguments, alternate repository or tool dispatch.
    if (r.tool !== route || !r.args || !Buffer.from(r.args).equals(Buffer.from(JSON.stringify({ number: r.issue })))) return false;
    if (route === "write-note" && f.phase !== "build") return false;
  }
  return true;
}

export function recordingAgent(host: Host, plan: Plan, independent?: AgentJob) {
  try { return preflight(host, plan, independent); }
  catch { return { ready: false as const, reason: "unavailable" }; }
}

function preflight(host: Host, plan: Plan, independent?: AgentJob) {
  const running = host.load().agentExecution;
  const requiresReviewAdapter = !!host.review;
  const job = independent && structuredClone(independent);
  const launch = job && running && resolveMandate(running.mandates, job, host.now());
  const rulePin = (r: ActionRecord) => host.review && fingerprint(host.review.rule(r));
  const planned = new Map<string, { route: AgentRoute; binding: string; rule?: string }>();
  const received: Receipt[] = [];
  const hold = (reason: string) => ({ ready: false as const, reason });
  if (!running || !validExecution(running) || running.deployment !== "test" || !plan.length) return hold("unsupported");
  if (job && (!launch || job.target !== running.target || job.deployment !== running.deployment)) return hold("mandate");
  const environment = { deployment: running.deployment, target: running.target };
  const grant = launch && fingerprint(launch);
  let principal: string | undefined;
  for (const { key, route } of plan) {
    if (routeStatus("recording", running.deployment, route) !== "recording" || typeof key !== "string" ||
        !key || planned.has(key)) return hold("unsupported");
    const facts = host.lookup(key);
    if (!matches(route, facts, job)) return hold("unsupported");
    const { initiator, service, session, project, repo, issue, binding } = facts.record;
    const actor = fingerprint({ initiator, service, session, project, repo, issue, binding });
    if (principal && principal !== actor) return hold("authority");
    principal = actor;
    planned.set(key, { route, binding: bind(facts, route), rule: rulePin(facts.record) });
  }

  const control: CallControl = (key, cfg, facts) => {
    const step = planned.get(key), current = cfg.agentExecution;
    if (!!host.review !== requiresReviewAdapter || !step || !current || current.deployment !== environment.deployment || current.target !== environment.target ||
        !validExecution(current)) return { reason: "unsupported" };
    if (!matches(step.route, facts, job) || step.binding !== bind(facts, step.route) ||
        step.rule !== rulePin(facts.record)) return { reason: "changed" };
    const { session, repo, issue } = facts.record;
    if (!registeredSession(cfg, session, repo, issue)) return { reason: "changed" };
    const binding = fingerprint({ environment, step });
    if (!job) return { binding };
    // Only a prepared recommendation or proposal may be returned. Never
    // publish a raw input. Check every summary's lineage and allowed reads,
    // including the parents of a derived proposal.
    const { lookup } = host.lineage(facts.record);
    const source = lookup(facts.root);
    if (!source) return { reason: "mandate" };
    const proposal = step.route === job.job;
    if (proposal && (source.kind !== "model-output" || !source.inputs.length)) return { reason: "mandate" };
    if (job.job === "improvement" && !(proposal ? source.inputs : [facts.root]).every(ref => {
      const row = lookup(ref);
      return row?.kind === "summary" || row?.artifact === "summary";
    })) return { reason: "mandate" };
    return { binding, trigger: job.trigger, grant };
  };

  // The closure owns the receiver. Even a host object that also has a live
  // receive method cannot turn this execution into a real deployment.
  function service(key: string, route: AgentRoute) {
    const recording: ActionHost = {
      load: () => host.load(), now: () => host.now(), lineage: r => host.lineage(r),
      visible: (reader, ref) => host.visible(reader, ref),
      lookup: k => host.lookup(k), control, execution: host.execution, get review() { return host.review; },
      get assistance() { return host.assistance; },
      async receive(r: ActionRecord) {
        if (planned.get(key)?.route !== route) throw Error("Unknown recording");
        received.push({ route, request: r.request, bytes: r.payload.length, digest: digest(r.payload),
          ...(r.args && { arguments: digest(r.args) }) });
        if (host.execution) await host.execution.recorded(key);
        return ["write-note", "report", "handover", "triage", "improvement"].includes(route) ? "changed" : "observed";
      },
    };
    recordingReceivers.add(recording.receive);
    return actionService(recording);
  }

  // Inspect every planned step before allowing the session to start. Late
  // changes are checked on each dispatch and again under the durable claim.
  const inspect = (key: string) => {
    const step = planned.get(key);
    return step ? service(key, step.route).inspect(key) : { status: "deny", reasons: ["unsupported"] };
  };
  for (const key of planned.keys()) {
    const preview = inspect(key);
    if (preview.status === "deny") return hold(preview.reasons[0]);
  }
  return {
    ready: true as const, inspect,
    reviews: service(plan[0].key, plan[0].route).reviews([...planned.keys()]),
    async dispatch(key: string) {
      const step = planned.get(key);
      if (!step) return { status: "deny" as const, reasons: ["unsupported"] };
      return service(key, step.route).dispatch(key);
    },
    receipts: () => structuredClone(received),
  };
}
