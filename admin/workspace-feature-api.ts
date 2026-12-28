// The browser edits a private version, requests a two-file review, then
// separately confirms a verified default-branch handover. No remote writes.
import type { Config } from "../runner/config.ts";
import {
  changeAssets, changeRequirements, type ChangeAsset, type ChangeDiff,
} from "../runner/change-requirements.ts";
import type { FeatureInput, FeatureJob } from "../runner/feature-handover.ts";
import {
  featureReview, featureSnapshot, reviewFeature, type FeatureReviewInput, type FeatureTarget,
} from "../runner/feature-repository.ts";
import {
  checkFeature, emptyFeature, featureCatalogue, featurePreview, validFeatureForm, type FeatureSnapshot,
} from "../runner/feature-specification.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { digest } from "../runner/security-manifest.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import { workspaceAccess } from "./workspace-access.ts";
import { draftId, type Draft, type DecisionPointer } from "./workspace-feature-store.ts";
import {
  featureContext, privateMaterial, publicationReview, sourceNote, targets, type Context, type FeatureOptions,
} from "./workspace-feature-scope.ts";
import { workLinks } from "./workspace-links.ts";

type Row = { version: number; value: Draft };
type Note = Awaited<ReturnType<typeof sourceNote>>;
const fail = (status: number, error: string) => ({ status, body: { error } });
const invalid = fail(400,"invalid"), denied = fail(403,"denied"), hidden = fail(404,"not-found");
const stale = fail(412,"stale"), unavailable = fail(503,"unavailable");
function fields(value: unknown, names: string[]): value is Record<string,unknown> {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).every(k => names.includes(k));
}
function originPointer(value: unknown): value is DecisionPointer {
  return fields(value,["references","binding","version"]) && typeof value.binding === "string" &&
    /^[a-f0-9]{64}$/.test(value.binding) && Number.isSafeInteger(value.version) && Number(value.version) > 0 &&
    Array.isArray(value.references) && [1,2].includes(value.references.length) &&
    value.references.every(r => fields(r,["id","binding","path","commit","seal","digest","start","end"]) &&
      typeof r.id === "string" && typeof r.seal === "string");
}
const job = (c: Context, row: Row): FeatureJob =>
  ({ ...c.target, generation: c.generation, draft: row.value.id, version: row.version });
const eligible = (state: string) => state === "ready" || state === "waiting";
const workId = (draft: Draft) => /^PROJ-[1-9]\d{0,8}$/.test(draft.form.id) ? Number(draft.form.id.slice(5)) : 0;
const unchanged = (c: Context, row: Row) =>
  c.current() && c.store.read(row.value.id)?.version === row.version;

function reviewFor(c: Context, secret: string, row: Row) {
  const review = featureReview(c.cfg, secret, c.target, row.value.path);
  return review?.draft === row.value.id && review.version === row.version ? review : undefined;
}
type AssetDecision = { asset: ChangeAsset; priorRef: string };
function requirements(c: Context, secret: string, row: Row, snapshot: FeatureSnapshot, options: FeatureOptions,
                      decision?: AssetDecision) {
  const services = options.queue?.features;
  let diff: ChangeDiff | undefined;
  if (services?.changeDiff) {
    try {
      diff = services.changeDiff({ ...c.target }, structuredClone(snapshot), row.value.path);
    } catch {
      // A failed implementation lookup cannot fall back to a provisional brief.
      diff = { base:snapshot.head, head:"", paths:[], complete:false };
    }
  }
  return changeRequirements(c,row,snapshot,{secret,diff,decision});
}
function describe(c: Context, secret: string, options: FeatureOptions, row: Row, snapshot: FeatureSnapshot, note: Note,
                  decision?: AssetDecision) {
  const { origin, ...draft } = row.value;
  const review = reviewFor(c,secret,row);
  const status = options.queue?.features?.handover?.status(job(c,row));
  const issue = status?.issue;
  const ref = issue && workLinks(() => secret).linksFor([c.target.project],issue.repo,"issue",issue.number,
    issue.sourceId,{repoId:issue.repoId,generation:c.generation})[0].ref;
  const merged = review?.status === "merged" && !!review.commit &&
    digest(snapshot.specs[draft.path] ?? "") === review.specDigest;
  const inventory = requirements(c,secret,row,snapshot,options,decision);
  if (!inventory) return;
  return { draft, version:row.version, note, review, merged, status, ref, inventory,
    catalogue:featureCatalogue(snapshot), deliveries:c.deliveries.list().filter(d => d.state === "planned") };
}

