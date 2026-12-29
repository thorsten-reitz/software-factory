// One writer (the assistant holding the exclusive socket). Reuse the
// independently witnessed, compare-and-append checkpoint store. In particular,
// losing a withdrawal or a claimed test cannot restore an old offer.
import type { Config } from "./config.ts";
import type { DeploymentRequest, DeploymentView, Preset, Selection } from "./model-deployment-contract.ts";
import type { Qualification } from "./workbench-registration.ts";
import { sessionStore, supervisedSession } from "./workbench-session-store.ts";

type Decision = { actor: string; at: number; requestId: string };
export type Draft = {
  selection: Selection; summary: Preset; saved: Decision; binding: string; candidate: string;
  test?: Decision & { measurement?: Qualification };
};
export type Activation = Draft & { activated: Decision };
export type Row = {
  deploymentId: string; draft?: Draft; active?: Activation;
  // Once managed, never fall back to the original file after withdrawal.
  managed?: boolean; replaced?: string;
};
type Outcome = Decision & { action: DeploymentRequest["action"]; deploymentId: string; command: string;
  status: NonNullable<DeploymentView["result"]>["status"]; revision?: string };
type Catalogue = { rows: Row[]; outcomes: Outcome[] };

// Bound time to reconstruct the current page and retained request lookups.
// Older decisions remain in their original immutable checkpoints.
const key = (page: number) => "model-deployments/v1/" + page;
export function deploymentStore(cfg: Config) {
  let page = 0;
  while (supervisedSession(cfg, key(page + 1))) page++;
  const store = sessionStore<Catalogue>(cfg, key(page));
  const saved = store.read();
  const state = saved?.value ?? { rows: [], outcomes: [] };
  function commit(outcome: Outcome) {
    state.outcomes = state.outcomes.filter(r => r.requestId !== outcome.requestId);
    state.outcomes.push(outcome);
    if (state.outcomes.length > 256) {
      const index = state.outcomes.findIndex(r => r.status !== "pending");
      if (index >= 0) state.outcomes.splice(index, 1);
    }
    const version = saved?.version ?? 0;
    const ok = version < 16 ? store.append(version, state, outcome.at) :
      sessionStore<Catalogue>(cfg, key(page + 1)).append(0, state, outcome.at);
    if (!ok) throw Error("Deployment decision could not be recorded");
  }
  return { ...state, commit };
}
