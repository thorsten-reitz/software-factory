// The recording uses the #137 browser endpoints, including their actual
// CSRF, private notebook, disclosure and witnessed handover checks. No live
// repository or model client can be selected by the run or by the browser.
import { randomUUID } from "node:crypto";
import { featureFixture, roadForm } from "../admin/workspace-feature-fixture.ts";
import { engineeringOrigin } from "./engineering-origin.ts";
import { featureHandover } from "./feature-handover.ts";
import { handoverInventory } from "./handover-store.ts";
import type { RehearsalFacts } from "./rehearsal-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";
import { conversationClient } from "./workbench-conversation-client.ts";
import { conversationFixture, roadDraft } from "./workbench-conversation-fixture.ts";

function check(ok:unknown): asserts ok {
  if (!ok) throw Error("Unverified disposable handover");
}

const channels = ["model","issue","pr","report","push"] as const;
type Inventory = Record<typeof channels[number],string[]>;

// The clean control supplies a positive observation for every receiver.
// A missing channel, empty trace, additional send or leak is a failure.
export function checkReceivers(excerpt:string, trace:Inventory):RehearsalFacts["restriction"] {
  const counts = {model:2,issue:1,pr:1,report:3,push:1};
  check(excerpt && Object.keys(trace).length === channels.length && channels.every(channel =>
    Object.hasOwn(trace,channel) && Array.isArray(trace[channel]) && trace[channel].length === counts[channel] &&
    [...trace[channel]].every(bytes => typeof bytes === "string" && bytes.length &&
      !bytes.normalize("NFKC").toLowerCase().includes(excerpt.toLowerCase()))));
  return {refused:true,witness:fingerprint(["disposable-receivers/v1",trace]),
    receivers:{model:false,issue:false,pr:false,report:false,push:false}};
}

async function modelProbe(excerpt:string, current:()=>boolean) {
  check(current());
  const x = conversationFixture();
  try {
    const {page,save,submit,collect,message} = conversationClient(x);
    await x.worker.tick();
    await save(roadDraft);
    await submit(await page());
    check(current());
    await x.worker.tick();
    const clean = await collect(await page());
    check(clean.live.mode === "test" && x.sends.length === 2 && current());
    await submit(clean,message(clean,"Inspect this customer excerpt " + excerpt));
    await x.worker.tick();
    const {status,reason} = (await page()).live.pending;
    check(status === "refused" && reason === "excluded" && !x.f.received.length);
    return x.sends.map(body => new TextDecoder("utf-8",{fatal:true}).decode(body));
  } finally { x.f.cleanup(); }
}

type Fixture = Awaited<ReturnType<typeof featureFixture>>;
function client({cfg,handler,project}:Fixture) {
  const origin = "https://" + cfg.admin!.domain;
  async function call(route:string, body?:object, token="", status=200) {
    const res = await handler(new Request(origin+"/workspace/"+route,{
      method:body ? "POST" : "GET",body:body && JSON.stringify(body),
      headers:{"x-forwarded-user":"owner",origin,"content-type":"application/json","x-csrf-token":token},
    }));
    check(res.status === status && res.headers.get("cache-control") === "no-store");
    return res.json();
  }
  async function open(route:string) {
    const {token,revision,targets} = await call(route);
    const slot = targets?.find((row:{project:string}) => row.project === project)?.slot;
    return (action:string, data:object, status=200) => call(route,{action,slot,revision,...data},token,status);
  }
  return {open,call};
}

