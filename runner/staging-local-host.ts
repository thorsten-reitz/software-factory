// Isolated synthetic installation for #287. Use the actual workspace, queue,
// admission, history and archive formats. No process, network or ambient identity.
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activateWorkspace, activeWorkspace, previewWorkspace } from "../admin/workspace-store.ts";
import { historyStatus, initializeHistory } from "./action-history.ts";
import { legacyIssueGate } from "./agent-gate.ts";
import { maxArchive } from "./archive-envelope.ts";
import { regular } from "./archive-files.ts";
import { isPaused, type Config } from "./config.ts";
import { heldUntil, holdFile } from "./control.ts";
import { handoverInventory, handoverStatus, reserveHandover, settleHandover } from "./handover-store.ts";
import { getState, setState } from "./issues.ts";
import { markReady } from "./jobs.ts";
import { fingerprint } from "./security-action-storage.ts";
import { SessionStore } from "./sessions.ts";
import type { StagingCommand, StagingReceipt, StagingState } from "./staging-contract.ts";
import { captureSupervisedBackup, restoreSupervisedBackup } from "./supervised-backup.ts";
import { legacyDowngrade, legacyImages, supervisedImages, type ImageSet } from "./supervised-compatibility.ts";
import { imageFixture } from "./supervised-compatibility-fixture.ts";
import { queue } from "./supervised-queue.ts";
import { sessionStore } from "./workbench-session-store.ts";

const save = (file: string, data: string | Buffer) =>
  writeFileSync(file,data,{mode:0o600,flag:"wx",flush:true});
const json = (file: string) => JSON.parse(regular(file,65536,true).data.toString("utf8"));
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Synthetic installation held");
}

function complete(cfg: Config, repo: string, issue: number, imageDigest: string) {
  const store = new SessionStore(cfg.dataDir);
  const s = store.create({repo,issue,phase:"check",role:"check",originalMode:"new",
    driver:"recording",model:"recording",effort:"low"},"Check two synthetic road loops.");
  const {sessionId} = s, attempt = "check-" + issue;
  store.recordAttempt(sessionId,{schemaVersion:1,sessionId,attempt,cliVersion:"recording",imageDigest,
    startedAt:s.createdAt,outcome:"running"},"Synthetic input");
  store.finishAttempt(sessionId,attempt,"completed",new Date().toISOString());
  store.update(sessionId,{status:"completed"});
  setState(cfg,repo,issue,{lastSession:sessionId});
}

const approval = (cfg: Config) => sessionStore(cfg,"staging-approval");
function seed(cfg: Config, command: StagingCommand, legacy: string) {
  const {profile:p,owner} = command;
  mkdirSync(cfg.dataDir,{mode:0o700});
  initializeHistory(cfg);
  const draft = {
    organisation:{id:"offline",name:"Local recording",defaults:{language:"en",theme:"light"}},
    offerings:[], projects:[{id:p.project,name:"Synthetic",offerings:[],repositories:[p.repo]}],
    memberships:[{login:"operator",project:p.project,role:"owner"}],
  };
  const plan = previewWorkspace(cfg,{draft});
  activateWorkspace(cfg,{draft},plan.approval,"LOCAL-1","operator");
  markReady(cfg,p.repo,42,"check","new");
  markReady(cfg,legacy,43,"check","new");
  complete(cfg,p.repo,41,p.baseline.job.digest);
  save(join(cfg.dataDir,"result.json"),JSON.stringify({issue:41,components:2}));
  const pin = fingerprint([owner,"specification"]), request = fingerprint([owner,"issue"]);
  check(reserveHandover(cfg,{repo:p.repo,pin,request,existing:[41],path:"features/PROJ-42-loops/spec.md"}));
  check(settleHandover(cfg,p.repo,request,{repo:p.repo,repoId:"recording",type:"issue",number:42,sourceId:"held"}));
  check(approval(cfg).append(0,{scope:owner,actor:"reviewer",policy:p.policy,subject:pin},Date.now()));
}

function snapshot(cfg: Config, repo: string, legacy: string): StagingState {
  const store = new SessionStore(cfg.dataDir), {sessions,invalid} = store.list();
  const prior = store.load(getState(cfg,repo,41).lastSession!);
  const attempts = store.attempts(prior), history = historyStatus(cfg);
  const authorisation = approval(cfg).read();
  const jobs = queue(cfg), waiting = getState(cfg,repo,42);
  check(!invalid.length && sessions.every(s => s.status === "completed") &&
    prior.repo === repo && prior.issue === 41 && attempts.length === 1 && attempts[0].outcome === "completed" &&
    authorisation && waiting.ready && !waiting.active && handoverStatus(cfg,repo,42) === "held" &&
    history.status === "verified" && !history.pending && !history.due);
  const pickups = (name:string, issue:number) => sessions.filter(s => s.repo === name && s.issue === issue)
    .reduce((n,s) => n + store.attempts(s).length,0);
  return {
    queue:fingerprint([waiting,jobs.version,jobs.jobs,jobs.routes]), reservations:handoverInventory(cfg,repo).binding,
    reports:fingerprint(json(join(cfg.dataDir,"result.json"))), sessions:fingerprint([prior,attempts]),
    approvals:fingerprint(authorisation), grants:fingerprint(activeWorkspace(cfg)),
    witness:fingerprint(json(join(cfg.dataDir,"action-position"))),
    protectedPickups:pickups(repo,42) + jobs.jobs.filter(j => j.started).length, legacyPickups:pickups(legacy,43),
  };
}

