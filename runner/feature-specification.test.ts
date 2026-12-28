import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseIndex, specRefOf } from "./feature-index.ts";
import {
  checkFeature, emptyFeature, featureCatalogue, featureLimit, featurePreview, validFeatureForm,
  type FeatureForm, type FeatureSnapshot,
} from "./feature-specification.ts";
import type { SpecEvaluator } from "./spec-assessment.ts";

function snapshot(): FeatureSnapshot {
  return { repo: "example/roads", repoId: "ROADS", head: "a".repeat(40), branch: "main",
    language: "en", specs: {}, index: "", issues: [] };
}
const roads: FeatureForm = {
  ...emptyFeature("PROJ-1"), title: "Road connectivity",
  story: "As a consultant I want to find disjoint road networks so I can assess coverage.",
  scope: "Report the number of components.", exclusions: "Automatic repairs.",
  criteria: "Given two separate loops, when checked, then report two components.\n" +
    "Given the loops joined by one bridge, when checked, then report one component.",
  edges: "Given an empty network, when checked, then report zero components.",
  security: "Read only the submitted dataset.", inputs: "Road links\nRoad nodes", outputs: "Component count",
  decisions: "Report the count because disconnected groups can be intentional.",
};
const evaluator: SpecEvaluator = input => ({
  findings: [], dependencies: [], scenarios: input.criteria.filter(c => !c.id.startsWith("EC-")).map((c,i) => ({
    id: "S-" + (i + 1), criterion: c.id, given: "Road links", when: "Run check", then: "Report count",
  })),
});
function merge(source: FeatureSnapshot, form: FeatureForm = roads) {
  const proposal = featurePreview(source,form,"2026-01-01");
  source.index = proposal.index;
  source.specs[proposal.path] = proposal.spec;
  return proposal;
}

test("#137 new feature, reviewed bytes, shared checker, exact issue and no private fields", () => {
  const source = snapshot();
  const draft = featurePreview(source,roads,"2026-01-01");
  assert.equal(draft.path,"features/PROJ-1-road-connectivity/spec.md");
  assert.equal(draft.report.state,"ready");
  assert.equal(source.index,"");
  assert.equal(checkFeature(source,draft.path,evaluator).report.state,"blocked");
  merge(source);
  assert.equal(featureCatalogue(source).next,"PROJ-2");
  assert.deepEqual(featureCatalogue(source).features[0].inputs,["Road links","Road nodes"]);
  assert.equal(checkFeature(source,draft.path).report.state,"blocked");
  const { report, issue } = checkFeature(source,draft.path,input => {
    assert.equal(input.rules,readFileSync(new URL("../local-skills/to-factory/check-rules.md",import.meta.url),"utf8"));
    assert.deepEqual(input.criteria.map(c => c.id),["AC-1","AC-2","EC-1"]);
    assert.equal(input.spec,draft.spec);
    return evaluator(input);
  });
  assert.equal(report.state,"ready");
  assert.equal(issue.title,"PROJ-1: Road connectivity");
  assert.equal(issue.body.split("\n")[0],"Spec: " + draft.path);
  assert.deepEqual(specRefOf(issue.body), { id: roads.id, path: draft.path });
  assert.match(issue.body,/AC-2: Given/);
  assert.doesNotMatch(issue.body,/Product Decisions|intentional|Edge Cases|empty network|EC-1/);
  assert.equal(checkFeature(source,draft.path,evaluator).report.revision,report.revision);
  const newer = { ...source, head: "b".repeat(40) };
  assert.notEqual(checkFeature(newer,draft.path,evaluator).report.revision,report.revision);
  assert.equal(featurePreview(source,roads).report.state,"blocked");
  const revised = featurePreview(source,{ ...roads, title: "Network checks" },"2026-01-02",draft.path);
  assert.equal(revised.path,draft.path);
  assert.equal(revised.report.state,"ready");
  assert.equal(parseIndex(revised.index).length,1);
  assert.equal(parseIndex(revised.index)[0].name,"Network checks");
  assert.equal(featurePreview(source,roads,"2026-01-02",draft.path.replace("road","car")).report.state,"blocked");
});

test("#137 a full catalogue allows correction of an existing specification only", () => {
  const source = snapshot(), prior = merge(source);
  for (let id=2; id<=featureLimit; id++) source.specs["features/PROJ-" + id + "/spec.md"] = "# Prior feature\n";
  const added = featurePreview(source,{ ...roads,id:"PROJ-" + (featureLimit + 1) });
  assert.equal(added.report.state,"blocked");
  assert.equal(added.index,source.index);
  assert.equal(featurePreview(source,roads,"2026-01-02",prior.path).report.state,"ready");
});

