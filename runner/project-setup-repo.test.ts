import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { type Config, FACTORY_DIR } from "./config.ts";
import { operatingMode, setupFileOk } from "../admin/repos.ts";
import { blobOf } from "./archive-files.ts";
import { bootstrap, template } from "./project-setup-repo-files.ts";
import { projectSetupRepositories, type RepositoryBootstrap, type RepositoryCheckpoint } from "./project-setup-repo.ts";

const login = "ada", repo = "ada/atlas";
const plan: RepositoryBootstrap = {
  name: "Atlas", repo, kind: "service", owner: login,
  brief: { purpose: "Publish maps", users: "Surveyors", outcome: "Review changes", constraints: "Public metadata",
    sensitivity: "Sensitive\n![image](https://invalid.example/)", responsibilities: "Team", exclusions: "Deployment" },
};
const tree = "a".repeat(40), tip = "b".repeat(40), head = "c".repeat(40);
const person = { type: "User", login, id: 9 };
const existing = () => ({
  id: 1001, node_id: "REPO", full_name: repo, owner: person, default_branch: "main", private: true,
  visibility: "private", permissions: { push: true }, archived: false, disabled: false, description: "Existing project",
});
const app = { appId: 1, installationId: 11, slug: "jobs", keyRef: "job-key" };

function fixture() {
  const cfg = { repos: [], paused: {}, language: "en" } as unknown as Config;
  const calls: string[] = [], registrations: string[] = [], mutations: string[] = [];
  const grants: unknown[] = [];
  let checkpoint: RepositoryCheckpoint = { marker: randomUUID(), started: false };
  let branch: string, author = person, draft: string | undefined, pr: object | undefined;
  const state = {
    remote: undefined as ReturnType<typeof existing> | undefined, permission: "write", tree,
    config: {} as Record<string, string>,
    fault: "", files: {} as Record<string, string>, actor: person, service: person, ready: true,
  };
  const fetcher = (async (url, init) => {
    const path = new URL(String(url)).pathname;
    const body = init?.body && JSON.parse(String(init.body));
    calls.push(path);
    const json = (v?: unknown) => v ? Response.json(v) : new Response(null, { status: 404 });
    const result = (name: string, v: object) => {
      mutations.push(name);
      if (state.fault === name) throw Error("simulated response loss with private details");
      return json(v);
    };
    if (path === "/installation/token") return new Response(null, { status: 204 });
    if (path === "/repos/" + template + "/generate") {
      assert.equal(checkpoint.started, true);
      assert.deepEqual(body, { owner: login, name: "atlas", include_all_branches: false, private: true,
        description: "Software Factory setup " + checkpoint.marker });
      if (state.fault === "refused") return new Response(null, { status: 403 });
      state.remote = { ...existing(), description: body.description };
      return result("generate", state.remote);
    }
    if (path === "/graphql") {
      const input = body.variables.input;
      if (body.query.includes(" createRef(")) {
        assert.equal(input.repositoryId, "REPO");
        branch = input.name.slice("refs/heads/".length);
        draft = input.oid;
        return result("ref", { data: { createRef: { ref: { id: "REF" } } } });
      }
      if (body.query.includes(" createCommitOnBranch(")) {
        assert.equal(input.branch.id, "REF");
        assert.equal(input.expectedHeadOid, tip);
        draft = head;
        for (const file of input.fileChanges.additions) state.files[file.path] = Buffer.from(file.contents, "base64").toString("utf8");
        return result("commit", { data: { createCommitOnBranch: { commit: { oid: head } } } });
      }
      assert.ok(body.query.includes(" createPullRequest("));
      assert.equal(input.repositoryId, "REPO");
      assert.equal(input.headRefName, branch);
      assert.equal(input.baseRefName, "main");
      pr = { state: "open", head: { repo: state.remote, ref: branch, sha: head }, base: { repo: state.remote, ref: "main" }, number: 82 };
      return result("pr", { data: { createPullRequest: { pullRequest: { number: 82, headRefOid: head } } } });
    }
    assert.equal(body, undefined);
    if (path === "/user") return json(state.service);
    if (path === "/users/" + login) return json(state.actor);
    if (path === "/repos/" + template) return json({ is_template: true, full_name: template, private: false, default_branch: "main" });
    if (path === "/repos/" + template + "/git/trees/main") return json({ sha: tree });
    const local = path.slice(("/repos/" + repo).length);
    if (!local) return json(state.remote);
    if (local === "/collaborators/" + login + "/permission") return json({ user: author, permission: state.permission });
    if (local === "/git/ref/heads/main") return json(state.ready && { object: { sha: tip } });
    if (local.startsWith("/git/blobs/")) {
      const data = Object.values(state.config).find(text => local.endsWith(blobOf(Buffer.from(text))));
      return json(data && { encoding: "base64", content: Buffer.from(data).toString("base64") });
    }
    if (local === "/git/trees/" + tip && Object.keys(state.config).length) return json({ truncated: false,
      tree: Object.entries(state.config).map(([path, text]) => ({
        type: "blob", path, mode: "100644", size: Buffer.byteLength(text), sha: blobOf(Buffer.from(text)),
      })) });
    if (local === "/git/trees/" + tip) return json({ truncated: false, tree: [
      { type: "blob", path: ".factory/setup.json", mode: "100644" }, { type: "blob", path: ".env", mode: "100644" },
    ] });
    if (local === "/git/commits/" + tip) return json({ sha: tip, tree: { sha: state.tree }, parents: [] });
    if (local === "/pulls") return json(pr ? [pr] : []);
    if (local === "/commits/" + head) return json({ sha: head, parents: [{ sha: tip }], commit: { message: "chore: initialize project for review" },
      files: Object.entries(state.files).map(([filename, text]) => ({ filename, status: "modified", sha: blobOf(Buffer.from(text)) })) });
    if (local.startsWith("/git/ref/heads/factory/init-")) return json(draft && { ref: "refs/heads/" + branch,
      node_id: "REF", object: { sha: draft } });
    throw Error("unexpected path");
  }) as typeof fetch;
  const service = projectSetupRepositories(cfg, {
    fetcher, legacy: async () => "legacy", issue: async (_cfg, target, fresh, permissions) => {
      grants.push([target, fresh, permissions]);
      return { token: "app:" + target, login: "bot", expires: 200 };
    },
    register: async (name, actor) => {
      registrations.push(name);
      cfg.repos.push(name);
      cfg.paused![name] = { by: actor };
    },
  });
  return { service, cfg, state, calls, registrations, mutations, grants, checkpoint: () => checkpoint,
    changeActor: () => { author = { ...person, id: 500 }; },
    start: (guard?: () => void) => service.provision(login, plan, checkpoint, async c => { checkpoint = c; }, guard) };
}

