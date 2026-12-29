import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { featureFixture, roadForm } from "../admin/workspace-feature-fixture.ts";

const notes = { question: "Which road connectivity checks already exist?",
  decision: "Private decision to audit road components.", example: "Private example using the Elm Street network." };

async function client(t: TestContext) {
  const x = await featureFixture(t), { handler, project, recorded, h, tick } = x;
  const origin = "https://factory.example.org";
  async function endpoint(route: string, login = "owner") {
    const url = origin + "/workspace/" + route;
    const headers = { "x-forwarded-user": login, "content-type": "application/json", origin };
    const response = await handler(new Request(url, { headers }));
    assert.equal(response.status,200);
    const { token, revision, targets } = await response.json();
    const slot = targets?.find((target: any) => target.project === project)?.slot;
    async function post(action: string, data: object = {}, status = 200, auth = token, signal?: AbortSignal) {
      const result = await handler(new Request(url, { method: "POST",
        headers: { ...headers, "x-csrf-token": auth }, signal,
        body: JSON.stringify({ action, slot, revision, ...data }) }));
      const row = await result.json();
      assert.equal(result.status, status, action + " " + JSON.stringify(row).slice(0,250));
      assert.equal(result.headers.get("cache-control"),"no-store");
      return row;
    }
    return { post, slot, targets };
  }
  const { post, slot, targets } = await endpoint("features");
  assert.ok(slot);
  const other = targets.find((target: any) => target.project !== project).slot;
  const id = randomUUID(), head = recorded.snapshot.head, draft = { id, head, version: 1 };
  const save = { id, head, version: 0, form: roadForm, delivery: h.delivery.id };
  async function decision() {
    const notebook = await handler(new Request(origin + "/workspace/notebook", {
      headers: { "x-forwarded-user":"owner", origin },
    }));
    assert.equal(notebook.status,200);
    const references = (await notebook.json()).graph.documents.map((doc: any) => doc.reference);
    assert.equal(references[0].path,"guide.md");
    const { post: ask } = await endpoint("notebook-ask"), context = { project, references };
    const { proof } = await ask("ask", { ...context, question: notes.question });
    const { version } = await ask("save", { ...context, ...notes, proof, base: 0 });
    const { binding } = await ask("prepare", { ...context, base: version });
    return { references, version, binding };
  }
  async function approval(current = draft) {
    const { approvedAt, confirmation, report, policy } = await post("preview", current);
    assert.equal(report.state,"ready");
    assert.ok(policy.ready && confirmation);
    return { ...current, approvedAt, confirmation, approveDisclosure: true };
  }
  async function merge() {
    const change = await approval();
    await post("publish", change, 202);
    await tick();
    assert.equal(recorded.changes.size,1);
    const head = recorded.merge();
    assert.ok(head);
    await tick();
    return { ...draft, head };
  }
  return { ...x, post, endpoint, id, other, save, draft, decision, approval, merge };
}

