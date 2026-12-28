// Disposable controller recordings. Never write these into a live run.
import { randomUUID } from "node:crypto";
import { rehearsalReceipt, rehearsalSteps, type RehearsalFacts, type RehearsalSource } from "./rehearsal-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";
import { imageFixture } from "./supervised-compatibility-fixture.ts";

type Fixture = Partial<Pick<RehearsalSource,"run"|"actor"|"project"|"generation"|"delivery"|"deliveryRevision"|
  "candidate"|"target"|"repo"|"actors">>;
export function rehearsalFixture(now = Date.now(), options: Fixture = {}): RehearsalSource {
  const images = imageFixture();
  const candidate = options.candidate ?? images.reviewed.runner.commit;
  for (const set of [images.reviewed,images.installed]) for (const component of Object.values(set))
    component.commit = candidate;
  const ref = (id: string) => fingerprint(["simulation",id]);
  const grants = (["provider","repository","publication"] as const).map(scope =>
    ({scope,revision:ref(scope),expiresAt:now+86400000,allowed:true}));
  const source: RehearsalSource = {
    format:"rehearsal-source/v1",run:randomUUID(),actor:"owner",startedAt:now-90000,project:"off-engine",
    generation:randomUUID(),delivery:randomUUID(),deliveryRevision:1,
    actors:{owner:"owner",operator:"owner",consultant:"contributor",reviewer:"author"},
    candidate,target:"off-east",previous:"v0.6.2",previousCommit:"a".repeat(40),images,
    repo:"off-demo/shared",pr:44,head:"b".repeat(40),legacyHead:"d".repeat(40),policy:ref("FOSS:1"),
    specification:ref("spec"),handover:ref("reservation"),checks:["isolation"],grants,
    ...options,recording:true,pins:{},observations:{},
  };
  const answers = ["Match each link end to its node.","A local match cannot establish connectivity.",
    "Count connected components independently.","Separate the two measurements."];
  const reviews = answers.map((answer,i) => ({
    answer,reference:ref("turn-"+i),citations:[{label:i ? "coverage.md" : "endpoints.md",
      text:i ? "Local checks do not measure the whole network." : "The tolerance is one metre."}],
    edits:i === 3 ? [{before:"Match endpoints.",after:"Match within one metre."},
      {before:"Check connectivity.",after:"Count connected components."}] : [],
  }));
  const calls = reviews.flatMap(({reference:run},i) =>
    ["model","source-read","model"].map((operation,j) => ({
      operation,run,at:now-80000+i*10000+j*1000,request:ref(run+"r"+j),outcome:ref(run+"o"+j),
    })));
  const specification = source.specification!, head = source.head!;
  const facts: RehearsalFacts = {
    ci:{commit:candidate,runs:[{name:"isolation",subject:candidate,result:"success",reference:ref("ci")}]},
    upgrade:{before:ref("queues"),after:ref("queues"),priorCommit:source.previousCommit,currentCommit:candidate},
    grants:{approvals:{provider:ref("provider"),repository:ref("repository"),publication:ref("publication")}},
    assistant:{live:false,calls,reviews,writes:0,accepted:1,rejected:1,disabled:true},
    legacy:{mode:"legacy",pr:33,head:source.legacyHead!,startedAt:now-75000,finishedAt:now-40000,
      check:ref("check"),build:ref("build"),acceptance:ref("legacy-acceptance"),ci:ref("legacy-ci")},
    rollback:{restored:source.previousCommit,preserved:true,held:true,pickups:1,receipt:ref("rollback")},
    browser:{decision:ref("choice"),example:ref("example"),specification,reviewed:true},
    handover:{specification,issue:43,observed:1,reservation:source.handover!,receipt:ref("handover")},
    restriction:{refused:true,witness:ref("canary"),receivers:{model:false,issue:false,pr:false,report:false,push:false}},
    engineering:{route:"recording",attachment:ref("engineering"),head,originalCI:[ref("off-ci")],
      acceptance:ref("off-acceptance"),tested:true},
    recovery:{backup:{sequence:72,reference:ref("copy")},restore:{status:"held",sequence:72,pruned:0,running:0,unknown:0},
      drained:true,reconciled:true,witness:ref("custody")},
    domain:{expected:"Two disconnected loops → 2 components",actual:"2 components",head,decision:"pending"},
  };
  for (const id of rehearsalSteps) {
    const {receipt,pin} = rehearsalReceipt(source,id,now-1000,now+86400000,"observed",facts[id]);
    source.pins[id] = pin;
    Object.assign(source.observations,{[id]:receipt});
  }
  return source;
}
