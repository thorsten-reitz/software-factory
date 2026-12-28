// Read the actual default branch and open a separate review PR. There is no
// issue, merge, ref-update or label endpoint in this adapter.
import { blobOf } from "./archive-files.ts";
import { currentConfig, type Config } from "./config.ts";
import { validWatchBranch } from "./context-watch.ts";
import { entry } from "./context-watch-github.ts";
import type { FeatureRepository, FeatureTarget } from "./feature-repository.ts";
import { featureLimit, featurePath, type FeatureSnapshot } from "./feature-specification.ts";
import { appTokenIssuer, revokeInstallationToken } from "./github-app.ts";
import { languageFromSetup } from "./language.ts";
import { digest } from "./security-manifest.ts";
import { textLang } from "./strings.ts";
import { sourceContent } from "./workbench-source-content.ts";

const indexPath = "features/INDEX.md";
type Get = (path: string) => Promise<any>;
type TreeEntry = { path: string; mode: string; type: string; sha: string; size?: number };
type Mode = "snapshot" | "review" | "observe";
type Api = {
  get: Get; post: (path: string, payload: object, claim?: () => void) => Promise<any>;
  login: string; repoId: string; branch: string; head: string;
};
const sha = (s: string) => typeof s === "string" && /^[0-9a-f]{40}$/.test(s);
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
class Denied extends Error {}
class RefusedWrite extends Denied {}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Feature repository unavailable");
}
function allow(ok: unknown): asserts ok {
  if (!ok) throw new Denied();
}

// Keep the effective GitHub user permission separate from the server App's
// scoped installation. Never fall back to legacy credentials.
async function access<T>(cfg: Config, target: FeatureTarget, mode: Mode, live: () => boolean,
    fetcher: typeof fetch, issue: ReturnType<typeof appTokenIssuer>, run: (api: Api) => Promise<T>) {
  const { actor, repo } = target, slot = cfg.featureRepositories?.[repo];
  allow(slot && cfg.agentExecution?.deployment !== "test" && live());
  const level = mode === "review" ? "write" : "read";
  const auth = await issue({ githubApps: { [repo.split("/")[0]]: slot.app }, infisical: cfg.infisical },
    repo, true, mode === "snapshot" ? { contents: "read", issues: "read" } : { contents: level, pull_requests: level });
  check(auth);
  try {
    const deadline = AbortSignal.timeout(60_000);
    const base = "/repos/" + repo;
    let remaining = 16 * 1024 * 1024;
    async function request(path: string, payload?: object, claim?: () => void) {
      const current = currentConfig(cfg);
      allow(live() && current.agentExecution?.deployment !== "test" &&
        (!payload || mode === "review" && ["/git/trees","/git/commits","/git/refs","/pulls"].includes(path)));
      const location = path === "/installation/repositories?per_page=2" ? path : base + path;
      claim?.();
      const response = await fetcher("https://api.github.com" + location, {
        method: payload ? "POST" : "GET", redirect: "error", cache: "no-store",
        signal: AbortSignal.any([deadline, AbortSignal.timeout(12_000)]),
        headers: { Authorization: "Bearer " + auth!.token, Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
        ...(payload && { body: JSON.stringify(payload) }),
      });
      if (!payload && response.status === 404 && path.startsWith("/git/ref/heads/sf-spec-")) return;
      if ([400,401,403,404,422].includes(response.status)) throw payload ? new RefusedWrite() : new Denied();
      check(!response.redirected && response.status === (payload ? 201 : 200) && response.body);
      const bytes: Uint8Array[] = [];
      for await (const chunk of response.body) {
        check((remaining -= chunk.length) >= 0);
        bytes.push(chunk);
      }
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(bytes)));
    }
    const get = (path: string) => request(path);
    const grant = await get("/installation/repositories?per_page=2");
    allow(grant?.total_count === 1 && grant.repositories?.length === 1 &&
      grant.repositories[0]?.node_id === slot.repoId && grant.repositories[0].full_name?.toLowerCase() === repo.toLowerCase());
    async function inspect() {
      const repoInfo = await get("");
      const branch = repoInfo?.default_branch;
      allow(repoInfo?.node_id === slot!.repoId && repoInfo.full_name?.toLowerCase() === repo.toLowerCase() &&
        !repoInfo.disabled && !repoInfo.archived && validWatchBranch(branch) && !branch.startsWith("sf-spec-"));
      const permission = await get("/collaborators/" + actor + "/permission"), user = permission?.user;
      allow(user?.type === "User" && positive(user.id) && user.login?.toLowerCase() === actor.toLowerCase() &&
        ["write","admin"].includes(permission.permission) && (!user.permissions ||
          user.permissions.pull === true && user.permissions.push === true));
      const info = await get("/branches/" + branch.split("/").map(encodeURIComponent).join("/"));
      allow(info?.name === branch && info.protected === true && sha(info.commit?.sha));
      return { branch, head: info.commit.sha };
    }
    const original = await inspect();
    async function unchanged() {
      const fresh = await inspect();
      allow(fresh.branch === original.branch && fresh.head === original.head);
    }
    const post = async (path: string, payload: object, claim?: () => void) => {
      await unchanged();
      return request(path, payload, claim);
    };
    const result = await run({ ...original, login: auth.login, repoId: slot.repoId, get, post });
    if (mode === "snapshot") await unchanged();
    return result;
  } finally { await revokeInstallationToken(auth.token, fetcher).catch(() => {}); }
}

