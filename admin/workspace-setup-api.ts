// Request-only browser boundary. A signed preview is specific to one
// actor, configuration, base map and set of remote observations.
import { randomUUID } from "node:crypto";
import type { Config } from "../runner/config.ts";
import { matchesSignature } from "../runner/context-watch-access.ts";
import { canReconcile, requireSetup, setupAccess, SetupError } from "../runner/project-setup-access.ts";
import { projectSetupPolicy } from "../runner/project-setup-policy.ts";
import { only, reviewSetup, validateSetup, verifySource, type SetupServices } from "../runner/project-setup-review.ts";
import { setupProject, setupStore, signSetup, statusOf, type SetupJob } from "../runner/project-setup-store.ts";
import type { SetupDraft } from "../runner/project-setup-types.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import { workspaceShellAccess } from "./workspace-access.ts";

const codes = { denied: 403, invalid: 400, stale: 412, unavailable: 503 };

export async function setupRequest(load: () => Config, req: Request, secret: (cfg: Config) => string, services: SetupServices) {
  try {
    const post = req.method === "POST";
    requireSetup((post || req.method === "GET") && !new URL(req.url).search);
    const body = post ? await readWorkspaceJson(req, 64 * 1024).catch(() => undefined) : undefined;
    const cfg = load();
    requireSetup(cfg.projectSetup, "denied");
    const member = workspaceShellAccess(cfg, req);
    requireSetup(member, "denied");
    const { login, revision } = member;
    const access = setupAccess(cfg, login);
    requireSetup(access?.revision === revision, "denied");
    const key = secret(cfg), settings = fingerprint(cfg);
    const csrf = key + "/workspace/setup/v1/" + revision;
    if (post) requireSetup(postAllowed(cfg, req, csrf, login), "denied");
    function current() {
      const live = load();
      requireSetup(fingerprint(live) === settings && secret(live) === key &&
        setupAccess(live, login)?.revision === revision, "stale");
    }
    const store = setupStore(cfg, key);
    function receipt(job: SetupJob) {
      const status = statusOf(job);
      if (job.draft.create && !access!.permitted.includes(job.draft.create.toLowerCase())) delete status.pullRequest;
      return status;
    }
    const respond = (data: object) => ({ status: 200, body: { login, revision, ...data } });
    if (!post) {
      const { map, scopes, offerIds, offerings, memberships, permitted } = access;
      const jobs = store.jobs();
      const projects = memberships.map(({ id, name, offerings, primary }) => {
        const policy = projectSetupPolicy(cfg, { revision, map }, id, login,
          { catalogue: services.queue?.assistance, grantRevision: services.grantRevision });
        const visible = (repo: string) => permitted.includes(repo.toLowerCase());
        policy.repositories = policy.repositories.filter(r => visible(r.repo));
        const { owner, brief, files, settings } = setupProject(cfg, jobs, revision, id);
        const bound = map.projects.find(p => p.id === id)!.repositories.filter(visible);
        return { id, name, offerings, primary, owner: owner || map.memberships.find(m => m.project === id && m.role === "owner")?.login,
          brief, policy, repositories: bound, settings: settings.filter(r => bound.includes(r.repo)),
          files: files.filter(r => bound.includes(r.repo)) };
      });
      const drafts: SetupDraft[] = [];
      for (const id of [...offerIds, ...scopes.map(s => s.id)]) {
        const draft = store.draft(login, id);
        if (!draft) continue;
        try {
          validateSetup(access, draft, false);
          await verifySource(cfg, login, access, key, draft, services);
          drafts.push(draft);
        } catch { /* Revoked or obsolete reference. Do not return a stale private pin. */ }
      }
      const requests = jobs.filter(j => j.actor === login && canReconcile(cfg, login, j.draft)).map(receipt);
      current();
      return respond({ token: csrfToken(csrf, login), projects, scopes, offerIds, offerings, drafts, requests });
    }
    requireSetup(only(body, ["action", "revision", "draft", "approval", "id"]));
    requireSetup(body.revision === revision, "stale");
    const { action, draft, approval } = body;
    if (action === "retry") {
      requireSetup(only(body, ["action", "revision", "id"]) && typeof body.id === "string");
      const job = store.job(body.id);
      requireSetup(job?.actor === login && canReconcile(cfg, login, job.draft), "denied");
      current();
      return respond({ request: receipt(store.retry(login, body.id)) });
    }
    requireSetup((action === "save" || action === "preview" || action === "confirm") &&
      only(body, ["action", "revision", "draft", ...action === "confirm" ? ["approval"] : []]));
    validateSetup(access, draft, action !== "save");
    if (action === "save") {
      await verifySource(cfg, login, access, key, draft, services);
      current();
      store.save(login, draft);
      return respond({ draft });
    }
    const { review, workspace, register, preview } = await reviewSetup(cfg, login, access, key, draft, services);
    current();
    const now = Date.now();
    const token = (expires: number) => signSetup(key, "confirm", [review, expires]);
    if (action === "preview") {
      const expires = now + 15 * 60_000;
      if (!preview.blockers.length) preview.approval = expires + "." + token(expires);
      return respond({ preview });
    }
    requireSetup(typeof approval === "string" && /^[0-9]{13}\.[a-f0-9]{64}$/.test(approval));
    const [expiry, seal] = approval.split(".");
    requireSetup(!preview.blockers.length && now < Number(expiry) && matchesSignature(seal, token(Number(expiry))), "stale");
    const { userId, ownerId, tree, digest } = preview.create ?? {};
    const job = store.enqueue({
      id: fingerprint([login, revision, review]), target: draft.id, actor: login, revision, settings, draft,
      review, approval: workspace.approval, policy: preview.policy.revision, register,
      inspected: preview.attach.map(({ repo, id, files, revision }) => ({ repo, id, files, revision })),
      ...(preview.create ? { checkpoint: { marker: randomUUID(), started: false, userId, ownerId, tree, digest } } : {}),
      at: new Date(now).toISOString(), state: "queued", retry: false, steps: ["review"],
    });
    return respond({ request: receipt(job) });
  } catch (e) {
    const error = e instanceof SetupError && Object.hasOwn(codes, e.message) ? e.message as keyof typeof codes : "unavailable";
    return { status: codes[error], body: { error } };
  }
}
