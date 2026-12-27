import { test } from "node:test";
import assert from "node:assert/strict";
import { reportText, type ReportTextInput } from "./report-text.ts";

const report: ReportTextInput = { stage: "question", summary: "Summary", question: "Which one?",
  pr: "https://github.com/a/b/pull/42", needs: [12, 15], body: "Evidence\n\n- Regression test" };

test("questions preserve letter answers and the one-based recommendation in the project language", () => {
  const options = ["First", "Second", "Third", "Fourth"];
  const { text } = reportText({ ...report, options, recommend: 2 }, "DE-CH", "main", 0);
  assert.ok(text.startsWith("### ❓ Rückfrage\n\nSummary\n\nWhich one?\n\n" +
    "- **A** First\n- **B** Second (empfohlen)\n- **C** Third\n- **D** Fourth\n\n_Antworte mit dem Buchstaben"));
  const free = reportText(report, "fr", "main", 0);
  assert.ok(free.text.startsWith("### ❓ Question\n\nSummary\n\nWhich one?\n\n_Just reply here"));
});

test("the dependency marker and references come from the same ordered list", () => {
  const { text } = reportText({ ...report, stage: "waiting" }, "en", "main", 0);
  assert.ok(text.startsWith("<!-- software-factory-needs: 12 15 -->\n### ⏳ Checked, waiting for dependencies"));
  assert.ok(text.includes("\n\nWaiting for: #12, #15\n\n"));
});

test("acceptance attaches evidence to the PR, while the issue explains CI or the required update", () => {
  const accepted = { ...report, stage: "accepted" };
  const ok = reportText(accepted, "en", "trunk", 0);
  assert.ok(ok.text.includes(report.pr + "\n\nSummary\n\n" + report.body + "\n\n_As soon as the CI checks"));
  assert.equal(ok.prText, "### ✅ Independent acceptance\n\n" + report.body);
  const behind = reportText(accepted, "en", "trunk", 3);
  assert.equal(behind.prText, ok.prText);
  assert.ok(behind.text.includes("`trunk` has 3 new commit(s)"));
  assert.equal(reportText({ ...accepted, body: "" }, "en", "main", 0).prText, undefined);
  const unresolved = reportText({ ...report, stage: "unresolved" }, "de", "main", 3);
  assert.equal(unresolved.prText, "### ⚠️ Unabhängige Abnahme: nicht bestanden\n\n" + report.body);
  assert.ok(unresolved.text.includes("du entscheidest: " + report.pr));
  assert.ok(unresolved.text.includes(report.body));
  const rework = reportText({ ...report, stage: "rework" }, "en", "main", 0);
  assert.equal(rework.prText, undefined);
  assert.ok(rework.text.endsWith(report.body));
});
