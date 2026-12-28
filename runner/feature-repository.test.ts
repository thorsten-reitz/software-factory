import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { blobOf } from "./archive-files.ts";
import type { Config } from "./config.ts";
import {
  featureEnabled, featureReview, featureSnapshot, reviewFeature, tickFeatureReviews,
  type FeatureRepository, type FeatureReviewInput,
} from "./feature-repository.ts";
import { recordingRepository } from "./feature-repository-fixture.ts";
import { githubFeatureRepository } from "./feature-repository-github.ts";
import { a, adoptionFixture, repo } from "./security-adoption-fixture.ts";
import { digest } from "./security-manifest.ts";

const target = { actor: "owner", project: a, repo };
const head = "a".repeat(40), proposed = "b".repeat(40), merged = "c".repeat(40);
const path = "features/PROJ-8-components/spec.md", repoId = "OFF-SHARED";
const app = { appId: 801, installationId: 802, slug: "feature-review", keyRef: "feature-key" };
const branch = "main";
const original = { head, branch, repo, repoId, language: "en" as const,
  index: "# Features\n", specs: {}, issues: [], label: "factory" };

function fixture(t: TestContext) {
  const f = adoptionFixture(t);
  const cfg: Config = { ...f.cfg, agentExecution: { deployment: "test", target: "off-east", mandates: [] },
    featureRepositories: { [repo]: { app: { ...app }, repoId, proposers: ["owner","partial","auditor"] } } };
  const secret = randomUUID(), input: FeatureReviewInput = {
    draft: randomUUID(), version: 1, head, path, spec: "# PROJ-8\nReport disconnected components.",
    index: "# Features\n| PROJ-8 | Components | Approved | features/PROJ-8-components/ |\n",
    approval: digest("reviewed"), approvedAt: Date.now(),
  };
  const recording = recordingRepository(structuredClone(original));
  const review = (confirmation?: string, payload = input, adapter = recording.adapter) =>
    reviewFeature(cfg, secret, target, payload, confirmation, adapter);
  const preview = async (adapter = recording.adapter) => {
    const r = await review(undefined, input, adapter);
    assert.ok(r && "confirmation" in r);
    return r.confirmation;
  };
  const status = () => featureReview(cfg,secret,target,path);
  return { ...f, cfg, secret, input, recording, review, preview, status };
}

test("#137 only the current approved pair and a permitted repository account can request review", async t => {
  const { cfg, preview, review, input, recording, status } = fixture(t);
  assert.ok(featureEnabled(cfg,target));
  for (const actor of ["partial","auditor","author"]) {
    assert.equal(await featureSnapshot(cfg,{ ...target, actor },recording.adapter),undefined);
  }
  assert.equal(await featureSnapshot(cfg,target),undefined);
  const token = await preview();
  for (const patch of [{ path: "features/../spec.md" }, { spec: "Different" }, { index: "Changed" },
    { approvedAt: input.approvedAt - 1 }, { approval: digest("different") }, { version: 2 }])
    assert.equal(await review(token,{ ...input, ...patch }),undefined);
  assert.equal(await review(undefined,{ ...input, spec: "token=synthetic-example" }),undefined);
  assert.equal(await review(undefined,{ ...input, approvedAt: Date.now() - 601_000 }),undefined);
  recording.blocked.add(target.actor);
  assert.equal(await review(token),undefined);
  recording.blocked.clear();
  cfg.featureRepositories![repo].app.installationId++;
  assert.equal(await review(token),undefined);
  assert.equal(status(),undefined);
  assert.equal(recording.changes.size,0);
});

test("#137 test registrations never reach a live adapter or reserve a second slug for the same ID", async t => {
  const { cfg, secret, preview, review, input, recording } = fixture(t);
  const real: FeatureRepository = {
    async read() { return assert.fail("unexpected live read"); },
    async publish() { return assert.fail("unexpected live PR"); },
  };
  assert.equal(await featureSnapshot(cfg, target, real), undefined);
  const first = await preview();
  const alternate = { ...input, path: "features/PROJ-8-alternate/spec.md" };
  const other = await review(undefined, alternate);
  assert.ok(other && "confirmation" in other);
  assert.ok(await review(first));
  assert.equal(await review(other.confirmation, alternate), undefined);
  await tickFeatureReviews(cfg, secret, real, async () => true);
  assert.equal(recording.changes.size,0);
});

test("#137 concurrent confirmation, exact merged bytes and independent later head", async t => {
  const { cfg, secret, preview, review, recording, status, input } = fixture(t);
  const token = await preview();
  const requests = await Promise.all([review(token),review(token)]);
  assert.deepEqual(requests[0],requests[1]);
  assert.equal(status()?.status,"requested");
  const guard = async () => true;
  await recording.tick(cfg, secret, guard);
  assert.equal(status()?.status,"created");
  assert.equal(recording.snapshot.head,head);
  assert.equal(recording.merge(merged),merged);
  await recording.tick(cfg, secret, guard);
  assert.equal(status()?.status,"merged");
  assert.equal(status()?.commit,merged);
  assert.equal(status()?.indexDigest,digest(input.index));
  assert.equal(status()?.specDigest,digest(input.spec));
  recording.snapshot.head = "d".repeat(40);
  assert.equal(status()?.commit,merged);
  assert.equal(recording.changes.size,1);
});

