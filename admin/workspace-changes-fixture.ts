// OFF #44. Each push publishes a supervised build and a new #213 report.
// The comparison must recover each person's history from real #218 decisions.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { importPrCI } from "../runner/pr-source.ts";
import type { Command } from "../runner/review-assessment-journal.ts";
import { specialistHost,type SpecialistDirectory } from "../runner/review-assessments.ts";
import type { Perspective,ReviewFinding } from "../runner/review-contract.ts";
import { reviewFixture } from "../runner/review-findings-fixture.ts";
import { reviewScope } from "../runner/review-policy.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { writePreference } from "./workspace-preferences.ts";
import type { QueueSources } from "./workspace-queue.ts";
import type { WorkFact } from "./workspace-work-facts.ts";

export const changesModes = ["current","first","unavailable","policy","rebase","force"] as const;
type Mode = typeof changesModes[number];

export function changesFixture(t:TestContext,lang:"en"|"de"="en",theme:"light"|"navy"="light",mode:Mode="current") {
  const { f,shared } = reviewFixture(t);
  const { cfg,pr,context,source } = f;
  const { target,access,mapping } = shared;
  const revisions = { base:pr.base,a:pr.head,b:"e".repeat(40),c:"9".repeat(40) };
  const say = (en:string,de:string) => lang === "de" ? de : en;
  for (const login of ["owner","contributor","author","auditor"]) {
    writePreference(cfg.dataDir,login,"language",lang,"0");
    writePreference(cfg.dataDir,login,"theme",theme,"0");
  }
  const ui = "ui-ux", security = "security-data-protection";
  const entry = (qualification:string):SpecialistDirectory => ({
    binding:mapping.binding,qualification,independent:true,transition:"merge",
    authors:["author"],reviewers:["owner","contributor","author"],
  });
  const directory:Record<Perspective,SpecialistDirectory> = {
    [ui]:entry(say("Interface design","Oberflächengestaltung")),
    [security]:entry(say("Security and data protection","Sicherheit und Datenschutz")),
    "architecture-engineering-operations":entry(say("Software engineering","Softwareentwicklung")),
    "product-delivery-domain":entry(say("Road network imports","Straßennetzimporte")),
  };
  function changePolicy(required = !mapping.rules.length) {
    const { measure } = shared.scope.decision.checks[0];
    mapping.rules = required ? [{ perspective:security,kind:"required",measure,
      reason:say("Review data exposed by rejected imports.","Bei abgelehnten Importen offengelegte Daten prüfen.") }] : [];
    if (required) directory[security].measure = measure;
    else delete directory[security].measure;
  }
  shared.host.engineering = source;
  const specialists = specialistHost({ source,review:shared.host,directory:(_,p) => directory[p] });
  const pull:WorkFact = { type:"pr",number:pr.number,sourceId:pr.sourceId,sourceRevision:pr.head,baseRevision:pr.base,
    title:say("Explain rejected road imports","Abgelehnte Straßenimporte erklären"),
    assignment:[],since:new Date(f.now()-3600000).toISOString(),factoryIssue:context.change.origin.issue.number };
  const legacy:WorkFact = { type:"pr",number:45,sourceId:"OFF-ENGINE-pr-45",sourceRevision:"7".repeat(40),
    baseRevision:"6".repeat(40),title:say("Correct the road legend","Straßenlegende korrigieren"),
    assignment:["auditor"],requested:true,since:new Date(f.now()).toISOString() };
  const matches = (repo:string,n:number) => repo === pr.repo && n === pr.number;
  const sources:QueueSources = {
    assistance:() => undefined,
    read:async (_,repo) => repo === pr.repo ? [pull] : repo === f.second.context.change.pr!.repo ? [legacy] : [],
    historical:async () => null,
    prEvidence:(repo,n) => matches(repo,n) ? source : undefined,
    reviewReports:(repo,n) => matches(repo,n) ? shared.host : undefined,
    specialists:(repo,n) => matches(repo,n) ? specialists : undefined,
  };

  function push(head = "8".repeat(40),base = pr.base) {
    if (head !== pr.head || base !== pr.base) {
      pull.baseRevision = context.change.origin.specification.commit = pr.base = base;
      if (head !== pr.head) {
        pull.sourceRevision = context.change.candidate!.commit = pr.head = head;
        context.change.candidate!.tree = fingerprint(["tree",head]).slice(0,40);
        context.change.artefact = "sha256:" + fingerprint([pr.repoId,head]);
        context.effect = fingerprint([pr.repoId,head,"reviewed-effect"]);
      }
      f.ci.revision = pr.merge = fingerprint(["merge",base,head]).slice(0,40);
      f.ci.run = String(Number(f.ci.run) + 1);
      f.expected.id++;
      target.subject = access.subject = { ...target.subject,base,head };
      const scope = reviewScope(cfg,"owner",target,access)!;
      shared.scope = scope;
      mapping.binding = scope.binding;
      mapping.policyRevision = scope.policyRevision;
      for (const item of Object.values(directory)) item.binding = scope.binding;
    }
    assert.equal(f.local(),"recorded");
    f.result("success");
    assert.equal(importPrCI(source),"recorded");
    const original = f.originals.get("tests");
    assert.ok(original && typeof original !== "string");
    const { check } = original;
    const evidence = [{ control:check.control,revision:check.revision,reference:fingerprint(original) }];
    const initial = head === revisions.a, updated = !initial && head !== revisions.b;
    const version = updated ? "1.1.0" : "1.0.0";
    const findings:ReviewFinding[] = [
      { key:"road-warning",perspectives:[ui],files:["src/warning.ts"],criteria:["AC-1"],examples:["two-roads"],evidence,
        change:initial ? say("Flag missing roads.","Fehlende Straßen melden.") :
          say("Explain which roads are missing.","Erklären, welche Straßen fehlen."),
        relevance:say("Importers need to repair gaps.","Lücken müssen vor dem Import geschlossen werden."),
        checked:say("Removed a road from the example.","Eine Straße aus dem Beispiel entfernt."),
        uncertainty:say("Long road names may wrap.","Lange Straßennamen könnten umbrechen."),
        request:say("Read the warning on a narrow screen.","Warnung auf einem schmalen Bildschirm lesen."),
        result:"passed",claims:[{ kind:"fact",text:initial ? say("The warning shows a count.","Die Warnung zeigt eine Anzahl.") :
          say("The warning names the road.","Die Warnung nennt die Straße.") }] },
      { key:"road-parser",perspectives:[ui,security],files:["package.json","src/import.ts"],criteria:["AC-2"],
        examples:["two-roads"],evidence,
        change:say("Validate uploaded roads with road-parser "+version+".","Hochgeladene Straßen mit road-parser "+version+" prüfen."),
        relevance:say("The parser supplies names for warnings.","Der Parser liefert die Namen für Warnungen."),
        checked:say("Imported a file with a gap.","Eine Datei mit einer Lücke importiert."),
        uncertainty:say("Malformed names may appear in diagnostics.","Fehlerhafte Namen könnten in der Diagnose erscheinen."),
        request:say("Check how names reach the warning.","Prüfen, wie Namen in die Warnung gelangen."),
        result:"passed",claims:[{ kind:"fact",text:say("The parser detected the gap.","Der Parser erkannte die Lücke.") }] },
    ];
    if (updated) findings.push({
      key:"road-log",perspectives:[security],files:["src/import.ts"],criteria:["AC-3"],examples:["two-roads"],evidence,
      change:say("Log importerId for rejected road imports.","Bei abgelehnten Straßenimporten importerId protokollieren."),
      relevance:say("Support can identify the importer.","Der Support kann die importierende Person erkennen."),
      checked:say("Inspected a synthetic log entry.","Einen synthetischen Protokolleintrag geprüft."),
      uncertainty:say("The retention period is unknown.","Die Aufbewahrungsdauer ist unbekannt."),
      request:say("Check access and retention.","Zugriff und Aufbewahrung prüfen."),
      result:"inconclusive",claims:[{ kind:"fact",text:say("The log contains importerId.","Das Protokoll enthält importerId.") }],
    });
    assert.equal(shared.publish("build-"+check.attempt,{ producer:context.builder,attempt:check.execution.attempt,
      findings }).save(),"recorded");
  }

  function submit(login:string,key:string,command:Omit<Command,"version">) {
    const row = shared.read(login)!.findings.find(r => !r.stale && r.key === key)!;
    const { version } = specialists.read(login,target,row.id)!.detail!;
    assert.equal(specialists.submit(login,target,row.id,{ version,...command }).status,200);
  }
  function assess(login:string) {
    const owner = login === "owner";
    submit(login,"road-warning",{ kind:"assess",perspective:ui,judgement:owner ? "concern" : "clear",
      text:owner ? say("Which road is missing from the map?","Welche Straße fehlt auf der Karte?") :
        say("I could identify the missing road.","Ich konnte die fehlende Straße erkennen.") });
    submit(login,"road-parser",{ kind:"assess",perspective:security,judgement:"clear",
      text:say("The parser rejected the invalid input.","Der Parser hat die ungültige Eingabe abgelehnt.") });
  }
  if (mode !== "policy") changePolicy(true);
  if (mode === "first") push(revisions.c);
  else {
    push(revisions.a);
    assess("owner");
    if (mode === "policy") changePolicy(true);
    else if (mode === "rebase") push(revisions.a,"6".repeat(40));
    else if (mode === "force") push(revisions.c);
    else {
      submit("owner","road-parser",{ kind:"investigate",perspective:security,to:"contributor",
        text:say("Can a rejected file expose a road name?","Kann eine abgelehnte Datei einen Straßennamen preisgeben?") });
      push(revisions.b);
      assess("contributor");
      push(revisions.c);
      if (mode === "unavailable") shared.controls.retained = false;
    }
  }
  return { cfg,sources,f,shared,pull,legacy,specialists,directory,revisions,push,changePolicy,cleanup:f.cleanup };
}
