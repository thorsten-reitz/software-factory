import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { adminSecret } from "../admin/main.ts";
import { watchFixture } from "../admin/workspace-watch-fixture.ts";
import { blobOf } from "./archive-files.ts";
import { githubProposals, type Publish } from "./context-proposal-github.ts";
import { proposalEnabled, proposalStatus, reviewProposal, tickProposals, type ProposalInput } from "./context-proposal.ts";
import { signedReview, watchScope } from "./context-watch-access.ts";
import { watchedPassage } from "./context-watch-passage.ts";
import { watchStore } from "./context-watch-store.ts";
import { fingerprint } from "./security-action-storage.ts";

const sourceId = "handbook", actor = "reader", target = { branch: "main", root: "guides" };
const app = { appId: 701, installationId: 702, slug: "context-proposer", keyRef: "proposal" };

async function fixture(t: TestContext) {
  const f = watchFixture(t), { reader } = f;
  const cfg = Object.assign(f.cfg, { contextProposals: { handbook: { ...app } } });
  const secret = adminSecret(cfg), scope = watchScope(cfg, sourceId, "keeper")!;
  const store = watchStore(cfg, sourceId), id = randomUUID(), binding = scope.binding(target, id);
  const request = { id, binding, sourceId, actor: "keeper", revision: scope.revision, target,
    expires: Date.now() + 600000, action: "add" as const, base: 0, commit: f.observation.head };
  assert.equal(store.enqueue({ ...request, confirmation: signedReview(cfg, scope, request) }), "queued");
  await f.tick();
  const pin = { id: sourceId, binding, commit: request.commit, path: "README.md" };
  const doc = (await watchedPassage(cfg, reader, secret, actor, pin))!;
  const input = { reference: doc.reference, reason: "Distinguish checks", impact: fingerprint("reviewed links"),
    text: doc.text + "\n\nEvaluate connected components." };
  const status = () => proposalStatus(cfg, reader, secret, actor, input.reference);
  const review = (confirmation?: string, changes: Partial<ProposalInput> = {}, who = actor) =>
    reviewProposal(cfg, reader, secret, who, { ...input, ...changes }, confirmation);
  async function preview() {
    const p = await review();
    assert.ok(p && "confirmation" in p);
    return p.confirmation;
  }
  async function submit() {
    const confirmation = await preview(), job = await review(confirmation);
    assert.ok(job && "id" in job);
    return { job, confirmation };
  }
  const dir = join(cfg.dataDir, "context-proposals");
  const path = () => join(dir, readdirSync(dir)[0]);
  const tick = (publish: Publish, after = 0) => tickProposals(cfg, reader, secret, publish, Date.now() + after);
  return { ...f, cfg, secret, status, input, review, preview, submit, dir, path, tick, store, watch: f.tick };
}

test("#135 only an eligible proposer with an isolated publication App can submit the exact comparison", async t => {
  const { cfg, reader, secret, review, preview, input, status, dir, advance } = await fixture(t);
  assert.equal(proposalEnabled(cfg, sourceId), true);
  assert.equal(proposalEnabled(cfg, "mission"), false);
  const confirmation = await preview();
  assert.equal(await status(), undefined);
  assert.throws(() => readdirSync(dir));
  for (const change of [
    { text: input.text + " " }, { reason: "Different reason" }, { impact: fingerprint("other") },
    { reference: { ...input.reference, path: "other.md" } },
    { reference: { ...input.reference, start: 0, end: 8 } },
  ]) assert.equal(await review(confirmation, change), undefined);
  assert.equal(await review(undefined, {}, "keeper"), undefined);
  assert.equal(await review(undefined, {}, "partial"), undefined);
  assert.equal(await review(undefined, { reason: " " }), undefined);
  assert.equal(await review(undefined, { text: "token=synthetic-example" }), undefined);
  assert.equal(await review("unreviewed"), undefined);
  assert.equal(await reviewProposal(cfg, reader, secret, actor, input, confirmation, () => false), undefined);
  for (const unsafe of [cfg.contextSources.handbook.app, cfg.policySources!.service.app,
    { ...app, keyRef: "demo" }, { ...app, keyFile: "/etc/software-factory/proposal.pem" }]) {
    cfg.contextProposals.handbook = unsafe as typeof app;
    assert.equal(proposalEnabled(cfg, sourceId), false);
  }
  cfg.contextProposals.handbook = { ...app, installationId: 703 };
  assert.equal(await review(confirmation), undefined);
  cfg.contextProposals.handbook = app;
  advance();
  assert.equal(await review(confirmation), undefined);
  assert.throws(() => readdirSync(dir));
});

