// Trusted GitHub adapter for #136. An existing repository is only inspected.
// The only mutable refs are new branches in newly generated private repos.
import { join } from "node:path";
import { knownOwners, LOGIN_NAME, operatingMode, setupFileOk } from "../admin/repos.ts";
import { blobOf } from "./archive-files.ts";
import { CONFIG_PATH, currentConfig, FACTORY_DIR, isPaused, REPO_NAME, type Config } from "./config.ts";
import { appFor, appTokenIssuer, revokeInstallationToken } from "./github-app.ts";
import { bootstrap, template, type RepositoryBootstrap } from "./project-setup-repo-files.ts";
import { fingerprint } from "./security-action-storage.ts";
import { run } from "./shell.ts";

export type { RepositoryBootstrap };
export type RepositoryInspection = {
  repo: string; id: number; defaultBranch: string; visibility: "private" | "public" | "internal";
  files: string[]; registered: boolean; paused: boolean; userId: number; revision: string;
  configuration?: { language?: string; checks: boolean; preview?: boolean; environments: string[]; mode: string };
};
export type RepositoryPlan = {
  template: string; language: string; visibility: "private"; environments: string[]; credentials: string[];
  prerequisites: string[]; files: string[]; userId: number; ownerId: number; tree: string; digest?: string;
};
export type RepositoryCheckpoint = {
  marker: string; started: boolean; id?: number; userId?: number; ownerId?: number; tree?: string; digest?: string; head?: string;
};
export type SetupRepositories = {
  inspect(login: string, repo: string): Promise<RepositoryInspection>;
  preflight(login: string, input: RepositoryBootstrap, checkpoint?: RepositoryCheckpoint): Promise<RepositoryPlan>;
  provision(login: string, input: RepositoryBootstrap, checkpoint: RepositoryCheckpoint,
    persist: (next: RepositoryCheckpoint) => Promise<void>, guard?: () => void): Promise<RepositoryInspection & { pullRequest: string }>;
  register(repo: string, id: number, login: string, guard?: () => void): Promise<void>;
};