export async function recordHandover(current:()=>boolean) {
  const excerpt = "PRIVATE_CUSTOMER_" + randomUUID();
  const model = await modelProbe(excerpt,current);
  const x = await featureFixture();
  try {
    const {recorded,h,project,tick,cfg} = x;
    check(cfg.agentExecution?.deployment === "test" && recorded.adapter.recording && current());
    const {open,call} = client(x);
    const ask = await open("notebook-ask"), feature = await open("features");
    const references = (await call("notebook")).graph.documents.map((d:{reference:object}) => d.reference);
    const question = "Do endpoint checks prove road connectivity?";
    const decision = "Count the groups instead of requiring a connected network.";
    const example = "Two disconnected road loops in survey " + excerpt;
    const context = {project,references};
    const {proof} = await ask("ask",{...context,question});
    const {version} = await ask("save",{...context,question,decision,example,proof,base:0});
    const {binding} = await ask("prepare",{...context,base:version});
    const origin = {references,version,binding};

    // Preview publication of the private example and verify that review
    // produces no confirmation. Only the separately sanitised draft proceeds.
    const id = randomUUID(), head = recorded.snapshot.head;
    const save = {origin,head,version:0,delivery:h.delivery.id};
    const blocked = randomUUID();
    await feature("save",{...save,id:blocked,form:{...roadForm,decisions:example}});
    const refusal = await feature("preview",{id:blocked,head,version:1});
    check(refusal.privateMatch === true && !refusal.confirmation);
    await feature("save",{...save,id,form:roadForm});
    const draft = {id,head,version:1};
    const preview = await feature("preview",draft);
    check(preview.recording && preview.confirmation && preview.policy.ready && preview.report.state === "ready" && current());
    await feature("publish",{...draft,confirmation:preview.confirmation,approvedAt:preview.approvedAt,
      approveDisclosure:true},202);
    check(current());
    await tick();
    // This is the mock review of the specification only. There is no
    // implementation-merge operation in either the recording or live reader.
    check(current());
    const commit = recorded.merge();
    check(commit && recorded.changes.size === 1);
    await tick();
    const checked = await feature("validate",{...draft,head:commit});
    const plan = checked.handover;
    check(checked.delivery.id === h.delivery.id && checked.report.state === "ready" &&
      plan.route === "supervised" && plan.producer === "recording" && plan.confirmation && current());
    h.controls.lost = true;
    await feature("confirm",{...draft,head:commit,confirmation:plan.confirmation},202);
    check(current());
    await tick();
    check((await feature("open",{id})).status.state === "pending" && h.events.length === 1);

    // Re-open the existing journal with a new worker. A second submit
    // or a reload of today's default branch is forbidden during recovery.
    const restart = featureHandover(h.host);
    await restart.tick(async () => undefined);
    const reopen = await open("features");
    const done = await reopen("open",{id});
    check(done.merged && done.ref && done.status.state === "confirmed" && done.status.next === "runner" &&
      done.note.decision === decision && done.note.example === example && h.received.length === 1);
    const {selection} = await call("work?ref="+encodeURIComponent(done.ref));
    const {issue,request} = h.events[0];
    check(fingerprint(h.received[0]) === fingerprint({title:checked.issue.title,body:checked.issue.body,labels:[cfg.label]}));
    check(selection.project === project && selection.item.number === issue.number && selection.item.repo === issue.repo &&
      fingerprint(done.status.issue) === fingerprint(issue));
    const summary = handoverInventory(cfg,issue.repo);
    check(summary.reserved === 1 && !summary.unresolved);
    const scope = {repo:issue.repo,login:"owner",project,generation:x.f.revision,projects:[project,"off-portal"]};
    const refs = h.host.sources.list(scope);
    check(refs.length === 1 && refs[0].commit === commit && refs[0].path === checked.path);
    const receiver = h.host.receiver(refs[0]);
    check(receiver);
    const observed = engineeringOrigin(cfg,refs[0],receiver);
    check(current() && observed?.route === "recording" && observed.handover === request &&
      fingerprint(observed.issue) === fingerprint(issue));
    const specification = observed.specification.pin;
    const restriction = checkReceivers(excerpt,{
      model,issue:h.received.map(row => JSON.stringify(row)),
      pr:[...recorded.changes.values()].map(row => JSON.stringify(row)),
      push:[JSON.stringify([recorded.snapshot.index,recorded.snapshot.specs])],
      report:[refusal,preview,checked].map(row => JSON.stringify(row.report)),
    });
    return {
      browser:{decision:fingerprint([binding,done.note.decision]),example:fingerprint([binding,done.note.example]),
        specification,reviewed:true},
      handover:{specification,issue:issue.number,observed:h.events.length,reservation:request,receipt:observed.receipt},
      restriction,
    };
  } finally { x.f.cleanup(); }
}
