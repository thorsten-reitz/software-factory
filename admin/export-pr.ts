// Only create immutable Git objects, a new session branch and a PR. No update, delete or merge operations.
import { isDeepStrictEqual } from "node:util";
import { blobOf, checkPath } from "../runner/archive-files.ts";
import type { ExportFile } from "../runner/export-safety.ts";

export type Api = (path: string, body?: object) => Promise<any>;
type Publication = {
  repo: string; base: string; revision: string; sessionId: string; path: string; digest: string; files: ExportFile[];
  description: string; operator: string; date: string; bot: { login: string; email: string };
  recheck: () => Promise<void>; confirmLocal: () => void;
};

export class Conflict extends Error {}
function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw new Conflict("Destination path, branch or pull request conflicts with this export.");
}
function sha(value: unknown): string {
  requireMatch(typeof value === "string" && /^[a-f0-9]{40}$/.test(value));
  return value;
}

async function ref(api: Api, branch: string) {
  const r = await api("/git/ref/heads/" + branch.split("/").map(encodeURIComponent).join("/"));
  if (r === undefined) return;
  requireMatch(r?.ref === "refs/heads/" + branch && r.object?.type === "commit");
  return sha(r.object.sha);
}

export async function baseRevision(api: Api, branch: string) {
  return sha(await ref(api, branch));
}

async function commit(api: Api, id: string) {
  const c = await api("/git/commits/" + id);
  requireMatch(c?.sha === id);
  sha(c.tree?.sha);
  return c;
}

type Tree = Map<string, { mode: string; sha: string }>;
async function tree(api: Api, id?: string, recursive = false) {
  const entries: Tree = new Map();
  if (!id) return entries;
  const t = await api("/git/trees/" + id + (recursive ? "?recursive=1" : ""));
  requireMatch(t?.sha === id && t.truncated === false && Array.isArray(t.tree));
  for (const entry of t.tree) {
    requireMatch(typeof entry?.path === "string" && !entries.has(entry.path));
    entries.set(entry.path, { mode: entry.mode, sha: sha(entry.sha) });
  }
  return entries;
}

function directory(entries: Tree, name: string) {
  for (const key of entries.keys()) {
    if (key.toLowerCase() !== name.toLowerCase()) continue;
    requireMatch(key === name && entries.get(key)?.mode === "040000");
  }
  const id = entries.get(name)?.sha;
  entries.delete(name);
  return id;
}

// Walk only the ancestors. A file, link, submodule, case collision or existing export is never replaced.
// On recovery also prove the entire change: identical siblings and exactly the proposed files under the new folder.
async function checkChange(api: Api, input: Publication, parent: string | undefined, proposal?: string) {
  for (const name of input.path.split("/")) {
    const before = await tree(api, parent);
    parent = directory(before, name);
    if (proposal) {
      const after = await tree(api, proposal);
      proposal = directory(after, name);
      requireMatch(proposal && isDeepStrictEqual(before, after));
    }
  }
  requireMatch(!parent);
  if (!proposal) return;
  const actual = await tree(api, proposal, true);
  for (const file of input.files) {
    const rel = file.path.slice(input.path.length + 1), entry = actual.get(rel);
    requireMatch(entry?.mode === "100644" && entry.sha === blobOf(Buffer.from(file.content)));
    actual.delete(rel);
  }
  for (const [name, entry] of actual)
    requireMatch(entry.mode === "040000" && input.files.some(f => f.path.startsWith(input.path + "/" + name + "/")));
}

export async function publishPR(api: Api, input: Publication): Promise<string> {
  const { sessionId, repo, base, path, files, digest, date, bot, operator, description } = input;
  const branch = "factory/export-" + sessionId;
  requireMatch(/^[0-9a-f-]{36}$/.test(sessionId) && base && base.toLowerCase() !== branch &&
    base.split("/").every(p => p && p !== "." && p !== "..") && /^sha256:[a-f0-9]{64}$/.test(digest));
  checkPath(path);
  requireMatch(files.length && !path.split("/").some(p => p.toLowerCase() === ".git") &&
    description.length <= 500 && !/[\r\n]/.test(description));
  for (const file of files) {
    checkPath(file.path);
    requireMatch(file.path.startsWith(path + "/"));
  }
  // Conventional commit: destinations can require the format, and rebase merges keep this message.
  const title = "docs: add factory session " + sessionId, message = title + "\n\nSession export " + digest;
  const by = { name: bot.login, email: bot.email, date };
  const sameRepo = (r: any) => typeof r?.full_name === "string" && r.full_name.toLowerCase() === repo.toLowerCase();
  const url = (pr: any, head: string) => {
    requireMatch(pr?.user?.login === bot.login && pr.user.type === "Bot" && Number.isSafeInteger(pr.number) && pr.number > 0 &&
      sameRepo(pr.head?.repo) && pr.head.ref === branch && pr.head.sha === head &&
      sameRepo(pr.base?.repo) && pr.base.ref === base);
    return "https://github.com/" + repo + "/pull/" + pr.number;
  };

  // Include closed and merged PRs, even if the source branch has since been deleted.
  const owner = repo.split("/")[0];
  const pulls = await api("/pulls?state=all&head=" + encodeURIComponent(owner + ":" + branch) + "&per_page=2");
  requireMatch(Array.isArray(pulls) && pulls.length <= 1);
  let head = await ref(api, branch);
  if (pulls.length) {
    head ??= sha(pulls[0]?.head?.sha);
    url(pulls[0], head);
  }

  let parent: string | undefined;
  if (head) {
    const c = await commit(api, head);
    requireMatch(c.message?.trimEnd() === message && c.parents?.length === 1 && c.author?.email === bot.email && c.committer?.email === bot.email);
    parent = sha(c.parents[0]?.sha);
    await checkChange(api, input, (await commit(api, parent)).tree.sha, c.tree.sha);
    if (pulls.length) return url(pulls[0], head);
  }

  const tip = sha(input.revision);
  // Each POST is an independent disclosure. A failed check can leave remote
  // objects from earlier steps, but must never release the next one.
  async function create(route: string, body: object) {
    await input.recheck();
    requireMatch(await ref(api, branch) === (route === "/pulls" ? head : undefined) &&
      await baseRevision(api, base) === tip);
    input.confirmLocal();
    return api(route, body);
  }
  if (parent !== tip) {
    if (parent) {
      // Do not propose an unrelated history if the target moved while the host was down.
      const diff = await api("/compare/" + parent + "..." + tip + "?per_page=1");
      requireMatch(diff?.merge_base_commit?.sha === parent);
    }
    const baseTree = (await commit(api, tip)).tree.sha;
    await checkChange(api, input, baseTree);
    if (!head) {
      const entries = files.map(({ path, content }) => ({ path, mode: "100644", type: "blob", content }));
      const tree = sha((await create("/git/trees", { base_tree: baseTree, tree: entries }))?.sha);
      // Fixed metadata makes an interrupted create-ref safe to replay with the same commit ID.
      head = sha((await create("/git/commits", { tree, parents: [tip], message, author: by, committer: by }))?.sha);
      await create("/git/refs", { ref: "refs/heads/" + branch, sha: head });
    }
  }
  requireMatch(head);
  const body = "Export requested by " + operator + ".\n\n`" + path + "/`\n\n`" + digest + "`" +
    (description ? "\n\n    " + description : "");
  return url(await create("/pulls", { title, body, head: branch, base }), head);
}
