// Host-prepared effects. All refs are short branch names. The verified
// parent is also the expected tip on rework. No job can supply Git options.
import type { Change, Execution } from "./engineering-contract.ts";
import type { EngineeringOrigin } from "./engineering-origin.ts";
import type { CommitInput } from "./publication-git.ts";
import { plannedCommit } from "./publication-git.ts";
import type { ReportTarget } from "./report-effects.ts";
import { fingerprint } from "./security-action-storage.ts";

export type PublicationTarget = {
  issue: EngineeringOrigin["issue"]; base: string; baseRef: string; headRef: string;
  identity: string; audience: string; rules: string;
};
export type PublishedPull = NonNullable<Change["pr"]> & {
  title: string; body: string; baseRef: string; headRef: string; author: string; open: boolean;
};
export type PublicationEffect = PublicationTarget & {
  kind: "commit" | "push" | "create" | "update"; key: string; execution: Execution;
  destination: string; head: string; parent: string; tree: string;
  changes?: Record<string, string>; metadata?: CommitInput["metadata"];
  title?: string; body?: string; prior?: PublishedPull;
};
export type PublicationPlan = {
  report: ReportTarget; baseRef: string; headRef: string; rules: string;
  scan: "candidate" | "history";
  // Exact reviewed timestamp in seconds. Replaying a commit does not
  // substitute today's date or the developer's ambient Git identity.
  at: number;
};

const hash = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const login = (s: string) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(s);

export function publicationTarget(origin: EngineeringOrigin, plan: PublicationPlan): PublicationTarget | undefined {
  const { issue, specification } = origin;
  const { report, baseRef, headRef, rules } = plan;
  const { identities, audience } = report, roles = [identities.build, identities.check, identities.accept];
  if (origin.route !== "recording" || origin.installation.deployment === "production" || plan.scan !== "candidate" ||
      fingerprint(report.issue) !== fingerprint(issue) || !hash(report.revision) || !hash(rules) ||
      !roles.every(login) || new Set(roles.map(r => r.toLowerCase())).size !== roles.length ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(audience) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(baseRef) || headRef !== "factory/" + issue.number ||
      !Number.isSafeInteger(plan.at) || plan.at > Math.floor(Date.now() / 1000)) return;
  return { issue, baseRef, headRef, base: specification.commit, rules, audience, identity: identities.build };
}

export function pullRevision(p: PublishedPull): NonNullable<Change["pr"]> {
  const { repo, repoId, number, sourceId, base, head } = p;
  return { repo, repoId, type: "pr", number, sourceId, base, head };
}

export function publicationEffects(origin: EngineeringOrigin, plan: PublicationPlan, execution: Execution,
    parent: string, tree: string, changes: Record<string, string>, prior?: PublishedPull) {
  const target = publicationTarget(origin, plan);
  if (!target || execution.phase !== "build" || parent !== (prior?.head ?? target.base) ||
      fingerprint(plan.report.pr ?? null) !== fingerprint(prior ? pullRevision(prior) : null) ||
      Object.keys(changes).some(p => /^(?:\.github|\.factory)\//i.test(p))) return;
  const { issue, identity, base } = target;
  const { path } = origin.specification;
  const feature = /^features\/(PROJ-[1-9]\d*)-[A-Za-z0-9_-]+\/spec\.md$/.exec(path)?.[1];
  if (!feature) return;
  const title = "Implement " + feature + " (#" + issue.number + ")";
  const metadata = { name: identity + " (Software Factory)", email: identity + "@users.noreply.github.com",
    message: "feat: " + title, at: plan.at };
  const input: CommitInput = { parent, tree, changes, metadata };
  const head = plannedCommit(input);
  if (!head) return;
  const key = (kind: PublicationEffect["kind"]) => fingerprint(["implementation/v1", origin.handover, execution, kind]);
  const common = { ...target, execution, head, parent, tree };
  const commit: PublicationEffect = { ...common, key: key("commit"), kind: "commit", destination: "local-git",
    changes, metadata };
  const push: PublicationEffect = { ...common, key: key("push"), kind: "push", destination: "github-branch",
    changes, metadata, ...(prior && { prior }) };
  const kind = prior ? "update" : "create";
  const body = "Refs #" + issue.number + "\n\n[Reviewed specification](https://github.com/" + issue.repo +
    "/blob/" + base + "/" + path + ")\n\nIndependent acceptance and remote checks pending for `" + head +
    "`.\n\n<!-- factory-publication:" + key(kind) + " -->";
  const pull: PublicationEffect = { ...common, key: key(kind), kind, destination: "github-pulls",
    title, body, ...(prior && { prior }) };
  return { target, input, commit, push, pull };
}
