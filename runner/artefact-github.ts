// Only GitHub's scoped metadata. Never fetch an archive, follow a response
// URL or use the release body, target_commitish or a webhook as evidence.
import type { Build, PipelineTarget, Publication } from "./artefact-contract.ts";
import { digest } from "./artefact-policy.ts";
import type { CheckGet } from "./check-provider.ts";
import { REPO_NAME } from "./config.ts";
import { validWatchBranch } from "./context-watch.ts";
import { fingerprint } from "./security-action-storage.ts";

type Repo = { id:number; node_id:string; full_name:string };
type Run = {
  id:number; run_number:number; run_attempt:number; repository:Repo; head_repository:Repo;
  workflow_id:number; event:string; path:string; head_branch:string; head_sha:string;
  status:string; conclusion:string; run_started_at:string; updated_at:string;
};
type Artifact = {
  id:number; name:string; digest:string; created_at:string; expired:boolean; expires_at:string;
  workflow_run:{ id:number; repository_id:number; head_repository_id:number; head_branch:string; head_sha:string };
};
type Asset = { id:number; url:string; state:string; name:string; digest:string; created_at:string; updated_at:string };
type Release = { id:number; url:string; tag_name:string; draft:boolean; prerelease:boolean; published_at:string };
type ObjectRef = { type:string; sha:string };

const api = "https://api.github.com";
const positive = (n:number) => Number.isSafeInteger(n) && n > 0;
const sha = (v:string) => typeof v === "string" && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(v);
function check(ok:unknown): asserts ok {
  if (!ok) throw Error("Unverified pipeline source");
}
function time(value:string) {
  check(typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(value));
  const at = Date.parse(value);
  check(positive(at) && new Date(at).toISOString().slice(0,19) === value.slice(0,19));
  return at;
}

// A final short page proves completion for the assets endpoint. The Actions
// endpoints additionally supply a stable count. Reject truncated results.
async function pages<T extends {id:number}>(get:CheckGet,path:string,key?:"workflow_runs"|"artifacts") {
  const items:T[] = [], ids = new Set<number>();
  let total:number | undefined;
  for (let page = 1; page <= 5; page++) {
    const response = await get(path + "per_page=100&page=" + page);
    const envelope = response as { total_count:number; workflow_runs:T[]; artifacts:T[] };
    const batch = key ? envelope[key] : response as T[];
    check(Array.isArray(batch) && batch.length <= 100);
    if (key) {
      total ??= envelope.total_count;
      check(Number.isSafeInteger(total) && total <= 500 && total === envelope.total_count &&
        batch.length === Math.min(100,total - items.length));
    }
    for (const row of batch) {
      check(positive(row.id) && !ids.has(row.id));
      items.push(row);
      ids.add(row.id);
    }
    if (items.length === total || batch.length < 100) return items;
  }
  throw Error("Incomplete pipeline source");
}

async function build(get:CheckGet,t:PipelineTarget,root:string,id:number) {
  const { repoId,commit,workflowId,name } = t;
  const repo = (r:Repo) => r.id === id && r.node_id === repoId && r.full_name === t.repo;
  const source = (r:Run) => repo(r.repository) && repo(r.head_repository) && r.workflow_id === workflowId &&
    r.event === "push" && r.path === t.path && r.head_sha === commit && validWatchBranch(r.head_branch) &&
    positive(r.run_attempt) && positive(r.run_number);
  const path = root + "/actions/workflows/" + workflowId + "/runs?event=push&head_sha=" + commit + "&";
  const runs = await pages<Run>(get,path,"workflow_runs");
  check(runs.every(source) && new Set(runs.map(r => r.run_number)).size === runs.length);
  const run = runs.filter(r => r.head_branch === t.branch).sort((a,b) => b.run_number - a.run_number)[0];
  check(run?.status === "completed" && run.conclusion === "success");
  const start = time(run.run_started_at), at = time(run.updated_at), attempt = run.run_attempt;
  check(t.mergedAt <= start && start <= at && at <= Date.now());
  const base = root + "/actions/runs/" + run.id;
  const artifacts = (await pages<Artifact>(get,base + "/artifacts?","artifacts")).filter(a => a.name === name);
  check(artifacts.length === 1);
  const [artifact] = artifacts, link = artifact.workflow_run, created = time(artifact.created_at);
  check(artifact.expired === false && time(artifact.expires_at) > Date.now() && digest(artifact.digest) &&
    link.id === run.id && link.repository_id === id && link.head_repository_id === id &&
    link.head_branch === t.branch && link.head_sha === commit && start <= created && created <= at);
  // The artefact API identifies the run but omits the attempt. On a rerun
  // require an upload strictly later than the previous attempt's completion.
  if (attempt > 1) {
    const prior = await get(base + "/attempts/" + (attempt - 1)) as Run;
    check(source(prior) && prior.id === run.id && prior.run_number === run.run_number && prior.head_branch === t.branch &&
      prior.run_attempt === attempt - 1 && prior.status === "completed" && time(prior.updated_at) < created);
  }
  return { repoId,commit,workflowId,run:run.id,attempt,name,digest:artifact.digest,at,id:artifact.id,
    expiresAt:time(artifact.expires_at) } satisfies Build;
}

