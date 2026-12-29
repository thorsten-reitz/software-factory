import type { Build, PipelineTarget, Publication } from "./artefact-contract.ts";
import type { CheckGet } from "./check-provider.ts";
import { fingerprint } from "./security-action-storage.ts";

export function pipelineFixture(t:PipelineTarget) {
  const { repo,repoId,workflowId,commit,branch,name,tag,mergedAt } = t;
  const base = "/repos/" + repo, api = "https://api.github.com" + base;
  const date = (ms:number) => new Date(mergedAt + ms).toISOString();
  const repository = { id:4001,node_id:repoId,full_name:repo };
  const run = { id:1023,run_number:36,run_attempt:1,repository,head_repository:repository,workflow_id:workflowId,
    path:t.path,event:"push",head_sha:commit,head_branch:branch,status:"completed",conclusion:"success",
    run_started_at:date(0),updated_at:date(200) };
  const digest = "sha256:" + fingerprint([repoId,commit,name]);
  const artifact = { id:981,name,digest,created_at:date(100),expired:false,expires_at:date(86400000),
    workflow_run:{ id:run.id,repository_id:repository.id,head_repository_id:repository.id,head_branch:branch,head_sha:commit } };
  const release = { id:811,url:api + "/releases/811",tag_name:tag,draft:false,prerelease:false,published_at:date(500),
    target_commitish:"main",body:"PRIVATE_NOTES" };
  const asset = { id:812,url:api + "/releases/assets/812",state:"uploaded",name,digest,
    created_at:date(300),updated_at:date(400) };
  const ref = { ref:"refs/tags/" + tag,object:{ type:"commit",sha:commit } };
  const runPath = base + "/actions/workflows/" + workflowId + "/runs?event=push&head_sha=" + commit + "&per_page=100&page=1";
  const artifactPath = base + "/actions/runs/" + run.id + "/artifacts?per_page=100&page=1";
  const releasePath = base + "/releases/tags/" + tag,refPath = base + "/git/ref/tags/" + tag;
  const assetPath = base + "/releases/" + release.id + "/assets?per_page=100&page=1";
  const responses = new Map<string,unknown>([
    [base,repository],[runPath,{ total_count:1,workflow_runs:[run] }],[artifactPath,{ total_count:1,artifacts:[artifact] }],
    [releasePath,release],[refPath,ref],[assetPath,[asset]],
  ]);
  const get:CheckGet = async path => {
    if (!responses.has(path)) throw Error("Unrecorded GET");
    return structuredClone(responses.get(path));
  };
  const build:Build = { repoId,commit,workflowId,run:run.id,attempt:run.run_attempt,name,digest,at:mergedAt + 200,id:artifact.id,
    expiresAt:Date.parse(artifact.expires_at) };
  const publication:Publication = { repoId,commit,tag,id:release.id,asset:asset.id,name,digest,at:mergedAt + 500 };
  return { responses,get,build,publication,run,artifact,release,asset,ref,base,repository,
    runPath,artifactPath,releasePath,assetPath,refPath };
}
