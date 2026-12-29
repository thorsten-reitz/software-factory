// Private assistant-side editor. The browser names an approved preset and
// a base revision. All authority and all transport details are resolved here.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { currentConfig, type Config } from "./config.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { isLiveIonos } from "./ionos-model.ts";
import { deploymentCatalogue, selectionOf, type CatalogueOptions } from "./model-deployment-catalogue.ts";
import { parseDeploymentRequest, type DeploymentRequest, type DeploymentView, type Revision } from "./model-deployment-contract.ts";
import { measurementPreview, measureDeployment } from "./model-deployment-measure.ts";
import { deploymentStore, type Activation, type Draft, type Row } from "./model-deployment-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { modelAdapter } from "./workbench-model.ts";
import { registeredModels, type ReviewedTest } from "./workbench-registration.ts";
import { assistanceStatus } from "./workbench-routing.ts";

type Options = CatalogueOptions & { load: () => Config; measure?: typeof measureDeployment };
type Catalogue = ReturnType<typeof deploymentCatalogue>;
type Resolved = NonNullable<ReturnType<Catalogue["resolve"]>>;
type Store = ReturnType<typeof deploymentStore>;
type Legacy = Catalogue["legacy"]["rows"][number];
type Status = NonNullable<DeploymentView["result"]>["status"];
type Stamp = { actor: string; at: number };
const stamp = ({ actor, at }: Stamp) => ({ actor, at });
const preview = measurementPreview();
const askPreview = measurementPreview(true);
const revision = (d: Activation) => fingerprint(["activation/v1", d.candidate, d.test, d.activated]);
const activeId = (row: Legacy) => row.provider.registration.revision;
const operator = (cfg: Config, actor: string) => typeof actor === "string" && GITHUB_LOGIN.test(actor) &&
  cfg.admin?.users.some(u => u.toLowerCase() === actor);

function approved(d: Draft, binding: Resolved, now: number) {
  const q = d.test?.measurement;
  return !!q && q.expiresAt === binding.expiresAt && binding.verify(q, d.candidate, now);
}

function resolve(cat: Catalogue, id: string, draft?: Draft) {
  if (!draft || cat.legacy.ambiguous.has(id)) return;
  const binding = cat.resolve(id, draft.selection);
  if (binding && binding.bindingId === draft.binding) return binding;
}

// Only this staging route supports the bounded synthetic suite. Re-evaluate
// host opt-in and installation identity before every measured disclosure.
function canTest(cfg: Config, binding: Resolved) {
  const { registration } = binding.provider;
  return cfg.agentExecution?.deployment === "staging" && cfg.agentExecution.target === registration.target &&
    registration.deployment === "staging" && registration.routes.model?.audience === "engine-team" &&
    assistanceStatus(cfg, () => registration).mode === "live";
}

function currentRows(state: Store, catalogue: Catalogue) {
  const rows = new Map(state.rows.map(r => [r.deploymentId, r]));
  for (const { deployment: { deploymentId } } of catalogue.legacy.rows)
    if (!rows.has(deploymentId)) rows.set(deploymentId, { deploymentId });
  return [...rows.values()].map(row => {
    const { deploymentId, active } = row;
    const old = catalogue.legacy.rows.find(r => r.deployment.deploymentId === deploymentId);
    const conflict = catalogue.legacy.ambiguous.has(deploymentId) ||
      !!(row.managed && old && activeId(old) !== row.replaced);
    const expected = fingerprint([row, old && activeId(old), conflict]);
    return { row, expected, legacy: row.managed ? undefined : old, conflict,
      binding: conflict ? undefined : resolve(catalogue, deploymentId, active) };
  });
}

function describe(d: Draft, status: Revision["status"], consent?: string): Revision {
  const { selection, summary, saved, test } = d;
  const q = test?.measurement;
  const askOnly = summary.provider === "ionos";
  const capability = status === "active" ? "tested" : status === "testing" ? "declared" : status;
  return { selection, summary, saved: stamp(saved), revision: d.candidate, status,
    ask: capability, edit: askOnly ? "unavailable" : capability, consent, tested: test && stamp(test),
    ...(askOnly && { preview: askPreview }),
    ...(q?.suite === "ionos-ask/v1" && { evidenceMode: q.mode,
      askUsage: { calls: q.calls, input: q.ask.input, output: q.ask.output, testedAt: q.testedAt } }),
    testRef: test && (q?.suite === "ionos-ask/v1" ? fingerprint([test.requestId, q]) :
      fingerprint([test.requestId, q?.ask.receipt, q?.edit.receipt])), expiresAt: q?.expiresAt };
}

