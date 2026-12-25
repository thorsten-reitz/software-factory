import { REPO_NAME, type Config } from "../runner/config.ts";
import { ghWithConfig } from "../runner/shell.ts";

export type WorkspaceIssue = { number: number; clarification: boolean };
export type WorkspaceFacts = (cfg: Config, repo: string) => Promise<WorkspaceIssue[]>;

// Same open factory issues as the runner. No titles, bodies, comments, or console data.
const QUERY = `query WorkspaceIssues($owner: String!, $name: String!, $label: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    issues(states: OPEN, labels: [$label], first: 100, after: $after, orderBy: {field: CREATED_AT, direction: ASC}) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes { number labels(first: 100) { totalCount nodes { name } } }
    }
  }
}`;

function requireFacts(valid: unknown): asserts valid {
  if (!valid) throw new Error("Workspace issue data unavailable");
}

// The caller checks access before reading and rechecks it after the last page.
export function workspaceFactsReader(request: (args: string[], cfg: Config) => Promise<string>): WorkspaceFacts {
  return async (cfg, repo) => {
    requireFacts(REPO_NAME.test(repo) && cfg.repos.includes(repo) && typeof cfg.label === "string" && cfg.label.trim());
    const [owner, name] = repo.split("/");
    const issues = new Map<number, WorkspaceIssue>();
    const cursors = new Set<string>();
    let after: string | undefined;
    let total: number | undefined;
    for (;;) {
      const result = JSON.parse(await request(["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`,
        "-f", `label=${cfg.label}`, "-f", `query=${QUERY}`, ...(after ? ["-f", `after=${after}`] : [])], cfg));
      const repository = result?.data?.repository;
      requireFacts(result?.errors === undefined || (Array.isArray(result.errors) && !result.errors.length));
      requireFacts(typeof repository?.nameWithOwner === "string" && repository.nameWithOwner.toLowerCase() === repo.toLowerCase());
      const page = repository.issues;
      requireFacts(Array.isArray(page?.nodes) && Number.isSafeInteger(page.totalCount) && page.totalCount >= 0);
      total ??= page.totalCount;
      requireFacts(total === page.totalCount && typeof page.pageInfo?.hasNextPage === "boolean");
      for (const node of page.nodes) {
        requireFacts(Number.isSafeInteger(node?.number) && node.number > 0 && !issues.has(node.number));
        const labels = node.labels;
        requireFacts(Array.isArray(labels?.nodes) && labels.nodes.length === labels.totalCount);
        const names = labels.nodes.map((label: { name: string } | null) => label?.name);
        requireFacts(names.every((s: unknown) => typeof s === "string" && s.length));
        requireFacts(names.includes(cfg.label));
        const stages = names.filter((s: string) => s.startsWith("factory:"));
        requireFacts(stages.length <= 1);
        issues.set(node.number, { number: node.number, clarification: stages[0] === "factory:question" });
      }
      if (!page.pageInfo.hasNextPage) {
        requireFacts(issues.size === total);
        return [...issues.values()];
      }
      const cursor = page.pageInfo.endCursor;
      requireFacts(page.nodes.length && issues.size < page.totalCount && typeof cursor === "string" && cursor && !cursors.has(cursor));
      cursors.add(cursor);
      after = cursor;
    }
  };
}

export const workspaceFacts: WorkspaceFacts = workspaceFactsReader((args, cfg) => ghWithConfig(cfg, args));
