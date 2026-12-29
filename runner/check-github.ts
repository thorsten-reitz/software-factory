// Only the runner receives an installation token. The provider sees a small
// set of read operations and cannot follow a response URL or request logs.
import { isDeepStrictEqual } from "node:util";
import { validExecution } from "./agent-mandates.ts";
import type { CheckGet } from "./check-provider.ts";
import { currentConfig, isPaused, REPO_NAME, type Config } from "./config.ts";
import { validWatchBranch } from "./context-watch.ts";
import { appFor, appTokenIssuer, revokeInstallationToken } from "./github-app.ts";

const api = "https://api.github.com";
const routes = [
  /^\/(?:pulls|issues|check-runs)\/\d+$/,
  /^\/(?:pulls\/[1-9]\d*\/reviews|issues\/[1-9]\d*\/events)\?per_page=100&page=[1-9]\d*$/,
  /^\/compare\/(?:[a-f0-9]{40}|[a-f0-9]{64})\.\.\.(?:[a-f0-9]{40}|[a-f0-9]{64})$/,
  /^\/git\/commits\/[a-f0-9]{40}(?:[a-f0-9]{24})?$/,
  /^\/actions\/workflows\/\d+\/runs\?event=pull_request&head_sha=[a-f0-9]{40}(?:[a-f0-9]{24})?&per_page=100&page=\d+$/,
  /^\/actions\/runs\/\d+\/attempts\/\d+\/jobs\?per_page=100&page=\d+$/,
  /^\/actions\/workflows\/[1-9]\d*\/runs\?event=push&head_sha=[a-f0-9]{40}(?:[a-f0-9]{24})?&per_page=100&page=[1-5]$/,
  /^\/actions\/runs\/[1-9]\d*\/attempts\/[1-9]\d*$/,
  /^\/actions\/runs\/[1-9]\d*\/artifacts\?per_page=100&page=[1-5]$/,
  /^\/(?:git\/ref|releases)\/tags\/(?!.*\.\.)(?!.*(?:\.|\.lock)$)[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/,
  /^\/git\/tags\/[a-f0-9]{40}(?:[a-f0-9]{24})?$/,
  /^\/releases\/[1-9]\d*\/assets\?per_page=100&page=[1-5]$/,
];
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Check source unavailable");
}

export async function withCheckGitHub<T>(cfg: Config, repo: string, current: () => boolean,
    collect: (get: CheckGet) => Promise<T>, repoId: string, fetcher = fetch, readKey?: (path: string) => string): Promise<T> {
  const binding = (c: Config) => [c.agentExecution, appFor(c, repo), c.infisical];
  const before = structuredClone(binding(cfg)), base = "/repos/" + repo;
  const deadline = AbortSignal.timeout(60_000);
  let remaining = 16 * 1024 * 1024;
  function active() {
    const live = currentConfig(cfg);
    check(!deadline.aborted && validExecution(live.agentExecution) && live.agentExecution?.deployment !== "test" &&
      REPO_NAME.test(repo) && repoId && live.repos.includes(repo) && !isPaused(live, repo) &&
      appFor(live, repo) && isDeepStrictEqual(before, binding(live)) && current());
  }
  // Bound the decoded response budget across credentials, pages and jobs.
  const request = (async (url, init) => {
    if (init?.method === "DELETE") return fetcher(url, init);
    active();
    const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
    const res = await fetcher(url, { ...init, cache: "no-store", redirect: "error", signal });
    check(!res.redirected && res.body && (res.status === 200 || init?.method === "POST" && res.status === 201));
    const chunks: Uint8Array[] = [];
    for await (const chunk of res.body) {
      check((remaining -= chunk.length) >= 0);
      chunks.push(chunk);
    }
    return new Response(Buffer.concat(chunks), { status: res.status });
  }) as typeof fetch;
  active();
  const auth = await appTokenIssuer(request, Date.now, readKey)(cfg, repo, true,
    { actions: "read", checks: "read", contents: "read", issues: "read", pull_requests: "read" });
  check(auth);
  let result: T, open = true;
  try {
    const read = async (path: string) => {
      const res = await request(api + path, { method: "GET", headers: {
        Authorization: "Bearer " + auth.token, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
      } });
      active();
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await res.arrayBuffer()));
    };
    // Token responses can omit the repository list. Check the effective
    // grant, including the immutable node ID after a rename or replacement.
    const grant = await read("/installation/repositories?per_page=2");
    const [target] = grant.repositories;
    check(grant.total_count === 1 && Array.isArray(grant.repositories) && grant.repositories.length === 1 &&
      target.node_id === repoId && target.full_name === repo && !target.disabled);
    result = await collect(async path => {
      const suffix = path.slice(base.length), heads = "/git/ref/heads/";
      check(open && path.startsWith(base) && (path === base || routes.some(route => route.test(suffix)) ||
        suffix.startsWith(heads) && validWatchBranch(suffix.slice(heads.length))));
      return read(path);
    });
  } finally {
    open = false;
    await revokeInstallationToken(auth.token, fetcher);
  }
  active();
  return result;
}