async function tree(get: Get, parent: TreeEntry, recursive = false): Promise<Map<string,TreeEntry>> {
  check(parent.mode === "040000" && parent.type === "tree" && sha(parent.sha));
  const view = await get("/git/trees/" + parent.sha + (recursive ? "?recursive=1" : ""));
  check(view?.sha === parent.sha && view.truncated === false && Array.isArray(view.tree));
  const rows = new Map<string, TreeEntry>();
  for (const row of view.tree) {
    check(typeof row?.path === "string" && !rows.has(row.path) && sha(row.sha));
    rows.set(row.path, row);
  }
  return rows;
}

// GitHub's contents endpoint can follow symlinks. Resolve only regular
// blobs in the inspected commit and verify the bytes against each tree ID.
async function file(get: Get, row: TreeEntry) {
  check(row.type === "blob" && row.mode === "100644" && sha(row.sha) &&
    positive(row.size!) && row.size! <= 256 * 1024);
  const blob = await get("/git/blobs/" + row.sha);
  check(blob?.sha === row.sha && blob.encoding === "base64" && typeof blob.content === "string");
  const bytes = Buffer.from(blob.content, "base64");
  check(bytes.length === row.size && blobOf(bytes) === row.sha);
  return sourceContent({ kind: "file", path: row.path, mode: row.mode, bytes }).text;
}

async function snapshot(api: Api, repo: string, label: string): Promise<FeatureSnapshot> {
  const { get, head, branch, repoId } = api;
  const root = await tree(get, await entry(get, head, ""));
  const settings = root.has(".factory") && (await tree(get,root.get(".factory")!)).get("setup.json");
  const language = textLang(languageFromSetup(settings ? await file(get, settings) : undefined));
  const specs: Record<string,string> = {};
  let index = "";
  if (root.has("features")) {
    const features = await tree(get, root.get("features")!, true);
    for (const [path, row] of features) {
      if (featurePath.test("features/" + path + "/spec.md")) check(row.type === "tree" && row.mode === "040000");
    }
    if (features.has("INDEX.md")) index = await file(get, features.get("INDEX.md")!);
    const selected = [...features.values()].filter(row => featurePath.test("features/" + row.path));
    check(selected.length <= featureLimit);
    for (let i = 0; i < selected.length; i += 4) {
      await Promise.all(selected.slice(i,i + 4).map(async row => {
        const folder = features.get(row.path.split("/")[0]);
        check(folder?.type === "tree" && folder.mode === "040000");
        specs["features/" + row.path] = await file(get, row);
      }));
    }
  }
  // A completed dependency can retain only factory:done. GitHub intersects
  // multiple labels, so read both sets separately and reconcile overlaps.
  const seen = new Map<number, FeatureSnapshot["issues"][number]>();
  for (const name of new Set([label, "factory:done"])) {
    for (let page = 1; ; page++) {
      check(page <= 5);
      const list = await get("/issues?state=all&labels=" + encodeURIComponent(name) + "&per_page=100&page=" + page);
      check(Array.isArray(list) && list.length <= 100);
      for (const row of list) {
        if (row.pull_request) continue;
        check(positive(row.number) && typeof row.title === "string" && ["open","closed"].includes(row.state) &&
          Array.isArray(row.labels) && row.labels.every((l: any) => typeof l?.name === "string"));
        const labels: string[] = row.labels.map((l: any) => l.name).sort();
        const issue = { number: row.number, title: row.title, state: row.state, labels };
        check(labels.includes(name) && (!seen.has(row.number) ||
          JSON.stringify(seen.get(row.number)) === JSON.stringify(issue)));
        seen.set(row.number,issue);
      }
      if (list.length < 100) break;
    }
  }
  return { repo, repoId, head, branch, language, index, specs, issues: [...seen.values()], label };
}