test("#136 attach previews pinned delivery configuration without leaking commands or private fields", async () => {
  const f = fixture();
  f.state.remote = existing();
  f.cfg.repos.push(repo);
  f.state.config = {
    ".factory/setup.json": JSON.stringify({ language: "de", preview: false, checks: { test: "private command" } }),
    ".factory/delivery.json": JSON.stringify({ environments: { staging: {}, confidential: {} } }),
    "docs/operations.md": "**Betriebsart:** Betrieben\nInternal infrastructure",
    ".env": "confidential",
  };
  const result = await f.service.inspect(login, repo);
  assert.deepEqual(result.configuration, { language: "de", preview: false, checks: true, mode: "operated", environments: ["staging"] });
  assert.doesNotMatch(JSON.stringify(result), /command|confidential|infrastructure|\.env/);
  assert.equal(f.calls.filter(path => path.includes("/git/blobs/")).length, 3);
  assert.deepEqual(f.mutations, []);
});

test("registered jobs are read-only, including a paused second attach. Deny lost personal or service permission", async () => {
  const f = fixture();
  f.state.remote = existing();
  f.cfg.repos.push("ada/other", repo);
  f.cfg.paused![repo] = { by: "owner" };
  const before = structuredClone(f.cfg);
  assert.deepEqual(await f.service.inspect(login, repo), {
    repo, id: 1001, userId: 9, revision: tip, visibility: "private", defaultBranch: "main",
    files: [".factory/setup.json"], registered: true, paused: true,
  });
  await f.service.register(repo, 1001, login);
  assert.deepEqual(f.cfg, before);
  assert.deepEqual(f.registrations, []);
  f.state.permission = "read";
  await assert.rejects(f.service.inspect(login, repo), /repository-access/);
  f.state.permission = "admin";
  f.state.remote.permissions.push = false;
  await assert.rejects(f.service.inspect(login, repo), /repository-access/);
  f.state.remote.permissions.push = true;
  f.cfg.policySources = { baseline: { repo: "ada/renamed", repoId: f.state.remote.id } } as Config["policySources"];
  await assert.rejects(f.service.inspect(login, repo), /repository-access/);
  assert.deepEqual(f.mutations, []);
});