test("#137 private notebook decision to reviewed PR, checked merge and exactly one confirmed delivery issue", async t => {
  const { cfg, handler, post, decision, save, merge, draft, id, h, recorded, tick } = await client(t);
  const origin = await decision();
  const catalogue = await post("catalogue",{origin});
  assert.equal(catalogue.blank.id,roadForm.id);
  assert.equal(catalogue.note.example,notes.example);
  assert.equal(catalogue.deliveries[0].id,h.delivery.id);
  const saved = await post("save",{...save,origin});
  assert.equal(saved.version,1);
  assert.equal(saved.note.decision,notes.decision);
  assert.equal((await post("save",{...save,origin})).version,1);
  await post("validate",draft,412);
  const merged = await merge();
  const open = await post("open",{id});
  assert.equal(open.merged,true);
  assert.equal(open.review.url,"https://github.com/off-demo/shared/pull/17");
  const checked = await post("validate",merged);
  assert.equal(checked.report.state,"ready");
  assert.equal(checked.label,cfg.label);
  assert.equal(checked.delivery.id,h.delivery.id);
  assert.equal(checked.handover.route,"supervised");
  assert.equal(checked.issue.body.split("\n")[0],"Spec: " + saved.draft.path);
  assert.doesNotMatch(JSON.stringify([[...recorded.changes.values()],checked.issue]),/Private|Elm Street|PRIVATE_TARGET/);
  const request = { ...merged, confirmation: checked.handover.confirmation };
  h.controls.lost = true;
  await post("confirm",request,202);
  await post("confirm",request,202);
  assert.deepEqual(h.received,[]);
  await tick();
  assert.equal((await post("open",{id})).status.state,"pending");
  await tick();
  const done = await post("open",{id});
  assert.equal(done.status.state,"confirmed");
  assert.equal(done.status.issue.number,43);
  assert.ok(done.ref);
  assert.deepEqual(h.received,[{ title:checked.issue.title, body:checked.issue.body, labels:[cfg.label] }]);
  h.controls.clarification = true;
  const again = await post("open",{id});
  assert.equal(again.status.next,"clarification");
  assert.equal(again.note.example,notes.example);
  for (const ref of [done.ref,again.ref]) {
    const result = await handler(new Request("https://factory.example.org/workspace/work?ref=" + ref,
      {headers:{"x-forwarded-user":"owner"}}));
    assert.equal(result.status,200);
    const {selection} = await result.json();
    assert.equal(selection.project,"off-engine");
    assert.equal(selection.item.number,43);
    assert.equal(selection.item.repo,"off-demo/shared");
  }
});

test("#137 stale editors, cross-project drafts, forged publication and revoked repository grants are refused", async t => {
  const { post, save, draft, id, other, approval, recorded, tick } = await client(t);
  await post("save",save,403,"wrong token");
  await post("save",{...save, revision:"old"},412);
  await post("save",{...save, path:"README.md"},400);
  await post("save",save);
  await post("open",{id, slot:other},404);
  await post("save",{...save, form:{...roadForm,title:"A competing edit"}},412);
  const request = await approval();
  await post("publish",{...request, approveDisclosure:false},400);
  await post("publish",{...request, spec:"Injected"},400);
  await post("publish",{...request, confirmation:"wrong"},412);
  await post("publish",request,202);
  await post("save",{...draft, form:{...roadForm,title:"While under review"}},412);
  recorded.blocked.add("owner");
  await post("open",{id},404);
  await tick();
  assert.equal(recorded.changes.size,0);
});

test("#137 private text cannot be published and a withdrawn notebook grant stops a queued PR", async t => {
  const { post, save, decision, draft, approval, recorded, tick, revoke } = await client(t);
  const origin = await decision();
  await post("catalogue",{origin:{...origin,binding:"0".repeat(64)}},404);
  const copy = randomUUID();
  await post("save",{...save,id:copy,origin,form:{...roadForm,decisions:notes.decision}});
  const preview = await post("preview",{...draft,id:copy});
  assert.equal(preview.privateMatch,true);
  assert.equal(preview.confirmation,undefined);
  await post("save",{...save,origin});
  await post("publish",await approval(),202);
  revoke();
  await post("open",{id:save.id},404);
  await tick();
  assert.equal(recorded.changes.size,0);
});

