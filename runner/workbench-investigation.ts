// Operator-only host adapter. A reference locates an existing dispatch. It
// does not authorise inspection or carry a result from a browser or model.
import { actionEvents, appendReceipt, hasReceipt, inspectHistory, type Receipt } from "./action-history.ts";
import { currentConfig, type Config } from "./config.ts";
import type { EffectClaim, EffectProof } from "./execution-effects.ts";
import { currentEffects, executionItem } from "./execution-scope.ts";
import { fingerprint } from "./security-action-storage.ts";

type InvestigationHost = {
  load: () => Config; now: () => number;
  operator: () => string | undefined; // authenticated by the host
  lookup: (reference: string) => { repo: string; issue: number } | undefined;
  // Only a trusted, read-only adapter for the original destination. An
  // absence proof must also prevent late delivery of the outstanding call.
  observe?: (claim: EffectClaim) => Promise<(EffectProof & { fenced?: boolean }) | undefined>;
};

const service = fingerprint("workbench-assistant");
const witness = (claim: EffectClaim) => fingerprint(["observation/v1", claim]);

export function workbenchInvestigation(host: InvestigationHost) {
  function access(reference: string) {
    const cfg = currentConfig(host.load()), login = host.operator()?.toLowerCase();
    if (!login || !cfg.admin?.users.some(u => u.toLowerCase() === login) ||
        typeof reference !== "string" || !/^[a-f0-9]{64}$/.test(reference)) return;
    const target = host.lookup(reference);
    if (!target) return;
    const item = executionItem(target.repo, target.issue), reviewer = fingerprint(login);
    return { cfg, item, reviewer, key: fingerprint([cfg.dataDir, item, reviewer]) };
  }

  function read(reference: string) {
    try {
      const granted = access(reference);
      if (!granted) return;
      const { cfg, item, key } = granted, now = host.now();
      const history = inspectHistory(cfg, item, now);
      const rows = history.rows.filter(r => r.run === reference && r.correlation === fingerprint(reference) &&
        r.service === service && (r.operation === "model" || r.operation === "source-read"));
      const dispatches = rows.filter(r => r.kind === "dispatch" && r.effect);
      if (!dispatches.length) return;
      const actions = actionEvents(cfg, item, now);
      const ledger = currentEffects(cfg);
      const steps = dispatches.map(row => {
        const { at, sequence, operation, request, attempt, effect, target } = row;
        const event = actions.find(e => e.type === "attempt" && e.call?.purpose === "workbench" &&
          e.execution?.run === reference && e.request === request && e.descriptor === row.descriptor);
        const entry = ledger.read(effect!, request);
        const summary = { sequence, at, operation, request, attempt, effect, target };
        const unknown = { summary: { ...summary, status: "unknown" }, row };
        // A restored or incomplete ledger cannot identify an outstanding
        // call on its own. The original witnessed action binds the request.
        if (!event?.execution || !entry || entry.claim.attempt !== attempt || event.execution.attempt !== attempt ||
            event.execution.effect !== effect || event.execution.binding !== entry.claim.binding) return unknown;
        const { state, claim, evidence } = entry;
        if (state === "unknown") {
          // A partial restore must never let an absence observation erase
          // an existing witnessed outcome, including a received refusal.
          const settled = actions.some(e => e.type === "outcome" && e.decision === event.decision &&
            e.result !== "unknown");
          return settled ? unknown : { ...unknown, claim };
        }
        if (state === "in-flight") return { summary: { ...summary, status: state }, row };
        const receipt = rows.find(r => r.request === request && r.attempt === attempt && r.effect === effect &&
          r.descriptor === row.descriptor && r.sequence > sequence && (evidence ? r.kind === "reconciled" &&
            r.reason === state && r.evidence === evidence : r.kind === state));
        if (!receipt || (evidence && (!receipt.result || !hasReceipt(cfg, witness(claim), receipt.result)))) return unknown;
        const status = state === "stopped" && receipt.reason === "observed" ? "sent" : state;
        return { summary: { ...summary, status, receipt: receipt.sequence, evidence: evidence ?? receipt.result }, row };
      });
      if (access(reference)?.key === key) return { ...granted, steps, retention: history.status };
    } catch { /* Do not expose internal diagnostics or unverified history. */ }
  }

  function inspect(reference: string) {
    const state = read(reference);
    if (state) return { reference, retention: state.retention, steps: state.steps.map(s => s.summary) };
  }

  async function investigate(reference: string) {
    const state = read(reference);
    if (!state) return;
    for (const step of state.steps) {
      if (!("claim" in step) || !step.claim || !host.observe) continue;
      try {
        const claim = step.claim;
        if (access(reference)?.key !== state.key) return;
        const observation = await host.observe({ ...claim });
        if (!observation) continue;
        const { fenced, ...proof } = observation;
        if (proof.result !== "observed" && !(proof.result === "absent" && fenced === true)) continue;
        // Reopen both authority and evidence after the destination call.
        const fresh = read(reference);
        if (fresh?.key !== state.key) return;
        const same = fresh.steps.find(s => "claim" in s && fingerprint(s.claim) === fingerprint(claim) &&
          fingerprint(s.row) === fingerprint(step.row));
        const at = host.now();
        if (!same || proof.at > at) continue;
        currentEffects(fresh.cfg).observe(claim, proof, () =>
          reconcile(fresh.cfg, same.row, claim, proof, at, fresh.reviewer));
      } catch { /* No verified proof. Keep the original claim and outcome. */ }
    }
    return inspect(reference);
  }

  return { inspect, investigate };
}

// Record reconciliation before the local ledger can report it. After a
// crash, only the identical proof can finish that interrupted publication.
function reconcile(cfg: Config, row: Receipt, claim: EffectClaim, proof: EffectProof, at: number, reviewer: string) {
  const { sequence, ...dispatch } = row;
  const result = fingerprint(proof), once = witness(claim);
  if (!appendReceipt(cfg, { ...dispatch, kind: "reconciled", reason: proof.result, evidence: proof.evidence,
    at, reviewer, result }, once, result) && !hasReceipt(cfg, once, result))
    throw Error("Unverified observation");
}
