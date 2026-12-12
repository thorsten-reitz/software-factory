import { gh, log, repositoryFromUrl } from "./shell.ts";

const LOGIN = /^[a-z0-9][a-z0-9_-]{0,38}$/i;

export async function requestHandoverReview(repo: string, issue: number, prUrl: string, fallback?: string) {
  const pr = prUrl.match(/\/pull\/(\d+)$/)?.[1];
  if (!pr || repositoryFromUrl(prUrl)?.toLowerCase() !== repo.toLowerCase()) return;
  const info = JSON.parse(await gh(["api", `repos/${repo}/issues/${issue}`]));
  const pull = JSON.parse(await gh(["api", `repos/${repo}/pulls/${pr}`]));
  const creator = info?.user?.type === "User" ? info.user.login : undefined;
  const owner = repo.split("/")[0];
  const candidates = new Set<string>([creator, fallback ?? owner]
    .filter((login) => typeof login === "string" && LOGIN.test(login))
    .map((login) => login.toLowerCase()));
  for (const login of candidates) {
    if (login === pull?.user?.login?.toLowerCase()) continue;
    if (pull?.requested_reviewers?.some((reviewer: { login: string }) => reviewer.login.toLowerCase() === login)) return;
    try {
      await gh(["api", "-X", "POST", `repos/${repo}/pulls/${pr}/requested_reviewers`, "--input", "-"],
        JSON.stringify({ reviewers: [login] }));
      return;
    } catch (e) {
      // GitHub rejects requests for accounts that cannot review in the repository.
      if (!/\b422\b/.test(String(e))) throw e;
    }
  }
  log("review:no-reviewer", { repo, issue, pr: Number(pr) });
}