function prepareReview(c: Context, row: Row, snapshot: FeatureSnapshot, note: Note,
                       approvedAt: number, options: FeatureOptions) {
  const draft = row.value, { form, date, existing, delivery, priorDigest } = draft;
  const preview = featurePreview(snapshot,form,date,existing);
  const { path, spec, index, report } = preview;
  const plan = delivery && c.deliveries.detail(delivery);
  const privateMatch = privateMaterial(note, spec + "\n" + index);
  const policy = workId(draft) ? publicationReview(c,snapshot,workId(draft),{path,spec,index},approvedAt,options.queue?.features) : undefined;
  const canSubmit = !privateMatch && policy?.ready && eligible(report.state) && !report.disclosure.length &&
    draft.base === snapshot.head && path === draft.path && (!plan && !delivery || plan && plan.state === "planned") &&
    (!existing || priorDigest === digest(snapshot.specs[existing] ?? ""));
  const input: FeatureReviewInput = {
    draft:draft.id, version:row.version, approvedAt, head:snapshot.head, path, spec, index,
    approval: fingerprint(["feature-change/v1", c.scope, c.revision, row, plan && plan.revision,
      report.revision, policy, approvedAt, snapshot.branch]),
  };
  return { preview, input, policy, privateMatch, canSubmit };
}

// Reopen the private draft and all contributors on the runner before the
// PR adapter can publish anything. Never trust queued bytes on their own.
export async function verifyFeatureReview(cfg: Config, secret: string, target: FeatureTarget,
    input: FeatureReviewInput, snapshot: FeatureSnapshot, options: FeatureOptions = {}) {
  try {
    const c = featureContext(cfg,target), row = c?.store.read(input.draft);
    if (!c || !row || row.version !== input.version || snapshot.repo !== target.repo || snapshot.repoId !== c.repoId ||
        Date.now() - input.approvedAt >= 600_000 || input.approvedAt > Date.now()) return false;
    const origin = row.value.origin;
    const note = origin && await sourceNote(c,secret,options,origin);
    if (origin && !note) return false;
    const check = prepareReview(c,row,snapshot,note,input.approvedAt,options);
    return !!check.canSubmit && fingerprint(check.input) === fingerprint(input) && unchanged(c,row);
  } catch { return false; }
}

function validate(c: Context, secret: string, options: FeatureOptions, row: Row, snapshot: FeatureSnapshot, note: Note) {
  const { path, delivery, origin } = row.value, review = reviewFor(c,secret,row);
  const spec = snapshot.specs[path];
  if (!spec || review?.status !== "merged" || !review.commit || digest(spec) !== review.specDigest) return;
  const plan = delivery ? c.deliveries.detail(delivery) : undefined;
  if (delivery && plan?.state !== "planned") return;
  const evaluator = options.queue?.features?.evaluator?.(c.target,structuredClone(snapshot));
  const { report, issue } = checkFeature(snapshot,path,evaluator);
  const privateMatch = privateMaterial(note, [spec,issue.title,issue.body].join("\n"));
  const inventory = requirements(c,secret,row,snapshot,options);
  if (!inventory) return;
  const input: FeatureInput | undefined = inventory.complete && eligible(report.state) && !privateMatch && !report.disclosure.length ? {
    ...job(c,row), repoId:snapshot.repoId, commit:snapshot.head, defaultBranch:snapshot.branch,
    delivery, deliveryRevision:plan?.revision, work:workId(row.value), path, spec, origin:origin?.binding,
    title:issue.title, body:issue.body,
    validation:fingerprint(["feature-check/v2", c.revision, c.scope, report, review, inventory.ref, c.cfg.label, c.cfg.enforcePolicies]),
  } : undefined;
  return { input, report, issue, privateMatch, plan, inventory };
}