export function githubFeatureRepository(fetcher = fetch, issue = appTokenIssuer(fetcher)): FeatureRepository {
  return {
    async read(cfg, target) {
      try {
        return await access(cfg, target, "snapshot", () => true, fetcher, issue, api => snapshot(api, target.repo, cfg.label));
      } catch (error) {
        if (!(error instanceof Denied)) throw error;
      }
    },
    async publish(cfg, job, live, checkpoint) {
      const observe = job.attempted || job.status === "created";
      let claimed = observe;
      try {
        return await access(cfg, job.target, observe ? "observe" : "review", live, fetcher, issue, async api => {
          const { get, post, branch, head, repoId } = api;
          allow(branch === job.branch && repoId === job.repoId);
          const name = "sf-spec-" + job.id;
          const resolve = async (number: number) => {
            check(positive(number) && sha(job.proposed!));
            const pr = await get("/pulls/" + number);
            check(pr?.number === number && pr.user?.login === api.login && pr.head?.repo?.node_id === repoId &&
              pr.base?.repo?.node_id === repoId && pr.head.ref === name);
            if (pr.base.ref !== branch || pr.head.sha !== job.proposed) return { status: "rejected" as const, number };
            if (pr.state === "open" && pr.merged === false) return { status: "created" as const, number };
            check(pr.state === "closed");
            if (!pr.merged) return { status: "rejected" as const, number };
            const commit = pr.merge_commit_sha;
            check(pr.merged === true && sha(commit) && Number.isFinite(Date.parse(pr.merged_at)));
            const reviews = await get("/pulls/" + number + "/reviews?per_page=100");
            check(Array.isArray(reviews) && reviews.length < 100);
            const approved = new Set<string>();
            for (const r of reviews) {
              if (r.user?.type !== "User" || !positive(r.user.id) || r.commit_id !== job.proposed) continue;
              if (r.state === "APPROVED" && Date.parse(r.submitted_at) <= Date.parse(pr.merged_at)) approved.add(r.user.login);
              if (r.state === "CHANGES_REQUESTED" || r.state === "DISMISSED") approved.delete(r.user.login);
            }
            if (!approved.size) return { status: "rejected" as const, number };
            for (const [path, expected] of [[job.path,job.specDigest],[indexPath,job.indexDigest]]) {
              const row = await entry(get, commit, path);
              if (digest(await file(get, row)) !== expected) return { status: "rejected" as const, number };
            }
            return { status: "merged" as const, number, commit };
          };
          if (job.number) return resolve(job.number);
          const owner = job.target.repo.split("/")[0];
          const matches = await get("/pulls?state=all&head=" + encodeURIComponent(owner + ":" + name) + "&per_page=2");
          check(Array.isArray(matches) && matches.length <= 1);
          if (matches.length) return resolve(matches[0].number);
          if (observe) return;
          allow(head === job.head && job.content && featurePath.test(job.path));
          const files = [[indexPath,job.content.index],[job.path,job.content.spec]];
          const ref = () => get("/git/ref/heads/" + name);
          const prior = await ref();
          if (prior) allow(job.proposed && prior.ref === "refs/heads/" + name &&
            prior.object?.type === "commit" && prior.object.sha === job.proposed);
          if (!job.proposed) {
            const root = await entry(get, head, "");
            const changed = await post("/git/trees", { base_tree: root.sha,
              tree: files.map(([path,content]) => ({ path, type: "blob", mode: "100644", content })) });
            check(sha(changed?.sha) && changed.sha !== root.sha);
            const proposed = await post("/git/commits", { message: "docs: propose a feature specification and index entry",
              parents: [head], tree: changed.sha });
            check(sha(proposed?.sha) && proposed.tree?.sha === changed.sha && proposed.parents?.length === 1 &&
              proposed.parents[0].sha === head);
            for (const [path, text] of files) {
              const row = await entry(get, proposed.sha, path);
              check(row.type === "blob" && row.mode === "100644" && row.sha === blobOf(Buffer.from(text)));
            }
            checkpoint({ proposed: proposed.sha });
            job.proposed = proposed.sha;
          }
          if (!prior) await post("/git/refs", { ref: "refs/heads/" + name, sha: job.proposed });
          const current = await ref();
          allow(current?.ref === "refs/heads/" + name && current.object?.type === "commit" && current.object.sha === job.proposed);
          // Claim once before issuing a PR request. Interruptions after this
          // point can only be reconciled by observing the exact branch.
          const created = await post("/pulls", { base: branch, head: name, title: "Review " + job.path.split("/")[1],
            body: "Review the feature specification and its index entry together." }, () => {
            checkpoint({ attempted: true });
            claimed = true;
          });
          return resolve(created.number);
        });
      } catch (error) {
        if (error instanceof RefusedWrite || error instanceof Denied && !claimed) return { status: "rejected" as const };
        if (!(error instanceof Denied)) throw error;
      }
    },
  };
}
