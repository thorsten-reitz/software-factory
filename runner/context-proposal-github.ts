// Runner-only adapter. A proposal creates a fresh branch, never updates
// a ref, and has no route for merging or changing repository settings.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { blobOf } from "./archive-files.ts";
import { currentConfig, type Config } from "./config.ts";
import type { ProposalJob } from "./context-proposal-store.ts";
import { entry } from "./context-watch-github.ts";
import { appTokenIssuer, revokeInstallationToken } from "./github-app.ts";
import { fingerprint } from "./security-action-storage.ts";

type Observation = { status: "created" | "merged"; number: number } | { status: "rejected"; number?: number };
export type Publish = (job: ProposalJob, authorised: () => boolean,
  checkpoint: (update: Pick<Partial<ProposalJob>, "commit" | "attempted">) => void) => Promise<Observation | undefined>;

const sha = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{40}$/.test(s);
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
class Denied extends Error {}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Publication unconfirmed");
}
const branchPath = (branch: string) => branch.split("/").map(encodeURIComponent).join("/");

export function githubProposals(snapshot: Config, secret: string, fetcher = fetch,
    issue = appTokenIssuer(fetcher)): Publish {
  return async (job, authorised, checkpoint) => {
    const { reference, repo, repoId, target, actor, id } = job;
    const owner = repo.split("/")[0], cfg = currentConfig(snapshot), app = cfg.contextProposals?.[reference.id];
    const branch = "sf-context-" + id, base = "/repos/" + repo;
    const readOnly = job.attempted || job.status === "created";
    function guard() {
      const fresh = currentConfig(snapshot);
      check(app && authorised() && fresh.agentExecution?.deployment !== "test" &&
        readFileSync(join(fresh.dataDir, "admin", "secret"), "utf8").trim() === secret &&
        fingerprint([fresh.contextProposals?.[reference.id], fresh.infisical]) === fingerprint([app, cfg.infisical]));
    }
    guard();
    const level = readOnly ? "read" : "write";
    const auth = await issue({ githubApps: { [owner]: app! }, infisical: cfg.infisical }, repo, true,
      { contents: level, pull_requests: level });
    check(auth);
    try {
      let remaining = 8 * 1024 * 1024;
      async function api(path: string, body?: object) {
        guard();
        const response = await fetcher("https://api.github.com" + path, {
          method: body ? "POST" : "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000),
          headers: { Authorization: "Bearer " + auth!.token, Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
          ...(body && { body: JSON.stringify(body) }),
        });
        if (response.status === 404 && !body && path === base + "/git/ref/heads/" + branch) return;
        if (body && [400, 401, 403, 404, 422].includes(response.status)) throw new Denied();
        check(!response.redirected && response.status === (body ? 201 : 200) && response.body);
        const bytes: Uint8Array[] = [];
        for await (const chunk of response.body) {
          check((remaining -= chunk.length) >= 0);
          bytes.push(chunk);
        }
        return JSON.parse(Buffer.concat(bytes).toString("utf8"));
      }
      const get = (path: string) => api(base + path);
      const grant = await api("/installation/repositories?per_page=2"), actual = grant?.repositories?.[0];
      check(grant?.total_count === 1 && grant.repositories.length === 1 && actual?.id === repoId &&
        actual.full_name?.toLowerCase() === repo.toLowerCase() && !actual.disabled);
      const post = async (path: string, body: object) => {
        if (readOnly) throw new Denied();
        // The watch reader already checked the actor for this tick. Use
        // the scoped installation to re-read the effective permission
        // immediately before each individual publication step.
        const access = await get("/collaborators/" + actor + "/permission"), user = access?.user;
        if (user?.type !== "User" || !positive(user.id) || user.login?.toLowerCase() !== actor.toLowerCase() ||
            !["write", "admin"].includes(access.permission) || user.permissions !== undefined &&
            (user.permissions?.pull !== true || user.permissions?.push !== true)) throw new Denied();
        const live = await get("/branches/" + branchPath(target.branch));
        if (live?.name !== target.branch || live.protected !== true || live.commit?.sha !== reference.commit) throw new Denied();
        if (path === "/pulls") {
          const ref = await get("/git/ref/heads/" + branch);
          if (ref?.ref !== "refs/heads/" + branch || ref.object?.sha !== job.commit || ref.object.type !== "commit")
            throw new Denied();
          // Once this claim is durable, even an interrupted POST is
          // read-only on restart. Never issue a second uncertain POST.
          checkpoint({ attempted: true });
        }
        return api(base + path, body);
      };

      async function receipt(number: number): Promise<Observation> {
        check(positive(number) && sha(job.commit));
        const p = await get("/pulls/" + number);
        check(p?.number === number && p.user?.login === auth!.login && p.head?.repo?.id === repoId &&
          p.head.ref === branch && p.base?.repo?.id === repoId);
        if (p.head.sha !== job.commit || p.base.ref !== target.branch) return { status: "rejected", number };
        if (p.state === "open" && p.merged === false) return { status: "created", number };
        check(p.state === "closed");
        if (p.merged === false && p.merged_at === null) return { status: "rejected", number };
        check(p.merged === true && Number.isFinite(Date.parse(p.merged_at)) && sha(p.merge_commit_sha));
        return { status: "merged", number };
      }
      if (job.number) return await receipt(job.number);
      const matches = await get("/pulls?state=all&head=" + encodeURIComponent(owner + ":" + branch) + "&per_page=2");
      check(Array.isArray(matches) && matches.length <= 1);
      if (matches.length) return await receipt(matches[0].number);
      if (readOnly) return;

      const path = target.root ? target.root + "/" + reference.path : reference.path;
      const { text, reason } = job.payload!;
      const ref = await get("/git/ref/heads/" + branch);
      if (ref && (!job.commit || ref.ref !== "refs/heads/" + branch || ref.object?.sha !== job.commit ||
          ref.object.type !== "commit")) throw new Denied();
      if (!job.commit) {
        const root = await get("/git/commits/" + reference.commit);
        check(root?.sha === reference.commit && sha(root.tree?.sha));
        const file = await entry(get, reference.commit, path);
        check(file.type === "blob" && ["100644", "100755"].includes(file.mode));
        const tree = await post("/git/trees", { base_tree: root.tree.sha,
          tree: [{ path, type: "blob", mode: file.mode, content: text }] });
        check(sha(tree?.sha) && tree.sha !== root.tree.sha);
        const commit = await post("/git/commits", {
          message: "docs: propose a Common Context correction", parents: [reference.commit], tree: tree.sha,
        });
        check(sha(commit?.sha) && commit.tree?.sha === tree.sha && commit.parents?.length === 1 &&
          commit.parents[0].sha === reference.commit);
        const changed = await entry(get, commit.sha, path);
        check(changed.type === "blob" && changed.mode === file.mode && changed.sha === blobOf(Buffer.from(text)));
        checkpoint({ commit: commit.sha });
        job.commit = commit.sha;
      }
      if (!ref) await post("/git/refs", { ref: "refs/heads/" + branch, sha: job.commit });
      const pr = await post("/pulls", { base: target.branch, head: branch, title: "Review a Common Context correction",
        body: "Proposed by " + actor + " against " + reference.commit + ".\n\nReason for this change\n\n" +
          reason.split(/\r\n?|\n/).map(line => "    " + line).join("\n") + "\n\nRequest " + id });
      return await receipt(pr?.number);
    } catch (e) {
      if (e instanceof Denied) return { status: "rejected" };
      throw e;
    } finally { await revokeInstallationToken(auth.token, fetcher).catch(() => {}); }
  };
}
