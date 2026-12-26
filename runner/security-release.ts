// Host-only GitHub release transport. The signed release body must still
// bind the resolved tag, commit and exact payload digest before staging.
import { REPO_NAME, type Config } from "./config.ts";
import { appTokenIssuer, type GitHubAppConfig } from "./github-app.ts";
import { SEMVER } from "./pipelines.ts";

export type ReleaseSource = { repo: string; repoId: number; app: GitHubAppConfig };
export type ReleaseHeader = { tag: string; commit: string; body: string };
export type ReleaseReader = {
  release(tag?: string): Promise<ReleaseHeader>;
  payload(commit: string): Promise<Uint8Array>;
};

const sha = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{40}$/.test(v);
const stable = (v: unknown): v is string => typeof v === "string" && v.length <= 64 && SEMVER.test(v);
function unavailable(): never { throw new Error("Policy release unavailable"); }

async function download(fetcher: typeof fetch, token: string, path: string, raw = false) {
  try {
    const response = await fetcher("https://api.github.com" + path, {
      redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: "Bearer " + token, "X-GitHub-Api-Version": "2022-11-28",
        Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
      },
    });
    if (response.status !== 200 || response.redirected || !response.body) unavailable();
    const limit = raw ? 4 * 1024 * 1024 : 512 * 1024;
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    const reader = response.body.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        unavailable();
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } catch { unavailable(); }
}

export async function githubReleases(cfg: Config, source: ReleaseSource, fetcher = fetch): Promise<ReleaseReader> {
  try {
    const { repo, repoId, app } = source;
    if (!REPO_NAME.test(repo) || !Number.isSafeInteger(repoId) || repoId <= 0 ||
        app.legacyLogin || app.reviewFallback || cfg.repos.some(r => r.toLowerCase() === repo.toLowerCase()) ||
        cfg.factoryRepo?.toLowerCase() === repo.toLowerCase() ||
        Object.values(cfg.githubApps ?? {}).some(a => a.appId === app.appId || a.installationId === app.installationId))
      unavailable();
    const owner = repo.split("/")[0];
    const auth = await appTokenIssuer(fetcher)({ githubApps: { [owner]: app }, infisical: cfg.infisical },
      repo, true, "dedicated-contents-read");
    if (!auth) unavailable();
    const get = async (path: string) => {
      const body = await download(fetcher, auth.token, path);
      try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)); }
      catch { unavailable(); }
    };
    // Check the effective grant, including when the token response omitted
    // the repository list. A reused name cannot substitute a new repository.
    const grant = await get("/installation/repositories?per_page=2");
    const actual = grant?.repositories?.[0];
    if (grant?.total_count !== 1 || grant.repositories?.length !== 1 || actual?.id !== repoId ||
        actual.private !== true || actual.full_name?.toLowerCase() !== repo.toLowerCase()) unavailable();
    const prefix = "/repos/" + repo;
    return {
      async release(requested) {
        if (requested !== undefined && !stable(requested)) unavailable();
        const release = await get(prefix + "/releases/" + (requested ? "tags/" + requested : "latest"));
        const tag = release?.tag_name;
        if (!stable(tag) || (requested !== undefined && tag !== requested) ||
            release.draft !== false || release.prerelease !== false || !Number.isFinite(Date.parse(release.published_at)) ||
            typeof release.body !== "string" || !release.body) unavailable();
        // target_commitish may be a branch. Resolve the actual tag instead.
        const ref = await get(prefix + "/git/ref/tags/" + tag);
        if (ref?.ref !== "refs/tags/" + tag || !sha(ref.object?.sha)) unavailable();
        let object = ref.object;
        if (object.type === "tag") {
          const annotated = await get(prefix + "/git/tags/" + object.sha);
          if (annotated?.sha !== object.sha || annotated.tag !== tag) unavailable();
          object = annotated.object;
        }
        if (object?.type !== "commit" || !sha(object.sha)) unavailable();
        return { tag, commit: object.sha, body: release.body };
      },
      async payload(commit) {
        if (!sha(commit)) unavailable();
        return download(fetcher, auth.token, prefix + "/contents/policy.json?ref=" + commit, true);
      },
    };
  } catch { unavailable(); }
}
