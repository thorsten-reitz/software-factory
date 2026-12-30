import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareScans, validEffects, validScan, type Advisory, type Effect, type Scan,
} from "./review-advisories.ts";

const dependency = "@off/road-reader";
const advisory = (id:string):Advisory => ({
  id,dependency,affected:">=1.0 <2.0",applicability:"applies",reason:"The import uses the affected parser.",
});
function scan(version:string,...ids:string[]):Scan {
  return { source:"Synthetic scanner",database:"fixture-2",dependencies:[{name:dependency,version}],
    advisories:ids.map(advisory) };
}
const compare = (before?:Scan,after?:Scan) => compareScans(before,after,"available","available");

test("#217 identify observations by advisory and dependency, preserving version and applicability evidence",() => {
  const before = scan("1.0.0","ADV-1","ADV-2"), after = scan("1.4.0","ADV-3","ADV-1");
  after.advisories[0].reference = "CVE-2099-0001";
  Object.assign(after.advisories[1],{ applicability:"uncertain",reason:"Is this optional feature enabled?" });
  after.dependencies.push({name:"other",version:"1.4.0"});
  after.advisories.push({...advisory("ADV-1"),dependency:"other"});
  const rows = compare(before,after);
  assert.deepEqual(rows.map(r => [r.dependency,r.id,r.status]),[
    [dependency,"ADV-1","existing"],[dependency,"ADV-2","resolved"],
    [dependency,"ADV-3","new"],["other","ADV-1","uncompared"],
  ]);
  assert.deepEqual(rows[0].before,before.advisories[0]);
  assert.deepEqual(rows[0].after,after.advisories[1]);
  assert.equal(rows[1].afterVersion,"1.4.0");
  assert.equal(rows[2].beforeVersion,"1.0.0");
  assert.equal(rows[2].after?.reference,"CVE-2099-0001");
  assert.equal(rows[3].beforeVersion,undefined);
  assert.ok(validScan(scan("1.0.0")));
  assert.deepEqual(compare(scan("1.0.0"),scan("1.4.0")),[]);
});

test("#217 changes in coverage or scanner metadata cannot imply a new or resolved risk",() => {
  const before = scan("1.0.0","ADV-1"), after = scan("1.4.0","ADV-2");
  for (const changes of [{source:"other"},{database:"fixture-3"}]) {
    assert.deepEqual(compare(before,{...after,...changes}).map(r => r.status),["uncompared","uncompared"]);
  }
  const noScope = {...scan("1.4.0"),dependencies:[]};
  for (const absent of [noScope,undefined]) {
    assert.equal(compare(before,absent)[0].status,"uncompared");
    assert.equal(compare(absent,after)[0].status,"uncompared");
  }
  before.advisories[0].reference = "CVE-2099-0001";
  after.advisories[0].id = "ADV-1";
  after.advisories[0].reference = "CVE-2099-0002";
  assert.equal(compare(before,after)[0].status,"uncompared");
});

test("#217 only authorised current scan bytes contribute to the comparison",() => {
  const visible = scan("1.4.0","ADV-1"), privateScan = scan("private-version","HIDDEN");
  for (const state of ["missing","restricted","failed","stale","skipped","unavailable","other"]) {
    const before = compareScans(privateScan,visible,state,"available");
    const after = compareScans(visible,privateScan,"available",state);
    for (const rows of [before,after]) {
      assert.deepEqual(rows.map(r => r.status),["uncompared"]);
      assert.doesNotMatch(JSON.stringify(rows),/HIDDEN|private-version/);
    }
    assert.deepEqual(compareScans(privateScan,privateScan,state,state),[]);
  }
});

test("#217 scans reject ambiguous keys, unscanned dependencies, private details and malformed collections",() => {
  const current = scan("1.1.0","ADV-1");
  const item = current.advisories[0];
  const getter = Object.defineProperty({...current},"source",{get(){throw Error("do not read");}});
  for (const input of [null,{},getter,{...current,raw:"PRIVATE"},{...current,source:"https://private.invalid"},
    {...current,dependencies:[]},{...current,dependencies:current.dependencies.concat(current.dependencies)},
    {...current,advisories:Array(2)},{...current,advisories:Array(257).fill(item)},scan("1.0.0","ADV-1","ADV-1"),
    ...[{id:""},{log:"PRIVATE"},{affected:"<script>"},{reason:"Token=PRIVATE_123456789"},
      {reference:"https://private.invalid"},{applicability:"resolved"},{reason:""}]
      .map(edit => ({...current,advisories:[{...item,...edit}]}))]) {
    assert.equal(validScan(input),false);
    assert.deepEqual(compare(undefined,input as Scan),[]);
  }
});

test("#217 effects describe the flow and open questions without accepting private log samples",() => {
  const effect:Effect = {area:"logging",component:"Road import → diagnostics",file:"src/import.ts",
    change:"Diagnostics now include a project identifier.",question:"How long are diagnostic logs retained?"};
  assert.ok(validEffects([effect,{area:"rollback",component:"Road import",change:"Reinstall the previous release."}]));
  for (const edit of [{area:"sample"},{component:""},{question:"A".repeat(301)},{sample:"PRIVATE"},{log:"PRIVATE"},
    {change:'{"field":"PRIVATE"}'},{change:"project_id=PRIVATE"},{component:"demo@example.org"},
    {change:"ghp_000000000000000000000000"},{question:"https://private.invalid/path"},{question:"line\nbreak"}])
    assert.equal(validEffects([{...effect,...edit}]),false);
  for (const file of ["../.env","a/../b","/root","C:\\path","src//index.ts","a%2fb",".git/HEAD","src/.env","a?b"])
    assert.equal(validEffects([{...effect,file}]),false);
});
