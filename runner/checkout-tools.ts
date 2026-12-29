// The driver passes data only. There is no generic command, URL, network,
// GitHub, credential or publication adapter on the engineering tool surface.
import { acceptanceCommand, runAcceptanceProbe, type AcceptanceProbe } from "./acceptance-sandbox.ts";
import { scan } from "./archive-files.ts";
import { runIsolatedTest } from "./checkout-sandbox.ts";
import type { TestCommand } from "./checkout-sandbox.ts";
import type { Authority, CheckoutProfile } from "./checkout-scope.ts";
import type { prepareTree } from "./checkout-tree.ts";
import type { Execution } from "./engineering-contract.ts";
import { fossUsage } from "./foss-usage.ts";
import { actionService, type ActionFacts, type ActionRecord } from "./security-actions.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { digest } from "./security-manifest.ts";
import { derivativeRecord, sourceRef, type ProvenanceRecord } from "./security-provenance.ts";
import { modelResultRef, verifiedModelResult } from "./workbench-model.ts";

export type ToolReply = { status: "ok"; content?: string } | { status: "passed" | "failed" | "denied" };
type Call = { tool: "read"; path: string } | { tool: "edit"; path: string; content: string } |
  { tool: "model" } | { tool: "test" };
export function approvedCall(input: unknown, profile: CheckoutProfile): Call | undefined {
  const call = structuredClone(input) as Call;
  if (!call || Object.getPrototypeOf(call) !== Object.prototype) return;
  const count = Object.keys(call).length;
  switch (call.tool) {
    case "model": return count === 1 && profile.model ? call : undefined;
    case "test": return count === 1 && profile.test ? call : undefined;
    case "read": return count === 2 && profile.files.some(f => f.path === call.path) ? call : undefined;
    case "edit": {
      if (profile.phase !== "build" || count !== 3 || !profile.edits.includes(call.path) ||
          typeof call.content !== "string" || !call.content.isWellFormed() || call.content.length > 1024 * 1024) return;
      scan(Buffer.from(call.content));
      return call;
    }
  }
}

export function verificationCommand(profile: CheckoutProfile, name: string): TestCommand | undefined {
  const plan = profile.build, check = plan?.checks.find(c => c.name === name);
  if (!plan || !check || profile.phase !== "build" || !profile.files.some(f => f.path === check.path) ||
      profile.edits.includes(check.path)) return;
  return { image: plan.image, timeoutMs: plan.timeoutMs,
    argv: ["/usr/local/bin/node", "--test", "--test-reporter=tap", check.path] };
}