test("one explicitly approved registration pauses atomically and is safe to retry", async () => {
  const f = fixture();
  f.state.remote = existing();
  await assert.rejects(f.service.register(repo, 2002, login), /repository-changed/);
  await assert.rejects(f.service.register(repo, 1001, login, () => { throw Error("revoked"); }), /revoked/);
  await f.service.register(repo, 1001, login);
  await f.service.register(repo, 1001, login);
  assert.deepEqual(f.registrations, [repo]);
  assert.deepEqual(f.cfg.paused, { [repo]: { by: login } });
  assert.deepEqual(f.mutations, []);
});

test("collision, missing owner, generation authority and App separation fail before creation", async () => {
  const f = fixture();
  f.state.remote = existing();
  await assert.rejects(f.service.preflight(login, plan), /repository-collision/);
  f.state.remote = undefined;
  f.state.service = { ...person, login: "other", id: 99 };
  await assert.rejects(f.start(), /repository-owner/);
  f.cfg.githubApps = { ada: app };
  await assert.rejects(f.start(), /repository-owner/);
  f.cfg.projectSetup = { creatorApps: { ada: app } } as Config["projectSetup"];
  await assert.rejects(f.start(), /repository-owner/);
  f.cfg.projectSetup!.creatorApps!.ada = { appId: 2, installationId: 22, slug: "creator", keyRef: "creator-key" };
  const preview = await f.service.preflight(login, plan);
  assert.equal(preview.ownerId, person.id);
  assert.equal(preview.visibility, "private");
  assert.deepEqual(f.mutations, []);
  assert.deepEqual(f.grants, [[login, true, "project-owner-read"]]);
  await f.start();
  assert.deepEqual(f.grants.slice(1), [
    [login, true, undefined], [repo, true, { contents: "write", pull_requests: "write" }], [repo, true, { contents: "read" }],
  ]);
  await f.service.preflight(login, plan, f.checkpoint());
  assert.deepEqual(f.grants.at(-1), [login, true, "project-owner-read"]);
});

test("a confirmed permission refusal allows retry. A changed proposal or sensitive credential blocks creation", async () => {
  const f = fixture();
  f.state.fault = "refused";
  await assert.rejects(f.start(), /repository-access/);
  assert.equal(f.checkpoint().started, false);
  f.state.fault = "";
  await assert.rejects(f.service.preflight(login, { ...plan, name: "Changed" }, f.checkpoint()), /repository-changed/);
  await assert.rejects(f.service.preflight(login, { ...plan, brief: { ...plan.brief, constraints: "password=unsafe" } }), /repository-changed/);
  assert.deepEqual(f.mutations, []);
  await f.start();
  assert.deepEqual(f.mutations, ["generate", "ref", "commit", "pr"]);
});

for (const fault of ["generate", "ref", "commit", "pr"]) test("safe create recovery after losing the " + fault + " response", async () => {
  const f = fixture();
  const preview = await f.service.preflight(login, plan);
  assert.equal(preview.template, template);
  f.state.fault = fault;
  await assert.rejects(f.start(), /^Error: repository-unavailable$/);
  assert.deepEqual(await f.service.preflight(login, plan, f.checkpoint()), preview);
  const result = await f.start();
  assert.equal(result.pullRequest, "https://github.com/ada/atlas/pull/82");
  assert.deepEqual(await f.start(), result);
  assert.deepEqual(f.mutations, ["generate", "ref", "commit", "pr"]);
  assert.deepEqual(Object.keys(f.state.files), preview.files);
  assert.deepEqual(f.registrations, []);
});