// The registered receiver calls this again at pickup. A different result
// cannot satisfy the confirmation digest of the original check.
export async function reloadFeature(cfg: Config, secret: string, options: FeatureOptions, request: FeatureJob) {
  try {
    const { actor, project, repo } = request, c = featureContext(cfg,{actor,project,repo});
    const row = c?.store.read(request.draft);
    if (!c || !row || row.version !== request.version || c.generation !== request.generation) return;
    const snapshot = await featureSnapshot(cfg,c.target,options.queue?.features?.repository);
    if (!snapshot) return;
    const origin = row.value.origin;
    const note = origin && await sourceNote(c,secret,options,origin);
    if (origin && !note || !unchanged(c,row)) return;
    return validate(c,secret,options,row,snapshot,note)?.input;
  } catch { return; }
}

export async function featureRequest(load: () => Config, req: Request, secret: (cfg: Config) => string,
                                     options: FeatureOptions = {}) {
  try {
    if (!["GET","POST"].includes(req.method) || new URL(req.url).search) return invalid;
    const post = req.method === "POST";
    const body = post ? await readWorkspaceJson(req,180 * 1024).catch(() => undefined) : undefined;
    const cfg = load(), member = workspaceAccess(cfg,req);
    if (!member) return denied;
    const { login, revision } = member, actor = login.toLowerCase(), key = secret(cfg);
    const csrf = key + "/workspace/features/v1/" + revision;
    const available = targets(cfg,actor);
    if (!post) return { status:200, body:{login,revision,token:csrfToken(csrf,login),targets:available} };
    if (!postAllowed(cfg,req,csrf,login)) return denied;
    if (!fields(body,["slot","revision","action","id","version","head","form","origin","delivery",
        "approvedAt","confirmation","approveDisclosure","asset","priorRef"]) || typeof body.action !== "string") return invalid;
    const { action, id, version, confirmation } = body;
    const valid = (...specific: string[]) => fields(body,["slot","revision","action",...specific]);
    if (body.revision !== revision) return stale;
    const selected = available.find(t => t.slot === body.slot);
    if (!selected) return hidden;
    const { project, repo } = selected, target = { actor, project, repo };
    const c = featureContext(cfg,target);
    if (!c) return hidden;
    const services = options.queue?.features, adapter = services?.repository;
    const snapshot = await featureSnapshot(cfg,target,adapter);
    if (!snapshot) return hidden;
    const { head, branch, language } = snapshot;
    function current() {
      const fresh = load();
      return !req.signal.aborted && c!.current(fresh) && secret(fresh) === key;
    }
    const result = (data: object | undefined, status = 200) => data && current() ? { status, body:{
      login,revision,head,branch,language,repo,project,route:c.route,recording:!!adapter?.recording,...data,
    } } : stale;
    if (!current()) return stale;
    if (action === "catalogue") {
      if (!valid("origin")) return invalid;
      const origin = body.origin;
      if (origin !== undefined && !originPointer(origin)) return invalid;
      const note = origin && await sourceNote(c,key,options,origin);
      if (origin && !note) return hidden;
      const catalogue = featureCatalogue(snapshot);
      return result({ catalogue, note, blank:emptyFeature(catalogue.next), drafts:c.store.list(),
        deliveries:c.deliveries.list().filter(d => d.state === "planned") });
    }
    if (!draftId(id)) return invalid;
    const row = c.store.read(id);
    if (!row && action !== "save") return hidden;
    const origin = row ? row.value.origin : body.origin;
    if (origin !== undefined && !originPointer(origin)) return invalid;
    const note = origin && await sourceNote(c,key,options,origin);
    if (origin && !note) return hidden;
    if (!current() || row && !unchanged(c,row)) return stale;
    if (action === "open" && row) {
      if (!valid("id")) return invalid;
      return result(describe(c,key,options,row,snapshot,note));
    }
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0 || body.head !== head) return stale;
    const common = ["id","version","head"];
    const handover = services?.handover;
    if (action === "save") {
      if (!valid(...common,"form","origin","delivery") || !validFeatureForm(body.form) ||
          body.delivery !== undefined && !draftId(body.delivery)) return invalid;
      const delivery = body.delivery, form = body.form;
      if (delivery && c.deliveries.detail(delivery)?.state !== "planned") return hidden;
      if (row && body.origin !== undefined && fingerprint(row.value.origin ?? null) !== fingerprint(body.origin)) return stale;
      const old = row?.value;
      const same = old && fingerprint([old.form,old.delivery,old.base]) === fingerprint([form,delivery,head]);
      if (row && same && [row.version,row.version-1].includes(version))
        return result(describe(c,key,options,row,snapshot,note));
      if ((row?.version ?? 0) !== version) return stale;
      const review = row && reviewFor(c,key,row);
      if (review && ["requested","created"].includes(review.status) ||
          row && handover && !["none","stale"].includes(handover.status(job(c,row)).state)) return stale;
      const existing = review?.status === "merged" ? old!.path : old?.existing;
      const priorDigest = review?.status === "merged" ? review.specDigest : old?.priorDigest;
      const date = old?.date ?? new Date().toISOString().slice(0,10);
      if (existing && (form.id !== old!.form.id || digest(snapshot.specs[existing] ?? "") !== priorDigest)) return stale;
      const { path } = featurePreview(snapshot,form,date,existing);
      const saved = c.store.save({id,form,base:head,date,at:Date.now(),delivery,origin,path,existing,priorDigest},version);
      if (!saved) return stale;
      return result(describe(c,key,options,saved,snapshot,note));
    }
    if (!row || row.version !== version) return stale;
    if (action === "classify") {
      const { asset, priorRef } = body;
      if (!valid(...common,"asset","priorRef") || !changeAssets.some(a => a === asset) ||
          typeof priorRef !== "string" || !/^[a-f0-9]{64}$/.test(priorRef)) return invalid;
      if (handover && !["none","stale"].includes(handover.status(job(c,row)).state)) return stale;
      // A private clarification is bound to the last inventory shown. It
      // neither rewrites the reviewed files nor approves an external effect.
      return result(describe(c,key,options,row,snapshot,note,{asset:asset as ChangeAsset,priorRef}));
    }
    if (action === "preview" || action === "publish") {
      const publish = action === "publish";
      if (!valid(...common,...publish ? ["approvedAt","confirmation","approveDisclosure"] : []) ||
          publish && (typeof confirmation !== "string" || !confirmation || body.approveDisclosure !== true ||
            !Number.isSafeInteger(body.approvedAt))) return invalid;
      const approvedAt = publish ? Number(body.approvedAt) : Date.now();
      const change = prepareReview(c,row,snapshot,note,approvedAt,options);
      const guard = () => current() && unchanged(c,row);
      const response = change.canSubmit && guard() ? await reviewFeature(cfg,key,target,change.input,
        publish ? String(confirmation) : undefined,adapter,guard) : undefined;
      if (publish) return response && "status" in response ? result({ review:response },202) : stale;
      if (!guard()) return stale;
      const inventory = requirements(c,key,row,snapshot,options);
      if (!inventory) return stale;
      return result({ ...change.preview, before:snapshot.index, approvedAt, privateMatch:change.privateMatch, inventory,
        policy:change.policy, confirmation:response && "confirmation" in response ? response.confirmation : undefined });
    }
    if (action !== "validate" && action !== "confirm") return invalid;
    if (!valid(...common,...action === "confirm" ? ["confirmation"] : [])) return invalid;
    const checked = validate(c,key,options,row,snapshot,note);
    if (!checked || !current() || !unchanged(c,row)) return stale;
    const { input, report, issue, plan, privateMatch, inventory } = checked;
    if (action === "confirm") {
      if (typeof confirmation !== "string" || !confirmation) return invalid;
      if (!input || !handover || !handover.request(input,confirmation)) return stale;
      return result({ status:handover.status(job(c,row)) },202);
    }
    const route = input && handover ? handover.preview(input) : undefined;
    return result({ report, issue, privateMatch, inventory, path:row.value.path, label:cfg.label, handover:route,
      delivery:plan && { id:plan.id, revision:plan.revision, name:plan.name } });
  } catch { return unavailable; }
}