type Dependencies = {
  fetcher: typeof fetch; issue: ReturnType<typeof appTokenIssuer>; legacy: () => Promise<string>;
  register: (repo: string, login: string) => Promise<unknown>;
};
type Api = (path: string, body?: object) => Promise<any>;
function check(ok: unknown, code = "repository-changed"): asserts ok {
  if (!ok) throw Error(code);
}
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const same = (a: string, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
function sha(s: string): string {
  check(typeof s === "string" && /^[a-f0-9]{40}$/.test(s));
  return s;
}
const refPath = (branch: string) => "/git/ref/heads/" + branch.split("/").map(encodeURIComponent).join("/");
const description = (c: RepositoryCheckpoint) => "Software Factory setup " + c.marker;

// Only return fixed categories. Neither raw configuration, commands,
// environment values nor arbitrary strings from the repository are safe
// to expose or store in a project receipt.
async function configuration(api: Api, base: string, tree: { path: string; mode: string; type: string; sha: string; size: number }[]) {
  async function read(path: string) {
    const file = tree.find(f => f.path === path && f.mode === "100644" && f.type === "blob");
    if (!file || !positive(file.size) || file.size > 128 * 1024) return;
    const blob = await api(base + "/git/blobs/" + sha(file.sha));
    check(blob?.encoding === "base64" && typeof blob.content === "string", "repository-unavailable");
    const bytes = Buffer.from(blob.content, "base64");
    check(bytes.length === file.size && blobOf(bytes) === file.sha);
    return bytes.toString("utf8");
  }
  const [setup, delivery, operations] = await Promise.all([
    read(".factory/setup.json"), read(".factory/delivery.json"), read("docs/operations.md"),
  ]);
  if (!setup && !delivery && !operations) return;
  function parse(raw?: string) {
    try { return raw && JSON.parse(raw); } catch { return; }
  }
  const settings = parse(setup), targets = parse(delivery)?.environments;
  const environments = ["test", "staging", "production"].filter(name => targets && Object.hasOwn(targets, name));
  return { checks: setupFileOk(setup).ok, mode: operatingMode(operations), environments,
    ...(["en", "de"].includes(settings?.language) && { language: settings.language }),
    ...(typeof settings?.preview === "boolean" && { preview: settings.preview }) };
}

// A creator installation must be separate from the runner, trusted policy
// and Common Context. The runner App never acquires Administration (#75).
function creatorConfig(cfg: Config, owner: string) {
  const githubApps = cfg.projectSetup?.creatorApps;
  check(githubApps === undefined || githubApps && typeof githubApps === "object" && !Array.isArray(githubApps), "repository-owner");
  const names = Object.keys(githubApps ?? {});
  check(names.every(name => LOGIN_NAME.test(name)) && new Set(names.map(o => o.toLowerCase())).size === names.length, "repository-owner");
  const app = appFor({ githubApps }, owner);
  if (!app) {
    check(!appFor(cfg, owner), "repository-owner");
    return cfg;
  }
  const others = [...Object.values(cfg.githubApps ?? {}), ...Object.values(cfg.policySources ?? {}).map(s => s.app),
    ...Object.values(cfg.contextSources ?? {}).map(s => s.app)];
  check(positive(app.appId) && positive(app.installationId) && typeof app.slug === "string" && /^[a-z0-9-]+$/.test(app.slug) &&
    (app.keyFile === undefined) !== (app.keyRef === undefined) &&
    (app.keyRef === undefined ? typeof app.keyFile === "string" && /^\/etc\/software-factory\/(?!.*\.\.)[a-zA-Z0-9._/-]+$/.test(app.keyFile) :
      typeof app.keyRef === "string" && /^[A-Za-z0-9_-]+$/.test(app.keyRef)) &&
    !others.some(a => a.appId === app.appId || a.installationId === app.installationId || a.slug === app.slug ||
      (app.keyRef && same(a.keyRef!, app.keyRef)) || (app.keyFile && a.keyFile === app.keyFile)), "repository-owner");
  return { githubApps, infisical: cfg.infisical };
}

export function projectSetupRepositories(snapshot: Config, injected?: Dependencies): SetupRepositories {
  const { fetcher, issue, legacy, register } = injected ?? {
    fetcher: fetch, issue: appTokenIssuer(),
    legacy: async () => (await run(["gh", "auth", "token", "--hostname", "github.com"], { timeoutMs: 10_000 })).trim(),
    register: (repo: string, login: string) => run([
      "systemd-run", "--quiet", "--wait", "--collect", "--setenv=FACTORY_CONFIG=" + CONFIG_PATH,
      "/bin/bash", join(FACTORY_DIR, "scripts/project-register.sh"), repo, login,
    ], { timeoutMs: 75_000 }),
  };
  async function scoped<T>(login: string, repo: string, scope: "inspect" | "preview" | "creator" | "review",
    work: (api: Api, app: boolean, cfg: Config) => Promise<T>) {
    const cfg = currentConfig(snapshot);
    check(injected || cfg.agentExecution?.deployment !== "test", "repository-access");
    check(typeof login === "string" && LOGIN_NAME.test(login) && typeof repo === "string" && REPO_NAME.test(repo) &&
      !Object.values(cfg.policySources ?? {}).some(s => same(s.repo, repo)), "repository-access");
    const owner = repo.split("/")[0];
    const byOwner = scope === "creator" || scope === "preview";
    const config = byOwner ? creatorConfig(cfg, owner) : cfg;
    const app = appFor(config, owner);
    const token = await (app ? issue(config, byOwner ? owner : repo, true,
      scope === "creator" ? undefined : scope === "preview" ? "project-owner-read" :
        scope === "review" ? { contents: "write", pull_requests: "write" } : { contents: "read" })
      .then(auth => auth?.token) : legacy()).catch(() => undefined);
    check(token, "repository-access");
    try {
      const deadline = AbortSignal.timeout(45_000);
      const api: Api = async (path, body) => {
        if (body) check((scope === "creator" && path === "/repos/" + template + "/generate") ||
          (scope === "review" && path === "/graphql"), "repository-access");
        let response: Response;
        try {
          response = await fetcher("https://api.github.com" + path, {
            redirect: "error", cache: "no-store", signal: AbortSignal.any([deadline, AbortSignal.timeout(12_000)]),
            headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json",
              "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
            ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
          });
        } catch { throw Error("repository-unavailable"); }
        if (response.status === 404 && !body) return undefined;
        if (response.status === 422 && path.endsWith("/generate")) throw Error("repository-collision");
        check(response.status !== 401 && response.status !== 403, "repository-access");
        check(response.ok && response.body && !response.redirected, "repository-unavailable");
        try {
          const chunks: Uint8Array[] = [];
          let size = 0;
          for await (const chunk of response.body) {
            if ((size += chunk.length) > 4_194_304) throw Error();
            chunks.push(chunk);
          }
          return JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch { throw Error("repository-unavailable"); }
      };
      return await work(api, !!app, cfg);
    } finally {
      if (app) await revokeInstallationToken(token, fetcher).catch(() => {});
    }
  }
  async function inspect(login: string, repo: string): Promise<RepositoryInspection> {
    return scoped(login, repo, "inspect", async (api, app, cfg) => {
      const base = "/repos/" + repo;
      const { r, userId } = await access(api, app, login, repo);
      check(!Object.values(cfg.policySources ?? {}).some(s => s.repoId === r.id), "repository-access");
      const registered = cfg.repos.find(name => same(name, repo));
      if (!registered && !app) check(knownOwners(cfg, (await api("/user"))?.login).includes(repo.split("/")[0].toLowerCase()), "repository-owner");
      const revision = sha((await api(base + refPath(r.default_branch)))?.object?.sha);
      const tree = await api(base + "/git/trees/" + revision + "?recursive=1");
      check(tree?.truncated === false && Array.isArray(tree.tree), "repository-unavailable");
      const files = tree.tree.filter((f: any) => f.type === "blob" && f.mode === "100644" &&
        /^(?:\.factory\/(?:setup|delivery)\.json|\.github\/(?:CODEOWNERS|workflows\/(?:delivery|checks)\.yml)|docs\/(?:briefing|operations|stack|design-system|PRD)\.md|features\/INDEX\.md)$/.test(f.path))
        .map((f: any) => f.path).sort();
      const current = await configuration(api, base, tree.tree);
      const live = await api(base);
      check(live?.id === r.id && live.visibility === r.visibility && live.default_branch === r.default_branch &&
        (await api(base + refPath(r.default_branch)))?.object?.sha === revision);
      return { repo, id: r.id, visibility: r.visibility, defaultBranch: r.default_branch, userId, revision, files,
        ...(current && { configuration: current }),
        registered: !!registered, paused: !!registered && isPaused(cfg, registered) };
    });
  }

  async function prepare(login: string, input: RepositoryBootstrap, c?: RepositoryCheckpoint,
    save?: (next: RepositoryCheckpoint) => Promise<void>, guard?: () => void) {
    const { repo } = input, [owner, name] = repo.split("/");
    return scoped(login, repo, save && !c?.started ? "creator" : "preview", async (api, app, cfg) => {
      const { files, ...settings } = bootstrap(cfg, input);
      const actor = await api("/users/" + login);
      const target = await api("/users/" + owner);
      const service = app ? undefined : await api("/user");
      check(actor?.type === "User" && positive(actor.id) && same(actor.login, login) &&
        positive(target?.id) && same(target.login, owner) && (app || positive(service?.id)) &&
        (app || knownOwners(cfg, service.login).includes(owner.toLowerCase())), "repository-owner");
      if (target.type === "Organization") {
        for (const person of app ? [actor] : [actor, service]) {
          const member = await api("/orgs/" + owner + "/memberships/" + person.login);
          check(member?.state === "active" && member.role === "admin" && member.user?.id === person.id, "repository-owner");
        }
      } else check(target.type === "User" && actor.id === target.id && (app || service.id === target.id), "repository-owner");
      const base = "/repos/" + repo;
      let remote = await api(base);
      if (!c?.started) check(!remote && !cfg.repos.some(n => same(n, repo)), "repository-collision");
      let tree: string;
      if (c?.started) tree = sha(c.tree!);
      else {
        const source = await api("/repos/" + template);
        check(source?.is_template === true && source.full_name === template && source.private === false &&
          source.default_branch && !source.archived && !source.disabled, "repository-unavailable");
        tree = sha((await api("/repos/" + template + "/git/trees/" + encodeURIComponent(source.default_branch)))?.sha);
      }
      const plan = { ...settings, files: Object.keys(files), userId: actor.id, ownerId: target.id, tree, digest: fingerprint(files) };
      if (c) {
        check(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(c.marker) &&
          (c.userId === undefined || c.userId === actor.id) && (c.ownerId === undefined || c.ownerId === target.id) &&
          (c.tree === undefined || c.tree === tree) && (c.digest === undefined || c.digest === plan.digest));
        if (!c.started && save) {
          check(!c.id && !c.head);
          c = { marker: c.marker, started: true, userId: actor.id, ownerId: target.id, tree, digest: plan.digest };
          // Write ahead. A timeout from this point on permits only a lookup.
          await save(c);
          guard?.();
          try {
            remote = await api("/repos/" + template + "/generate", {
              owner, name, private: true, include_all_branches: false, description: description(c),
            });
          } catch (error) {
            // Only an explicit 401/403 is an unambiguous refusal. A lost
            // response, including HTTP 5xx, leaves the write-ahead record.
            if (error instanceof Error && error.message === "repository-access") await save({ ...c, started: false });
            throw error;
          }
        }
        if (c.started) {
          check(remote, "repository-pending");
          generated(remote, repo, c);
          check(!Object.values(cfg.policySources ?? {}).some(s => s.repoId === remote.id), "repository-access");
          if (save && !c.id) {
            c = { ...c, id: remote.id };
            await save(c);
          }
        }
      }
      return { plan, files, checkpoint: c };
    });
  }
  return {
    inspect,
    preflight: async (login, input, checkpoint) => (await prepare(login, input, checkpoint)).plan,
    async provision(login, input, checkpoint, persist, guard) {
      const { repo } = input;
      const result = await prepare(login, input, checkpoint, persist, guard);
      const saved = result.checkpoint!;
      const pullRequest = await scoped(login, repo, "review", (api, app) =>
        propose(api, app, login, repo, result.files, saved, persist, guard));
      const inspected = await inspect(login, repo);
      check(inspected.id === saved.id && inspected.userId === saved.userId && inspected.visibility === "private");
      return { ...inspected, pullRequest };
    },
    async register(repo, id, login, guard) {
      const actual = await inspect(login, repo);
      check(actual.id === id && (!actual.registered || actual.paused));
      if (actual.registered) return;
      guard?.();
      await register(repo, login).catch(() => { throw Error("repository-registration"); });
      const cfg = currentConfig(snapshot);
      check(cfg.repos.includes(repo) && isPaused(cfg, repo), "repository-registration");
    },
  };
}

async function access(api: Api, app: boolean, login: string, repo: string) {
  const base = "/repos/" + repo, r = await api(base);
  check(positive(r?.id) && same(r.full_name, repo) && r.archived === false && r.disabled === false &&
    ["public", "private", "internal"].includes(r.visibility) && r.private === (r.visibility !== "public") &&
    typeof r.default_branch === "string" && r.default_branch.split("/").every((part: string) => part && !part.startsWith(".")) &&
    (app || r.permissions?.push === true), "repository-access");
  const grant = await api(base + "/collaborators/" + login + "/permission");
  check(grant?.user?.type === "User" && positive(grant.user.id) && same(grant.user.login, login) &&
    ["write", "admin"].includes(grant.permission) && (!grant.user.permissions || grant.user.permissions.push === true), "repository-access");
  return { r, userId: grant.user.id as number };
}

function generated(r: any, repo: string, c: RepositoryCheckpoint) {
  check(positive(r?.id) && same(r.full_name, repo) && r.owner?.id === c.ownerId &&
    r.visibility === "private" && r.private === true && (c.id ? r.id === c.id : r.description === description(c)), "repository-collision");
}

// Mutations address immutable node IDs. A concurrent rename or transfer
// cannot redirect the briefing to a different repository at the same path.
async function propose(api: Api, app: boolean, login: string, repo: string, files: Record<string, string>,
  c: RepositoryCheckpoint, save: (next: RepositoryCheckpoint) => Promise<void>, guard?: () => void) {
  const base = "/repos/" + repo, branch = "factory/init-" + c.marker, ref = "refs/heads/" + branch;
  async function verify() {
    const { r, userId } = await access(api, app, login, repo);
    generated(r, repo, c);
    check(c.userId === userId && r.node_id && r.default_branch !== branch);
    return r;
  }
  const r = await verify();
  const original = await api(base + refPath(r.default_branch));
  check(original, "repository-pending"); // GitHub generates template contents asynchronously.
  const tip = sha(original.object?.sha);
  const initial = await api(base + "/git/commits/" + tip);
  check(initial?.sha === tip && initial.tree?.sha === c.tree && initial.parents?.length === 0);
  const heads = await api(base + "/pulls?state=all&head=" + encodeURIComponent(repo.split("/")[0] + ":" + branch) + "&per_page=2");
  check(Array.isArray(heads) && heads.length <= 1);
  const url = (number: number) => {
    check(positive(number));
    return "https://github.com/" + repo + "/pull/" + number;
  };
  if (heads.length) {
    const pr = heads[0];
    check(c.head && pr.head?.sha === c.head && pr.head?.repo?.id === c.id && pr.head.ref === branch &&
      pr.base?.repo?.id === c.id && pr.base.ref === r.default_branch && pr.state === "open");
    return url(pr.number);
  }

  const current = () => api(base + refPath(branch));
  async function mutate(operation: string, type: string, selection: string, input: object, expected?: string) {
    const now = await verify();
    check(now.node_id === r.node_id && now.default_branch === r.default_branch &&
      (await api(base + refPath(now.default_branch)))?.object?.sha === tip &&
      (await current())?.object?.sha === expected);
    guard?.();
    const result = await api("/graphql", {
      query: "mutation($input:" + type + "!){ " + operation + "(input:$input){ " + selection + " } }", variables: { input },
    });
    check(!result?.errors && result?.data?.[operation], "repository-unavailable");
    return result.data[operation];
  }
  let draft = await current();
  if (!draft) {
    check(!c.head);
    await mutate("createRef", "CreateRefInput", "ref { id }", { repositoryId: r.node_id, name: ref, oid: tip });
    draft = await current();
  }
  check(draft?.node_id && draft.ref === ref);
  let head = sha(draft.object?.sha);
  const title = "chore: initialize project for review";
  if (head === tip) {
    check(!c.head);
    const additions = Object.entries(files).map(([path, content]) => ({ path, contents: Buffer.from(content).toString("base64") }));
    const { commit } = await mutate("createCommitOnBranch", "CreateCommitOnBranchInput", "commit { oid }", {
      branch: { id: draft.node_id }, expectedHeadOid: tip, message: { headline: title }, fileChanges: { additions },
    }, tip);
    head = sha(commit?.oid);
  } else if (!c.head) {
    // Lost response to createCommitOnBranch. Accept exactly the reviewed
    // commit on the template base, without extra paths, scripts or removals.
    const commit = await api(base + "/commits/" + head);
    check(commit?.sha === head && commit.parents?.length === 1 && commit.parents[0].sha === tip &&
      commit.commit?.message === title && commit.files?.length === Object.keys(files).length &&
      Object.entries(files).every(([path, content]) => commit.files.some((f: any) => f.filename === path &&
        ["added", "modified"].includes(f.status) && f.sha === blobOf(Buffer.from(content)))));
  } else check(c.head === head);
  if (!c.head) await save({ ...c, head });
  const { pullRequest } = await mutate("createPullRequest", "CreatePullRequestInput", "pullRequest { number headRefOid }", {
    repositoryId: r.node_id, headRefName: branch, baseRefName: r.default_branch, title,
    body: "Review the proposed /init files and the prerequisites in docs/operations.md before merging. Deployment stays disabled.",
  }, head);
  check(pullRequest?.headRefOid === head);
  return url(pullRequest.number);
}