// Keep component observations distinct from the request's manifests. Only the
// local recording uses these simulated service slots and synthetic build IDs.
function install(root:string, images:ImageSet) {
  mkdirSync(root,{mode:0o700});
  for (const role of ["runner","admin","job"] as const) save(join(root,role),JSON.stringify(images[role]));
}
function inventory(root:string):ImageSet {
  return {runner:json(join(root,"runner")),admin:json(join(root,"admin")),job:json(join(root,"job"))};
}

export function localOperation(root:string, command:StagingCommand, backup?:string):Partial<StagingReceipt> {
  const {profile:p,step,owner} = command;
  const repo = p.repo, legacy = "legacy-demo/eligible";
  const cfg = {
    dataDir:join(root,"data"),repos:[repo,legacy],paused:{[repo]:{by:"operator"}},
    agentExecution:{deployment:"staging",target:p.target,mandates:[]},
    securityProfiles:{mode:"foss",requiredSources:{[repo.split("/")[0].toLowerCase()]:"protected"}},
  } as Config;
  const registry = join(root,"registry"), baseline = join(root,"baseline"), next = join(root,"candidate");
  const restored = join(root,"restored"), archive = join(root,"snapshot"), key = join(root,"temporary");
  const bindings = {policy:p.policy,grants:fingerprint([repo,owner]),credentials:fingerprint(["offline",owner])};
  const recovery = {load:() => cfg,registry,inspect:() => ({...bindings,fenced:!!heldUntil(cfg)})};
  if (step === "provision") {
    mkdirSync(registry,{mode:0o700});
    save(join(registry,"bindings.json"),JSON.stringify(bindings));
    seed(cfg,command,legacy);
    install(baseline,imageFixture(p.baseline.runner.version).installed);
    return {images:inventory(baseline),state:snapshot(cfg,repo,legacy)};
  }
  if (step === "hold") save(holdFile(cfg),JSON.stringify({until:new Date(p.expiresAt).toISOString()}));
  check(heldUntil(cfg));
  const state = snapshot(cfg,repo,legacy);
  if (step === "hold" || step === "drain")
    return {held:true,state,drained:step === "drain" && state.protectedPickups === 0};
  if (step === "backup") {
    const rsa = generateKeyPairSync("rsa",{modulusLength:3072}), ed = generateKeyPairSync("ed25519");
    const copy = captureSupervisedBackup(recovery,{
      recipient:Buffer.from(rsa.publicKey.export({format:"pem",type:"spki"})),
      signing:Buffer.from(ed.privateKey.export({format:"pem",type:"pkcs8"})),
    });
    // The disposable key never enters the installation, archive or journal.
    save(key,JSON.stringify({identity:rsa.privateKey.export({format:"pem",type:"pkcs8"}),
      verifier:ed.publicKey.export({format:"pem",type:"spki"})}));
    save(archive,copy.archive);
    return {held:true,state,backup:copy.reference,backupSequence:copy.sequence};
  }
  if (step === "upgrade") {
    check(legacyImages({reviewed:p.baseline,installed:inventory(baseline)}));
    install(next,imageFixture("v0.7.0").installed);
    return {held:true,state,images:inventory(next)};
  }
  const candidate = inventory(next);
  check(supervisedImages({reviewed:p.candidate,installed:candidate}));
  if (step === "restart") install(join(root,"running"),candidate);
  const running = inventory(join(root,"running"));
  check(supervisedImages({reviewed:p.candidate,installed:running}));
  if (step === "restart" || step === "observe") return {held:true,state,images:running};
  if (step === "restore") {
    check(backup);
    const keys = json(key);
    const result = restoreSupervisedBackup(recovery,regular(archive,maxArchive,true).data,
      {identity:Buffer.from(keys.identity),verifier:Buffer.from(keys.verifier)},backup,restored);
    const dataDir = join(restored,"data");
    check(result.status === "held" && !result.running && !result.unknown &&
      readdirSync(join(dataDir,".activation")).length === 0);
    return {held:true,state:snapshot({...cfg,dataDir},repo,legacy),restored:backup,
      backupSequence:result.sequence,pruned:result.pruned,running:result.running,unknown:result.unknown};
  }
  check(step === "rollback" || step === "legacy");
  const back = join(root,"rolled-back");
  if (step === "rollback") {
    const original = inventory(baseline);
    check(legacyDowngrade(cfg,repo,{reviewed:p.baseline,installed:original}));
    install(back,original);
  }
  const images = inventory(back);
  check(legacyDowngrade(cfg,repo,{reviewed:p.baseline,installed:images}));
  if (step === "legacy") {
    // Only the fixed offline receiver may resume. The protected repository
    // retains both its repository pause and an independent policy barrier.
    const {ready,active} = getState(cfg,legacy,43);
    check(state.legacyPickups === 0 && ready?.phase === "check" && ready.mode === "new" && !active && !isPaused(cfg,legacy) &&
      legacyIssueGate(cfg,legacy,43).allowed);
    unlinkSync(holdFile(cfg));
    complete(cfg,legacy,43,images.job.digest);
  }
  return {images,state:snapshot(cfg,repo,legacy),held:!!heldUntil(cfg),paused:isPaused(cfg,repo),
    denied:legacyIssueGate(cfg,repo,42).reason === "policy"};
}