type Tree = ReturnType<typeof prepareTree>;
export async function dispatchTool(authority: Authority, execution: Execution, tree: Tree, call: Call,
    index: number, current: () => boolean, verification?: { name: string; revision: string; probe?: AcceptanceProbe }) {
  const { cfg, actor, origin, revision, profile, until, handling, lineage, worker } = authority;
  const { issue, projects, project } = origin, { repo, commit, grantRevision, model } = profile;
  const probe = structuredClone(verification?.probe);
  const test = probe ? acceptanceCommand(probe) : verification ? verificationCommand(profile, verification.name) : profile.test;
  if (probe && (execution.phase !== "accept" || !profile.acceptance || !profile.files.some(f => f.path === probe.path) ||
      profile.acceptance.image !== probe.image || profile.acceptance.timeoutMs !== probe.timeoutMs)) return;
  if (verification && (call.tool !== "test" || !test)) return;
  const { phase, session, attempt } = execution;
  const before = tree.snapshot(), input = fingerprint(before);
  const path = call.tool === "model" ? model!.path : call.tool !== "test" ? call.path : undefined;
  const files = profile.files.filter(f => !path || path === f.path);
  const operation = ({ read: "source-read", edit: "edit-offline", test: "tool-read", model: "model" } as const)[call.tool];
  const target = call.tool === "model" ? model!.registration : undefined;
  // Request exact, pre-reviewed source bytes only. Edits, tool logs and
  // repository instructions cannot add attachments or enter this envelope.
  const command = probe ? { test, probe: fingerprint(probe) } : test;
  const body = target ? before[model!.path] : canonicalJSON(call.tool === "test" ? { input, test: command, revision: verification?.revision } :
    call.tool === "edit" ? call : { path, content: before[path!] });
  const args = call.tool === "test" ? canonicalJSON(command) : undefined;
  const sourceRevision = probe ? verification!.revision : commit;
  const request = fingerprint([worker, attempt, index, operation, input, digest(body)]);
  const record: ActionRecord = {
    request, session, attempt, correlation: origin.handover,
    service: probe ? "engineering-acceptance" : verification ? "engineering-verifier" : "engineering-worker",
    initiator: { user: actor }, project, repo, issue: issue.number, binding: revision, sourceRevision,
    operation, payload: Buffer.from(body),
    ...(target && { provider: target.provider, model: target.model, destination: target.destination, audience: target.audience }),
    ...(args && { tool: "isolated-test", args: Buffer.from(args) }),
  };
  const derivatives = new Map<string, ProvenanceRecord>();
  function derive(content: string, id: string) {
    const row = derivativeRecord({ id: fingerprint([request, id]), content, revision: sourceRevision,
      scope: { repo, projects, issue: issue.number }, authority: probe ? "engineering-acceptance" : "engineering-worker",
      kind: target ? "prompt" : "copy", handling, inputs: files.map(f => sourceRef(f.source)) });
    derivatives.set(row.id, row);
    return sourceRef(row);
  }
  const inventory = { models: target ? [target.provider + "/" + target.model] : [],
    tools: args ? ["isolated-test"] : [], destinations: target ? [target.destination] : [] };
  const facts: ActionFacts = {
    record, expiresAt: until, root: derive(body, "body"), ...(args && { argumentRoot: derive(args, "args") }),
    phase, resourceAccess: true, workflow: true, inventory,
    limits: [{ ...inventory, operations: [operation], audiences: target ? [target.audience] : [] }],
    evidence: [...authority.access, ...(target ? model!.disclosure : [])],
    ...(target && { target: { audience: target.audience, visibility: "private", routine: true, publication: false } }),
  };
  const bytes = record.payload.byteLength + (record.args?.byteLength ?? 0) +
    (probe ? Buffer.byteLength(JSON.stringify(["0".repeat(36), probe.path, probe.edges])) + 1 : 0);
  const usage = () => fossUsage(cfg, session, request, bytes, profile);
  const valid = () => current() && fingerprint(tree.snapshot()) === input && usage().available;
  let reply: ToolReply | undefined;
  let receipt: string | undefined;
  let report: string | undefined;
  const startedAt = Date.now();
  const host = { load: () => cfg, now: Date.now };
  const service = actionService({
    ...host, lookup: () => structuredClone(facts), visible: () => false,
    checkoutEligible: rules => rules.every(id => handling.deploymentRules?.includes(id)) && current(),
    lineage: () => ({
      lookup: ref => derivatives.get(ref.id) ?? lineage.lookup(ref),
      current: row => derivatives.has(row.id) ? { ...row, access: true } : lineage.current(row),
    }),
    control: () => ({ binding: worker, grantRevision }),
    execution: {
      check: valid,
      claim: () => current() && usage().reserve(),
      recorded: async () => {},
    },
    async receive(r) {
      if (!valid() || !Buffer.from(r.payload).equals(Buffer.from(body))) return "stopped";
      switch (call.tool) {
        case "read":
          reply = { status: "ok", content: tree.read(call.path) };
          return "observed";
        case "edit":
          tree.write(call.path, call.content);
          reply = { status: "ok" };
          return "changed";
        case "model": {
          const text = authority.record!(request, r.payload);
          receipt = modelResultRef(r, { text });
          reply = { status: "ok", content: text };
          return { resultRef: receipt };
        }
        case "test": {
          const { status, output } = probe ? await runAcceptanceProbe(tree.root, probe, valid) :
            await runIsolatedTest(tree.root, test!, valid, !!verification);
          if (verification && !output) return "stopped";
          report = output;
          if (status !== "passed" && status !== "failed") return "stopped";
          reply = { status };
          return "observed";
        }
      }
    },
  });
  const result = await service.dispatch(request);
  if (!reply || !("outcome" in result) || !current() ||
      result.outcome !== (call.tool === "edit" ? "changed" : "observed")) return;
  if (target && (!receipt || reply.status !== "ok" || !reply.content ||
      !verifiedModelResult(host, record, { type: "completed", receipt, result: { text: reply.content } }))) return;
  return { request, reply, input, startedAt, output: fingerprint(tree.snapshot()), report };
}