test("#137 handover is bound to the merged bytes, semantic assessment and branch head through pickup", async t => {
  const { post, save, merge, h, recorded, tick, queue } = await client(t);
  const {draft} = await post("save",save);
  const merged = await merge();
  const { snapshot } = recorded, spec = snapshot.specs[draft.path];
  snapshot.specs[draft.path] += "\nChanged after review";
  await post("validate",merged,412);
  snapshot.specs[draft.path] = spec;
  const evaluator = queue.features!.evaluator;
  queue.features!.evaluator = undefined;
  const held = await post("validate",merged);
  assert.equal(held.report.state,"blocked");
  assert.equal(held.handover,undefined);
  queue.features!.evaluator = evaluator;
  const { handover } = await post("validate",merged);
  const request = { ...merged, confirmation:handover.confirmation };
  await post("confirm",{...request, issue:{title:"Override"}},400);
  await post("confirm",request,202);
  snapshot.head = "b".repeat(40);
  await tick();
  assert.deepEqual(h.received,[]);
  assert.equal((await post("open",{id:save.id})).status.state,"stale");
  await post("confirm",request,412);
});

test("#137 a rejected merged specification needs a new review on the original path and ID", async t => {
  const { post, save, merge, approval, h, recorded, tick, queue } = await client(t);
  const { draft } = await post("save",save);
  const merged = await merge();
  const evaluator = queue.features!.evaluator;
  queue.features!.evaluator = () => () => ({
    findings:[{rule:4, outcome:"rejected", detail:"Specify the input format."}], dependencies:[], scenarios:[],
  });
  const result = await post("validate",merged);
  assert.equal(result.report.state,"blocked");
  assert.equal(result.handover,undefined);
  await post("save",{...merged, form:{...roadForm,id:"PROJ-2"}},412);
  const form = { ...roadForm, title:"Component count", inputs:"GeoJSON road links" };
  const update = await post("save",{ ...merged, form });
  assert.equal(update.version,2);
  assert.equal(update.draft.path,draft.path);
  const current = { ...merged, version:update.version };
  await post("validate",current,412);
  await post("publish",await approval(current),202);
  await tick();
  assert.equal(recorded.changes.size,2);
  const head = recorded.merge();
  await tick();
  queue.features!.evaluator = evaluator;
  const checked = await post("validate",{...current,head});
  assert.equal(checked.path,draft.path);
  assert.equal(checked.issue.title,"PROJ-1: Component count");
  assert.equal(checked.report.state,"ready");
  assert.deepEqual(h.received,[]);
});

test("#280 an owner and contributor can inspect their own controls while a partial or read-only grant cannot", async t => {
  const { cfg, save, endpoint, id, recorded } = await client(t);
  cfg.featureRepositories![recorded.snapshot.repo].proposers.push("contributor","partial","auditor");
  const owner = await endpoint("features");
  const contributor = await endpoint("features","contributor");
  const form = { ...roadForm, title:"Fix the README typo", scope:"Documentation correction" };
  const docs = (await owner.post("save",{...save,form})).inventory;
  assert.equal(docs.asset,"documentation");
  assert.equal(docs.canDecide,false);
  assert.match(docs.risk.en,/guidance/);
  assert.ok(docs.controls.some(c => c.classification === "excluded" && c.source === "AUTH-TEST"));
  await contributor.post("open",{id},404);
  const auth = (await contributor.post("save",{...save,form:{...form,title:"Change authentication"}})).inventory;
  assert.equal(auth.asset,"authentication");
  assert.equal(auth.canDecide,false);
  assert.deepEqual(auth.history,[]);
  const required = auth.controls.find(c => c.source === "AUTH-TEST");
  assert.equal(required.classification,"required");
  assert.ok(required.revision && required.reason.de && required.next.de && required.role.de);
  assert.equal((await owner.post("open",{id})).inventory.ref,docs.ref);
  for (const login of ["partial","auditor"]) {
    const denied = await endpoint("features",login);
    assert.equal(denied.slot,undefined);
    const response = await denied.post("open",{id,slot:owner.slot},404);
    assert.doesNotMatch(JSON.stringify(response),/guidance|authentication|AUTH-TEST|inventory/);
  }
  recorded.blocked.add("contributor");
  await contributor.post("open",{id},404);
});

