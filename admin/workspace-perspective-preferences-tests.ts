import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { perspectives } from "../runner/review-contract.ts";
import { readPreferences, writePreference } from "./workspace-preferences.ts";
import { readPerspectives, validPerspectiveChange, writePerspectives } from "./workspace-perspective-preferences.ts";

const one = "1".repeat(64), two = "2".repeat(64);
const ui = "ui-ux", product = "product-delivery-domain", security = "security-data-protection";

function storage(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(),"sf-perspectives-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const read = (id = one, login = "consultant") => readPerspectives(dir,login,id);
  const save = (field: string, value: string[] | null, id = one, login = "consultant") => {
    const before = read(id,login);
    const result = writePerspectives(dir,login,id,{ field,value },before.version);
    assert.equal(result.conflict,false);
    assert.deepEqual(result.value,read(id,login));
    return result.value;
  };
  return { dir,read,save };
}

test("#215 perspectives stay personal across PRs, inherited defaults and resets",t => {
  const { dir,read,save } = storage(t);
  const all = Object.keys(perspectives);
  assert.deepEqual(read().selected,all);
  assert.deepEqual(readdirSync(dir),[]);
  const settings = writePreference(dir,"consultant","theme","navy","0").account;
  save("defaults",[product]);
  save("defaults",[ui],one,"frontend");
  assert.deepEqual(read(two,"CONSULTANT").selected,[product]);
  assert.deepEqual(read(two,"frontend").selected,[ui]);
  save("override",[product,ui]);
  const changed = save("dismissed",[security]);
  assert.deepEqual(changed.override,[product,ui]);
  assert.deepEqual(changed.dismissed,[security]);
  assert.deepEqual(read(two).selected,[product]);
  assert.deepEqual(read(two).dismissed,[]);
  assert.deepEqual(read(one,"frontend").selected,[ui]);
  assert.deepEqual(read(one,"frontend").dismissed,[]);
  save("defaults",[security],two);
  assert.deepEqual(read().selected,[product,ui]);
  assert.deepEqual(save("override",null).selected,[security]);
  assert.deepEqual(save("dismissed",null).dismissed,[]);
  assert.deepEqual(save("defaults",null).selected,all);
  assert.deepEqual(read(two,"frontend").selected,[ui]);
  assert.deepEqual(readPreferences(dir,"CONSULTANT"),settings);
});

test("#215 a lost reply is idempotent and stale tabs cannot overwrite newer choices",t => {
  const { dir,read,save } = storage(t);
  const initial = read();
  const second = read(two);
  const change = { field:"override",value:[ui,product] };
  const attempt = () => writePerspectives(dir,"consultant",one,change,initial.version);
  const written = attempt();
  assert.equal(written.conflict,false);
  assert.deepEqual(attempt(),written);
  assert.deepEqual(read(two),second);
  assert.deepEqual(save("override",[product,ui]),written.value);
  const cleared = save("override",null);
  assert.notEqual(initial.version,cleared.version);
  assert.deepEqual(attempt(),{ value:cleared,conflict:true });
  save("defaults",[product],two);
  assert.deepEqual(writePerspectives(dir,"consultant",one,change,cleared.version),{ value:read(),conflict:true });
  assert.equal(read().override,null);
});

test("#215 reject role, decision, actor and scope injection and preserve unreadable preferences",t => {
  const { dir,read,save } = storage(t);
  assert.equal(validPerspectiveChange({ field:"dismissed",value:[] }),true);
  const { version } = read();
  const edit = { field:"defaults",value:[ui] };
  for (const change of [null,{},[],{ ...edit,login:"frontend" },{ ...edit,approval:true },{ ...edit,field:"role" },
    { ...edit,field:"__proto__" },...[[],[ui,ui],["owner"],["constructor"],[null],ui,undefined,new Array(1)]
      .map(value => ({ ...edit,value }))]) {
    assert.equal(validPerspectiveChange(change),false);
    assert.throws(() => writePerspectives(dir,"consultant",one,change,version));
  }
  assert.throws(() => read("../unsafe"));
  assert.throws(() => read(one,"../other"));
  assert.throws(() => writePerspectives(dir,"consultant",one,edit,"bad"));
  assert.deepEqual(readdirSync(dir),[]);
  save("defaults",[ui]);
  const folder = join(dir,"workspace-perspectives");
  const [name] = readdirSync(folder), file = join(folder,name);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777,0o600);
  const original = JSON.parse(readFileSync(file,"utf8"));
  for (const invalid of ["{",JSON.stringify({ ...original,selection:[] }),JSON.stringify({ ...original,key:two }),
    JSON.stringify({ ...original,approval:true })]) {
    writeFileSync(file,invalid);
    assert.throws(() => read());
    assert.throws(() => writePerspectives(dir,"consultant",one,edit,version));
    assert.equal(readFileSync(file,"utf8"),invalid);
  }
});
