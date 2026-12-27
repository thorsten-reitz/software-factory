import { createHmac, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { legacyGate } from "../runner/agent-gate.ts";
import { appFor } from "../runner/github-app.ts";
import { REPO_NAME, type Config } from "../runner/config.ts";
import { exportRoot, ensure, inspect } from "../runner/export-safety.ts";
import { redact } from "../runner/jobfiles.ts";
import { ExportError, prepareSessionExport } from "../runner/session-export.ts";
import { SessionStore } from "../runner/sessions.ts";
import { log } from "../runner/shell.ts";
import { textLang } from "../runner/strings.ts";
import { sourceRepository, withDestination, type Repository } from "./export-access.ts";
import { confirm, receipt, record } from "./export-history.ts";
import { baseRevision, Conflict, publishPR } from "./export-pr.ts";
import { ADMIN_TEXT } from "./strings.ts";

export const exportGitHub = { sourceRepository, withDestination };
type GitHub = typeof exportGitHub;
const unavailable = "Cannot verify export access. Check GitHub permissions and configuration.";
const stale = "This preview has expired or changed. Review a new preview before publishing.";
const publishing = new Set<string>();
class Unconfirmed extends ExportError {}

// The operator reads one general message. The cause is for the host's log only: it can name a hidden destination.
function need(ok: unknown, cause: string, message = unavailable): asserts ok {
  if (!ok) throw new ExportError(message, { cause });
}
function reasonOf(e: unknown) {
  const parts: string[] = [];
  for (let x: any = e; x && parts.length < 4; x = x.cause)
    // A JSON error quotes the file it could not read.
    parts.push(x instanceof SyntaxError ? "unreadable JSON" : typeof x === "string" ? x : String(x.message ?? x));
  return redact(parts.join(" · ")).slice(0, 400);
}

const keys = (value: object, allowed: string[]) => Object.keys(value).every(k => allowed.includes(k));
const names = (cfg: Config, source: string) => {
  const policy = cfg.sessionExports?.[source];
  const list = policy?.destinations;
  return policy?.enabled === true && Array.isArray(list) && list.every(n => typeof n === "string")
    ? [...new Set(list)] : [];
};

// No URL, path, target branch, login, or content is accepted from the browser.
function approve(cfg: Config, source: string, name: string, phase: string) {
  const policy = cfg.sessionExports?.[source], targets = cfg.sessionExportDestinations;
  need(cfg.repos.includes(source) && REPO_NAME.test(source) && policy, "source not in repos or without a sessionExports entry");
  need(keys(policy, ["enabled", "destinations", "prompts", "evidence"]), "unknown setting in the sessionExports entry");
  need(names(cfg, source).includes(name) && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name), "destination not approved for this source");
  need(targets && Object.hasOwn(targets, name), "destination missing in sessionExportDestinations");
  const dest = targets[name];
  need(dest && keys(dest, ["repo", "path", "prompts", "evidence"]), "unknown setting in the destination");
  need(typeof dest.repo === "string" && REPO_NAME.test(dest.repo), "the destination needs a repo as owner/name");
  need(appFor(cfg, source), "no GitHub App for the owner of " + source);
  need(appFor(cfg, dest.repo), "no GitHub App for the owner of " + dest.repo);
  need(legacyGate(cfg, dest.repo).allowed, "destination requires protected export");
  exportRoot(source, dest.path);
  return {
    name, repo: dest.repo, path: dest.path,
    prompts: phase === "build" && policy.prompts === true && dest.prompts === true,
    evidence: phase === "build" && policy.evidence === true && dest.evidence === true,
  };
}

function visible(source: Repository, target: Repository) {
  // Internal repositories can have different enterprise audiences.
  return source.id === target.id || source.visibility === "public" || target.visibility === "private";
}

const audience = (source: Repository, target: Repository) =>
  "a " + source.visibility + " source must not go to a " + target.visibility + " repository";

// A missing grant or outage for one destination must not reveal its name or hide unrelated choices.
async function options(cfg: Config, repo: string, phase: string, login: string, github: GitHub, list = names(cfg, repo),
  hidden = (_name: string, _error: unknown) => {}) {
  const source = await github.sourceRepository(cfg, repo);
  const choices = [];
  for (const name of list) {
    try {
      const d = approve(cfg, repo, name, phase);
      const target = await github.withDestination(cfg, d.repo, login, false, async c => c.target);
      need(visible(source, target), audience(source, target));
      choices.push({ name, ...target, prompts: d.prompts, evidence: d.evidence });
    } catch (e) { hidden(name, e); } // Never expose a failed permission lookup to the browser.
  }
  return choices;
}