test("#280 private clarification uses the current assessment, survives reload and stays out of publication", async t => {
  const { post, save, draft, id, recorded, merge } = await client(t);
  const form = { ...roadForm, title:"New result", scope:"Boundaries" };
  const pending = (await post("save",{...save,form})).inventory;
  assert.equal(pending.complete,false);
  assert.equal(pending.canDecide,true);
  assert.match(pending.holds[0].en,/asset/);
  const decision = { ...draft, asset:"authentication", priorRef:pending.ref };
  await post("classify",decision,403,"bad token");
  await post("classify",{...decision,asset:"other"},400);
  await post("classify",{...decision,controls:[]},400);
  await post("classify",{...decision,priorRef:"0".repeat(64)},412);
  const stop = new AbortController(), read = recorded.adapter.read;
  recorded.adapter.read = async (...args) => { stop.abort(); return read(...args); };
  await post("classify",decision,412,undefined,stop.signal);
  recorded.adapter.read = read;
  assert.equal((await post("open",{id})).inventory.ref,pending.ref);
  const saved = (await post("classify",decision)).inventory;
  assert.equal(saved.asset,"authentication");
  assert.ok(saved.complete);
  assert.equal(saved.history[0].ref,pending.ref);
  await post("classify",{...decision,asset:"documentation"},412);
  assert.equal((await post("open",{id})).inventory.decision,"authentication");
  const preview = await post("preview",draft);
  assert.equal(preview.inventory.ref,saved.ref);
  assert.doesNotMatch(preview.spec + preview.index,/authentication|identity checks|AUTH-TEST/);
  const merged = await merge();
  const checked = await post("validate",merged);
  assert.doesNotMatch(JSON.stringify([checked.issue,...recorded.changes.values()]),/authentication|identity checks|AUTH-TEST/);
  // Merging changes the base. The previous clarification remains visible,
  // but the owner must confirm it for this exact reviewed specification.
  assert.equal(checked.inventory.canDecide,true);
  assert.equal(checked.inventory.complete,false);
  assert.equal(checked.handover,undefined);
  assert.equal(checked.inventory.history[0].decision,"authentication");
  await post("classify",{...merged,asset:"authentication",priorRef:checked.inventory.ref});
  assert.ok((await post("validate",merged)).handover.confirmation);
});

test("#280 only a trusted comparison can expand the plan and a changed or missing source holds the old request", async t => {
  const { post, save, merge, queue, h, tick } = await client(t);
  await post("save",{...save,form:{...roadForm,title:"Fix the README typo",scope:"Documentation correction"}});
  const merged = await merge();
  const estimate = await post("validate",merged);
  assert.equal(estimate.inventory.asset,"documentation");
  assert.equal(estimate.inventory.actual,false);
  const diff = { base:merged.head, head:"c".repeat(40), paths:["docs/readme.md","src/auth/login.ts"], complete:true };
  await post("validate",{...merged,diff},400);
  queue.features!.changeDiff = () => diff;
  await post("confirm",{...merged,confirmation:estimate.handover.confirmation},412);
  const actual = await post("validate",merged);
  assert.equal(actual.inventory.actual,true);
  assert.equal(actual.inventory.asset,"authentication");
  assert.ok(actual.inventory.history.some(v => v.ref === estimate.inventory.ref));
  assert.ok(actual.inventory.controls.some(c => c.source === "AUTH-REVIEW" && c.classification === "required"));
  assert.doesNotMatch(JSON.stringify(actual.inventory),/src\/auth\/login/);
  await post("confirm",{...merged,confirmation:actual.handover.confirmation},202);
  queue.features!.changeDiff = () => { throw Error("private source detail"); };
  await tick();
  assert.deepEqual(h.received,[]);
  const lost = await post("validate",merged);
  assert.equal(lost.inventory.complete,false);
  assert.match(lost.inventory.holds[0].en,/complete comparison/);
  assert.doesNotMatch(JSON.stringify(lost),/private source detail/);
  assert.equal(lost.handover,undefined);
});
