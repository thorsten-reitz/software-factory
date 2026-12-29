// A single runner polls each registered PR. Notifications may wake the same
// poller, never supply a result. Readers neither poll nor append evidence.
import { randomUUID } from "node:crypto";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { regular } from "./archive-files.ts";
import { installedPipelineReaders } from "./artefact-channel.ts";
import type { PipelineReaders } from "./artefact-contract.ts";
import { observeArtefacts } from "./artefact-observations.ts";
import { loadArtefacts, saveArtefacts } from "./artefact-store.ts";
import { withCheckGitHub } from "./check-github.ts";
import { readActionChecks, type CheckGet } from "./check-provider.ts";
import { checkScope, registeredChecks, watchId, type CheckScope } from "./check-scope.ts";
import { currentConfig, type Config } from "./config.ts";
import { loadHistory, observeHistory, saveHistory } from "./pr-history.ts";
import { importPrCI, type PrSnapshot, type PrSource } from "./pr-source.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";
import { monitoredPr, watchHost } from "./transition-watch.ts";
import { sessionStore } from "./workbench-session-store.ts";

type Batch = Awaited<ReturnType<typeof readActionChecks>>;
type Pin = { run: string; attempt: string; id?: number };
type State = { binding: string; batch: Batch; pins: Record<string,Pin> };
const store = (s: CheckScope) => sessionStore<State>(s.cfg,s.key);
const marker = (s: CheckScope) => join(s.cfg.dataDir,"checks-" + s.key + ".json");
const same = (a: unknown,b: unknown) => fingerprint([a]) === fingerprint([b]);

// Disposable freshness marker, never authority for a result. Replace it
// before I/O so a stopped runner cannot keep presenting a previous pass.
// Only changed responses consume a witnessed checkpoint.
function mark(s: CheckScope, value: object) {
  const path = marker(s), tmp = path + "." + randomUUID();
  writeFileSync(tmp,JSON.stringify(value),{ flag:"wx",mode:0o600,flush:true });
  renameSync(tmp,path);
  syncDirectory(s.cfg.dataDir);
}
export function checkFreshness(s: CheckScope) {
  try {
    const row:{ binding:string; at:number; version:number; history?:number; artefacts?:number } =
      JSON.parse(regular(marker(s),1024,true).data.toString("utf8"));
    const now = Date.now(), until = row.at + Math.max(120000,3 * s.cfg.pollSeconds * 1000);
    if (row.binding === s.binding && Number.isSafeInteger(row.at) && row.at <= now && now < until)
      return { until,version:row.version,history:row.history,artefacts:row.artefacts };
  } catch { return; }
}
function freshUntil(s: CheckScope, version: number, history?: number, artefacts?: number) {
  const row = checkFreshness(s);
  return row && row.version === version && (history === undefined || row.history === history) &&
    (artefacts === undefined || row.artefacts === artefacts) ? row.until : 0;
}

// Keep the provider attempt across policy edits, reordered matrices and
// temporary removals. Never persist a position-dependent placeholder ID.
function jobKey(job: CheckScope["expected"][number]) {
  return fingerprint([job.workflowId,job.name,job.check.revision]);
}
function pinned(s: CheckScope, previous?: State) {
  return s.expected.map(job => {
    const pin = previous?.pins[jobKey(job)];
    if (!pin) return job;
    return { ...job, id:pin.id ?? job.id, check:{ ...job.check, run:pin.run, attempt:pin.attempt } };
  });
}

function view(s: CheckScope, supplied?: Batch): PrSnapshot {
  const { change, watch:{ execution,origin }, requirements, builder, effect, local } = s;
  const last = supplied ? undefined : store(s).read();
  const data = supplied ?? (last?.value.binding === s.binding && freshUntil(s,last.version) ? last.value.batch : undefined);
  const ci = (data?.ci ?? pinned(s,last?.value)).map((item,i) => ({
    name:item.name, check:item.check, type:item.type, id:item.id, steps:s.expected[i].steps,
  }));
  const checks = [...local.map(o => o.check), ...ci.map(c => c.check)];
  return { context:{ change,execution,checks,actor:origin.actor,policy:origin.policy,effect,builder },
    requirements, ci, rows:data?.rows ?? "unavailable", unavailable:data?.unavailable, stale:data?.stale,
    originals:new Map(local.map(o => [o.check.control,o])) };
}

// A grant covers this exact issue, specification, PR, delivery and their
// original receipts. #250 independently rechecks each workspace and session.
function source(cfg: Config, id: string, scope: CheckScope, supplied?: Batch): PrSource {
  const { watch, actor, binding, change } = scope;
  const enrolled = fingerprint(scope.cfg.checkEvidence);
  function granted(login: string) {
    return watch.expiresAt > Date.now() && watch.readers.includes(login) &&
      same(currentConfig(cfg).checkEvidence,scope.cfg.checkEvidence) && enrolled === fingerprint(scope.cfg.checkEvidence);
  }
  return {
    actor, load:() => currentConfig(cfg), decide:() => undefined,
    artefacts(login) {
      if (!watch.pipeline || !watch.history || !granted(login)) return;
      const now = checkScope(cfg,id);
      if (now?.binding !== binding) return;
      return loadArtefacts(now,this,login,version => {
        const current = store(now).read();
        return current ? freshUntil(now,current.version,undefined,version) : 0;
      });
    },
    history(login) {
      if (!watch.history) return;
      const now = checkScope(cfg,id);
      if (now?.binding !== binding || !now.watch.history || !granted(login)) return;
      return loadHistory(now,this,login,version => {
        const current = store(now).read();
        return !!current && !!freshUntil(now,current.version,version);
      });
    },
    read() {
      const now = checkScope(cfg,id);
      if (now?.binding === binding) return view(now,supplied);
    },
    permitted(login, subject, control, original) {
      if (!granted(login)) return false;
      if (!original) return same(subject,change) && (!control ||
        scope.local.some(o => o.check.control === control) || scope.expected.some(e => e.check.control === control));
      if (scope.local.some(o => fingerprint(o) === original.reference)) return true;
      const { check } = original;
      return same(subject,change) && check.kind === "check" && scope.expected.some(e =>
        e.check.control === control && check.producer === e.check.producer && check.source === e.check.source &&
        check.revision === e.check.revision && same(check.execution,e.check.execution));
    },
    visible:login => granted(login),
  };
}

