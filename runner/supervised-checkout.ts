// Runner-only orchestration. The trusted driver exchanges inert values with
// the worker. Repository code runs exclusively inside runIsolatedTest.
import { registerSession } from "./agent-limits.ts";
import { sandboxAvailable } from "./checkout-sandbox.ts";
import { checkoutAuthority, type Authority, type CheckoutHost } from "./checkout-scope.ts";
import { approvedCall, dispatchTool, type ToolReply } from "./checkout-tools.ts";
import { prepareTree } from "./checkout-tree.ts";
import type { Execution, Observation } from "./engineering-contract.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import type { Lease } from "./pickup-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { sessionStore } from "./workbench-session-store.ts";

type Result = NonNullable<Awaited<ReturnType<typeof dispatchTool>>>;
type Summary = { execution: Execution; tree: string; operations: string[] };
type CheckoutResult = { status: "held" } |
  (Summary & { status: "finished"; changes: Record<string, string>; reference: string });
const held = { status: "held" as const };
const service = "engineering-checkout/v1";
type Checkpoint = { binding: string; operations: string[]; summary?: Summary };
const checkoutKey = (execution: Execution) => fingerprint([service, execution]);

// Incomplete references support investigation only. A replacement owner
// can recover the verified summary but cannot repeat a possibly sent call.
export function checkoutRecord(host: CheckoutHost, lease: Lease) {
  try {
    const a = checkoutAuthority(host, lease);
    if (!a) return;
    const record = sessionStore<Checkpoint>(a.cfg, checkoutKey(lease.execution)).read()?.value;
    if (!record || record.binding !== fingerprint([a.origin, lease.execution, a.worker])) return;
    return record.summary ? { state: "finished", ...record.summary, reference: fingerprint([record.binding, record.summary]) }
      : { state: "incomplete", operations: record.operations };
  } catch { return; }
}

// Retain only the host observation. A successful recording cannot establish
// a live gate, an approved change, publication or even an overall phase pass.
function observe(a: Authority, execution: Execution, tool: string, result: Result) {
  const { origin, cfg, worker } = a;
  const { output, input, request, reply, startedAt } = result;
  const observedAt = Date.now();
  const observation: Observation = {
    format: "factory-engineering-observation/v1",
    change: { origin, candidate: { tree: output } },
    check: { control: "engineering-" + tool, kind: tool === "test" ? "test" : "effect",
      producer: "engineering-worker", source: worker, run: request, attempt: execution.attempt, execution, revision: output },
    startedAt, observedAt, expiresAt: observedAt + 3600000,
    result: reply.status === "failed" ? "failure" : "success", raw: reply.status,
    original: fingerprint([worker, request, input, output, reply]),
  };
  const status = importEngineeringEvidence({
    load: () => cfg, actor: a.actor, visible: () => false, decide: () => undefined,
    current: () => ({ execution, change: observation.change, checks: [observation.check], actor: origin.actor,
      policy: origin.policy, builder: "engineering-worker", effect: request }),
    original: () => observation,
  });
  if (status !== "recorded") throw Error("Missing observation");
  return fingerprint(observation);
}

// One disposable checkout per started attempt. A second driver, including
// one recovering a lost reply, must reconcile the witnessed record first.
export async function runCheckout(host: CheckoutHost, owner: Lease,
    next: (previous?: ToolReply) => unknown, brief?: string): Promise<CheckoutResult> {
  let tree: ReturnType<typeof prepareTree> | undefined;
  try {
    const lease = structuredClone(owner), { execution } = lease;
    const start = checkoutAuthority(host, lease, false);
    if (!start || (start.profile.test && !sandboxAvailable(start.profile.test))) return held;
    const { cfg, origin, profile, worker, repository, receiver, actor } = start;
    if (profile.build ? profile.phase !== "build" || !brief || digest(brief) !== profile.build.brief :
        brief !== undefined) return held;
    const { issue } = origin;
    const binding = fingerprint([origin, execution, worker]);
    const journal = sessionStore<Checkpoint>(cfg, checkoutKey(execution));
    if (!journal.append(0, { binding, operations: [] }, Date.now())) return held;
    registerSession(cfg, { session: execution.session, repo: issue.repo, issue: issue.number, owner: actor });

    function authority() {
      const live = checkoutAuthority(host, lease);
      if (!live || live.cfg.dataDir !== cfg.dataDir || live.worker !== worker || live.repository !== repository ||
          live.actor !== actor || live.receiver !== receiver || fingerprint(live.origin) !== fingerprint(origin) ||
          journal.read()?.value.binding !== binding) return;
      return live;
    }
    if (!authority()) return held;
    tree = prepareTree(repository, profile.commit, profile.files.map(f => f.path));
    const actual = tree.snapshot();
    if (profile.files.some(f => digest(actual[f.path]) !== f.source.fingerprint)) return held;
    // Check the complete reviewed source before replacing it with the
    // permitted projection. Neither a read nor a test can see the original.
    if (brief !== undefined) tree.write(origin.specification.path, brief);
    const initial = tree.snapshot();
    const operations: string[] = [];
    let reply: ToolReply | undefined;
    for (;;) {
      if (!authority()) return held;
      const input = next(reply);
      if (input === undefined) break;
      const a = authority();
      if (!a || operations.length >= profile.maxCalls) return held;
      const call = approvedCall(input, profile);
      if (!call) return held;
      const result = await dispatchTool(a, execution, tree, call, operations.length, () => !!authority());
      if (!result) return held;
      operations.push(observe(a, execution, call.tool, result));
      if (!journal.append(operations.length, { binding, operations }, Date.now())) return held;
      reply = result.reply;
    }
    const candidate = tree.snapshot();
    const changes = Object.fromEntries(Object.entries(candidate).filter(([path, value]) => value !== initial[path]));
    if (!operations.length || Object.keys(changes).some(path => !profile.edits.includes(path))) return held;
    const summary = { execution, tree: fingerprint(candidate), operations };
    tree.dispose();
    tree = undefined;
    if (!authority() || !journal.append(operations.length + 1, { binding, operations, summary }, Date.now())) return held;
    return { status: "finished", ...summary, changes, reference: fingerprint([binding, summary]) };
  } catch { return held; }
  finally {
    try { tree?.dispose(); } catch { return held; }
  }
}
