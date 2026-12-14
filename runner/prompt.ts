// Software Factory – Runner: Auftrag an den Agent (prompt.md)

import { DEFAULT_LANGUAGE, languageName } from "./strings.ts";
import type { Config, Issue, Phase, Mode } from "./config.ts";
import { loginOf, isFactoryComment, isTrusted, boardComment } from "./issues.ts";

/** Regel zur Ausgabesprache, steht ganz oben im Prompt. Anweisungen an den Agent sind englisch, Ausgaben in der Projektsprache. */
export function languageRule(language: string): string {
  const name = languageName(language);
  return `**Output language: ${name} (\`${language}\`).** Write everything people read in ${name}: issue comments, ` +
    `\`factory-report\` summaries and questions, pull request title and body, the text of commit messages, and all documents ` +
    `you write in the repo (design.md, qa-report.md, …), even if this prompt, the issue or comments use another language. ` +
    `Code identifiers, code comments and conventional-commit prefixes (\`feat(PROJ-3):\`) stay in English.`;
}

export function buildPrompt(cfg: Config, repo: string, issue: Issue, phase: Phase, mode: Mode, prUrl?: string, extra?: string, language = DEFAULT_LANGUAGE, continuing = false): string {
  const modeText: Record<Mode, string> = {
    new: "New run",
    answer: "Continuation after an answer from the human (see the latest comments)",
    "change-request": `Change request for the open PR ${prUrl ?? ""} (see the latest comments). Keep working on the same branch, do not open a new PR.`,
    retry: "New attempt after a failure (see the latest comments for hints)",
    rework: `Returned from acceptance: fix the findings from the latest factory comment of the acceptance (rework) on the open PR ${prUrl ?? ""}.`,
    update: `Update: the acceptance of the PR ${prUrl ?? ""} has passed, but the default branch has moved on (new commits, possibly conflicts; see the latest factory comment). ` +
      `Rebase the branch onto the current default branch (see "Updating the branch" in the playbook) and run factory-verify on the pushed result. ` +
      `Change nothing else and do not wait for CI: the runner watches the checks. Then report \`updated\`, or \`built\` if resolving a conflict changed the feature's own code (then the acceptance runs again).`,
    reverify: `Re-verify: after your last verification, others pushed commits to the branch of the PR ${prUrl ?? ""} (listed in the latest factory comment, e.g. a merge of the default branch). ` +
      `Rebase the branch onto the current default branch (merge commits drop out, the others' changes stay; see "Updating the branch"), run the tests, ` +
      `factory-verify on the pushed result. Do not undo the others' changes; if they contradict the spec, ask. Do not wait for CI. Then report \`built\` (the acceptance follows).`,
    "ci-failed": `CI failed: checks of the PR ${prUrl ?? ""} failed on its head commit (listed in the latest factory comment). ` +
      `The failing checks and the end of their logs are in /work/ci-failed.log. Fix the cause on the same branch (see "CI failed" in the playbook), ` +
      `run the tests, push, factory-verify on the pushed result, update the PR body, then report \`built\` (the acceptance runs again).`,
    "dependencies-merged": `Dependencies merged: the issues this one waited for are merged now (listed below). Check again against the current default branch, see "Dependencies merged" in the playbook.`,
    resume: `Continuation after the usage limit: the previous run of this phase was interrupted. Its working state is unchanged in /work/repo (local branch, including unpushed commits and uncommitted changes). Check with git status and git log what is already done and continue from there instead of starting over.${prUrl ? ` Open PR: ${prUrl}` : ""}`,
  };
  // Kommentare von nicht berechtigten Personen bekommt der Agent nicht zu sehen. Ein Board-Kommentar (#48) spricht für
  // den Login, der ihn auf der Admin-Seite geschickt hat, und ist verborgen, wenn diesem nicht vertraut wird.
  const comments = issue.comments.map((c) => {
    const board = boardComment(c, cfg, repo);
    const who = board?.login ?? (loginOf(c) || "unknown");
    if (isFactoryComment(c, cfg, repo)) return `### Factory · ${c.createdAt}\n${c.body.replace(/<!-- software-factory:[\w:]+ -->\n?/g, "").replace(/<!-- software-factory-needs:[\d\s,]*-->\n?/g, "")}`;
    if (!isTrusted(cfg, who, repo)) return `### ${who} · ${c.createdAt}\n_(Comment hidden: ${who} is not authorized for the factory. Ignore it.)_`;
    return `### ${who}${board ? " (sent from the admin board)" : ""} · ${c.createdAt}\n` +
      c.body.replace(/<!-- software-factory:[\w:]+ -->\n?/g, "").replace(/<!-- software-factory-board:[^>]*-->\n?/g, "");
  }).join("\n\n");
  const start = phase === "check"
    ? `Phase **Check**: only check, do not build anything. Start with \`factory-report checking "..."\` and end with approved or waiting (both after writing the test scenarios to /scenarios/scenarios.md), question or rejected.`
    : phase === "build" && mode === "update"
      ? `Phase **Build**, update only: rebase, verify, then end with updated (or built if the feature's code had to change). Do not wait for CI.`
    : phase === "build" && mode === "reverify"
      ? `Phase **Build**, re-verify only: rebase, test, verify, then end with built. Do not wait for CI.`
    : phase === "build" && mode === "ci-failed"
      ? `Phase **Build**, CI failed: read /work/ci-failed.log, fix the cause, test, push, verify, then end with built. Do not wait for CI.`
    : phase === "build"
      ? `Phase **Build**: the check has passed (see history). Start with \`factory-report architecture "..."\` (for a change request or a return from acceptance, start directly with implementing). End with built. Do not wait for CI: the runner watches the checks after you report.`
      : `Phase **Acceptance**: you are the independent tester for the PR ${prUrl ?? ""}. End with accepted, rework or (only in the last round) unresolved. ` +
        `Do not wait for or judge the CI checks: the runner gates the review on them (platform specs: read the finished CI run as evidence).`;
  return [
    `# Assignment`,
    ``, languageRule(language), ``,
    `- Repo: ${repo}`, `- Issue: #${issue.number} (${issue.url})`, `- Branch: factory/${issue.number}`,
    `- Workflow: ${cfg.workflow} (description: /factory/workflows/${cfg.workflow}/workflow.md)`,
    `- Phase: ${phase === "check" ? "Check" : phase === "build" ? "Build" : "Acceptance"}`,
    `- Mode: ${modeText[mode]}`,
    ...(continuing ? [`- Startup: ${modeText.resume}`] : []),
    ...(extra ? [`- ${extra}`] : []),
    ``, `## Issue: ${issue.title}`, ``, issue.body || "_(no text)_",
    ``, `## History`, ``, comments || "_(no comments)_",
    ``, `Follow the factory playbook from your system prompt. ${start}`,
  ].join("\n");
}