export function installedCheckSource(cfg: Config, repoId: string, pr: number): PrSource | undefined {
  try {
    const id = watchId(repoId,pr), scope = checkScope(cfg,id);
    if (scope) return monitoredPr(source(cfg,id,scope),scope);
  } catch { return; }
}

// Private resolver for the operation service. Never take the subject,
// coverage, reviewers or assessment from an HTTP request.
export function installedTransitionHost(cfg: Config, repoId: string, pr: number) {
  try {
    const id = watchId(repoId,pr), scope = checkScope(cfg,id);
    if (scope) return watchHost(source(cfg,id,scope),scope);
  } catch { return; }
}

async function refresh(cfg: Config, id: string, readers?:PipelineReaders) {
  const s = checkScope(cfg,id);
  if (!s) return "unavailable";
  const { change, provider, ttlMs, watch:{ origin:{ issue:{ repo,repoId } } } } = s;
  const journal = store(s), before = journal.read();
  const expected = pinned(s,before?.value);
  const current = () => checkScope(cfg,id)?.binding === s.binding;
  const checks = (get: CheckGet) => readActionChecks(change,expected,get,ttlMs);
  const collect = async (get: CheckGet) => {
    if (!s.watch.history) return { batch:await checks(get),history:undefined,artefacts:undefined };
    const result = await observeHistory(s,get,checks);
    const artefacts = s.watch.pipeline && current() ?
      await observeArtefacts(s,result.history.merge,get,provider === "github-actions" ? installedPipelineReaders() : readers) : undefined;
    return { ...result,artefacts };
  };
  mark(s,{});
  let observations: Awaited<ReturnType<typeof collect>>;
  if (provider === "recorded-actions") {
    // Only test deployments reach this branch. No credential or transport.
    const bytes = regular(join(s.cfg.dataDir,"recorded-actions-" + id + ".json"),16 * 1024 * 1024,true).data;
    const responses = JSON.parse(bytes.toString("utf8"));
    observations = await collect(async path => {
      if (!Object.hasOwn(responses,path)) throw Error("Unrecorded read");
      return responses[path];
    });
  } else {
    observations = await withCheckGitHub(s.cfg,repo,current,collect,repoId);
  }
  if (!current()) return "unavailable";
  const { batch,history } = observations;
  const pins = { ...before?.value.pins };
  for (const [index,{ check:{ run,attempt },id }] of batch.ci.entries()) {
    if (run !== "pending") pins[jobKey(expected[index])] = {
      run,attempt,...(id !== Number.MAX_SAFE_INTEGER - index && { id }),
    };
  }
  const next = { binding:s.binding, batch, pins };
  let version = before?.version ?? 0;
  // Remember the latest attempt even if the corresponding job is absent
  // or the receipt append is interrupted. Never resubmit provider work.
  if (!same(before?.value,next)) {
    if (!journal.append(version,next,Date.now())) return "unavailable";
    version++;
  }
  const receiver = source(cfg,id,s,batch);
  const result = batch.rows.length ? importPrCI(receiver) : "empty";
  if (result === "held" || !current() || journal.read()?.version !== version) return "unavailable";
  const saved = history && saveHistory(s,receiver,history);
  if (history && (!saved || !current())) return "unavailable";
  const artefacts = observations.artefacts && saveArtefacts(s,observations.artefacts);
  if (observations.artefacts && (!artefacts || !current())) return "unavailable";
  mark(s,{ binding:s.binding,version,history:saved,artefacts,at:Date.now() });
  if (s.watch.pipeline && (!history || history.merge.state === "merged" && !artefacts)) return "unavailable";
  if (history?.merge.state === "unavailable" || history?.reviews.status === "unavailable") return "unavailable";
  return batch.unavailable.length ? "unavailable" : result;
}

const active = new Set<string>();
export async function pollOriginalChecks(cfg: Config, readers?:PipelineReaders) {
  if (active.has(cfg.dataDir)) return "busy";
  active.add(cfg.dataDir);
  try {
    const registry = registeredChecks(currentConfig(cfg));
    if (!registry) return "unavailable";
    let status = "ready";
    for (const id of registry.watches.keys()) {
      try {
        const result = await refresh(cfg,id,readers);
        if (result === "unavailable" || result === "conflict") status = result;
      } catch { status = "unavailable"; }
    }
    return status;
  } catch { return "unavailable"; }
  finally { active.delete(cfg.dataDir); }
}
