// Synthetic, private OFF acceptance records. The reference answers are
// authored separately from the two captures and never inferred from a build.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { importEngineeringEvidence } from "../runner/engineering-evidence.ts";
import { importPrCI } from "../runner/pr-source.ts";
import { reviewFixture,roadImport } from "../runner/review-findings-fixture.ts";
import type { PreviewHost } from "../runner/review-preview.ts";
import type { ScenarioExpected,ScenarioHost,ScenarioInput,ScenarioRegistration,ScenarioResult } from "../runner/review-scenario.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { canonicalJSON } from "../runner/security-catalogue.ts";
import { derivativeRecord,sourceRecord,sourceRef,type SourceRef } from "../runner/security-provenance.ts";
import { writePreference } from "./workspace-preferences.ts";
import type { QueueSources } from "./workspace-queue.ts";
import type { WorkFact } from "./workspace-work-facts.ts";

export function scenarioFixture(t:TestContext,lang:"en"|"de"="en",theme:"light"|"navy"="light") {
  const { f,shared } = reviewFixture(t);
  const { cfg,pr,checks,context,source } = f;
  const say = (en:string,de:string) => lang === "de" ? de : en;
  for (const login of ["owner","contributor","auditor"]) {
    writePreference(cfg.dataDir,login,"language",lang,"0");
    writePreference(cfg.dataDir,login,"theme",theme,"0");
  }
  cfg.preview = { host:"127.0.0.1",password:"" };

  const scenario = "road-connectivity", criterion = "AC-2";
  const input:ScenarioInput = { scenario,rows:[
    { id:"connected",name:say("Connected road","Durchgehende Straße"),sample:"A(0,0) → B(2,0) → C(4,0)",counterexample:false },
    { id:"disconnected",name:say("Disconnected segment","Getrennter Abschnitt"),
      sample:"A(0,0) → B(2,0) · D(3,0) → C(4,0)",counterexample:true },
    { id:"bridge",name:say("Bridge crossing without a junction","Brückenkreuzung ohne Knoten"),
      sample:say("Level 0 · (0,1) → (4,1)  /  Level 1 · (2,0) → (2,2)","Ebene 0 · (0,1) → (4,1)  /  Ebene 1 · (2,0) → (2,2)"),
      counterexample:true },
  ] };
  const valid = say("Valid","Gültig"), gap = say("Gap warning","Lückenwarnung");
  const expected:ScenarioExpected = {
    scenario,criterion,input:fingerprint(input),
    goal:say("Find gaps in a road without flagging bridges.","Lücken im Straßenverlauf erkennen und Brücken korrekt behandeln."),
    scope:say("Three separate synthetic imports. Coordinates are in metres.","Drei getrennte synthetische Importe. Koordinaten in Metern."),
    preconditions:[say("Use the bundled OFF sample with a gap tolerance of 0.1 m.","OFF-Beispiel mit 0,1 m Lückentoleranz verwenden.")],
    path:say("Road import → Check connections → Warnings","Straßenimport → Verbindungen prüfen → Warnungen"),
    steps:[
      say("Check each road at its own elevation.","Jede Straße auf ihrer eigenen Höhenebene prüfen."),
      say("Compare the two builds with the expected warning for each record.","Beide Versionen je Datensatz mit der erwarteten Warnung vergleichen."),
      say("Check that the crossing stays separate at both levels.","Prüfen, dass beide Ebenen an der Kreuzung getrennt bleiben."),
    ],
    ux:{
      keyboard:say("Use Tab to reach Check connections. Press Enter.","Mit Tab zu Verbindungen prüfen wechseln. Eingabetaste drücken."),
      feedback:say("Listen for the warning count and read each result without colour.","Auf die angesagte Anzahl der Warnungen achten. Jeden Befund ohne Farbe lesen."),
      loading:say("Check for a busy message and a single pending request.","Ladehinweis und Sperre gegen doppeltes Auslösen prüfen."),
      error:say("Choose Simulate error. Focus should move to Retry.","Fehler simulieren wählen. Der Fokus sollte auf Erneut versuchen wechseln."),
      recovery:say("Press Enter to retry. The same build and sample should remain selected.","Mit der Eingabetaste wiederholen. Version und Beispiel müssen erhalten bleiben."),
    },
    limits:say("The sample covers straight segments only.","Das Beispiel enthält nur gerade Abschnitte."),
    delivery:say("A false warning could cause an editor to join roads at different heights and create an unsafe route.",
      "Eine falsche Warnung kann dazu führen, dass die Redaktion Straßen auf unterschiedlichen Ebenen verbindet und eine unsichere Route erzeugt."),
    rows:[
      { id:"connected",expected:valid,why:say("Both sections share node B.","Beide Abschnitte teilen Knoten B.") },
      { id:"disconnected",expected:gap,why:say("The one-metre gap exceeds the tolerance.","Die Lücke von einem Meter überschreitet die Toleranz.") },
      { id:"bridge",expected:valid,why:say("The two roads cross at different heights. No junction is needed.",
        "Die Straßen kreuzen sich auf unterschiedlichen Höhen. Ein Knoten ist nicht erforderlich.") },
    ],
  };
  const previous:ScenarioResult = { scenario,input:fingerprint(input),revision:pr.base,
    rows:[{id:"connected",result:valid},{id:"disconnected",result:valid},{id:"bridge",result:valid}] };
  const proposed:ScenarioResult = { scenario,input:fingerprint(input),revision:pr.head,
    rows:[{id:"connected",result:valid},{id:"disconnected",result:gap},{id:"bridge",result:gap}] };

  const build = checks.find(c => c.control === "publication")!.execution;
  const local = checks.filter(c => c !== f.ci);
  for (const c of local) {
    if (c.kind === "test" || c.kind === "secret-scan") c.execution = build;
    if (c.kind === "acceptance") c.execution = context.execution;
    f.first.rerun(c.control,c.kind === "acceptance" ? "failure" : "success");
  }
  assert.equal(importEngineeringEvidence({ ...f.first.host,current:() => ({ ...context,checks:local }) }),"recorded");
  f.result("success");
  assert.equal(importPrCI(source),"recorded");
  shared.host.engineering = source;
  const finding = { ...roadImport(),examples:[scenario],criteria:[criterion],
    change:say("The import now checks for gaps between roads.","Der Import prüft nun auf Lücken zwischen Straßen."),
    relevance:expected.delivery,uncertainty:expected.limits,
    request:say("Does the warning belong on the bridge?","Ist die Warnung an der Brücke berechtigt?"),
    checked:say("The disconnected segment triggered a warning.","Der getrennte Abschnitt löste eine Warnung aus."),
  };
  assert.equal(shared.publish("plan",{ phase:"specification",producer:"planner",attempt:"plan-1",
    findings:[{ ...finding,change:expected.goal,checked:expected.scope,result:"not-checked",claims:[{kind:"assumption",text:expected.goal}] }] }).save(),"recorded");
  assert.equal(shared.publish("build",{ producer:context.builder,attempt:build.attempt,
    findings:[{ ...finding,claims:[{kind:"fact",text:finding.checked}] }] }).save(),"recorded");
  const original = f.originals.get("acceptance");
  assert.ok(original && typeof original !== "string");
  const { check } = original;
  const mismatch = say("The candidate incorrectly flags the bridge.","Die neue Version markiert die Brücke fälschlich.");
  assert.equal(shared.publish("acceptance",{ phase:"acceptance",producer:check.producer,attempt:check.execution.attempt,
    findings:[{ ...finding,result:"failed",checked:mismatch,claims:[{kind:"fact",text:mismatch}],
      evidence:[{control:check.control,revision:pr.head,reference:fingerprint(original)}] }] }).save(),"recorded");

  function pin(id:string,revision:string,authority:string,value:unknown,parent?:SourceRef) {
    const base = { id,revision,authority,scope:shared.scope.sources,content:canonicalJSON(value),
      handling:{ categories:["synthetic" as const],audiences:["workspace"],destinations:["review"],obligations:[] } };
    const row = parent ? derivativeRecord({ ...base,kind:"tool-output",inputs:[parent] }) : sourceRecord(base);
    shared.registry.set(id,row);
    shared.originals.set(id,value);
    return sourceRef(row);
  }
  const sample = pin("input","sample-1","OFF-samples",input);
  const registration:ScenarioRegistration = {
    subject:structuredClone(shared.target.subject),key:finding.key,scenario,criterion,control:check.control,input:sample,
    expected:pin("expected","spec-1","planner",expected),
    previous:pin("previous",pr.base,"baseline-verifier",previous,sample),
    proposed:pin("proposed",pr.head,check.producer,proposed,sample),
  };
  const guide:ScenarioHost = {
    lookup:(_,__,key) => key === registration.key ? structuredClone(registration) : undefined,
    read:ref => structuredClone(shared.originals.get(ref.id)),
  };
  const grant = { subject:structuredClone(registration.subject),expiresAt:Date.now()+3600000,permitted:true,
    preview:{ name:"off-check",repo:pr.repo,issue:shared.access.issue!,sha:pr.head,slot:1,running:true } };
  const preview:PreviewHost = { loopback:true,current:(_,__,id) => id === scenario ? structuredClone(grant) : undefined };
  const pull:WorkFact = { type:"pr",number:pr.number,sourceId:pr.sourceId,sourceRevision:pr.head,baseRevision:pr.base,
    title:say("Check gaps when importing a road network","Lücken beim Import eines Straßennetzes prüfen"),
    assignment:["owner","contributor"],requested:true,since:new Date(f.now()-3600000).toISOString(),
    factoryIssue:context.change.origin.issue.number };
  const engine = f.second.context.change.pr!;
  const legacy:WorkFact = { type:"pr",number:45,sourceId:"OFF-ENGINE-pr-45",sourceRevision:"7".repeat(40),
    baseRevision:"6".repeat(40),title:say("Add a one-way street example","Beispiel für Einbahnstraßen ergänzen"),
    assignment:["auditor"],requested:true,since:new Date(f.now()).toISOString() };
  const matches = (repo:string,n:number) => repo === pr.repo && n === pr.number;
  const sources:QueueSources = {
    assistance:() => undefined,
    read:async (_,repo) => repo === pr.repo ? [pull] : repo === engine.repo ? [legacy] : [],
    historical:async () => null,
    prEvidence:(repo,n) => matches(repo,n) ? source : undefined,
    reviewReports:(repo,n) => matches(repo,n) ? shared.host : undefined,
    scenarios:(repo,n) => matches(repo,n) ? guide : undefined,
    scenarioPreview:(repo,n) => matches(repo,n) ? preview : undefined,
  };
  return { cfg,sources,shared,f,pull,legacy,cleanup:f.cleanup,grant,registration,input,expected,previous,proposed };
}
