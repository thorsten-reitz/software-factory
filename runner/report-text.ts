// Project-language copy for the host-published factory-report protocol.
// The publisher adds the primary marker and the attempt receipt to each comment.
import { textLang } from "./strings.ts";

export type ReportTextInput = {
  stage: string; summary: string; question: string; pr: string; needs: number[]; body: string;
  options?: string[]; recommend?: number;
};

const copy = {
  de: {
    approved: "### ✅ Geprüft und freigegeben",
    approvedNote: "_Die Factory entwickelt das Feature, sobald ein Platz frei ist._",
    question: "### ❓ Rückfrage",
    questionNote: "_Antworte einfach hier im Issue. Die Factory macht danach automatisch weiter._",
    recommended: "(empfohlen)",
    optionsNote: "_Antworte mit dem Buchstaben, gern mit einer Notiz dazu, oder beschreib eine andere Lösung. Die Factory macht danach automatisch weiter._",
    rejected: "### ⛔ So kann die Factory das nicht umsetzen",
    rejectedNote: "_Wenn du die Spec angepasst hast, schreib hier einen kurzen Kommentar. Dann prüft die Factory erneut._",
    waiting: "### ⏳ Geprüft, wartet auf Abhängigkeiten",
    waitingFor: "Wartet auf:",
    waitingNote: "_Du musst nichts tun. Sobald diese Issues gemergt sind, gleicht die Factory die Spec kurz mit dem neuen Stand ab und baut dann von selbst._",
    built: "### 🔎 Pull Request erstellt, unabhängige Abnahme folgt:",
    accepted: "### ✅ Abnahme bestanden:",
    acceptedNote: "_Sobald die CI-Checks des Pull Requests grün sind, setzt die Factory das Issue auf Review. Du musst nichts tun._",
    updating: "### ✅ Abnahme bestanden, die Factory bringt den Branch noch auf den neuen Stand:",
    updatingNote: (branch: string, behind: number) =>
      `_\`${branch}\` hat seit dem Bau ${behind} neue(n) Commit(s). Die Factory rebased den Branch, lässt die Checks laufen und meldet dann Review. Du musst nichts tun._`,
    updated: "### ✅ Branch auf dem neuen Stand:",
    acceptancePR: "### ✅ Unabhängige Abnahme",
    unresolved: "### ⚠️ Abnahme nicht bestanden, du entscheidest:",
    unresolvedNote: "_Die Factory hat die Befunde nach mehreren Runden nicht beheben können. Sobald die CI-Checks ein Ergebnis haben, kommt der PR ins Review: Prüf ihn dann selbst, Änderungswünsche hier ins Issue schreiben, oder PR schließen._",
    unresolvedPR: "### ⚠️ Unabhängige Abnahme: nicht bestanden",
    rework: "### 🔁 Abnahme nicht bestanden, zurück in die Entwicklung",
    failed: "### ⚠️ Die Factory kommt nicht weiter",
    failedNote: "_Schreib einen Kommentar mit einem Hinweis, dann versucht sie es erneut._",
  },
  en: {
    approved: "### ✅ Checked and approved",
    approvedNote: "_The factory builds the feature as soon as a slot is free._",
    question: "### ❓ Question",
    questionNote: "_Just reply here in the issue. The factory continues automatically afterwards._",
    recommended: "(recommended)",
    optionsNote: "_Answer with the letter, add a note if you like, or describe another solution. The factory continues automatically afterwards._",
    rejected: "### ⛔ The factory cannot build it like this",
    rejectedNote: "_Once you have updated the spec, write a short comment here. The factory then checks again._",
    waiting: "### ⏳ Checked, waiting for dependencies",
    waitingFor: "Waiting for:",
    waitingNote: "_Nothing to do for you. Once these issues are merged, the factory briefly compares the spec with the new state and then builds by itself._",
    built: "### 🔎 Pull request created, independent acceptance follows:",
    accepted: "### ✅ Acceptance passed:",
    acceptedNote: "_As soon as the CI checks of the pull request are green, the factory sets the issue to Review. Nothing to do for you._",
    updating: "### ✅ Acceptance passed, the factory is bringing the branch up to date first:",
    updatingNote: (branch: string, behind: number) =>
      `_\`${branch}\` has ${behind} new commit(s) since the build. The factory rebases the branch, runs the checks and then reports review. Nothing to do for you._`,
    updated: "### ✅ Branch up to date:",
    acceptancePR: "### ✅ Independent acceptance",
    unresolved: "### ⚠️ Acceptance failed, your decision:",
    unresolvedNote: "_The factory could not fix the findings after several rounds. Once the CI checks have a result, the PR goes to review: check it yourself then, write change requests here in the issue, or close the PR._",
    unresolvedPR: "### ⚠️ Independent acceptance: failed",
    rework: "### 🔁 Acceptance failed, back to development",
    failed: "### ⚠️ The factory is stuck",
    failedNote: "_Write a comment with a hint and it will try again._",
  },
};

export function reportText(r: ReportTextInput, language: string, branch: string, behind: number): { text: string; prText?: string } {
  const t = copy[textLang(language)];
  const paragraphs = (...parts: string[]) => parts.filter(Boolean).join("\n\n");
  const { summary, question, pr, body } = r;
  switch (r.stage) {
    case "approved": return { text: paragraphs(t.approved, summary, t.approvedNote) };
    case "rejected": return { text: paragraphs(t.rejected, summary, question, t.rejectedNote) };
    case "question": {
      const options = r.options?.map((option, i) =>
        `- **${"ABCD"[i]}** ${option}${r.recommend === i + 1 ? " " + t.recommended : ""}`).join("\n") ?? "";
      return { text: paragraphs(t.question, summary, question, options, options ? t.optionsNote : t.questionNote) };
    }
    case "waiting": {
      const heading = `<!-- software-factory-needs: ${r.needs.join(" ")} -->\n${t.waiting}`;
      const list = r.needs.map(n => "#" + n).join(", ");
      return { text: paragraphs(heading, summary, t.waitingFor + " " + list, t.waitingNote) };
    }
    case "built": return { text: paragraphs(t.built + " " + pr, summary) };
    case "updated": return { text: paragraphs(t.updated + " " + pr, summary, t.acceptedNote) };
    case "accepted": {
      const heading = behind > 0 ? t.updating : t.accepted;
      const note = behind > 0 ? t.updatingNote(branch, behind) : t.acceptedNote;
      return { text: paragraphs(heading + " " + pr, summary, body, note),
        ...(body ? { prText: paragraphs(t.acceptancePR, body) } : {}) };
    }
    case "unresolved": return { text: paragraphs(t.unresolved + " " + pr, summary, body, t.unresolvedNote),
      prText: paragraphs(t.unresolvedPR, body) };
    case "rework": return { text: paragraphs(t.rework, summary, body) };
    case "failed": return { text: paragraphs(t.failed, summary, t.failedNote) };
    default: throw Error("Expected a terminal report stage");
  }
}