test("#137 a stale head or revoked disclosure at runner pickup prevents any proposal", async t => {
  for (const reason of ["head","approval","grant"]) {
    const { cfg, secret, preview, review, recording, status } = fixture(t);
    await review(await preview());
    if (reason === "head") recording.snapshot.head = "d".repeat(40);
    if (reason === "grant") recording.blocked.add(target.actor);
    await recording.tick(cfg,secret,async () => reason !== "approval");
    assert.equal(status()?.status,"rejected");
    assert.equal(recording.changes.size,0);
  }
});

// A minimal GitHub transport, including the authenticated installation's
// repository node, trees and blobs. The receiver can lose the POST reply.
function github(t: TestContext) {
  const f = fixture(t);
  f.cfg.agentExecution!.deployment = "staging";
  const calls: string[] = [];
  const state = { protected: true, writer: true, repoId, head, reviewed: true, moved: false,
    ref: "", pull: false, lost: false, refused: false, wrongBytes: false, merged: false, symlink: false, revokeAfterRef: false };
  const base = "/repos/" + repo, login = "feature-review[bot]";
  const folder = "PROJ-8-components";
  const blobs = new Map<string,string>();
  const file = (path: string, text: string) => {
    const sha = blobOf(Buffer.from(text));
    blobs.set(sha,text);
    return { path, sha, size: Buffer.byteLength(text), mode: "100644", type: "blob" };
  };
  const dir = (path: string, id: string) => ({ path, type: "tree", mode: "040000", sha: digest(id).slice(0,40) });
  const roots = [head,proposed,merged];
  const fetcher = (async (url: string, init: RequestInit) => {
    const route = new URL(url).pathname;
    const method = init.method!;
    if (method === "DELETE") return new Response(null, { status: 204 });
    if (route === "/installation/repositories")
      return Response.json({ total_count:1, repositories:[{node_id:repoId,full_name:repo}] });
    assert.ok(route.startsWith(base));
    const key = route.slice(base.length);
    const data = (body: unknown) => Response.json(body,{status:method === "POST" ? 201 : 200});
    if (method === "POST") {
      calls.push(key);
      const body = JSON.parse(String(init.body));
      if (key === "/git/trees") {
        assert.equal(body.base_tree,dir("",head).sha);
        assert.deepEqual(body.tree.map((v: any) => [v.path,v.content]),
          [["features/INDEX.md",f.input.index],[path,f.input.spec]]);
        return data({sha:dir("",proposed).sha});
      }
      if (key === "/git/commits") {
        assert.deepEqual(body.parents,[head]);
        return data({sha:proposed,tree:{sha:body.tree},parents:[{sha:head}]});
      }
      if (key === "/git/refs") {
        state.ref = body.ref;
        if (state.revokeAfterRef) state.writer = false;
        return data({});
      }
      if (key === "/pulls") {
        assert.deepEqual(Object.keys(body).sort(),["base","body","head","title"]);
        assert.doesNotMatch(JSON.stringify(body), /PRIVATE|approval|author|owner|token/);
        if (state.refused) return new Response(null, { status: 422 });
        state.pull = true;
        if (state.lost) throw Error("Lost reply");
        return data({number:72});
      }
      assert.fail("Unexpected write");
    }
    if (!key) return data({node_id:state.repoId,full_name:repo,default_branch:branch});
    if (key.startsWith("/collaborators/")) return data({permission:state.writer ? "write" : "read",
      user:{login:"owner",id:23,type:"User"}});
    if (key === "/branches/main") return data({name:branch,protected:state.protected,commit:{sha:state.head}});
    if (key === "/issues") {
      const both = {number:11,title:"PROJ-6",state:"closed",labels:[{name:"factory"},{name:"factory:done"}]};
      return data(new URL(url).searchParams.get("labels") === "factory:done" ?
        [both,{number:12,title:"PROJ-7",state:"closed",labels:[{name:"factory:done"}]}] :
        [both,{number:13,pull_request:{}}]);
    }
    if (key === "/pulls") return data(state.pull ? [{number:72}] : []);
    if (key === "/pulls/72") return data({number:72,user:{login},base:{repo:{node_id:repoId},ref:branch},
      head:{repo:{node_id:repoId},ref:state.ref.slice(11),sha:state.moved ? merged : proposed},
      state:state.merged ? "closed" : "open", merged:state.merged, merged_at:"2026-12-03T00:00:00Z", merge_commit_sha:merged});
    if (key === "/pulls/72/reviews") return data(state.reviewed ? [{user:{id:5,type:"User",login:"independent"},
      state:"APPROVED",submitted_at:"2026-12-02T00:00:00Z",commit_id:proposed}] : []);
    if (key.startsWith("/git/ref/heads/")) return state.ref ?
      data({ref:state.ref,object:{type:"commit",sha:proposed}}) : new Response(null,{status:404});
    for (const rev of roots) {
      const root = dir("",rev), features = dir("features",rev + "features"), settings = dir(".factory","settings");
      const feature = dir(folder,rev + folder);
      if (key === "/git/commits/" + rev) return data({sha:rev,tree:{sha:root.sha}});
      const tree = (row: typeof root, entries: unknown[]) => data({sha:row.sha,truncated:false,tree:entries});
      if (key === "/git/trees/" + root.sha) return tree(root,[features,settings]);
      if (key === "/git/trees/" + settings.sha) return tree(settings,[file("setup.json",'{"language":"en-US"}')]);
      if (key === "/git/trees/" + features.sha) {
        const index = file("INDEX.md",rev === head ? original.index : f.input.index);
        if (state.symlink) index.mode = "120000";
        return tree(features,rev === head ? [index] : [index,feature]);
      }
      if (key === "/git/trees/" + feature.sha) return tree(feature,
        [file("spec.md",rev === merged && state.wrongBytes ? "different" : f.input.spec)]);
    }
    if (key.startsWith("/git/blobs/")) {
      const sha = key.split("/").pop()!;
      return data({sha,encoding:"base64",content:Buffer.from(blobs.get(sha)!).toString("base64")});
    }
    assert.fail("Unexpected read " + key);
  }) as typeof fetch;
  const adapter = githubFeatureRepository(fetcher, async (_, name, fresh, permissions) => {
    assert.equal(name,repo);
    assert.ok(fresh);
    assert.ok(permissions && typeof permissions === "object" && permissions.issues !== "write");
    return { token:"temporary", expires:Date.now() + 120000, login };
  });
  const queue = async () => f.review(await f.preview(adapter), f.input, adapter);
  const tick = () => tickFeatureReviews(f.cfg,f.secret,adapter,async () => true);
  return { ...f, adapter, state, calls, queue, tick };
}