// Only ask GitHub when there is a receipt to show. Opening a session without exports stays local.
export async function exportHistory(cfg: Config, repo: string, login: string,
  views: { sessionId: string; status: string; phase: string }[], github: GitHub) {
  const list = names(cfg, repo);
  if (!list.length) return views;
  const records = [], store = new SessionStore(cfg.dataDir);
  const lookups = new Set<string>();
  const exportable = (id: string) => {
    try { return !store.quarantine(id) && legacyGate(cfg, repo, id).allowed; } catch { return false; }
  };
  for (const s of views) {
    if (s.status !== "completed" || !exportable(s.sessionId)) continue;
    for (const name of list) {
      try {
        const d = approve(cfg, repo, name, s.phase);
        const r = receipt(cfg, repo, s.sessionId, d.repo);
        if (r?.url) { records.push(r); lookups.add(name); }
      } catch { /* Omit damaged receipts and invalid destinations. */ }
    }
  }
  const allowed = lookups.size ? await options(cfg, repo, "", login, github, [...lookups]).catch(() => []) : [];
  return views.map(s => s.status !== "completed" ? s : {
    ...s, ...(exportable(s.sessionId) ? { canExport: true } : {}),
    exports: records.filter(r => r.sessionId === s.sessionId && allowed.some(d => d.id === r.repositoryId))
      .map(({ url, at, operator, repo }) => ({ url, at, operator, repo })),
  });
}

// Only a server-issued preview authorises a publish. The browser cannot change the operator, description,
// selected content, repository identities, visibility, path, or reviewed bytes.
function confirmation(secret: string, input: object, issued: number) {
  return createHmac("sha256", secret).update("session-export-v1\n" + JSON.stringify([issued, input])).digest("hex");
}

function checkToken(secret: string, input: object, token: string) {
  ensure(typeof token === "string" && /^\d{13}\.[0-9a-f]{64}$/.test(token), stale);
  const [time, signature] = token.split("."), age = Date.now() - Number(time);
  need(age >= 0 && age < 15 * 60_000, "preview older than 15 minutes", stale);
  need(timingSafeEqual(Buffer.from(signature), Buffer.from(confirmation(secret, input, Number(time)))),
    "content, selection, access or configuration changed since the preview", stale);
}

export async function sessionExport(cfg: Config, login: string, secret: string, body: any,
  fresh: () => Config, github: GitHub) {
  // Written by the browser, except for repo and issue, which the caller has checked.
  const text = (value: unknown) => typeof value === "string" ? value.slice(0, 64) : undefined;
  const note = (entry: object) => log("admin:action", { login, action: "session-export", step: text(body.action), repo: body.repo,
    issue: body.issue, session: text(body.sessionId), destination: text(body.destination), ...entry });
  try {
    const result = await handle(cfg, login, secret, body, fresh, github,
      (destination, e) => note({ destination, result: "hidden", reason: reasonOf(e) }));
    if ("url" in result) note({ result: "published", pr: result.url });
    return result;
  } catch (e) {
    note({ result: "failed", ...(e instanceof Unconfirmed ? { publication: "unconfirmed", reason: reasonOf(e.cause) } :
      { reason: reasonOf(e) }) });
    throw e;
  }
}