export function deploymentRegistry(options: Options) {
  const now = options.now ?? Date.now;
  let draining = false;
  const running = new Set<string>();
  function read() {
    const cfg = currentConfig(options.load());
    if (lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) throw Error("Fenced");
    const at = now();
    const store = deploymentStore(cfg);
    const catalogue = deploymentCatalogue(options, at);
    return { cfg, at, store, catalogue, entries: currentRows(store, catalogue) };
  }

  // registeredModels calls this resolver at selection, preparation and the
  // final synchronous dispatch boundary, including for legacy registrations.
  const models = registeredModels(() => {
    const { at, catalogue, entries } = read();
    let rejected = catalogue.rejected;
    const rows = [];
    for (const { row, legacy, binding } of entries) {
      if (legacy) rows.push(legacy);
      if (!row.active) continue;
      if (!binding || !approved(row.active, binding, at)) { rejected++; continue; }
      binding.provider.registration.revision = revision(row.active);
      const { operator, locations } = binding.summary;
      rows.push({ provider: binding.provider, deployment: binding.deployment, placement: { operator, locations } });
    }
    return { rows, rejected, reason: rows.length ? "ready" :
      catalogue.legacy.reason === "credential" ? "credential" : rejected ? "qualification" : "registration" };
  });

  function draftInfo(cfg: Config, at: number, entry: ReturnType<typeof currentRows>[number], catalogue: Catalogue) {
    const { row, conflict, expected } = entry;
    const d = row.draft;
    if (!d) return;
    const binding = !conflict && resolve(catalogue, row.deploymentId, d);
    if (!binding) return describe(d, "unavailable");
    if (d.test && running.has(d.test.requestId)) return describe(d, "testing");
    const payload = binding.deployment.provider === "ionos" ? askPreview : preview;
    const consent = canTest(cfg, binding) ? fingerprint(["test/v1", expected, d.candidate, payload,
      binding.provider.limits, binding.accountRevision, cfg.workbenchAssistant]) : undefined;
    if (approved(d, binding, at)) return describe(d, "tested", consent);
    return describe(d, d.test ? "failed" : "declared", consent);
  }

  function view(actor: string, requestId?: string): DeploymentView | undefined {
    if (!operator(options.load(), actor)) return;
    const { cfg, at, store, catalogue, entries } = read();
    if (!operator(cfg, actor)) return;
    const saved = store.outcomes.find(o => o.actor === actor && o.requestId === requestId);
    const result = saved && { requestId: saved.requestId, status:
      saved.status === "pending" && !running.has(saved.requestId) ? "unavailable" as const : saved.status };
    let rejected = catalogue.rejected;
    const deployments = entries.map(entry => {
      const { row, expected, legacy, binding } = entry;
      let active: Revision | undefined;
      if (legacy) {
        const selection = selectionOf(legacy);
        const summary = catalogue.presets.find(p => p.id === selection.preset)!;
        active = { revision: activeId(legacy), selection, summary, status: "active", ask: "tested", edit: "tested",
          testRef: fingerprint(legacy.qualification), expiresAt: legacy.qualification.expiresAt };
      } else if (row.active) {
        const valid = binding && approved(row.active, binding, at);
        if (!valid) rejected++;
        active = { ...describe(row.active, valid ? "active" : "unavailable"),
          activated: stamp(row.active.activated), revision: revision(row.active) };
      }
      return { deploymentId: row.deploymentId, expected, active, draft: draftInfo(cfg, at, entry, catalogue) };
    });
    return structuredClone({ deployments, preview, presets: catalogue.presets, rejected, result });
  }

  async function apply(actor: string, request: DeploymentRequest, expired = false) {
    const r = parseDeploymentRequest(request);
    if (draining || !r || !operator(options.load(), actor)) return;
    const { deploymentId, requestId, action } = r;
    const { at, cfg, store, entries, catalogue } = read();
    if (!operator(cfg, actor) || store.outcomes.some(o => o.requestId === requestId)) return;
    const decision = { actor, at, requestId };
    const receipt = { ...decision, action, deploymentId, command: fingerprint(r) };
    const record = (status: Status, rev?: string) => store.commit({ ...receipt, status, revision: rev });
    const entry = entries.find(x => x.row.deploymentId === deploymentId);
    if (expired || r.expected !== (entry?.expected ?? "new")) return record("stale");
    const row: Row = entry?.row ?? { deploymentId };
    const track = () => { if (!store.rows.includes(row)) store.rows.push(row); };
    const takeOver = () => {
      if (entry?.legacy) row.replaced = activeId(entry.legacy);
      row.managed = true;
      track();
    };
    if (action === "deactivate") {
      if (!row.active && !entry?.legacy) return record("unavailable");
      if (!row.draft) {
        const selection = row.active?.selection ?? selectionOf(entry!.legacy!);
        const binding = catalogue.resolve(deploymentId, selection);
        if (binding) row.draft = draft(binding, selection, decision);
      }
      const rev = row.active ? revision(row.active) : activeId(entry!.legacy!);
      delete row.active;
      takeOver();
      return record("deactivated", rev);
    }
    if (entry?.conflict || catalogue.legacy.ambiguous.has(deploymentId)) return record("unavailable");
    if (r.action === "save") {
      const binding = catalogue.resolve(deploymentId, r.selection);
      if (!binding || !entry && entries.length >= 64) return record("unavailable");
      row.draft = draft(binding, r.selection, decision);
      track();
      return record("saved", row.draft.candidate);
    }
    const d = row.draft;
    const binding = resolve(catalogue, deploymentId, d);
    if (!entry || !d || !binding) return record("unavailable");
    if (r.action === "activate") {
      if (!approved(d, binding, at) || !canTest(cfg, binding)) return record("unavailable");
      row.active = { ...d, activated: decision };
      delete row.draft;
      takeOver();
      return record("activated", revision(row.active));
    }
    if (r.action !== "test" || draftInfo(cfg, at, entry, catalogue)?.consent !== r.consent) return record("stale");
    if (running.size) return record("unavailable");

    // Remove prior evidence before any I/O. Only this process may finish the
    // claimed run. A restart shows an unresolved result and never repeats it.
    d.test = decision;
    const claimed = currentRows(store, catalogue).find(e => e.row === row)!.expected;
    const scope = fingerprint(cfg.workbenchAssistant);
    record("pending", d.candidate);
    running.add(requestId);
    const check = () => {
      const live = read();
      const next = live.entries.find(e => e.row.deploymentId === deploymentId);
      const candidate = next?.row.draft;
      if (draining || !operator(live.cfg, actor) || live.cfg.dataDir !== cfg.dataDir ||
          next?.expected !== claimed || candidate?.candidate !== d.candidate || candidate.test?.requestId !== requestId ||
          !live.cfg.workbenchAssistant || fingerprint(live.cfg.workbenchAssistant) !== scope) return;
      const current = resolve(live.catalogue, deploymentId, candidate);
      if (!current || !canTest(live.cfg, current)) return;
      return { ...live, current, candidate };
    };
    let q: ReviewedTest | undefined;
    try {
      const resolveProvider = () => check()?.current.provider;
      const adapter = modelAdapter(() => {
        const provider = resolveProvider();
        return provider && { ...provider, registration: { ...provider.registration, revision: d.candidate } };
      });
      // A test harness can inject a simulated measurement only for its own
      // loopback preset. A live IONOS test must run the real bound pilot.
      const measure = isLiveIonos(binding.provider)
        ? measureDeployment : options.measure ?? measureDeployment;
      const report = await measure(adapter, d.candidate, () => !!check(), resolveProvider);
      const result = { ...report, reviewer: actor, expiresAt: binding.expiresAt, proof: binding.sign(report) };
      if (report.testedAt >= at && binding.verify(result, d.candidate, now())) q = result;
    } catch { /* A partial, interrupted or refused exercise never qualifies the draft. */ }
    finally { running.delete(requestId); }
    const fresh = check();
    const latest = fresh ?? read();
    if (latest.cfg.dataDir !== cfg.dataDir) return;
    if (fresh && q) fresh.candidate.test!.measurement = q;
    latest.store.commit({ ...receipt, at: latest.at, revision: d.candidate,
      status: !fresh ? "stale" : q ? "tested" : "failed" });
  }
  return { models, view, apply, drain() { draining = true; } };
}

function draft(binding: Resolved, selection: Draft["selection"], saved: Draft["saved"]): Draft {
  return { binding: binding.bindingId, selection, saved, summary: binding.summary,
    candidate: fingerprint(["draft/v1", saved.requestId, binding.bindingId]) };
}

export type DeploymentRegistry = ReturnType<typeof deploymentRegistry>;
