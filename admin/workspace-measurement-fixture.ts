// Offline OFF road import. All advisories, measurements and limits are invented.
// The PR check, current review policy and source grants use the real readers.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { importPrCI } from "../runner/pr-source.ts";
import type { Effect,Scan } from "../runner/review-advisories.ts";
import type { ReviewFinding } from "../runner/review-contract.ts";
import { reviewFixture } from "../runner/review-findings-fixture.ts";
import type { MeasurementHost,MeasurementRegistration } from "../runner/review-measurements.ts";
import type { PerformanceRun } from "../runner/review-performance.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { canonicalJSON } from "../runner/security-catalogue.ts";
import { sourceRecord,sourceRef } from "../runner/security-provenance.ts";
import { writePreference } from "./workspace-preferences.ts";
import type { QueueSources } from "./workspace-queue.ts";
import type { WorkFact } from "./workspace-work-facts.ts";

export const measurementModes = ["current","smaller","missing","failed","stale","skipped","restricted","zero","empty"] as const;
type Mode = typeof measurementModes[number];

export function measurementFixture(t:TestContext,lang:"en"|"de"="en",theme:"light"|"navy"="light",mode:Mode="current") {
  const { f,shared } = reviewFixture(t);
  const { cfg,pr,context,source } = f;
  const say = (en:string,de:string) => lang === "de" ? de : en;
  for (const login of ["owner","auditor"]) {
    writePreference(cfg.dataDir,login,"language",lang,"0");
    writePreference(cfg.dataDir,login,"theme",theme,"0");
  }
  assert.equal(f.local(),"recorded");
  f.result("success");
  assert.equal(importPrCI(source),"recorded");
  shared.host.engineering = source;
  const requirement = shared.scope.decision.checks[0].measure;
  shared.mapping.rules = [{ perspective:"security-data-protection",kind:"required",measure:requirement,
    reason:say("Check who can identify the person importing roads.","Prüfen, wer die importierende Person erkennen kann.") }];
  const original = f.originals.get("tests");
  assert.ok(original && typeof original !== "string");
  const { check } = original;
  const finding:ReviewFinding = {
    key:"road-parser",perspectives:["security-data-protection","architecture-engineering-operations"],
    change:say("Update road-parser to 1.1.0 and log importerId on rejected imports.",
      "road-parser auf 1.1.0 aktualisieren und importerId bei abgelehnten Importen protokollieren."),
    relevance:say("Large imports share a memory limit. Support can see the new field.",
      "Große Importe teilen sich ein Speicherlimit. Der Support sieht das neue Feld."),
    checked:say("Ran the import tests with a synthetic road network.",
      "Importtests mit einem synthetischen Straßennetz ausgeführt."),
    uncertainty:say("The need for an account identifier is unclear.","Die Notwendigkeit einer Kontokennung ist ungeklärt."),
    request:say("Review the dependency, log access and memory budget.",
      "Abhängigkeit, Protokollzugriff und Speicherbudget prüfen."),
    result:"inconclusive",files:["src/import.ts","package.json","ci/road-import.yml"],criteria:["AC-3"],examples:["road-network"],
    claims:[{ kind:"fact",text:say("A rejected import now records importerId.",
      "Ein abgelehnter Import erfasst jetzt importerId.") }],
    evidence:[{ control:check.control,revision:check.revision,reference:fingerprint(original) }],
  };
  assert.equal(shared.publish("build",{ producer:context.builder,attempt:check.execution.attempt,findings:[finding] }).save(),"recorded");

  const importer = { component:say("Road importer","Straßenimport"),file:"src/import.ts" };
  const effects:Effect[] = [
    { ...importer,area:"interface",change:say("The upload still accepts a road file.","Der Upload nimmt weiterhin eine Straßendatei an.") },
    { ...importer,area:"trust",change:say("Uploaded files reach the new parser before validation.",
      "Hochgeladene Dateien erreichen den neuen Parser vor der Validierung.") },
    { ...importer,area:"privilege",change:say("Support staff can read import warnings.",
      "Der Support kann Importwarnungen lesen.") },
    { area:"secret",component:"OFF CI",file:"ci/road-import.yml",
      change:say("CI benchmarks synthetic road files without production credentials.",
        "Der CI-Leistungstest nutzt synthetische Straßendaten ohne Zugangsdaten für den Produktivbetrieb.") },
    { area:"dependency",component:"road-parser",file:"package.json",
      change:say("Upgrade from 1.0.0 to 1.1.0.","Aktualisierung von 1.0.0 auf 1.1.0.") },
    { ...importer,area:"collection",change:say("The rejection handler reads the account ID.",
      "Bei Ablehnung wird die Kontokennung gelesen.") },
    { ...importer,area:"transfer",change:say("Warnings go to the internal support console.",
      "Warnungen gehen an die interne Supportkonsole.") },
    { ...importer,area:"logging",change:say("Rejection warnings add the importerId field.",
      "Warnungen bei Ablehnung enthalten jetzt das Feld importerId."),
      question:say("Could a temporary request ID replace importerId?",
        "Kann eine temporäre Anfragekennung importerId ersetzen?") },
    { ...importer,area:"retention",change:say("Warnings remain searchable for seven days.",
      "Warnungen bleiben sieben Tage durchsuchbar.") },
    { ...importer,area:"deletion",change:say("Removing the uploaded file leaves its warning in the log.",
      "Beim Löschen der Datei bleibt die Warnung im Protokoll.") },
    { ...importer,area:"compatibility",change:say("Existing road files keep their format.",
      "Bestehende Straßendateien behalten ihr Format.") },
    { ...importer,area:"coupling",change:say("The import worker now uses the parser's batch API.",
      "Der Importdienst nutzt jetzt die Stapelschnittstelle des Parsers.") },
    { ...importer,area:"failure",change:say("A rejected batch stops the import before any writes.",
      "Ein abgelehnter Stapel stoppt den Import vor dem Schreiben.") },
    { ...importer,area:"migration",change:say("The log index needs a field for importerId.",
      "Der Protokollindex benötigt ein Feld für importerId.") },
    { ...importer,area:"rollback",change:say("Revert the worker and dependency together. Existing warnings remain.",
      "Importdienst und Abhängigkeit gemeinsam zurücksetzen. Bisherige Warnungen bleiben erhalten.") },
  ];

  function scan(proposed:boolean):Scan {
    const dependency = "road-parser";
    return { source:"OFF-synthetic-advisories",database:"OFF-2026-01",
      dependencies:[{ name:dependency,version:proposed ? "1.1.0" : "1.0.0" }],
      advisories:mode === "empty" ? [] : [
        { id:"OFF-001",dependency,affected:"<1.2.0",applicability:"applies",
          reason:say("Both versions parse uploaded road names.","Beide Versionen verarbeiten hochgeladene Straßennamen.") },
        proposed ? { id:"OFF-002",dependency,affected:"1.1.0",applicability:"uncertain",
          reason:say("It is unclear whether the optional archive reader is enabled.",
            "Es ist unklar, ob der optionale Archivleser aktiv ist.") } :
          { id:"OFF-003",dependency,affected:"<1.1.0",applicability:"applies",
            reason:say("The old parser reads the affected coordinate format.",
              "Der alte Parser liest das betroffene Koordinatenformat.") },
      ] };
  }
  function run(proposed:boolean):PerformanceRun {
    const small = proposed && mode === "smaller";
    return { dataset:say("Synthetic road network v1","Synthetisches Straßennetz v1"),
      workload:small ? say("Import 100 segments","100 Abschnitte importieren") :
        say("Import 10000 segments","10000 Abschnitte importieren"),
      environment:"Linux x64, 2 vCPU, 512 MiB",versions:"Node 24.1, OFF bench 1.0",
      method:say("Maximum resident memory across five cold starts.",
        "Höchster residenter Speicherverbrauch aus fünf Kaltstarts."),samples:5,
      metrics:[
        { id:"peak-memory",name:say("Peak memory","Spitzenspeicher"),unit:"MiB",kind:"measured",
          value:proposed ? (small ? 64 : 192) : (mode === "zero" ? 0 : 128),
          threshold:{ value:160,source:say("OFF worker budget v1","OFF-Dienstbudget v1"),
            reason:say("Reserve space for two other workers.","Speicher für zwei weitere Dienste freihalten.") } },
        { id:"temporary-disk",name:say("Temporary disk space","Temporärer Speicherplatz"),unit:"MiB",
          kind:"estimated",value:proposed ? (small ? 1 : 24) : 20,
          reason:say("Estimated from the segment count.","Aus der Zahl der Abschnitte geschätzt.") },
        { id:"cpu-time",name:say("CPU time","CPU-Zeit"),unit:"ms",kind:"unknown",
          reason:say("The runner did not collect CPU time.","Der Testlauf erfasste keine CPU-Zeit.") },
        { id:"network",name:say("Network traffic","Netzwerkverkehr"),unit:"MiB",kind:"inapplicable",
          reason:say("The benchmark reads a local file offline.","Der Test liest eine lokale Datei ohne Netzwerkzugriff.") },
      ] };
  }

  const now = Date.now();
  function capture<T>(revision:string,value:T) {
    const proposed = revision === pr.head;
    const times = { revision,observedAt:now - (proposed ? 60000 : 120000),
      expiresAt:proposed && mode === "stale" ? now - 1000 : now + 3600000 };
    if (proposed && (mode === "missing" || mode === "failed" || mode === "skipped"))
      return { ...times,state:mode };
    return { ...times,state:"available" as const,value };
  }
  const baselineScan = capture(pr.base,scan(false)), proposedScan = capture(pr.head,scan(true));
  const baselineRun = capture(pr.base,run(false)), proposedRun = capture(pr.head,run(true));

  function pin(id:string,revision:string,authority:string,value:unknown) {
    const row = sourceRecord({ id,revision,authority,scope:shared.scope.sources,content:canonicalJSON(value),
      handling:{ categories:["synthetic"],audiences:["workspace"],destinations:["review"],obligations:[] } });
    shared.registry.set(id,row);
    shared.originals.set(id,value);
    return sourceRef(row);
  }
  const registration:MeasurementRegistration = {
    subject:structuredClone(shared.target.subject),binding:shared.scope.binding,key:finding.key,requirement,control:check.control,
    effects:pin("effects",pr.head,"reviewer",effects),
    baseline:{ scan:pin("baseline-scan",pr.base,"OFF-scanner",baselineScan),
      performance:pin("baseline-run",pr.base,"OFF-bench",baselineRun) },
    proposed:{ scan:pin("proposed-scan",pr.head,"OFF-scanner",proposedScan),
      performance:pin("proposed-run",pr.head,"OFF-bench",proposedRun) },
  };
  // The raw sample has no registration or reader grant.
  shared.originals.set("private-log","PRIVATE_LOG_SAMPLE");
  shared.blocked.add("private-log");
  if (mode === "restricted") {
    shared.blocked.add("proposed-scan");
    shared.blocked.add("proposed-run");
  }
  const measurements:MeasurementHost = {
    lookup:(_,__,key) => key === registration.key ? structuredClone(registration) : undefined,
    read:ref => structuredClone(shared.originals.get(ref.id)),
  };
  const pull:WorkFact = { type:"pr",number:pr.number,sourceId:pr.sourceId,sourceRevision:pr.head,baseRevision:pr.base,
    title:say("Update the road parser and log rejected imports","Straßenparser aktualisieren und abgelehnte Importe protokollieren"),
    assignment:["owner"],requested:true,since:new Date(f.now()-3600000).toISOString(),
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
    measurements:(repo,n) => matches(repo,n) ? measurements : undefined,
  };
  return { cfg,sources,shared,f,pull,legacy,cleanup:f.cleanup,registration,measurements,
    baselineScan,proposedScan,baselineRun,proposedRun,effects };
}
