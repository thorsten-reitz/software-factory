// One shared road-import PR and an unrelated PR without a structured report.
// The account grants, source restrictions, history and checks use real readers.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { importEngineeringEvidence } from "../runner/engineering-evidence.ts";
import { importPrCI } from "../runner/pr-source.ts";
import { reviewFixture, roadImport } from "../runner/review-findings-fixture.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { writePreference } from "./workspace-preferences.ts";
import type { QueueSources } from "./workspace-queue.ts";
import type { WorkFact } from "./workspace-work-facts.ts";

export function perspectiveFixture(t:TestContext, lang:"en"|"de" = "en", theme:"light"|"navy" = "light") {
  const { f,shared } = reviewFixture(t);
  const { cfg,pr,checks,context,source } = f;
  const de = lang === "de";
  for (const login of ["owner","auditor"]) {
    writePreference(cfg.dataDir,login,"language",lang,"0");
    writePreference(cfg.dataDir,login,"theme",theme,"0");
  }

  // Confirm the CI success separately from the verifier's counterexample.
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
  shared.mapping.rules = [{ perspective:"security-data-protection",kind:"required",
    measure:shared.scope.decision.checks[0].measure,
    reason:de ? "Prüfen, ob die Warnung geschützte Straßendaten enthält." :
      "Check whether the warning reveals restricted road data." }];

  const finding = { ...roadImport(),
    change:de ? "Der Import warnt bei Lücken im Straßennetz." : "The importer now warns about gaps in the road network.",
    relevance:de ? "Fehlende Abschnitte können eine Route unterbrechen." : "Missing road segments can break a route.",
    request:de ? "Prüfen, ob die Warnung verständlich ist und beide Abschnitte erhalten bleiben." :
      "Check that the warning is clear and both road segments are retained.",
    checked:de ? "Zwei Abschnitte mit einer Lücke importiert." : "Imported two segments with a gap.",
    uncertainty:de ? "Große Netze sind noch ungeprüft." : "Large networks remain untested.",
  };
  const intent = de ? "Beide Abschnitte erhalten und auf die Lücke hinweisen." :
    "Keep both road segments and warn about the gap.";
  assert.equal(shared.publish("plan",{ phase:"specification",producer:"planner",attempt:"plan-1",
    findings:[{ ...finding,change:intent,checked:de ? "Anforderung geprüft." : "Reviewed the requirement.",
      result:"not-checked",claims:[{ kind:"assumption",text:intent }] }] }).save(),"recorded");
  assert.equal(shared.publish("build",{ producer:context.builder,attempt:build.attempt,
    findings:[{ ...finding,claims:[{ kind:"fact",text:de ? "Die Warnung erschien." : "The warning appeared." }] }]
  }).save(),"recorded");
  const original = f.originals.get("acceptance");
  assert.ok(original && typeof original !== "string");
  const { check } = original;
  const counterexample = de ? "Beim erneuten Import fehlte der zweite Abschnitt." :
    "The second segment was lost on re-import.";
  assert.equal(shared.publish("acceptance",{ phase:"acceptance",producer:check.producer,attempt:check.execution.attempt,
    findings:[{ ...finding,result:"failed",checked:counterexample,claims:[{ kind:"fact",text:counterexample }],
      evidence:[{ control:check.control,revision:pr.head,reference:fingerprint(original) }] }] }).save(),"recorded");

  const pull:WorkFact = { type:"pr",number:pr.number,sourceId:pr.sourceId,sourceRevision:pr.head,baseRevision:pr.base,
    title:de ? "Lücken beim Import von Straßennetzen anzeigen" : "Show gaps when importing road networks",
    assignment:["owner"],requested:true,since:new Date(f.now()-3600000).toISOString(),
    factoryIssue:context.change.origin.issue.number };
  const engine = f.second.context.change.pr!;
  const legacy:WorkFact = { type:"pr",number:45,sourceId:"OFF-ENGINE-pr-45",sourceRevision:"7".repeat(40),
    baseRevision:"6".repeat(40),title:de ? "Beispiel für Einbahnstraßen ergänzen" : "Add a one-way street example",
    assignment:["auditor"],requested:true,since:new Date(f.now()).toISOString() };
  const sources:QueueSources = {
    assistance:() => undefined, // Skip discovery of any installed assistant.
    read:async (_,repo) => repo === pr.repo ? [pull] : repo === engine.repo ? [legacy] : [],
    historical:async () => null,
    contributions:async (_,repo,numbers) => {
      const item = repo === pr.repo ? pull : repo === engine.repo ? legacy : undefined;
      if (!item || numbers && !numbers.includes(item.number)) return { sources:[],incomplete:false };
      return { sources:[{ repo,repoId:repo === pr.repo ? pr.repoId : engine.repoId,type:"pr",number:item.number,
        title:item.title,sourceId:item.sourceId!,sourceRevision:item.sourceRevision! }],incomplete:false };
    },
    prEvidence:(repo,n) => repo === pr.repo && n === pr.number ? source : undefined,
    reviewReports:(repo,n) => repo === pr.repo && n === pr.number ? shared.host : undefined,
  };
  return { cfg,sources,shared,f,pull,legacy,cleanup:f.cleanup };
}