test("#137 German project setup index, explicit build order and unaltered CRLF", () => {
  const source = snapshot();
  source.language = "de";
  source.index = ["# Funktionsübersicht", "", "| ID | Feature | Typ | Status | Ordner |", "| --- | --- | --- | --- | --- |",
    "| PROJ-1 | Vorgaben | Plattform | Roadmap | |", "| PROJ-2 | CI | Plattform | Roadmap | |",
    "", "Bau-Reihenfolge", "", "PROJ-1 → PROJ-2", "", "Nächste Produkt-ID — PROJ-3", ""].join("\r\n");
  assert.equal(featureCatalogue(source).next,"PROJ-3");
  const proposal = merge(source,{ ...roads, id: "PROJ-3", title: "Straßennetz prüfen",
    criteria: "Angenommen zwei getrennte Kreise, wenn geprüft, dann melde zwei Komponenten.",
    edges: "Angenommen keine Straßen, wenn geprüft, dann melde null Komponenten." });
  assert.equal(proposal.report.state,"ready");
  assert.match(proposal.index,/\| PROJ-3 \| Straßennetz prüfen \| Produkt \| Planned \| features\/PROJ-3-strassennetz-prufen\/ \|/);
  assert.match(proposal.index,/Nächste Produkt-ID — PROJ-4/);
  assert.doesNotMatch(proposal.index,/(?<!\r)\n/);
  assert.match(proposal.spec,/## Akzeptanzkriterien\n- \[ \] AK-1:/);
  const checked = checkFeature(source,proposal.path,evaluator);
  assert.equal(checked.report.state,"ready");
  assert.match(checked.issue.body,/Akzeptanzkriterien \(Kurzfassung\):\*\*\n- AK-1/);
  assert.deepEqual(featureCatalogue(source).features[1].dependencies,["PROJ-1"]);
});

test("#137 cycles, unknown IDs, duplicate IDs and blocked descendants leave unrelated work available", () => {
  const source = snapshot();
  const one = merge(source,{ ...roads, dependencies: "PROJ-2" });
  merge(source,{ ...roads, id: "PROJ-2", dependencies: "PROJ-1" });
  merge(source,{ ...roads, id: "PROJ-3", dependencies: "PROJ-99" });
  const four = merge(source,{ ...roads, id: "PROJ-4", dependencies: "PROJ-3" });
  const five = merge(source,{ ...roads, id: "PROJ-5" });
  const graph = featureCatalogue(source);
  assert.deepEqual(graph.order,["PROJ-5"]);
  assert.equal(graph.features[3].state,"blocked");
  assert.match(checkFeature(source,one.path,evaluator).report.findings[0].detail,/Cycle/);
  assert.ok(checkFeature(source,four.path,evaluator).report.findings.some(f => f.feature === "PROJ-3" && /99/.test(f.detail)));
  assert.equal(checkFeature(source,five.path,evaluator).report.state,"ready");
  source.index += "| PROJ-5 | Duplicate | Planned | |\n";
  assert.equal(checkFeature(source,five.path,evaluator).report.state,"blocked");
});

test("#137 closed, missing, pending and merged dependencies follow the existing factory rules", () => {
  const source = snapshot();
  source.label = "build-me";
  merge(source);
  const two = merge(source,{ ...roads,id:"PROJ-2",dependencies:"PROJ-1: Component count" });
  const check = () => checkFeature(source,two.path,evaluator);
  assert.equal(check().report.state,"question");
  const issue = { title:"PROJ-11: Lookalike", number:11, state:"OPEN", labels:["build-me"] };
  source.issues.push(issue);
  assert.equal(check().report.state,"question");
  issue.title = "PROJ-1: Test";
  assert.equal(check().report.state,"waiting");
  assert.deepEqual(check().report.waiting,[11]);
  assert.match(check().issue.body,/\*\*Depends on:\*\* #11 \(PROJ-1\)/);
  issue.state = "CLOSED";
  assert.equal(check().report.state,"question");
  issue.labels.push("factory:review");
  assert.equal(check().report.state,"waiting");
  issue.labels.push("factory:done");
  assert.equal(check().report.state,"ready");
  assert.deepEqual(check().report.dependencies,[{ id:"PROJ-1", issue:11, state:"merged" }]);
  assert.doesNotMatch(check().issue.body,/Depends on/);
  source.issues.push({ ...issue, title:"PROJ-2: Existing", number:12 });
  assert.equal(check().report.state,"blocked");
});

test("#137 edits replace old findings, unmet human prerequisites remain visible, a semantic rejection wins", () => {
  const source = snapshot();
  const broken = merge(source,{ ...roads,criteria:"Check it.",decisions:"",prerequisites:"[ ] Assign reviewer" });
  const report = checkFeature(source,broken.path,evaluator).report;
  assert.equal(report.state,"human");
  assert.deepEqual(report.prerequisites,[{ text:"Assign reviewer", done:false }]);
  assert.ok(report.findings.some(f => f.rule === 8 && f.detail.includes("reviewer")));
  assert.ok(report.findings.some(f => f.state === "question" && f.detail.includes("AC-1")));
  assert.ok(report.findings.some(f => f.detail.includes("Product Decisions")));
  const revised = featurePreview(source,{ ...roads, prerequisites:"[x] Assign reviewer" },"2026-01-02",broken.path);
  source.specs[broken.path] = revised.spec;
  assert.equal(checkFeature(source,broken.path,evaluator).report.state,"ready");
  const rejected = checkFeature(source,broken.path,() => ({ findings:[
    { rule: 5, outcome: "rejected", detail: "Missing stack capability" }], dependencies: [], scenarios: [] }));
  assert.equal(rejected.report.state,"blocked");
  assert.equal(rejected.report.findings[0].rule,5);
});

test("#137 no unchecked title injection, private draft field, unsafe public content or implied review", () => {
  const source = snapshot();
  assert.equal(validFeatureForm({ ...roads, delivery: "private" }),false);
  assert.equal(validFeatureForm({ ...roads, criteria: "token=synthetic-example" }),false);
  assert.equal(featurePreview(source,{ ...roads, title: "Roads\n## Other" }).report.state,"blocked");
  for (const story of ["PRIVATE_NOTE","Spec: features/PROJ-4-other/spec.md","[restricted]","![data](https://example.org)"]) {
    const rejected = featurePreview(source,{ ...roads,story });
    assert.equal(rejected.report.state,"blocked");
    assert.ok(rejected.report.disclosure.length);
    assert.equal(rejected.issue.body,"");
  }
  assert.equal(featurePreview(source,{ ...roads, questions:"Interpretation?" }).report.state,"question");
  const draft = merge(source);
  assert.equal(checkFeature(source,draft.path,() => { throw Error("Unavailable"); }).report.state,"blocked");
});
