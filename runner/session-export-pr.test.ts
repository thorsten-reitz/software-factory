import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { blobOf } from "./archive-files.ts";
import { Conflict, publishPR } from "../admin/export-pr.ts";

const sessionId = "f76c3f2a-bd2a-420b-8d85-abf3bd57cace", branch = "factory/export-" + sessionId;
const repo = "team/context", path = "sessions/source/5-task/build-" + sessionId;
const files = [{ path: path + "/README.md", content: "Résumé\n" }, { path: path + "/attempts/01.md", content: "Built\n" }];
const bot = { login: "factory[bot]", email: "123+factory[bot]@users.noreply.github.com" };
const oid = (v: unknown) => createHash("sha1").update(JSON.stringify(v)).digest("hex");

function github() {
  const posts: string[] = [], pulls: any[] = [], refs = new Map([["main", oid("tip")]]);
  const commits = new Map<string, any>([[oid("tip"), { sha: oid("tip"), tree: { sha: oid("base") } }]]);
  const file = (path: string, content: string) => ({ path, mode: "100644", sha: blobOf(Buffer.from(content)) });
  const folder = (path: string) => ({ path, mode: "040000", sha: oid(path) });
  const sibling = file("README.md", "Unaffected");
  const contents = [file("README.md", files[0].content), folder("attempts"), file("attempts/01.md", files[1].content)];
  const trees = new Map([
    [oid("base"), [sibling]], [oid("proposal"), [sibling, folder("sessions")]], [oid("sessions"), [folder("source")]],
    [oid("source"), [folder("5-task")]], [oid("5-task"), [folder("build-" + sessionId)]], [oid("build-" + sessionId), contents],
  ]);
  const state = { interrupt: "", allowed: true, checked: 0, truncated: false };
  const input = { repo, base: "main", revision: oid("tip"), sessionId, path, digest: "sha256:" + "a".repeat(64), files,
    description: "**Review** this change", operator: "alice", date: "2026-12-01T12:00:00.000Z", bot,
    confirmLocal: () => { assert.ok(state.allowed); },
    recheck: async () => { if (!state.allowed) throw Error("revoked"); state.checked++; } };
  const ref = (branch: string) => refs.has(branch)
    ? { ref: "refs/heads/" + branch, object: { type: "commit", sha: refs.get(branch) } } : undefined;
  async function api(route: string, body?: any) {
    if (!body) {
      if (route.startsWith("/git/ref/heads/")) return ref(route.slice("/git/ref/heads/".length));
      if (route.startsWith("/git/commits/")) return commits.get(route.slice("/git/commits/".length));
      if (route.startsWith("/git/trees/")) {
        const sha = route.slice("/git/trees/".length).split("?")[0];
        assert.equal(route.endsWith("?recursive=1"), sha === oid("build-" + sessionId));
        return { sha, truncated: state.truncated, tree: trees.get(sha) };
      }
      if (route.startsWith("/compare/")) return { merge_base_commit: { sha: oid("tip") } };
      const q = new URL(route, "https://api.github.com").searchParams;
      assert.equal(q.get("state"), "all");
      assert.equal(q.get("head"), "team:" + branch);
      return pulls;
    }
    assert.ok(state.checked);
    posts.push(route);
    let response;
    if (route === "/git/trees") {
      assert.deepEqual(body, { base_tree: oid("base"), tree: files.map(f => ({ ...f, mode: "100644", type: "blob" })) });
      response = { sha: oid("proposal") };
    } else if (route === "/git/commits") {
      assert.deepEqual(body.parents, [oid("tip")]);
      assert.deepEqual(body.author, body.committer);
      assert.equal(body.author.date, input.date);
      const sha = oid(body);
      commits.set(sha, { ...body, sha, parents: [{ sha: oid("tip") }], tree: { sha: body.tree } });
      response = { sha };
    } else if (route === "/git/refs") {
      assert.equal(body.ref, "refs/heads/" + branch);
      assert.ok(!refs.has(branch));
      refs.set(branch, body.sha);
      response = ref(branch);
    } else {
      assert.equal(route, "/pulls");
      assert.equal(body.head, branch);
      assert.equal(body.base, "main");
      assert.ok(body.body.includes("\n\n    " + input.description));
      const target = { full_name: repo.toUpperCase() };
      response = { number: 9, title: body.title, user: { login: bot.login, type: "Bot" }, head: { repo: target, ref: branch, sha: refs.get(branch) },
        base: { repo: target, ref: "main" } };
      pulls.push(response);
    }
    if (state.interrupt === route) throw Error("lost response");
    return response;
  }
  return { run: () => publishPR(api, input), input, refs, posts, pulls, state, commits, contents, trees, folder };
}

