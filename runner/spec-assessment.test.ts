import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assessmentRevision, assessSpecification, type SpecEvaluator } from "./spec-assessment.ts";

const criterion = "- [ ] AC-1: Given two disjoint loops, when checked, then report two components.";
const edge = "- EC-1: Empty roads give zero components.";
const spec = [
  "# PROJ-55: Roads", "## User Stories", "- PRIVATE_NOTE", "## Acceptance Criteria", criterion,
  "<!-- PRIVATE_COMMENT", "- AC-4: PRIVATE_DRAFT", "-->", "## Edge Cases", edge + " <!-- PRIVATE -->",
  "## Other", "- AC-2: PRIVATE_APPENDIX",
  "```md", "## Acceptance Criteria", "- AC-3: PRIVATE_EXAMPLE", "```",
].join("\n");
const scenario = { id: "S-1", criterion: "AC-1", given: "PRIVATE_SCENARIO", when: "Check roads", then: "Two components" };
const approved = (): ReturnType<SpecEvaluator> => ({ findings: [], dependencies: [], scenarios: [scenario] });

test("#246 the checker sees the pinned spec and shared instructions, the builder only template criteria", () => {
  let received: Parameters<SpecEvaluator>[0] | undefined;
  const result = assessSpecification(spec, input => {
    received = structuredClone(input);
    input.criteria[0].text = "PRIVATE_DELIBERATION";
    return approved();
  })!;
  assert.equal(received!.spec, spec);
  assert.equal(received!.rules, readFileSync(new URL("../local-skills/to-factory/check-rules.md", import.meta.url), "utf8"));
  assert.equal(received!.playbook, readFileSync(new URL("../playbooks/factory.md", import.meta.url), "utf8"));
  assert.equal(received!.revision, result.revision);
  assert.equal(assessmentRevision(spec), result.revision);
  assert.equal(result.status, "approved");
  assert.equal(result.next, "builder");
  assert.deepEqual(result.brief.criteria, [{ id: "AC-1", text: criterion }, { id: "EC-1", text: edge }]);
  assert.doesNotMatch(JSON.stringify(result.brief), /PRIVATE/);
  assert.deepEqual(result.scenarios, [scenario]);
  assert.notEqual(assessSpecification(spec + "\n", approved)!.revision, result.revision);
});

test("#246 the shared check precedence keeps unresolved contracts ahead of pending dependencies", () => {
  const record = approved();
  const check = () => assessSpecification(spec, () => record)!;
  record.dependencies.push({ issue: 27, state: "open" });
  const waiting = check();
  assert.deepEqual([waiting.status, waiting.next, waiting.scenarios], ["waiting", "dependency", [scenario]]);
  record.dependencies[0].state = "merged";
  assert.equal(check().status, "approved");
  record.dependencies[0].state = "missing";
  assert.equal(check().status, "clarification");
  record.dependencies[0].state = "open";
  record.findings.push({ rule: 4, outcome: "question", detail: "Which contract?" });
  const question = check();
  assert.deepEqual([question.status, question.next, question.scenarios], ["clarification", "owner", []]);
  record.findings.push({ rule: 5, outcome: "rejected", detail: "Unsupported new service" });
  const rejected = check();
  assert.deepEqual([rejected.status, rejected.next, rejected.scenarios], ["rejected", "author", []]);
  assert.equal(waiting.dependencies[0].state, "open");
  assert.equal(waiting.findings.length, 0);
});

test("#246 every acceptance criterion needs a distinct, complete scenario with a real reference", () => {
  const german = "## Akzeptanzkriterien\r\n- [x] AK-1: Zwei Komponenten.\r\n- [ ] AK-2: Eine Komponente.";
  const record = approved();
  record.scenarios[0] = { ...scenario, criterion: "AK-1" };
  assert.equal(assessSpecification(german, () => record), undefined);
  record.scenarios.push({ ...scenario, criterion: "AK-2" });
  assert.equal(assessSpecification(german, () => record), undefined);
  record.scenarios[1].id = "S-2";
  assert.equal(assessSpecification(german, () => record)?.status, "approved");
  record.scenarios[1].then = "  ";
  assert.equal(assessSpecification(german, () => record), undefined);
  for (const invalid of ["", "## Notes\n" + criterion, spec.replace(criterion, criterion + "\n" + criterion),
    spec.replace(criterion, "- [ ] AC-1: "), spec.replace(criterion, "- [ ] Unnumbered")])
    assert.equal(assessSpecification(invalid, approved), undefined);
});

test("#246 a failed or malformed review cannot inject a brief, status or permissive dependency", () => {
  assert.equal(assessSpecification(spec, () => { throw Error("PRIVATE_DIAGNOSTIC"); }), undefined);
  for (const change of [
    { brief: { criteria: ["PRIVATE_SCENARIO"] } }, { status: "approved" },
    { findings: [{ rule: 1, outcome: "approved", detail: "no" }] },
    { scenarios: [{ ...scenario, criterion: "AC-2" }] },
    { scenarios: [{ ...scenario, prompt: "PRIVATE" }] },
    { dependencies: [{ issue: 8, state: "unknown" }] },
    { dependencies: [{ issue: 8, state: "open" }, { issue: 8, state: "merged" }] },
  ]) assert.equal(assessSpecification(spec, () => ({ ...approved(), ...change }) as ReturnType<SpecEvaluator>), undefined);
});
