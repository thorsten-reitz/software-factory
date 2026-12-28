// v1 factory-report recording with the calling supervised session.
import type { ReportPlan } from "./supervised-report-event.ts";

export function reportFixtureEvent(plan: ReportPlan, at = new Date().toISOString()) {
  const { stage, execution: { phase, session, attempt }, origin: { issue, specification }, pr } = plan;
  const step = ["architecture", "implementing", "verifying"].includes(stage);
  const review = ["updated", "accepted", "unresolved"].includes(stage);
  const status = review ? "review" : stage === "built" ? "accepting" : stage === "rework" ? "working" :
    phase === "accept" && (step || stage === "checking") ? "accepting" : step ? "working" : stage;
  return {
    version: 1, session, attempt, sequence: plan.sequence, phase, mode: plan.mode ?? "new",
    repo: issue.repo, issue: issue.number, stage, at, sha: pr?.head ?? specification.commit,
    summary: plan.summary, question: plan.question ?? "", body: plan.body ?? "",
    needs: [...plan.needs ?? []], status, step: phase === "build" && step ? stage : "",
    update: false, unresolved: stage === "unresolved",
    pr: pr && (review || stage === "built") ? "https://github.com/" + issue.repo + "/pull/" + pr.number : "",
    ...(stage === "accepted" || stage === "unresolved" ? { prComment: true } : {}),
    ...(plan.options && { options: [...plan.options] }), ...(plan.recommend && { recommend: plan.recommend }),
  };
}
