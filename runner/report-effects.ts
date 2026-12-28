// Only host records determine the audience, role identity, URLs, control
// fields and transition. The worker cannot supply an outbound envelope.
import type { Phase } from "./config.ts";
import type { Change, Execution } from "./engineering-contract.ts";
import type { EngineeringOrigin } from "./engineering-origin.ts";
import { MARK } from "./issues.ts";
import { receipt } from "./reconciliation.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { parseSupervisedReport, type ReportPlan } from "./supervised-report-event.ts";

export type ReportTarget = {
  issue: EngineeringOrigin["issue"]; pr?: NonNullable<Change["pr"]>;
  revision: string; audience: string; identities: Record<Phase, string>;
  board?: { project: string; field: string; item: string };
};
type Attachment = { path: string; commit: string; digest: string };
export type ReportRequest = { plan: ReportPlan; target: ReportTarget; attachment?: Attachment };
export type ReportEffect = {
  key: string; kind: "comment" | "question" | "pr-comment" | "label" | "board";
  execution: Execution; identity: string; audience: string; destination: string;
  issue: ReportTarget["issue"]; pr?: ReportTarget["pr"]; target: string;
  from: string; status: string; body: string; attachment?: Attachment; boardTarget?: ReportTarget["board"];
};

const id = (s: string) => typeof s === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,127}$/.test(s);
const hash = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const phases = { check: "checking", build: "working", accept: "accepting" };

export function reportEffects(request: ReportRequest, input: unknown, answer?: string) {
  const { plan, target, attachment } = request, { origin, execution, sequence, pr } = plan;
  const event = parseSupervisedReport(plan, input);
  if (!event || (answer !== undefined && (!hash(answer) || event.stage !== "question"))) return;
  const { issue, identities, board, audience } = target;
  const roles = [identities.check, identities.build, identities.accept];
  if (fingerprint([issue, target.pr]) !== fingerprint([origin.issue, pr]) ||
      !hash(target.revision) || !id(audience) || !roles.every(id) || new Set(roles).size !== roles.length ||
      board && (Object.keys(board).length !== 3 || ![board.project, board.item, board.field].every(id))) return;
  if (attachment && (Object.keys(attachment).length !== 3 ||
      !hash(attachment.digest) || attachment.commit !== origin.specification.commit ||
      typeof attachment.path !== "string" || attachment.path.length > 240 ||
      !/^docs\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:md|txt)$/.test(attachment.path))) return;
  const phase = phases[execution.phase], from = answer ? "question" : phase;
  const status = answer ? phase : event.status, effects: ReportEffect[] = [];
  function add(kind: ReportEffect["kind"], text: string, marker?: string) {
    const key = fingerprint(["report-effect/v1", origin.handover, execution, sequence, !!answer, kind]);
    const destination = kind === "board" ? "github-board" : kind === "pr-comment" ? "github-pulls" : "github-issues";
    const link = attachment && (kind === "comment" || kind === "question") ? attachment : undefined;
    const body = marker ? MARK + marker + " -->\n" + text +
      (link ? "\n\nhttps://github.com/" + issue.repo + "/blob/" + link.commit + "/" + link.path : "") +
      "\n\n<!-- factory-publication:" + key + " -->\n" + receipt(execution.attempt) : text;
    effects.push({ key, kind, execution, identity: identities[execution.phase], issue,
      ...(pr && { pr }), target: fingerprint(target), audience, destination, from, status, body,
      ...(link && { attachment: link }), ...(kind === "board" && { boardTarget: board }) });
  }
  if (!answer) {
    if (event.prText) add("pr-comment", event.prText, "acceptance");
    add(event.stage === "question" ? "question" : "comment", event.text, event.marker);
  }
  // A single conditional status replacement preserves unrelated labels.
  // A progress comment never performs a transition.
  if (status !== from) {
    add("label", canonicalJSON({ replace: "factory:" + from, with: "factory:" + status }));
    if (board) add("board", canonicalJSON({ ...board, from, status }));
  }
  if (effects.some(e => Buffer.byteLength(e.body) > 65000)) return;
  return { event, effects };
}
