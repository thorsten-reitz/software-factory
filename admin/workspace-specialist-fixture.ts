// Two isolated OFF examples with the same actors. The required case uses
// the #217 captures. The documentation edit needs only the #213 build report.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { importPrCI } from "../runner/pr-source.ts";
import { specialistHost,type SpecialistDirectory } from "../runner/review-assessments.ts";
import type { Perspective,ReviewFinding } from "../runner/review-contract.ts";
import { reviewFixture } from "../runner/review-findings-fixture.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { measurementFixture } from "./workspace-measurement-fixture.ts";
import { writePreference } from "./workspace-preferences.ts";
import type { QueueSources } from "./workspace-queue.ts";
import type { WorkFact } from "./workspace-work-facts.ts";

type Language = "en"|"de";
type Theme = "light"|"navy";

function documentation(t:TestContext,lang:Language,theme:Theme) {
  const { f,shared } = reviewFixture(t);
  const { cfg,pr,source,context } = f;
  const say = (en:string,de:string) => lang === "de" ? de : en;
  for (const login of ["owner","auditor"]) {
    writePreference(cfg.dataDir,login,"language",lang,"0");
    writePreference(cfg.dataDir,login,"theme",theme,"0");
  }
  assert.equal(f.local(),"recorded");
  f.result("success");
  assert.equal(importPrCI(source),"recorded");
  shared.host.engineering = source;
  const original = f.originals.get("tests");
  assert.ok(original && typeof original !== "string");
  const { check } = original;
  const finding:ReviewFinding = {
    key:"road-guide",perspectives:["product-delivery-domain"],
    change:say("Correct the order of the road import steps in the guide.",
      "Reihenfolge der Schritte für den Straßenimport in der Anleitung korrigieren."),
    relevance:say("Readers need to choose a file before checking it.",
      "Vor der Prüfung muss eine Datei ausgewählt werden."),
    checked:say("Ran the import tests on the documented example.",
      "Importtests mit dem dokumentierten Beispiel ausgeführt."),
    uncertainty:say("The example may need a note about incomplete files.",
      "Möglicherweise fehlt ein Hinweis auf unvollständige Dateien."),
    request:say("Check whether the corrected instructions are clear.",
      "Prüfen, ob die korrigierte Anleitung verständlich ist."),
    result:"passed",files:["docs/road-import.md"],criteria:["AC-1"],examples:["road-network"],
    claims:[{ kind:"fact",text:say("The guide now starts with file selection.",
      "Die Anleitung beginnt nun mit der Dateiauswahl.") }],
    evidence:[{ control:check.control,revision:check.revision,reference:fingerprint(original) }],
  };
  assert.equal(shared.publish("build",{ producer:context.builder,attempt:check.execution.attempt,findings:[finding] }).save(),"recorded");
  const pull:WorkFact = { type:"pr",number:pr.number,sourceId:pr.sourceId,sourceRevision:pr.head,baseRevision:pr.base,
    title:say("Correct the road import guide","Anleitung für den Straßenimport korrigieren"),
    assignment:[],since:new Date(f.now()-3600000).toISOString(),factoryIssue:context.change.origin.issue.number };
  const legacy:WorkFact = { type:"pr",number:45,sourceId:"OFF-ENGINE-pr-45",sourceRevision:"7".repeat(40),
    baseRevision:"6".repeat(40),title:say("Fix a broken link","Verweis korrigieren"),
    assignment:["auditor"],requested:true,since:new Date(f.now()).toISOString() };
  const matches = (repo:string,n:number) => repo === pr.repo && n === pr.number;
  const sources:QueueSources = {
    assistance:() => undefined,
    read:async (_,repo) => repo === pr.repo ? [pull] : repo === f.second.context.change.pr!.repo ? [legacy] : [],
    historical:async () => null,
    prEvidence:(repo,n) => matches(repo,n) ? source : undefined,
    reviewReports:(repo,n) => matches(repo,n) ? shared.host : undefined,
  };
  return { cfg,sources,shared,f,pull,legacy,cleanup:f.cleanup };
}

export function specialistFixture(t:TestContext,lang:Language="en",theme:Theme="light",mode:"required"|"optional"="required") {
  const required = mode === "required";
  const state = required ? measurementFixture(t,lang,theme) : documentation(t,lang,theme);
  const { cfg,sources,shared,f,pull } = state;
  const say = (en:string,de:string) => lang === "de" ? de : en;
  for (const login of ["author","contributor"]) {
    writePreference(cfg.dataDir,login,"language",lang,"0");
    writePreference(cfg.dataDir,login,"theme",theme,"0");
  }
  // GitHub has not requested a review. Any specialist task is local.
  pull.assignment = [];
  pull.requested = false;
  const entry = (qualification:string,mandatory = false):SpecialistDirectory => ({
    binding:shared.scope.binding,qualification,independent:mandatory,transition:"merge",
    authors:["author"],reviewers:["owner","contributor","author"],
    ...(mandatory && { measure:shared.scope.decision.checks[0].measure }),
  });
  const directory:Record<Perspective,SpecialistDirectory> = {
    "ui-ux":entry(say("Interface design","Oberflächengestaltung")),
    "security-data-protection":entry(say("Security and data protection","Sicherheit und Datenschutz"),required),
    "architecture-engineering-operations":entry(say("Software engineering","Softwareentwicklung")),
    "product-delivery-domain":entry(say("Road network imports","Straßennetzimporte")),
  };
  const specialists = specialistHost({
    source:f.source,review:shared.host,directory:(_,perspective) => directory[perspective],
    measurements:sources.measurements?.(f.pr.repo,f.pr.number),scenarios:sources.scenarios?.(f.pr.repo,f.pr.number),
  });
  sources.specialists = (repo,n) => repo === f.pr.repo && n === f.pr.number ? specialists : undefined;
  return { ...state,directory,specialists };
}
