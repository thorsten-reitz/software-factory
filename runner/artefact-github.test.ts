import assert from "node:assert/strict";
import { test } from "node:test";
import { readPipeline } from "./artefact-github.ts";
import { pipelineFixture } from "./artefact-github-fixture.ts";

const target = {
  repo:"off-demo/shared",repoId:"OFF-SHARED",commit:"e".repeat(40),mergedAt:Date.now() - 20000,branch:"main",
  workflowId:888,path:".github/workflows/package.yml",name:"roads.zip",tag:"v1.2.3",target:"roads-1.2.3",
};

test("#284 the package and published asset have independent original digests and times", async () => {
  const f = pipelineFixture(target);
  const read = () => readPipeline(f.get,target);
  assert.deepEqual(await read(),{ build:f.build,release:f.publication });
  f.asset.digest = "sha256:" + "a".repeat(64);
  assert.deepEqual(await read(),{ build:f.build,release:{ ...f.publication,digest:f.asset.digest } });
  f.responses.delete(f.runPath);
  assert.deepEqual(await read(),{ release:{ ...f.publication,digest:f.asset.digest } });
  f.repository.node_id = "OTHER";
  assert.deepEqual(await read(),{});
});

test("#284 failed, untrusted, truncated and superseded runs cannot establish the package", async () => {
  const f = pipelineFixture(target);
  const read = () => readPipeline(f.get,target);
  for (const patch of [{ head_sha:"f".repeat(40) },{ path:".github/workflows/other.yml" },{ head_branch:"topic" },
      { repository:{ ...f.repository,id:33 } },{ status:"pending" },{ event:"pull_request" },{ run_attempt:0 }]) {
    f.responses.set(f.runPath,{ total_count:1,workflow_runs:[{ ...f.run,...patch }] });
    assert.deepEqual(await read(),{ release:f.publication });
  }
  for (const count of [2,501]) {
    f.responses.set(f.runPath,{ total_count:count,workflow_runs:[f.run] });
    assert.equal((await read()).build,undefined);
  }
  f.responses.set(f.runPath,{ total_count:2,workflow_runs:[f.run,
    { ...f.run,id:999,run_number:100,conclusion:"failure" }] });
  assert.equal((await read()).build,undefined);
  f.responses.set(f.runPath,{ total_count:1,workflow_runs:[f.run] });
  for (const patch of [{ expired:true },{ digest:"missing" },{ workflow_run:{ ...f.artifact.workflow_run,id:123 } },
      { name:"other.zip" },{ created_at:new Date(target.mergedAt - 1000).toISOString() }]) {
    f.responses.set(f.artifactPath,{ total_count:1,artifacts:[{ ...f.artifact,...patch }] });
    assert.equal((await read()).build,undefined);
  }
  f.responses.set(f.artifactPath,{ total_count:2,artifacts:[f.artifact,{ ...f.artifact,id:12 }] });
  assert.equal((await read()).build,undefined);
});

test("#284 reruns must prove an upload since the prior attempt and a stable producing run", async () => {
  const f = pipelineFixture(target);
  const prior = { ...f.run,updated_at:new Date(target.mergedAt).toISOString() };
  f.run.run_attempt = 2;
  assert.equal((await readPipeline(f.get,target)).build,undefined);
  f.responses.set(f.base + "/actions/runs/" + f.run.id + "/attempts/1",prior);
  assert.deepEqual((await readPipeline(f.get,target)).build,{ ...f.build,attempt:2 });
  prior.updated_at = f.artifact.created_at;
  assert.equal((await readPipeline(f.get,target)).build,undefined);
  f.run.run_attempt = 1;
  const changed = await readPipeline(async path => {
    const result = await f.get(path);
    if (path === f.runPath) f.run.run_attempt++;
    return result;
  },target);
  assert.deepEqual(changed,{ release:f.publication });
});

test("#284 moved tags, replaced assets, drafts and release notes cannot masquerade as publication", async () => {
  const f = pipelineFixture(target);
  const read = () => readPipeline(f.get,target);
  const ref = "d".repeat(40);
  const annotated = { sha:ref,tag:target.tag,object:f.ref.object };
  f.responses.set(f.base + "/git/tags/" + ref,annotated);
  f.ref.object = { type:"tag",sha:ref };
  assert.deepEqual((await read()).release,f.publication);
  f.release.target_commitish = target.commit;
  annotated.object.sha = "1".repeat(40);
  assert.deepEqual(await read(),{ build:f.build });
  annotated.object.sha = target.commit;
  f.release.draft = true;
  assert.equal((await read()).release,undefined);
  f.release.draft = false;
  for (const patch of [{ state:"open" },{ digest:"none" },{ name:"other.zip" },{ url:"https://example.org" }]) {
    f.responses.set(f.assetPath,[{ ...f.asset,...patch }]);
    assert.equal((await read()).release,undefined);
  }
  f.responses.set(f.assetPath,[f.asset]);
  const changed = await readPipeline(async path => {
    const result = await f.get(path);
    if (path === f.assetPath) f.asset.digest = "sha256:" + "c".repeat(64);
    return result;
  },target);
  assert.equal(changed.release,undefined);
  const moved = await readPipeline(async path => {
    const result = await f.get(path);
    if (path === f.refPath) f.ref.object = { type:"commit",sha:target.commit };
    return result;
  },target);
  assert.equal(moved.release,undefined);
  f.responses.delete(f.assetPath);
  assert.equal((await read()).release,undefined);
});

test("#284 two repositories with identical commits, workflow and run numbers require their own release",async () => {
  const second = { ...target,repo:"off-demo/engine",repoId:"OFF-ENGINE" };
  const a = pipelineFixture(target), b = pipelineFixture(second);
  b.release.draft = true;
  const first = await readPipeline(a.get,target), other = await readPipeline(b.get,second);
  assert.ok(first.release && first.build && other.build);
  assert.equal(first.build.run,other.build.run);
  assert.notEqual(first.build.digest,other.build.digest);
  assert.equal(other.release,undefined);
  const swapped = await readPipeline(path => a.get(path.replace(b.base,a.base)),second);
  assert.deepEqual(swapped,{});
});
