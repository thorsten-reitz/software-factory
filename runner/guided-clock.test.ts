import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { GUIDED_CLOCK_JS, GUIDED_TIMING_JS } from "../admin/workspace-guided-clock.ts";

test("#288 foreground timing pauses during inactivity, blur and Time, and only sends duration on exit",() => {
  let now = 0, focused = true;
  const window = new EventTarget(), page = {hasFocus:() => focused,hidden:false};
  const label = {dataset:{},hidden:true,textContent:""};
  const dialog = Object.assign(new EventTarget(),{open:true,querySelector:() => label});
  const saved:unknown[][] = [];
  const build = new Function("window","document","dialog","performance","fetchData","crypto",`
    const l = en => en, join = (...args) => args.join(" · "), effortName = String, effortTime = String;
    const sessionGuard = {closed:false}, suspended = false;
    let activePane = "work";
    const setInterval = () => 1, clearInterval = () => {};
    ${GUIDED_CLOCK_JS}
    ${GUIDED_TIMING_JS}
    return {beginTiming,takeTiming,leaveTask,show:key => activePane=key,active:() => timing?.clock.active()};
  `);
  const api = build(window,page,dialog,{now:() => now},async (...args:unknown[]) => saved.push(args),{randomUUID});
  const data = {guided:{activity:"review",revision:"guide"},effort:{own:{review:0}},
    record:{run:"one"},token:"token",version:3,overview:{version:"subject"}};
  const begin = (extra:object) => api.beginTiming({...data,...extra});
  for (const snapshot of [{guided:{}},{effort:{running:"setup"}},{effort:{finished:true}}]) {
    begin(snapshot);
    assert.equal(api.takeTiming(),undefined);
  }
  api.show("effort");
  begin({});
  assert.equal(api.takeTiming(),undefined);
  api.show("work");
  begin({});
  assert.ok(api.active());
  now = 1000;
  focused = false;
  window.dispatchEvent(new Event("blur"));
  assert.equal(api.active(),false);
  now += 300000;
  focused = true;
  window.dispatchEvent(new Event("focus"));
  now += 45000;
  dialog.dispatchEvent(new Event("wheel"));
  now += 90000;
  assert.equal(api.active(),false);
  begin({version:4});
  assert.equal(api.active(),false);
  dialog.dispatchEvent(new Event("keydown"));
  assert.ok(api.active());
  now += 350;
  assert.deepEqual(saved,[]);
  window.dispatchEvent(new Event("session-leaving"));
  api.leaveTask();
  assert.equal(saved.length,1);
  const [run,body,token] = saved[0] as [string,Record<string,unknown>,string];
  assert.equal(run,"one");
  assert.equal(token,"token");
  assert.deepEqual(body,{action:"measure",base:4,subject:"subject",guidedRevision:"guide",
    requestId:body.requestId,milliseconds:106350});
  assert.equal(api.takeTiming(),undefined);
  now += 90000;
  api.show("evidence");
  begin({});
  now += 32;
  assert.equal(api.takeTiming().body.milliseconds,32);
});