async function publication(get:CheckGet,t:PipelineTarget,root:string) {
  const { repoId,commit,tag,name } = t;
  const release = await get(root + "/releases/tags/" + tag) as Release;
  const { id } = release, at = time(release.published_at);
  check(positive(id) && release.url === api + root + "/releases/" + id && release.tag_name === tag &&
    release.draft === false && release.prerelease === false && t.mergedAt <= at && at <= Date.now());
  const ref = await get(root + "/git/ref/tags/" + tag) as { ref:string; object:ObjectRef };
  check(ref.ref === "refs/tags/" + tag && sha(ref.object.sha));
  let object = ref.object;
  if (object.type === "tag") {
    const annotated = await get(root + "/git/tags/" + object.sha) as { sha:string; tag:string; object:ObjectRef };
    check(annotated.sha === object.sha && annotated.tag === tag);
    object = annotated.object;
  }
  check(object.type === "commit" && object.sha === commit);
  const assets = (await pages<Asset>(get,root + "/releases/" + id + "/assets?")).filter(a => a.name === name);
  check(assets.length === 1);
  const [asset] = assets, created = time(asset.created_at), updated = time(asset.updated_at);
  check(asset.state === "uploaded" && asset.url === api + root + "/releases/assets/" + asset.id &&
    digest(asset.digest) && t.mergedAt <= created && created <= updated && updated <= at);
  const releaseFact:Publication = { repoId,commit,tag,id,asset:asset.id,name,digest:asset.digest,at };
  return { releaseFact,ref:ref.object.sha };
}

export async function readPipeline(get:CheckGet,t:PipelineTarget):Promise<{build?:Build;release?:Publication}> {
  try {
    check(typeof t.repo === "string" && REPO_NAME.test(t.repo) && typeof t.repoId === "string" && t.repoId &&
      sha(t.commit) && positive(t.mergedAt) && t.mergedAt <= Date.now() && validWatchBranch(t.branch) &&
      positive(t.workflowId) && typeof t.path === "string" && /^\.github\/workflows\/[A-Za-z0-9_.-]{1,128}\.ya?ml$/.test(t.path) &&
      typeof t.name === "string" && /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(t.name) &&
      validWatchBranch(t.tag) && !t.tag.includes("/") && t.tag.length <= 128);
    const root = "/repos/" + t.repo;
    const identity = async () => {
      const r = await get(root) as Repo;
      check(positive(r.id) && r.node_id === t.repoId && r.full_name === t.repo);
      return r.id;
    };
    const id = await identity();
    // Re-read the original pins. A changed run, asset or tag invalidates
    // that observation. A failed read cannot upgrade the other source.
    const readBuild = () => build(get,t,root,id).catch(() => undefined);
    const readRelease = () => publication(get,t,root).catch(() => undefined);
    const first = await readBuild(), published = await readRelease();
    const next = first && await readBuild(), latest = published && await readRelease();
    check(await identity() === id);
    return {
      ...(next && fingerprint(next) === fingerprint(first) && { build:next }),
      ...(latest && fingerprint(latest) === fingerprint(published) && { release:latest.releaseFact }),
    };
  } catch { return {}; }
}
