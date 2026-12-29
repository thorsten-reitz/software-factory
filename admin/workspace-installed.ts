// Requests only. The assistant supplies scoped, read-only projections on
// demand. It never sends a provider, credential or dispatch method here.
import { reviewStore } from "../runner/action-review-store.ts";
import type { Config } from "../runner/config.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { readAssistant, type OperatorStatus } from "../runner/workbench-bridge.ts";
import type { Offer, Subject } from "../runner/workbench-conversation.ts";
import { assistanceStatus, type AssistantCatalogue } from "../runner/workbench-routing.ts";
import { workspaceAccess } from "./workspace-access.ts";
import { installedEvidence } from "./workspace-evidence.ts";
import type { QueueSources } from "./workspace-queue.ts";

export type Choice = {
  offer: Offer; account: string; catalogue: NonNullable<ReturnType<AssistantCatalogue>>;
};
export type Installed = {
  reason: string;
  choices: (subject: Subject) => Choice[];
  refresh: () => Promise<QueueSources>;
};

export async function assistantStatus(cfg: Config, socket?: string): Promise<OperatorStatus> {
  const { reason } = assistanceStatus(cfg);
  if (reason !== "provider") return { enabled: false, reason };
  const status = await readAssistant({ kind: "status" }, socket).catch(() => undefined);
  return status && "enabled" in status ? status : { enabled: false, reason: "service" };
}

export async function installedQueue(load: () => Config, req: Request, socket?: string): Promise<QueueSources> {
  // Engineering evidence is independent of Workbench availability.
  return { ...installedEvidence(load,req), ...await assistantQueue(load,req,socket) };
}

async function assistantQueue(load: () => Config, req: Request, socket?: string): Promise<QueueSources> {
  const path = new URL(req.url).pathname;
  const reviews = ["/workspace/work", "/workspace/action", "/workspace/review"].includes(path);
  if (!reviews && !["/workspace/assistant", "/workspace/conversation", "/workspace/projects"].includes(path)) return {};
  const refresh = () => installedQueue(load, req, socket);
  try {
    const cfg = load();
    if (assistanceStatus(cfg).reason !== "provider") return {};
    const member = workspaceAccess(cfg, req);
    if (!member) return {};
    const actor = member.login.toLowerCase();
    const data = await readAssistant({ kind: reviews ? "reviews" : "offers", actor }, socket);
    if (!data || !("choices" in data)) throw Error("Offline");
    if (reviews) {
      const detail = (reader: string, repo: string, issue: number, id: string) =>
        reader.toLowerCase() === actor ? data.reviews.find(d => d.repo === repo && d.issue === issue && d.id === id) : undefined;
      return { reviews: {
        list: (reader, repo) => reader.toLowerCase() === actor ? data.reviews
          .filter(d => d.repo === repo).map(({ id, project, issue, kind, at, status }) =>
            ({ id, project, issue, kind, at, status })) : [],
        detail,
        submit(reader, repo, issue, id, reference, choice) {
          const view = detail(reader, repo, issue, id);
          return !!view?.reference && view.reference === reference && view.status === "pending" &&
            reviewStore(load().dataDir).submit(id, { actor: reader, reference, choice, at: Date.now() });
        },
      } };
    }
    const choices = (subject: Subject) => data.choices
      .filter(row => row.subject.actor === actor && fingerprint(row.subject) === fingerprint(subject))
      .map(({ account, catalogue, offer, resumes, releases }): Choice => ({
        account, catalogue, offer: { ...offer, recovery: { ...offer.recovery, now: Date.now,
          verify: (...args) => resumes.includes(fingerprint(args)),
          release: (...args) => releases.includes(fingerprint(args)),
        } },
      }));
    return { assistance: () => data.choices[0]?.catalogue, installed: { reason: data.reason, choices, refresh } };
  } catch {
    return { installed: { reason: "service", choices: () => [], refresh } };
  }
}