test("#135 uncertain submission and parallel clicks resolve to one request, one URL and no watch changes", async t => {
  const f = await fixture(t);
  const proof = await f.preview(), before = f.store.read();
  const [first, repeat] = await Promise.all([f.review(proof), f.review(proof)]);
  assert.deepEqual(first, repeat);
  assert.equal((await f.status())?.status, "requested");
  assert.equal(readdirSync(f.dir).length, 1);
  await f.tick(async (job, authorised) => {
    assert.ok(authorised());
    assert.equal(job.reference.commit, before?.commit);
    assert.deepEqual(job.payload, { text: f.input.text, reason: f.input.reason });
    return { status: "created", number: 74 };
  });
  const result = await f.status();
  assert.equal(result?.status, "created");
  assert.equal(result?.url, "https://github.com/off-demo/context/pull/74");
  assert.deepEqual(await f.review(proof), result);
  assert.equal(await f.review(), undefined);
  f.advance();
  await f.tick(async () => ({ status: "merged", number: 74 }), 301000);
  assert.equal((await f.status())?.status, "merged");
  assert.deepEqual(f.store.read(), before);
  const receipt = readFileSync(f.path(), "utf8");
  assert.doesNotMatch(receipt, /Distinguish checks|connected components|Match endpoints/);
  assert.equal(JSON.parse(receipt).data.actor, actor);
  f.blocked.add(actor);
  assert.equal(await f.status(), undefined);
});

test("#135 the host rejects changed bases, expired proposals and withdrawn grants before writing", async t => {
  for (const condition of ["changed", "expired", "revoked", "app", "paused"]) {
    const f = await fixture(t);
    await f.submit();
    if (condition === "changed") f.advance();
    if (condition === "revoked") f.reader.permission = async () => "read";
    if (condition === "app") f.cfg.contextProposals.handbook.installationId++;
    if (condition === "paused") f.cfg.paused = { "off-demo/context": {} };
    let calls = 0;
    await f.tick(async () => { calls++; return { status: "created", number: 74 }; }, condition === "expired" ? 660000 : 0);
    assert.equal(calls, 0);
    assert.equal((await f.status())?.status, "rejected", condition);
    assert.doesNotMatch(readFileSync(f.path(), "utf8"), /Distinguish checks|connected components/);
  }
});

test("#135 a tampered request cannot be consumed or displayed", async t => {
  const f = await fixture(t);
  await f.submit();
  const data = readFileSync(f.path(), "utf8").replace("Distinguish checks", "Replace a decision");
  writeFileSync(f.path(), data);
  await assert.rejects(f.tick(async () => assert.fail()));
  await assert.rejects(f.status());
});

async function github(t: TestContext) {
  const f = await fixture(t);
  const { repo, repoId } = f.cfg.contextSources.handbook, login = app.slug + "[bot]";
  const { job } = await f.submit();
  const branch = "sf-context-" + job.id, commit = "c".repeat(40), base = f.input.reference.commit;
  const tree = "d".repeat(40), updated = "e".repeat(40);
  const pr = { number: 42, user: { login }, head: { repo: { id: repoId }, ref: branch, sha: commit },
    base: { repo: { id: repoId }, ref: "main" }, state: "open", merged: false,
    merged_at: null as string | null, merge_commit_sha: null as string | null };
  const state = { created: false, branch: false, protected: true, lost: false, repoId, head: base,
    changed: false, revoked: false, refused: false };
  const writes: string[] = [], levels: string[] = [];
  const routes: string[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, "error");
    const path = new URL(url).pathname.replace("/repos/" + repo, "");
    routes.push(path);
    if (path === "/installation/token") return new Response(null, { status: 204 });
    if (path === "/installation/repositories")
      return Response.json({ total_count: 1, repositories: [{ id: state.repoId, full_name: repo }] });
    if (init.method === "POST") {
      writes.push(path);
      const data = JSON.parse(String(init.body));
      const created = (result: object) => Response.json(result, { status: 201 });
      if (path === "/git/trees") {
        assert.deepEqual(data, { base_tree: tree, tree: [
          { type: "blob", mode: "100644", path: "guides/README.md", content: f.input.text },
        ] });
        if (state.changed) state.head = "b".repeat(40);
        return created({ sha: updated });
      }
      if (path === "/git/commits") return created({ ...data, sha: commit, parents: [{ sha: base }], tree: { sha: updated } });
      if (path === "/git/refs") {
        assert.deepEqual(data, { ref: "refs/heads/" + branch, sha: commit });
        state.branch = true;
        return created(data);
      }
      if (path === "/pulls") {
        assert.equal(data.head, branch);
        assert.equal(data.base, "main");
        assert.ok(data.body.includes(f.input.reason));
        if (state.refused) return new Response(null, { status: 403 });
        state.created = true;
        if (state.lost) throw Error("lost acknowledgement");
        return created(pr);
      }
      throw Error("Unexpected publication");
    }
    assert.equal(init.method, "GET");
    if (path === "/pulls") return Response.json(state.created ? [pr] : []);
    if (path === "/collaborators/reader/permission")
      return Response.json({ permission: state.revoked && writes.length ? "read" : "write",
        user: { type: "User", id: 812, login: "reader" } });
    if (path === "/pulls/42") return Response.json(pr);
    if (path === "/git/ref/heads/" + branch) return state.branch ?
      Response.json({ ref: "refs/heads/" + branch, object: { type: "commit", sha: commit } }) :
      new Response(null, { status: 404 });
    if (path === "/branches/main") return Response.json({ name: "main", protected: state.protected, commit: { sha: state.head } });
    if (path.startsWith("/git/commits/")) {
      const sha = path.split("/").at(-1);
      return Response.json({ sha, tree: { sha: sha === base ? tree : updated } });
    }
    if (path.startsWith("/git/trees/")) {
      const sha = path.split("/").at(-1)!;
      const row = sha === tree || sha === updated ?
        { type: "tree", mode: "040000", path: "guides", sha: (sha === tree ? "1" : "2").repeat(40) } :
        { type: "blob", mode: "100644", path: "README.md", sha: blobOf(Buffer.from(f.input.text)) };
      return Response.json({ sha, tree: [row], truncated: false });
    }
    throw Error("Unexpected read");
  }) as typeof fetch;
  const publish = githubProposals(f.cfg, f.secret, fetcher, async (settings, name, fresh, permissions) => {
    assert.deepEqual(settings.githubApps, { "off-demo": app });
    assert.equal(name, repo);
    assert.equal(fresh, true);
    assert.ok(permissions && typeof permissions === "object");
    assert.equal(permissions.contents, permissions.pull_requests);
    levels.push(permissions.contents!);
    return { token: randomUUID(), login, expires: Date.now() + 60000 };
  });
  return { ...f, publish, pr, state, writes, levels, routes };
}