test("#137 scoped GitHub reads, one atomic spec and index commit and observation after an interrupted PR", async t => {
  const { cfg, adapter, state, queue, tick, status, calls } = github(t);
  const snapshot = await featureSnapshot(cfg,target,adapter);
  assert.equal(snapshot?.language,"en");
  assert.equal(snapshot?.index,original.index);
  assert.deepEqual(snapshot?.issues,[{number:11,title:"PROJ-6",state:"closed",labels:["factory","factory:done"]},
    {number:12,title:"PROJ-7",state:"closed",labels:["factory:done"]}]);
  state.writer = false;
  assert.equal(await featureSnapshot(cfg,target,adapter),undefined);
  state.writer = true;
  state.protected = false;
  assert.equal(await featureSnapshot(cfg,target,adapter),undefined);
  state.protected = true;
  state.symlink = true;
  await assert.rejects(featureSnapshot(cfg,target,adapter));
  state.symlink = false;
  await queue();
  state.lost = true;
  await assert.rejects(tick(), /Lost reply/);
  assert.equal(status()?.status,"requested");
  await tick();
  assert.equal(status()?.status,"created");
  assert.equal(status()?.url,"https://github.com/" + repo + "/pull/72");
  state.merged = true;
  await tick();
  assert.equal(status()?.status,"merged");
  assert.equal(status()?.commit,merged);
  assert.deepEqual(calls,["/git/trees","/git/commits","/git/refs","/pulls"]);
});

test("#137 revocation after creating the branch stops the PR without leaving a pending claim", async t => {
  const { queue, tick, state, calls, status } = github(t);
  await queue();
  state.revokeAfterRef = true;
  await tick();
  assert.equal(status()?.status, "rejected");
  assert.deepEqual(calls, ["/git/trees", "/git/commits", "/git/refs"]);
});

test("#137 no substituted repository, unreviewed merge or changed proposal is authoritative", async t => {
  for (const reason of ["repo","review","bytes","move","refused"]) {
    const { queue, tick, state, calls, status } = github(t);
    await queue();
    if (reason === "repo") state.repoId = "REPLACED";
    state.refused = reason === "refused";
    await tick();
    if (reason === "repo") assert.equal(calls.length,0);
    else if (reason === "refused") assert.equal(state.pull,false);
    else {
      state.merged = true;
      state.reviewed = reason !== "review";
      state.wrongBytes = reason === "bytes";
      state.moved = reason === "move";
      await tick();
    }
    assert.equal(status()?.status,"rejected");
  }
});
