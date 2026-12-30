// The same opaque link and My Work read authorise entry, every drill-down,
// return and personal setting. No report, role or target comes from the body.
import type { Config } from "../runner/config.ts";
import { validCommand } from "../runner/review-assessment-journal.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import { workspacePrincipal } from "./workspace-access.ts";
import { workLinks } from "./workspace-links.ts";
import { readPerspectives, validPerspectiveChange, writePerspectives } from "./workspace-perspective-preferences.ts";
import { perspectiveReview, type ReviewDrill } from "./workspace-perspective-review.ts";
import { scenarioAction, scenarioView } from "./workspace-scenario.ts";
import type { QueueSources, WorkItem } from "./workspace-queue.ts";
import { ScopeError } from "./workspace-scope-error.ts";

type Detail = { login:string; revision:string; selection:{
  ref:string; project:string; source:string; item:WorkItem | (Omit<WorkItem,"group"|"reason"> & {group:"history";reason:string});
} };

export async function perspectiveRequest(current:()=>Config,req:Request,secret:(cfg:Config)=>string,
    sources:QueueSources,revision:string,ref:string,open:()=>Promise<unknown>,drill?:ReviewDrill) {
  const finding = drill?.kind === "scenario" ? drill.finding : undefined;
  const cfg = current(), member = workspacePrincipal(cfg,req.headers.get("x-forwarded-user"));
  if (!member) throw new ScopeError("denied");
  if (revision !== member.revision) throw new ScopeError("scope-changed");
  const { login } = member;
  const target = workLinks(() => secret(cfg)).resolve(ref);
  if (target?.type !== "pr" || !target.number ||
      !member.repositories.some(r => r.repo.toLowerCase() === target.repo && r.projects.includes(target.project)))
    throw new ScopeError("not-found");
  const { number:pr,project,id:sourceId,binding } = target;
  const identity = fingerprint(["pr-perspectives/v1",target.repo,pr,sourceId]);
  const key = (config:Config) => secret(config) + "/workspace/perspectives/v1/" + revision + "/" + ref;
  const requestKey = (config:Config) => key(config) + (drill ? "/" + drill.kind + "/" + drill.finding : "");
  const saving = req.method === "POST";
  if (drill?.kind === "changes" && req.method !== "GET") throw new ScopeError("not-found");
  let input, action:unknown;
  if (saving) {
    if (!postAllowed(cfg,req,requestKey(cfg),login)) throw new ScopeError("denied");
    if (drill) {
      action = await readWorkspaceJson(req,4096).catch(() => undefined);
      if (drill.kind === "specialists" && !validCommand(action)) return { status:400,body:{ error:"invalid" } };
    }
    else {
      input = await readWorkspaceJson(req,1024).catch(() => undefined) as {version:string;change:unknown} | undefined;
      if (!input || Object.keys(input).length !== 2 || typeof input.version !== "string" ||
          !/^[a-f0-9]{64}$/.test(input.version) || !validPerspectiveChange(input.change))
        return { status:400,body:{ error:"invalid" } };
    }
  } else if (req.method !== "GET") throw new ScopeError("not-found");

  const detail = await open() as Detail;
  const selection = detail.selection, item = selection?.item;
  if (detail.login !== login || detail.revision !== revision || selection?.source !== "github" ||
      selection.project !== project || selection.ref !== ref || item?.type !== "pr" ||
      item.repo.toLowerCase() !== target.repo || item.number !== pr) throw new ScopeError("not-found");
  function check() {
    const live = current(), principal = workspacePrincipal(live,login);
    if (!principal) throw new ScopeError("denied");
    if (live.dataDir !== cfg.dataDir || principal.revision !== revision || key(live) !== key(cfg) ||
        !principal.repositories.some(r => r.repo === item.repo && r.projects.includes(project)))
      throw new ScopeError("scope-changed");
    return live;
  }
  const live = check();
  if (input) {
    const saved = writePerspectives(live.dataDir,login,identity,input.change,input.version);
    return { status:saved.conflict ? 412 : 200,body:{ login,revision,preferences:saved.value } };
  }
  const terminal = item.group === "history" && (item.reason === "merged" || item.reason === "closed") ?
    item.reason : undefined;
  const { evidence,guide,comparison,specialist,...report } = perspectiveReview(live,sources,login,{ repo:item.repo,pr,sourceId,project,revision,
    head:item.sourceRevision ?? "",issue:item.evidence?.issue,repoId:binding?.repoId,generation:binding?.generation,terminal,
    unconfirmedOrigin:!item.evidence && !(item.group === "history" && item.reason === "open") },drill);
  const fresh = check();
  const changed = item.baseRevision && report.base && report.base !== item.baseRevision;
  if (drill?.kind === "changes" && (!report.changes || changed || terminal)) throw new ScopeError("not-found");
  if (drill?.kind === "measurements" && (!comparison || changed || terminal)) throw new ScopeError("not-found");
  let specialists;
  if (drill?.kind === "specialists") {
    if (!specialist?.detail || changed || terminal) throw new ScopeError("not-found");
    if (saving) {
      const result = specialist.service.submit(login,specialist.scope,drill.finding,action);
      if (result.status === 400) return { status:400,body:{ error:"invalid" } };
      if (result.status !== 200) throw new ScopeError(result.status === 403 ? "denied" :
        result.status === 404 ? "not-found" : result.status === 412 ? "stale" : "unavailable");
      return { status:200,body:{ login,revision,id:result.id,replayed:result.replayed } };
    }
    specialists = { ...specialist.detail,token:csrfToken(requestKey(fresh),login) };
  }
  let scenario;
  if (finding) {
    if (!guide || changed || terminal) throw new ScopeError("not-found");
    const canRecord = workspacePrincipal(fresh,login)?.repositories.some(r => r.repo === item.repo && r.answer) === true;
    if (saving) return scenarioAction(fresh.dataDir,guide,canRecord,action);
    scenario = scenarioView(fresh.dataDir,guide,canRecord,csrfToken(requestKey(fresh),login));
  }
  const preferences = readPerspectives(fresh.dataDir,login,identity);
  const review = { ...report,base:item.baseRevision ?? report.base,
    ...(scenario && { scenario }),
    ...(comparison && { comparison }),
    ...(specialists && { specialists }),
    ...(!drill && specialist && !changed && { specialistOverview:specialist.overview }),
    ...(changed && { state:"stale",findings:[],applicability:[] }),preferences,token:csrfToken(key(live),login) };
  // Never send the earlier queue snapshot if a grant or revision changed
  // while reading the accounts. Checks and findings share one projection.
  const refreshed = { ...item,evidence:changed ? undefined : evidence };
  return { status:200,body:{ ...detail,selection:{ ...selection,item:refreshed,review } } };
}