test("a missing, unrelated, replaced or modified generated repo never receives a briefing or another create", async () => {
  const f = fixture();
  f.state.fault = "generate";
  await assert.rejects(f.start(), /repository-unavailable/);
  const own = f.state.remote!;
  f.state.remote = undefined;
  await assert.rejects(f.start(), /repository-pending/);
  f.state.remote = existing();
  await assert.rejects(f.start(), /repository-collision/);
  f.state.remote = own;
  f.state.ready = false;
  await assert.rejects(f.start(), /repository-pending/);
  assert.equal(f.checkpoint().id, own.id);
  f.state.remote = { ...own, id: 22 };
  await assert.rejects(f.start(), /repository-collision/);
  f.state.remote = own;
  f.state.ready = true;
  f.state.tree = tip;
  await assert.rejects(f.start(), /repository-changed/);
  f.changeActor();
  await assert.rejects(f.start(), /repository-changed/);
  assert.deepEqual(f.mutations, ["generate"]);
});

test("revocation at the commit boundary and tampered recovery content prevent publication", async () => {
  const f = fixture();
  await assert.rejects(f.start(() => { if (f.mutations.length === 2) throw Error("revoked"); }), /revoked/);
  assert.deepEqual(f.mutations, ["generate", "ref"]);
  f.state.fault = "commit";
  await assert.rejects(f.start(), /repository-unavailable/);
  f.state.files[".github/workflows/unsafe.yml"] = "unexpected";
  await assert.rejects(f.start(), /repository-changed/);
  assert.deepEqual(f.mutations, ["generate", "ref", "commit"]);
});

test("review files use the project mode, language and pinned pipeline schema. No live deployment settings", () => {
  for (const language of ["en", "de"]) for (const kind of ["service", "component", "non-service"] as const) {
    const { files, credentials, environments } = bootstrap({ language } as Config, { ...plan, kind });
    assert.equal(operatingMode(files["docs/operations.md"]), { service: "operated", component: "delivered", "non-service": "none" }[kind]);
    assert.deepEqual(environments, kind === "non-service" ? [] : ["test"]);
    assert.equal(credentials.length, kind === "service" ? 2 : 0);
    assert.equal(setupFileOk(files[".factory/setup.json"]).ok, true);
    const setup = JSON.parse(files[".factory/setup.json"]), delivery = JSON.parse(files[".factory/delivery.json"]);
    assert.ok(delivery.$schema.includes("/" + readFileSync(join(FACTORY_DIR, "conventions/pipelines-version"), "utf8").trim() + "/"));
    assert.ok(setup.checks["delivery-config"].includes(delivery.$schema));
    assert.equal(setup.language, language);
    assert.deepEqual(Object.keys(delivery.environments), environments);
    assert.match(files["features/INDEX.md"], /\| PROJ-1 \| .* \| Roadmap \|/);
    assert.ok(files["features/INDEX.md"].includes("| PROJ-3 |") === (kind !== "non-service"));
    assert.ok(files["docs/briefing.md"].includes("\n    ![image]"));
    for (const path of ["docs/PRD.md", "docs/stack.md", "docs/design-system.md", "features/INDEX.md"]) assert.ok(files[path]);
  }
});

test("the #49 script preserves unrelated configuration and refuses active jobs or policy sources", {
  skip: process.platform === "win32" || spawnSync("jq", ["--version"]).status !== 0,
}, () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-register-"));
  try {
    const file = join(dir, "config.json");
    const before = { repos: ["org/existing"], unknown: { keep: 4 }, policySources: { project: { repo: "org/policy" } } };
    writeFileSync(file, JSON.stringify(before));
    const invoke = (name: string) => spawnSync("bash", [join(FACTORY_DIR, "scripts/project-register.sh"), name, login],
      { env: { ...process.env, FACTORY_CONFIG: file } }).status;
    assert.notEqual(invoke("org/existing"), 0);
    assert.notEqual(invoke("Org/Policy"), 0);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), before);
    assert.equal(invoke(repo), 0);
    const after = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(after.repos, ["org/existing", repo]);
    assert.equal(after.paused[repo].by, login);
    assert.deepEqual(after.unknown, before.unknown);
    assert.equal(invoke(repo), 0);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), after);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