test("#112 lost replies at each write leave a single commit on a separate branch and one PR", async () => {
  for (const route of ["/git/trees", "/git/commits", "/git/refs", "/pulls"]) {
    const f = github();
    f.state.interrupt = route;
    await assert.rejects(f.run, /lost response/);
    f.state.interrupt = "";
    f.input.operator = "bob";
    const url = "https://github.com/team/context/pull/9";
    assert.equal(await f.run(), url);
    assert.equal(f.commits.size, 2); // the original tip and one unique export object
    assert.equal(f.refs.get("main"), oid("tip"));
    assert.equal(f.posts.filter(p => p === "/git/refs").length, 1);
    assert.equal(f.pulls.length, 1);
    const count = f.posts.length;
    assert.equal(await f.run(), url);
    f.pulls[0].state = "closed";
    f.refs.delete(branch);
    assert.equal(await f.run(), url);
    assert.equal(f.posts.length, count);
  }
});

// Repositories can require conventional commits. A person can't reword the commit without breaking a later retry.
test("#112 the commit and PR title follow the conventional commit format", async () => {
  const f = github();
  await f.run();
  const { message } = [...f.commits.values()].at(-1), rule = /^docs: \S.*$/;
  assert.match(message.split("\n")[0], rule);
  assert.ok(message.includes(sessionId) && message.includes(f.input.digest));
  assert.equal(f.pulls[0].title, message.split("\n")[0]);
});

test("#112 verify write permission before creating objects and before recovering a branch without a PR", async () => {
  const f = github();
  f.state.allowed = false;
  await assert.rejects(f.run, /revoked/);
  assert.deepEqual(f.posts, []);
  f.state.allowed = true;
  f.state.interrupt = "/git/refs";
  await assert.rejects(f.run, /lost response/);
  f.state.interrupt = "";
  f.state.allowed = false;
  await assert.rejects(f.run, /revoked/);
  assert.equal(f.pulls.length, 0);
  f.state.allowed = true;
  const recheck = f.input.recheck, previous = f.refs.get(branch)!;
  f.input.recheck = async () => { await recheck(); f.refs.set(branch, oid("collaborator")); };
  await assert.rejects(f.run, Conflict);
  assert.equal(f.pulls.length, 0);
  f.input.recheck = recheck;
  f.refs.set(branch, previous);
  f.commits.set(oid("next"), { sha: oid("next"), tree: { sha: oid("next-tree") } });
  f.refs.set("main", oid("next"));
  f.trees.set(oid("next-tree"), [f.folder("unrelated")]);
  await assert.rejects(f.run, Conflict);
  assert.equal(f.pulls.length, 0);
  f.input.revision = oid("next"); // fresh review of the current default branch
  await f.run();
  assert.equal(f.refs.get("main"), oid("next"));
  assert.equal(f.pulls.length, 1);
});

test("#180 a changed base or a competing branch stops the very next upload", async () => {
  for (const reference of ["main", branch]) {
    for (const n of [0, 1, 2, 3]) {
      const f = github(), original = f.input.recheck;
      f.input.recheck = async () => {
        await original();
        if (f.posts.length === n) f.refs.set(reference, oid("unreviewed"));
      };
      await assert.rejects(f.run, Conflict);
      assert.equal(f.posts.length, n);
      assert.equal(f.pulls.length, 0);
    }
  }
});

test("#112 reject direct writes, path collisions, symlinks and incomplete tree listings", async () => {
  const f = github();
  for (const target of [branch, branch.toUpperCase()]) {
    f.input.base = target;
    await assert.rejects(f.run, Conflict);
  }
  f.input.base = "main";
  f.state.truncated = true;
  await assert.rejects(f.run, Conflict);
  f.state.truncated = false;
  for (const entry of [f.folder("sessions"), f.folder("Sessions"), { ...f.folder("sessions"), mode: "120000" }]) {
    f.trees.set(oid("base"), [entry]);
    await assert.rejects(f.run, Conflict);
  }
  assert.deepEqual(f.posts, []);
});

test("#112 conflicts never replace edits or adopt another person's PR", async () => {
  for (const change of ["digest", "sibling", "bytes", "extra", "mode", "actor", "branch", "head", "base", "fork"]) {
    const f = github();
    await f.run();
    const count = f.posts.length;
    if (change === "actor") f.pulls[0].user.login = "other";
    else if (change === "branch") f.refs.set(branch, oid("other"));
    else if (change === "fork") f.pulls[0].head.repo = { full_name: "other/context" };
    else if (change === "head" || change === "base") f.pulls[0][change].ref = f.pulls[0][change].ref.toUpperCase();
    else {
      f.pulls.pop(); // interrupted after creating the branch
      if (change === "digest") f.input.digest = "sha256:" + "b".repeat(64);
      if (change === "sibling") f.trees.get(oid("proposal"))!.push(f.folder("foreign"));
      if (change === "bytes") f.contents[0].sha = oid("edit");
      if (change === "extra") f.contents.push({ ...f.contents[0], path: "extra.md" });
      if (change === "mode") f.contents[0].mode = "100755";
    }
    await assert.rejects(f.run, Conflict);
    assert.equal(f.posts.length, count);
  }
});
