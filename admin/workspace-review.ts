// Reviews have a separate sealed link per project decision. The queue only
// exposes its purpose and issue. Never cache review content or eligibility.
import type { ReviewListing, ReviewProvider } from "../runner/action-reviews.ts";
import type { Config } from "../runner/config.ts";
import { csrfToken, postAllowed } from "./request-protection.ts";
import type { workspacePrincipal } from "./workspace-access.ts";
import type { LinkBuilder } from "./workspace-links.ts";
import { preferenceState } from "./workspace-preference-api.ts";
import type { WorkItem } from "./workspace-queue.ts";
import { ScopeError } from "./workspace-scope-error.ts";

type Member = NonNullable<ReturnType<typeof workspacePrincipal>>;
type Repository = Member["repositories"][number];
export type Submission = { request: Request; choice: "approve" | "refuse" };

export function reviewRow(member: Member, scope: Repository, row: ReviewListing, links: LinkBuilder): WorkItem | undefined {
  const { project, issue, id } = row;
  if (!scope.projects.includes(project) || !member.memberships.some(m => m.id === project && m.role === "owner") ||
      !Number.isSafeInteger(issue) || issue <= 0 || !/^[a-f0-9]{64}$/.test(id)) return;
  const { repo } = scope;
  const contexts = links([project], repo, "review", issue, id);
  return {
    key: repo + "/approval/" + contexts[0].identity, projects: [project], repo, type: "issue", number: issue,
    contexts, title: repo + "#" + issue, approval: row.kind, group: "decisions", reason: "approval",
    actor: "you", stage: null, assignment: "mine", assignmentSource: "reviewRequests", delegatedByMe: false,
    sourceRevision: null, since: new Date(row.at).toISOString(), actions: [],
    url: "https://github.com/" + repo + "/issues/" + issue,
  };
}

// Resolve even a closed decision from the live provider. No fallback to the
// ordinary issue endpoint. Neither the review ID nor an old link grants access.
export function reviewDetail(cfg: Config, member: Member, scope: Repository, links: LinkBuilder, ref: string,
                             target: { id: string; number: number | null; project: string },
                             provider: ReviewProvider, secret: string, submission?: Submission) {
  const { login, revision } = member, { repo } = scope;
  const { id, number, project } = target;
  const detail = number && provider.detail(login, repo, number, id);
  if (!detail || detail.id !== id || detail.repo !== repo || detail.issue !== number || detail.project !== project)
    throw new ScopeError("not-found");
  const item = reviewRow(member, scope, detail, links);
  if (!item) throw new ScopeError("not-found");
  item.contexts[0].ref = ref;
  const { reference, id: _id, ...review } = detail;
  const actionable = review.status === "pending" && reference && /^[a-f0-9]{64}$/.test(reference);
  // Bind each choice to the current revision, reviewer, sealed item and
  // exact review. Only a request can be written here. The runner decides.
  const key = (choice: Submission["choice"]) =>
    secret + "/workspace/review/v1/" + revision + "/" + ref + "/" + reference + "/" + choice;
  if (submission) {
    if (!actionable) throw new ScopeError("stale");
    if (!postAllowed(cfg, submission.request, key(submission.choice), login)) throw new ScopeError("denied");
    if (!provider.submit(login, repo, number, id, reference, submission.choice)) throw new ScopeError("stale");
    return { status: "submitted" };
  }
  const tokens = actionable ? {
    approve: csrfToken(key("approve"), login), refuse: csrfToken(key("refuse"), login),
  } : {};
  return {
    login, revision, projects: member.memberships.map(({ id, name }) => ({ id, name })), incomplete: false,
    ...preferenceState(cfg, member, project), actions: [],
    selection: { ref, project, item, source: "review", related: [], review: { ...review, ...tokens } },
  };
}
