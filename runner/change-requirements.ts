// Private applicability inventory. The caller reauthorises notebook sources
// and obtains repository snapshots and comparisons from registered readers.
import { createHmac } from "node:crypto";
import type { Context } from "../admin/workspace-feature-scope.ts";
import type { Draft } from "../admin/workspace-feature-store.ts";
import { changePolicy } from "./change-requirements-policy.ts";
import {
  assessAsset, changeAssets, say, supplements,
  type Asset, type ChangeAsset, type ChangeDiff, type Control, type Text,
} from "./change-requirements-rules.ts";
import { operations, type Operation } from "./engineering-contract.ts";
import type { FeatureSnapshot } from "./feature-specification.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sessionStore } from "./workbench-session-store.ts";

export { changeAssets, type ChangeAsset, type ChangeDiff };
const format = "factory-change-requirements/v1";
type Result = {
  ref: string; policy: string; asset: Asset; complete: boolean; actual: boolean;
  risk: Text; holds: Text[]; controls: Control[]; decision?: ChangeAsset;
};
type Prior = Result & { version: number; at: number };
export type ChangeInventory = Result & {
  format: typeof format; canDecide: boolean; history: Prior[];
};
type Row = { version: number; value: Draft };
type State = { subject: string; latest: Prior; history: Prior[]; comparison?: string };
type Options = { secret: string; diff?: ChangeDiff; decision?: { asset: ChangeAsset; priorRef: string } };

// A runner can verify a previously authorised comparison without learning
// the notebook's sealing secret or appending a new assessment on read.
function comparisonPin(c: Context, row: Row, delivery: number | undefined, policy: string,
    base: string, head: string) {
  return fingerprint([c.scope,c.revision,c.cfg.featureRepositories?.[c.target.repo],row,delivery,policy,base,head]);
}

export function changeRequirements(c: Context, row: Row, snapshot: FeatureSnapshot,
                                   options: Options): ChangeInventory | undefined {
  const { secret, decision } = options;
  const draft = row.value;
  const plan = () => draft.delivery ? c.deliveries.detail(draft.delivery)?.revision : undefined;
  const delivery = plan();
  const current = () => c.current() && plan() === delivery && fingerprint(c.store.read(draft.id) ?? null) === fingerprint(row);
  if (!secret || !current() || snapshot.repo !== c.target.repo || snapshot.repoId !== c.repoId ||
      !/^[a-f0-9]{40}$/.test(snapshot.head) || !snapshot.branch) return;

  // Opaque control identities outlive a particular observation or decision.
  // A changed policy or a different subject always requires fresh resolution.
  const seal = (key: unknown) => createHmac("sha256",secret)
    .update(fingerprint([format,c.repoId,key])).digest("hex");
  const policy = changePolicy(c, draft.form.id, seal);
  const access = seal([c.scope,c.revision,c.cfg.featureRepositories?.[c.target.repo]]);
  // A still-authorised author can compare older grants and policies within
  // this draft's project lifetimes. None of the old choices carry over.
  const store = sessionStore<State>(c.cfg, fingerprint([format,c.scope,draft.id]));
  const last = store.read();
  const previous = last?.value.latest;
  // Do not silently discard a known implementation when its reader disappears.
  const diff = options.diff ?? (previous?.actual && previous.version === row.version ?
    { base:snapshot.head, head:"", paths:[], complete:false } : undefined);
  const subject = seal([access,row,delivery,snapshot.head,snapshot.branch,snapshot.specs[draft.path],
    policy.policy,diff && { ...diff,paths:Array.isArray(diff.paths) ? [...diff.paths].sort() : [] }]);
  const same = last?.value.subject === subject;
  let choice = same ? previous?.decision : undefined;
  if (decision) {
    if (!same || !previous || previous.ref !== decision.priorRef || !changeAssets.includes(decision.asset)) return;
    choice = decision.asset;
  }

  const { asset, canDecide, risk, holds } = assessAsset(draft.form,snapshot.head,diff,choice);
  if (decision && !canDecide) return;
  if (draft.delivery && delivery === undefined)
    holds.push(say("Select a current delivery.", "Wähle eine aktuelle Lieferung."));
  holds.push(...policy.holds);
  const controls = policy.controls;
  if (!policy.off) controls.push(...supplements(asset,key => seal(["change-risk/v1",key])));
  if (operations.some(op => controls.filter(check => check.operation === op).length > 128))
    holds.push(say("Ask the owner to resolve the engineering exchange limit.",
      "Bitte die Projektverantwortlichen, die Grenze des Entwicklungsaustauschs zu prüfen."));

  const result = { policy:policy.policy, asset, risk, controls, holds, complete:!holds.length,
    actual:diff !== undefined, ...(choice && { decision:choice }) };
  const ref = seal([subject,result]);
  const comparison = diff?.complete && result.complete ?
    comparisonPin(c,row,delivery,policy.stamp,diff.base,diff.head) : undefined;
  if (last && previous?.ref === ref && last.value.comparison === comparison)
    return current() ? { format,...result,ref,canDecide,history:last.value.history } : undefined;
  const at = Date.now();
  const history = last ? [last.value.latest,...last.value.history].filter(item => item.ref !== ref).slice(0,5) : [];
  const latest = { ...result,ref,at,version:row.version };
  if (!current() || !store.append(last?.version ?? 0,{subject,latest,history,comparison},at) || !current()) return;
  return { format,...result,ref,canDecide,history };
}

// Trusted consumers re-resolve first. Empty and incomplete are distinct.
// An enforcing service still supplies the exact engineering binding, checks,
// observations and its own decision. This function cannot issue a decision.
export function operationRequirements(current: Pick<ChangeInventory, "complete" | "ref" | "policy" | "controls">, operation: Operation) {
  if (!current.complete || !operations.includes(operation)) return;
  return {
    format, ref:current.ref, policy:current.policy, operation,
    controls:current.controls.filter(c => c.operation === operation),
  };
}

export function assessedChecks(c: Context, id: string, ref: string, base: string, head: string) {
  const row = c.store.read(id);
  if (!row || !c.current()) return;
  const state = sessionStore<State>(c.cfg, fingerprint([format,c.scope,id])).read()?.value;
  if (!state?.latest.actual || state.latest.ref !== ref || state.latest.version !== row.version) return;
  const policy = changePolicy(c,row.value.form.id,fingerprint);
  const delivery = row.value.delivery && c.deliveries.detail(row.value.delivery);
  if (policy.holds.length || row.value.delivery && !delivery ||
      state.comparison !== comparisonPin(c,row,delivery ? delivery.revision : undefined,policy.stamp,base,head)) return;
  const plan = operationRequirements(state.latest,"tested");
  if (plan && c.current()) return { plan, inventory:state.latest, path:row.value.path, work:row.value.form.id,
    ...(delivery && { delivery:{ id:delivery.id,revision:delivery.revision } }) };
}
