// The host selects the public projection and transition independently of
// the v1 event. Parsing a proposal grants no publication or job authority.
import { isDeepStrictEqual } from "node:util";
import { uuid, validSource } from "../admin/workspace-contribution-store.ts";
import { scan } from "./archive-files.ts";
import type { Container } from "./config.ts";
import type { Change, Execution } from "./engineering-contract.ts";
import { validOrigin, type EngineeringOrigin } from "./engineering-origin.ts";
import { redact } from "./jobfiles.ts";
import { parseEvent } from "./report-events.ts";
import { OPTION_LETTERS } from "./report.ts";

export type ReportPlan = {
  origin: EngineeringOrigin; execution: Execution; sequence: number; stage: string; language: "en" | "de";
  mode?: "update"; pr?: NonNullable<Change["pr"]>;
  summary: string; question?: string; options?: string[]; recommend?: number; needs?: number[]; body?: string;
};

// Only reviewed plain lines. The host adds every link, marker and option
// label. A report cannot introduce a mention, Markdown or an attachment.
function plain(s: string) {
  if (typeof s !== "string" || !s.trim() || !s.isWellFormed() || redact(s) !== s ||
      !/^[\p{L}\p{M}\p{N} ,.!?'’"()+-]+$/u.test(s) ||
      /(?:^\s*(?:[-+]|\d+[.)])\s|[\p{L}\p{N}]\.[\p{L}]|\b[a-f0-9]{7,64}\b)/iu.test(s)) return false;
  scan(Buffer.from(s));
  return true;
}

export function parseSupervisedReport(plan: ReportPlan, input: unknown) {
  try {
    const { origin, execution, sequence, stage, pr, language, mode = "new" } = plan;
    const { phase, session, attempt } = execution;
    if (!validOrigin(origin) || origin.route !== "recording" || origin.installation.deployment === "production" ||
        !uuid(session) || !/^[a-f0-9]{64}$/.test(attempt) || !["check", "build", "accept"].includes(phase) ||
        !Number.isSafeInteger(sequence) || sequence < 1 || sequence > 100 || !["en", "de"].includes(language) ||
        (mode !== "new" && (mode !== "update" || phase !== "build" || stage === "built"))) return;
    const { issue, specification } = origin, { repo, number } = issue;
    const link = ["built", "updated", "accepted", "unresolved"].includes(stage);
    if (pr ? phase === "check" || !validSource(pr) || pr.type !== "pr" || pr.repo !== repo ||
        pr.repoId !== issue.repoId || pr.number === number || pr.sourceId === issue.sourceId ||
        pr.base !== specification.commit || !/^[a-f0-9]{40}$/.test(pr.head) : phase === "accept" || link) return;
    const head = pr?.head ?? specification.commit;
    const url = pr && "https://github.com/" + repo + "/pull/" + pr.number;
    if (!input || Object.getPrototypeOf(input) !== Object.prototype) return;
    const { session: proposed, ...v } = structuredClone(input) as Record<string, unknown>;
    if (proposed !== session || v.sequence !== sequence || v.stage !== stage || v.sha !== head ||
        v.pr !== (link ? url : "") || v.summary !== plan.summary || v.question !== (plan.question ?? "") ||
        v.body !== (plan.body ?? "") || v.recommend !== plan.recommend ||
        !isDeepStrictEqual(v.options, plan.options) || !isDeepStrictEqual(v.needs, plan.needs ?? []) ||
        ["assessment", "assessmentReason", "criteria", "assumptions", "secrets"].some(k => Object.hasOwn(v, k)) ||
        typeof v.at !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v.at) ||
        Buffer.byteLength(JSON.stringify(v)) > 200_000) return;

    // Adapt the witnessed pickup to the existing #99 parser. It checks the
    // complete field set, stage/phase matrix, status, step and option bounds.
    const container: Container = { name: "recording", repo, issue: number, phase, mode, head, sessionId: session,
      attempt, running: true, startedAt: "", finishedAt: "", exitCode: 0 };
    const event = parseEvent(v, container, { sessionId: session, attempt, revision: specification.pin, head,
      reporting: { version: 1, mode, checkout: head, identity: origin.actor, base: specification.commit, pr: url } });
    if (event.at !== (v.at.includes(".") ? v.at : v.at.slice(0, -1) + ".000Z")) return;
    const { summary, question, body, options, recommend, needs } = plan;
    if (!plain(summary) || question && !plain(question) || body && !plain(body) ||
        options && !options.every(plain)) return;

    // Keep the CI gate and marker semantics of #99. A result cannot
    // advance an issue to review, even after a successful acceptance.
    const marker = stage === "accepted" ? "passed" : stage === "built" ? "accepting" : stage;
    const status = event.status === "review" ? phase === "build" ? "working" : "accepting" : event.status;
    const de = language === "de";
    const choices = options?.map((option, i) => "- **" + OPTION_LETTERS[i] + "** " + option +
      (recommend === i + 1 ? de ? " (empfohlen)" : " (recommended)" : "")).join("\n");
    const dependencies = needs?.length && (de ? "Wartet auf " : "Waiting for ") + needs.map(n => "#" + n).join(", ");
    const reply = stage === "question" && (de ? "Bitte antworte hier im Issue." : "Please reply on this issue.");
    const text = [summary, question, choices, reply, dependencies, link && url, body].filter(Boolean).join("\n\n");
    if (text.length > 65000) return;
    return { sequence, stage, status, progress: event.progress, marker: marker + ":" + phase, text,
      ...(event.prComment && { prText: body }), ...(options && { options: [...options] }) };
  } catch { return; }
}