async function handle(cfg: Config, login: string, secret: string, body: any,
  fresh: () => Config, github: GitHub, hidden: (name: string, error: unknown) => void) {
  const { repo, issue, sessionId, action, destination, prompts, evidence, description, token } = body;
  const base = ["repo", "issue", "sessionId", "action"];
  const fields = [...base, "destination", "prompts", "evidence", "description"];
  const invalid = "Invalid export request.";
  ensure(typeof sessionId === "string" && ["options", "preview", "publish"].includes(action) &&
    keys(body, action === "options" ? base : action === "preview" ? fields : [...fields, "token"]), invalid);
  const store = new SessionStore(cfg.dataDir), s = store.load(sessionId);
  need(s.repo === repo && s.issue === issue, "session belongs to another issue");
  need(s.status === "completed" && !store.quarantine(sessionId), "session not completed or in quarantine");
  need(legacyGate(cfg, repo, sessionId).allowed, "session requires protected export");
  need(names(cfg, repo).length, "no enabled sessionExports entry with destinations for " + repo);
  need(appFor(cfg, repo), "no GitHub App for the owner of " + repo);
  if (action === "options") return { destinations: await options(cfg, repo, s.phase, login, github, names(cfg, repo), hidden) };
  ensure(typeof destination === "string" && typeof prompts === "boolean" && typeof evidence === "boolean" &&
    typeof description === "string" && description.length <= 500 && !/[\r\n\u2028\u2029]/.test(description), invalid);
  const grants = (current: Config) => {
    const dest = approve(current, repo, destination, s.phase);
    const installations = [repo, dest.repo].map(name => {
      const app = appFor(current, name)!;
      return { id: app.appId, installation: app.installationId, slug: app.slug };
    });
    return { dest, installations };
  };
  const approved = grants(cfg), { dest } = approved;
  const currentAccess = () => {
    const current = fresh();
    ensure(current.dataDir === cfg.dataDir && legacyGate(current, repo, sessionId).allowed &&
      isDeepStrictEqual(grants(current), approved), stale);
    return current;
  };
  need((!prompts || dest.prompts) && (!evidence || dest.evidence), "prompts or evidence not approved");
  const write = action === "publish";
  return github.withDestination(cfg, dest.repo, login, write, async ({ api, target, userId, bot, recheck }) => {
    const same = repo.toLowerCase() === target.repo.toLowerCase();
    const source = same ? target : await github.sourceRepository(cfg, repo);
    need(visible(source, target), audience(source, target));
    const revision = await baseRevision(api, target.branch);
    inspect(description, "the PR description");
    const selection = { prompts, evidence };
    const bundle = prepareSessionExport(currentAccess(), sessionId, selection, dest.path);
    const { digest, path } = bundle.preview;
    const binding = (origin: Repository, bytes: string) => ({
      login, userId, sessionId, source: origin, target, revision, path, bot, selection, description, digest: bytes,
      approved,
    });
    const reviewed = binding(source, digest);
    if (!write) {
      const issued = Date.now();
      return { ...bundle, target: { ...target, revision }, description, token: issued + "." + confirmation(secret, reviewed, issued) };
    }
    checkToken(secret, reviewed, token);
    const key = sessionId + "/" + target.id;
    ensure(!publishing.has(key), "Another export is in progress. Check the session history shortly.");
    publishing.add(key);
    let writing = false;
    try {
      const previous = receipt(cfg, repo, sessionId, target.repo);
      if (previous?.url) {
        ensure(previous.repositoryId === target.id && previous.digest === digest && previous.path === path,
          "A different export already exists. Check the original pull request.");
        return { url: previous.url };
      }
      const request = { source: repo, sessionId, repo: target.repo, repositoryId: target.id, path,
        operator: login, at: new Date().toISOString(), digest };
      let origin = source;
      const url = await publishPR(api, { repo: target.repo, base: target.branch, revision, sessionId, path, digest, files: bundle.files,
        description, operator: login, date: s.createdAt, bot, recheck: async () => {
          origin = same ? target : await github.sourceRepository(cfg, repo);
          await recheck();
        }, confirmLocal: () => {
          // Rebuild from the current store after all asynchronous GitHub checks,
          // including when completing a proposal after a lost response.
          const rebuilt = prepareSessionExport(currentAccess(), sessionId, selection, dest.path);
          ensure(rebuilt.preview.path === path && visible(origin, target), stale);
          checkToken(secret, binding(origin, rebuilt.preview.digest), token);
          // Keep the requester even if GitHub accepts the PR but the reply never reaches us.
          if (!writing) record(cfg, request);
          writing = true;
        } });
      confirm(cfg, request, url, !writing);
      return { url };
    } catch (cause) {
      if (writing) throw new Unconfirmed(ADMIN_TEXT[textLang(cfg.language)].exportError, { cause });
      throw cause;
    } finally { publishing.delete(key); }
  });
}

export const exportFailure = (e: unknown) => e instanceof Conflict || e instanceof ExportError ? e.message :
  "Export unavailable. Verify access and review a fresh preview. Retry with the same selection if publication was interrupted.";
