// Read-only, bounded IPC. Execution, the registry and its credential resolver
// stay out of the admin dependency graph. Progress uses the witnessed inbox.
import { createConnection } from "node:net";
import type { ReviewView } from "./action-reviews.ts";
import type { DeploymentView } from "./model-deployment-contract.ts";
import type { Offer, Subject } from "./workbench-conversation.ts";
import type { Placement, ProjectChoices } from "./workbench-choice.ts";
import type { AssistantCatalogue } from "./workbench-routing.ts";
import type { Recovery } from "./workbench-recovery.ts";
import type { InstalledProfile } from "./workbench-installed-approval.ts";
import type { UsageReport, UsageSelection } from "./usage-contract.ts";

export const socketPath = "/run/software-factory-assistant/workbench.sock";
export const issueSocket = "/run/software-factory-admin/workbench-issue.sock";
export type IssueCheck = { actor: string; binding: string; item: InstalledProfile["item"] };
export type Available = {
  activation?: string; placement?: Placement;
  subject: Subject; catalogue: NonNullable<ReturnType<AssistantCatalogue>>; account: string;
  offer: Omit<Offer, "recovery"> & { recovery: Pick<Recovery, "resources" | "routes" | "tools" | "pickup"> };
  resumes: string[]; releases: string[];
};
export type Metadata = {
  reason: string; choices: Available[]; reviews: ReviewView[];
};
export type OperatorStatus = {
  enabled: boolean; reason: string;
  models?: { model: string; accountLabel: string; deploymentId: string; revision: string }[];
  usage?: { model: string; input: number; output: number; unknown: number }[];
  held?: number; lastError?: string; rejected?: number;
};
type DeploymentQuery = { kind: "deployments"; actor: string; requestId?: string };
type AssistantQuery = { kind: "status" } | { kind: "offers" | "reviews"; actor: string };
type ChoiceQuery = { kind: "project-choice"; actor: string; project: string; requestId?: string };
export type UsageQuery = { kind: "usage"; actor: string; revision: string; selection: UsageSelection };
export type Query = AssistantQuery | DeploymentQuery | ChoiceQuery | UsageQuery;

export function readUsage(query: UsageQuery, path = socketPath) {
  return exchange<UsageReport & { login: string; revision: string }>(query, path, 4000, 4 * 1024 * 1024);
}

// Only the installed service binds this private socket. A connection failure
// cannot fall back to a cached offer or block the local editor indefinitely.
export function readAssistant(query: AssistantQuery, path = socketPath) {
  return exchange<Metadata | OperatorStatus>(query, path, 4000, 4 * 1024 * 1024);
}

export function readDeployments(query: DeploymentQuery, path = socketPath) {
  return exchange<DeploymentView>(query, path, 4000, 4 * 1024 * 1024);
}

export function readProjectChoices(query: ChoiceQuery, path = socketPath) {
  return exchange<ProjectChoices>(query, path, 4000, 128 * 1024);
}

// No issue content, GitHub credential or access grant crosses this channel.
// Each model operation requires a separate, uncached answer from the reader.
export async function checkIssue(query: IssueCheck, path = issueSocket) {
  try { return await exchange<boolean>(query, path, 12000, 16) === true; }
  catch { return false; }
}

function exchange<T>(query: Query | IssueCheck, path: string, timeout: number, limit: number) {
  return new Promise<T | undefined>(resolve => {
    const socket = createConnection(path);
    let data = Buffer.alloc(0);
    function finish(result?: T) {
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    }
    const timer = setTimeout(finish, timeout);
    socket.on("error", () => finish());
    socket.on("connect", () => socket.write(JSON.stringify(query) + "\n"));
    socket.on("data", bytes => {
      if (data.length + bytes.length > limit) return finish();
      data = Buffer.concat([data, bytes]);
      if (data.at(-1) !== 10) return;
      try { finish(JSON.parse(data.toString("utf8"))); } catch { finish(); }
    });
    socket.on("close", () => finish());
  });
}
