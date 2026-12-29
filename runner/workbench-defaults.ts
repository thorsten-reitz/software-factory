// Only the assistant poller commits these decisions. A preference grants
// no authority and participates in neither session nor disclosure identity.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { uuid } from "../admin/workspace-contribution-store.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { currentConfig, type Config } from "./config.ts";
import { fingerprint } from "./security-action-storage.ts";
import { defaultRequests, defaultScope, ownerScope, type DefaultView } from "./workbench-defaults-inbox.ts";
import { sessionStore, supervisedSession } from "./workbench-session-store.ts";

type Result = NonNullable<DefaultView["result"]>;
type Receipt = Result & { at: number; scope: string; actor: string; policy: string; evidence: string };
type State = { choice?: string; changed?: string; receipts: Receipt[] };

// Keep the latest read bounded, with earlier decisions available for
// idempotent replay. A lost or damaged checkpoint must never look like Clear.
function journal(cfg: Config, scope: string) {
  const key = (n: number) => "workbench-default/v1/" + scope + "/" + n;
  let page = 0;
  while (supervisedSession(cfg, key(page + 1))) page++;
  const store = sessionStore<State>(cfg, key(page));
  const saved = store.read();
  const state = saved?.value ?? { receipts: [] };
  const expected = (policy: string) => fingerprint([policy, state.changed]);
  function find(id: string) {
    for (let i = page; i >= 0; i--) {
      const row = i === page ? state : sessionStore<State>(cfg, key(i)).read()!.value;
      const receipt = row.receipts.find(r => r.requestId === id);
      if (receipt) return receipt;
    }
  }
  function commit(receipt: Receipt, choice: string | null) {
    const full = state.receipts.length >= 16;
    const next: State = { ...state, receipts: [...(full ? [] : state.receipts), receipt] };
    if (receipt.status === "saved" || receipt.status === "cleared") {
      next.changed = receipt.requestId;
      next.choice = choice ?? undefined;
    }
    const writer = full ? sessionStore<State>(cfg, key(page + 1)) : store;
    if (!writer.append(full ? 0 : saved?.version ?? 0, next, receipt.at)) throw Error("Default decision unavailable");
  }
  return { choice: state.choice, expected, find, commit };
}

// Keep a removed activation's opaque reference. Replacing it implicitly
// with another eligible route would change where the contributor sends data.
export function projectDefault(snapshot: Config, project: string) {
  const cfg = currentConfig(snapshot);
  const context = defaultScope(cfg, project, activeWorkspace(cfg).revision);
  if (!context) throw Error("Project unavailable");
  const { choice, expected } = journal(cfg, context.scope);
  return { choice, expected: expected(context.policy) };
}

export function defaultInbox(load: () => Config, eligible: (actor: string, project: string) => string[]) {
  const live = () => currentConfig(load());
  function view(actor: string, project: string, requestId?: string): (DefaultView & { selected?: string }) | undefined {
    if (requestId !== undefined && !uuid(requestId)) return;
    const cfg = live(), owner = ownerScope(cfg, project, actor);
    if (!owner) return;
    const state = journal(cfg, owner.scope);
    const receipt = requestId && state.find(requestId);
    const result = receipt && receipt.actor === fingerprint(actor) ?
      { requestId: receipt.requestId, status: receipt.status } : undefined;
    if (ownerScope(live(), project, actor)?.policy !== owner.policy) return;
    return { expected: state.expected(owner.policy), configured: !!state.choice, selected: state.choice, result };
  }
  function tick() {
    defaultRequests.tick(live, (cfg, { actor, scope, request }, expired) => {
      const { project, requestId, expected, choice } = request;
      const state = journal(cfg, scope);
      if (state.find(requestId)) return;
      const context = ownerScope(cfg, project, actor);
      function decide(): Result["status"] {
        if (!context) return "denied";
        if (expired || context.scope !== scope || state.expected(context.policy) !== expected) return "stale";
        // Clear remains available even when no deployments qualify.
        if (choice === null) return "cleared";
        try { return eligible(actor, project).includes(choice) ? "saved" : "unavailable"; }
        catch { return "unavailable"; }
      }
      let status = decide();
      const fresh = live(), current = ownerScope(fresh, project, actor);
      if (fresh.dataDir !== cfg.dataDir || lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false }))
        throw Error("Factory changed");
      if (!current) status = "denied";
      else if (current.policy !== context?.policy) status = "stale";
      const policy = current?.policy ?? fingerprint(["owner-denied", scope, activeWorkspace(fresh).revision]);
      state.commit({ at: Date.now(), scope, actor: fingerprint(actor), requestId, status,
        policy, evidence: fingerprint(request) }, choice);
    });
  }
  return { view, tick };
}
