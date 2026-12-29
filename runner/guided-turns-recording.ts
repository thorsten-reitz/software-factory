// Disposable private doubles. The model proposes read-only operations. A
// separate receiver creates a fresh synthetic issue, phase attempts and CI
// for the same retained-evidence verifier used by the #233 CLI.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { recordCiWait } from "./ci.ts";
import type { Config } from "./config.ts";
import type { LegacyHost } from "./guided-turns-legacy.ts";
import { setState } from "./issues.ts";
import type { RehearsalSource } from "./rehearsal-evidence.ts";
import { roleFor } from "./recovery.ts";
import { fingerprint } from "./security-action-storage.ts";
import { SessionStore } from "./sessions.ts";
import { modelAdapter } from "./workbench-model.ts";
import { prompts } from "./workbench-release-pilot.ts";
import { requireRelease as check } from "./workbench-release.ts";

export function recordingModel(target:string) {
  return modelAdapter(() => ({
    registration:{version:1,deployment:"staging",target,provider:"synthetic",model:"recording",revision:"guided-v1",
      routes:{model:{destination:"recording",audience:"engine-team"},source:{destination:"host",audience:"engine-team"}}},
    limits:{maxRequestBytes:8192,maxResponseBytes:65536,maxOutputTokens:512,timeoutMs:30000},
    tools:["read","search"],encode:messages => JSON.stringify({messages}),
    async send(bytes) {
      const {messages} = JSON.parse(Buffer.from(bytes).toString());
      const {instruction,passages} = JSON.parse(messages.at(-1).content);
      const i = prompts.indexOf(instruction),usage = {input:20,output:15};
      check(i >= 0);
      if (!passages.length) return {result:{text:"",usage,proposal:i < 2 ?
        {name:"read",resource:i ? "coverage" : "ends"} : {name:"search",query:"match"}}};
      const answer = ["Match each road end to a neighbouring endpoint within one metre.",
        "Yes. Local endpoint checks cannot detect two disconnected loops.",
        "Count connected components with graph traversal separately from endpoint matching.",
        "Distinguish the tolerance for matching endpoints from global connectivity."][i];
      const hunks = [{start:0,end:16,before:"Match endpoints.",after:"Match endpoints within one metre."},
        {start:17,end:36,before:"Check connectivity.",after:"Count connected components."}];
      const citations = passages.map((p:{key:string}) => p.key);
      return {result:{usage,text:JSON.stringify({text:answer,citations,...i === 3 && {hunks}})}};
    },
  }));
}

export function recordingLegacy(source:RehearsalSource, dataDir:string):LegacyHost {
  check(source.recording);
  mkdirSync(dataDir,{mode:0o700});
  const repo = source.guidance?.legacyRepo ?? source.repo, issue = 32, pr = 33, repoId = 123, actorId = 125, runnerId = 126;
  const head = source.legacyHead ?? fingerprint(["head",source.run]).slice(0,40);
  const title = "Disposable connectivity test",body = "Report the number of connected components in two loops.";
  const cfg = {dataDir,repos:[repo],enforcePolicies:true,
    agentExecution:{deployment:"staging",target:source.target,mandates:[]}} as Config;
  const rows = new Map<string,unknown>();
  async function submit(key:string) {
    check(rows.size === 0 && /^[a-f0-9]{64}$/.test(key));
    const start = Math.floor(Date.now()/1000)*1000;
    const iso = (ms:number) => new Date(start+ms).toISOString();
    const store = new SessionStore(dataDir);
    const phases = (["check","build","accept"] as const).map((phase,i) => {
      const {sessionId} = store.create({repo,issue,phase,role:roleFor(phase),driver:"claude-code",
        model:"synthetic",effort:"default",originalMode:"new"},body);
      const attempt = "recording-"+phase, startedAt = iso(i*100+1), endedAt = iso(i*100+50);
      store.recordAttempt(sessionId,{schemaVersion:1,sessionId,attempt,outcome:"running",
        cliVersion:"recording",imageDigest:source.images.reviewed.job.digest,startedAt},"Recording");
      store.finishAttempt(sessionId,attempt,"completed",endedAt);
      store.update(sessionId,{status:"completed",branch:"factory/"+issue,...i && {headSha:head}});
      const buildCheck = i === 1 ? {result:"passed",sha:head,at:endedAt} : undefined;
      const acceptance = i === 2 ? {decision:"passed",sha:head} : undefined;
      const dir = store.path(sessionId);
      if (buildCheck) writeFileSync(join(dir,"evidence","verify.json"),JSON.stringify({sha:head,ok:true}));
      writeFileSync(join(dir,"attempts",attempt,"facts.json"),JSON.stringify({reason:"exit 0",buildCheck,
        ...i && {pr:"https://github.com/"+repo+"/pull/"+pr}}));
      return {repo,issue,phase,sessionId,attempt,startedAt,endedAt,buildCheck,acceptance,
        status:["approved","accepting","review"][i],exitCode:0};
    });
    const ci = {sha:head,since:iso(150),result:"green" as const,at:iso(400)};
    setState(cfg,repo,issue,{scenarios:{sessionId:phases[0].sessionId,revision:key},
      verification:phases[1].sessionId,lastSession:phases[2].sessionId,ci});
    writeFileSync(join(dataDir,"metrics.jsonl"),phases.map(p => JSON.stringify(p)).join("\n")+"\n");
    recordCiWait(cfg,repo,issue,ci,"green",Date.parse(ci.at),"required");
    const repository = {id:repoId,full_name:repo,default_branch:"main"};
    const pull = {number:pr,state:"open",merged:false,draft:false,base:{repo:repository,ref:"main",sha:source.candidate},
      head:{repo:repository,ref:"factory/"+issue,sha:head}};
    const name = "required-tests";
    rows.set("pulls?state=open&head="+encodeURIComponent(repo.split("/")[0]+":factory/"+issue)+"&per_page=100",[pull]);
    rows.set("pulls/"+pr,pull);
    rows.set("issues/"+issue,{id:142,number:issue,title,body,user:{id:actorId},created_at:iso(0),
      state:"open",labels:[{name:"factory:review"}]});
    rows.set("issues/"+issue+"/events?per_page=100",["factory:new","factory:review"].map((name,i) =>
      ({id:10+i,event:"labeled",actor:{id:runnerId},label:{name},created_at:iso(i*1000)})));
    rows.set("branches/main",{name:"main",protection:{required_status_checks:{contexts:[name]}}});
    rows.set("rules/branches/main?per_page=100",[]);
    rows.set("commits/"+head+"/check-runs?filter=latest&per_page=100",{total_count:1,check_runs:[
      {id:760,app:{id:45,slug:"github-actions"},name,head_sha:head,completed_at:iso(300),status:"completed",conclusion:"success"},
    ]});
    return issue;
  }
  return {snapshot:cfg,repo,repoId,runnerId,
    publisher:{identity:"recording-publisher",actorId,content:fingerprint([title,body]),submit},
    observer:{identity:"recording-observer",async read(path) {
      const body = structuredClone(rows.get(path));
      const visible = Array.isArray(body) && path.includes("/events?") ?
        body.filter(e => Date.parse(e.created_at) <= Date.now()) : body;
      return {complete:rows.has(path),body:visible};
    }}};
}