test("#135 the GitHub receiver reconciles a lost PR reply, closed PRs and confirmed merges without replay", async t => {
  for (const merge of [true, false]) {
    const f = await github(t);
    f.state.lost = true;
    await f.tick(f.publish);
    assert.ok(f.state.created);
    assert.equal((await f.status())?.status, "requested");
    f.advance();
    await f.tick(f.publish, 31000);
    assert.equal((await f.status())?.status, "created");
    f.pr.state = "closed";
    f.pr.merged = merge;
    if (merge) {
      f.pr.merged_at = new Date().toISOString();
      f.pr.merge_commit_sha = "b".repeat(40);
    }
    await f.tick(f.publish, 340000);
    const status = await f.status();
    assert.equal(status?.status, merge ? "merged" : "rejected");
    assert.equal(status?.url, "https://github.com/off-demo/context/pull/42");
    assert.deepEqual(f.writes, ["/git/trees", "/git/commits", "/git/refs", "/pulls"]);
    assert.deepEqual(f.levels, ["write", "read", "read"]);
    assert.equal(f.routes.filter(p => p === "/installation/token").length, 3);
  }
});

test("#135 a substituted repository, unprotected base, revoked grant or changed head cannot publish a branch", async t => {
  for (const mode of ["repo", "unprotected", "head", "revoked", "test"]) {
    const f = await github(t);
    if (mode === "repo") f.state.repoId++;
    if (mode === "unprotected") f.state.protected = false;
    if (mode === "head") f.state.changed = true;
    if (mode === "revoked") f.state.revoked = true;
    if (mode === "test") f.cfg.agentExecution = { deployment: "test", target: "isolated", mandates: [] };
    await f.tick(f.publish);
    assert.deepEqual(f.writes, mode === "head" || mode === "revoked" ? ["/git/trees"] : []);
    assert.equal(f.state.branch, false);
    assert.equal(f.state.created, false);
    if (mode !== "repo") assert.equal((await f.status())?.status, "rejected");
  }
});

test("#135 a refused PR and a different commit merged on the proposal branch never count as success", async t => {
  for (const refused of [true, false]) {
    const f = await github(t);
    f.state.refused = refused;
    await f.tick(f.publish);
    if (!refused) {
      assert.equal((await f.status())?.status, "created");
      Object.assign(f.pr, { state: "closed", merged: true,
        merged_at: new Date().toISOString(), merge_commit_sha: "a".repeat(40) });
      f.pr.head.sha = "b".repeat(40);
      await f.tick(f.publish, 301000);
    }
    assert.equal((await f.status())?.status, "rejected");
    assert.deepEqual(f.writes, ["/git/trees", "/git/commits", "/git/refs", "/pulls"]);
  }
});
