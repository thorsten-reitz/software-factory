// An alternative is an author's private derivative of a saved document.
// Only the reviewed promotion can append a shared revision. Nothing here
// invokes an assistant, dispatches a job or submits a handover.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Config } from "../runner/config.ts";
import { sameRevision } from "../runner/issue-revision.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { policyWorkItem } from "../runner/security-work-item.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import { contextSources } from "./workspace-context-sources.ts";
import { contextStore, contributors, type Pin } from "./workspace-context-store.ts";
import { resolveContribution } from "./workspace-contribution-api.ts";
import { sourceKey, uuid } from "./workspace-contribution-store.ts";
import { documentAccess, documentSources, type Current } from "./workspace-document-api.ts";
import {
  documentStore, DocumentError, validDocumentText, type BoundProject, type DocumentIdentity,
} from "./workspace-document-store.ts";
import { experimentStore, ExperimentFull, validExperimentLabel, type Experiment } from "./workspace-experiment-store.ts";
import { historyScope, workLinks } from "./workspace-links.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { ScopeError } from "./workspace-scope-error.ts";
import type { workspaceSecurity } from "./workspace-security.ts";

type Security = ReturnType<typeof workspaceSecurity>;
type Check = ReturnType<typeof documentAccess>["check"];
type Selection = { id: string; version: number };
type Comparison = Selection & { base: string; resolve: boolean };
type Change =
  | { action: "fork"; requestId: string; base: string; label: string }
  | (Selection & { action: "edit"; requestId: string; text: string })
  | (Selection & { action: "discard"; requestId: string })
  | (Comparison & { action: "review" })
  | (Comparison & { action: "promote"; requestId: string; review: string });

const invalid = { status: 400, body: { error: "invalid" } };
const hidden = (): never => { throw new ScopeError("not-found"); };
const denied = (): never => { throw new ScopeError("denied"); };
const withheld = (): never => { throw new ScopeError("unavailable"); };
const hash = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
function change(value: unknown): value is Change {
  const c = value as Change;
  if (!c || typeof c !== "object" || Array.isArray(c)) return false;
  const count = Object.keys(c).length;
  if (c.action !== "review" && !uuid(c.requestId)) return false;
  if (c.action === "fork") return count === 4 && hash(c.base) && validExperimentLabel(c.label);
  if (!uuid(c.id) || !Number.isSafeInteger(c.version) || c.version < 1) return false;
  if (c.action === "edit") return count === 5 && validDocumentText(c.text);
  if (c.action === "discard") return count === 4;
  return hash(c.base) && typeof c.resolve === "boolean" &&
    (c.action === "review" ? count === 5 : c.action === "promote" && count === 7 && hash(c.review));
}

function localPolicy(security: Security, revision: string, item: DocumentIdentity, repo: string) {
  const decision = security.resolve({ revision, project: item.project, repo, action: "edit-offline",
    workItem: policyWorkItem(repo, item.type, item.number) });
  return decision.ready || decision.mode === "off" && !decision.reasons.length ? decision.policyRevision : undefined;
}

function locator(secret: string, item: DocumentIdentity, login: string, revision: string, id: string) {
  return createHmac("sha256", secret)
    .update(JSON.stringify(["experiment-locator/v1", item, login.toLowerCase(), revision, id])).digest("hex");
}

// Filter before projecting even a count, title or link. Both the original
// grant and today's grant are required, including detached contributors.
function permitted(row: Experiment, check: Check, visible: (pin: Pin) => boolean) {
  try { return row.pins.every(visible) && check(row.projects, row.pins); }
  catch (error) {
    // On a POST the same read-only grant throws instead of returning false.
    // An unrelated hidden row must not turn a confirmed save into a failure.
    if (error instanceof ScopeError && (error.message === "not-found" || error.message === "denied")) return false;
    throw error;
  }
}

export function experimentLinks(cfg: Config, item: DocumentIdentity, login: string, revision: string,
    secret: string, security: Security, repo: string, check: Check, visible: (pin: Pin) => boolean) {
  const rows = experimentStore(cfg.dataDir, item, login).list().filter(e => e.status === "active");
  if (!rows.length || !localPolicy(security, revision, item, repo)) return [];
  return rows.filter(e => permitted(e, check, visible)).map(e => ({
    id: "private/" + e.id, label: e.label, summary: e.label + " · v" + e.version,
    locator: locator(secret, item, login, revision, e.id),
  }));
}

export async function experimentRequest(current: Current, req: Request, params: URLSearchParams,
    secret: (cfg: Config) => string, security: Security, sources: QueueSources = {}) {
  const write = req.method === "POST";
  if (!write && req.method !== "GET") return denied();
  const revision = params.get("revision"), ref = params.get("ref"), scope = params.get("scope"), id = params.get("id");
  if (!revision || !ref || !scope || (id !== null && (write || !uuid(id))) || params.size !== (id ? 4 : 3)) return invalid;
  const { cfg, member } = current(revision), { login } = member;
  if (scope !== historyScope(login, revision)) return hidden();
  const key = secret(cfg), target = workLinks(() => key).resolve(ref);
  if (!target?.binding || !target.number || (target.type !== "issue" && target.type !== "pr")) return hidden();
  const { project, repo, type, number } = target;
  const { access, generation, projects, check, grant } = documentAccess(current, cfg, member, secret, target, write);
  if (target.binding.generation !== generation) return hidden();
  if (!access.answer) return denied();
  const item = { project, generation, repo, type, number, repoId: target.binding.repoId, sourceId: target.id };
  const tokenKey = key + "/workspace/experiment/v1/" + JSON.stringify([revision, project, generation, sourceKey(item)]);
  let input: Change | undefined;
  if (write) {
    if (!postAllowed(cfg, req, tokenKey, login)) return denied();
    const body = await readWorkspaceJson(req, 6 * 256 * 1024 + 2048).catch(() => undefined);
    if (!change(body)) return invalid;
    input = body;
  }

  const document = documentStore(cfg.dataDir, item), context = contextStore(cfg.dataDir, item);
  const store = experimentStore(cfg.dataDir, item, login);
  const verify = () => check(document.projects());
  if (!verify()) return denied();
  const root = await resolveContribution(cfg, access.repo, generation, target, verify, sources.contributions ?? documentSources);
  const snapshot = context.read(), { pins } = snapshot;
  const contextVersion = context.version(snapshot);
  if (!check(snapshot.projects, pins)) return denied();
  const { rows, requirePin } = await contextSources(cfg, sources, pins, grant, verify);
  const visible = (pin: Pin) => !!grant(pin)?.editable && rows.has(sourceKey(pin.origin));
  const inherited = [...projects, ...snapshot.projects];
  for (const pin of pins) {
    requirePin(pin);
    inherited.push(...(grant(pin) ?? hidden()).projects);
  }
  // A 403 ends the browser session and with it unsaved private text. Neither a policy that withholds the copies for
  // now nor a colleague's change to the context takes the access away: the reader can try again.
  const policy = localPolicy(security, revision, item, access.repo) ?? withheld();
  const pinSet = fingerprint(pins);
  const changed = pins.some(pin => pin.pinned &&
    !sameRevision(pin.origin.type, pin.pinned, rows.get(sourceKey(pin.origin))?.sourceRevision));
  // A promotion continues the pin of the shared document. Both must still be the same one.
  const stale = (e: Experiment, head: string) => changed || e.sourceRevision !== head ||
    e.policy !== policy || fingerprint(e.pins) !== pinSet;
  const recheck = (scope: BoundProject[]) => {
    if (context.version(context.read()) !== contextVersion) return withheld();
    if (!check([...scope, ...snapshot.projects], pins)) return denied();
  };
  const read = (version?: number) => document.read(version, (scope, lineage) => {
    recheck(scope);
    contributors(pins, lineage).forEach(requirePin);
  }) ?? hidden();
  function snapshotOfHead() {
    const { document: doc, projects } = read();
    const base = fingerprint([item, revision, login.toLowerCase(), doc, contextVersion, root.sourceRevision, policy]);
    return { doc, projects, base, stale: changed || !sameRevision(item.type, doc.sourceRevision, root.sourceRevision) };
  }
  function guard(row: Experiment) {
    recheck(row.projects);
    if (!permitted(row, check, visible)) return hidden();
    if (req.signal.aborted || policy !== localPolicy(security, revision, item, access.repo))
      throw new ScopeError("unavailable");
  }
  function metadata(e: Experiment) {
    const { id, label, status, base, version, promotedVersion } = e;
    return { id, label, status, base, version, promotedVersion, locator: locator(key, item, login, revision, id) };
  }
  function respond(selected?: string, extra: { conflict?: true; replayed?: true; review?: string } = {}) {
    const head = snapshotOfHead();
    const items = store.list().filter(row => permitted(row, check, visible));
    const row = selected ? items.find(e => e.id === selected) ?? hidden() : undefined;
    const canFork = !head.stale && !root.terminal;
    const detail = () => {
      if (!row) return;
      const active = row.status === "active";
      const outdated = head.stale || stale(row, head.doc.sourceRevision);
      const editable = active && !root.terminal && !outdated;
      const text = active ? store.text(row) : undefined;
      return { ...metadata(row), editable, stale: outdated, canDiscard: active && !root.terminal,
        canPromote: editable && text !== head.doc.text, diverged: head.doc.version !== row.base,
        ...(active && { text, original: read(row.base).document.text, current: head.doc.text }),
        pins: row.pins.filter(p => p.pinned).map(p => ({
          repo: p.origin.repo, number: p.origin.number, revision: p.pinned,
        })),
        history: row.history.map(({ action, actor, at, version, previousVersion, resolve }) =>
          ({ action, actor, at, version, previousVersion, resolve })) };
    };
    const value = detail();
    if (row) guard(row);
    recheck(head.projects);
    if (policy !== localPolicy(security, revision, item, access.repo)) return withheld();
    return { status: extra.conflict ? 412 : 200, body: {
      login, ref, revision, project, version: head.doc.version, base: head.base, stale: head.stale, canFork,
      ...(!root.terminal && { token: csrfToken(tokenKey, login) }),
      items: items.map(metadata), selected: value, ...extra,
    } };
  }

  if (!input) return respond(id ?? undefined);
  const selected = input.action === "fork" ? undefined : input.id;
  const conflict = () => respond(selected, { conflict: true });
  try {
    const request = fingerprint([item, login.toLowerCase(), input]);
    if (input.action !== "review") {
      const prior = store.receipt(input.requestId, request);
      if (prior) return respond(prior.id, { replayed: true });
    }
    if (root.terminal) return conflict(); // read-only since the item was closed, the text stays available for copying
    const head = snapshotOfHead();
    const common = { request, revision, policy, projects: [...inherited, ...head.projects] };
    if (input.action === "fork") {
      if (head.stale || input.base !== head.base) return conflict();
      const saved = store.save({ ...common, ...input, id: randomUUID(), version: 0, base: head.doc.version, pins }, guard);
      return respond(saved.id);
    }

    const row = store.list().find(e => e.id === selected) ?? hidden();
    guard(row);
    if (row.status !== "active" || row.version !== input.version) return conflict();
    if (input.action === "discard") return respond(store.save({ ...common, ...input }, guard).id);
    if (head.stale || stale(row, head.doc.sourceRevision)) return conflict();
    if (input.action === "edit") return respond(store.save({ ...common, ...input }, guard).id);

    // A separate review binds the exact comparison and the explicit decision
    // to replace a newer shared version. A fresh head needs another review.
    const alternative = store.text(row);
    if (input.base !== head.base || input.resolve !== (head.doc.version !== row.base) || alternative === head.doc.text)
      return conflict();
    const proof = createHmac("sha256", tokenKey).update(fingerprint([
      "promote/v1", login.toLowerCase(), head.base, row.id, row.base, row.version, alternative, input.resolve,
    ])).digest("hex");
    if (input.action === "review") return respond(row.id, { review: proof });
    if (!timingSafeEqual(Buffer.from(input.review), Buffer.from(proof))) return denied();
    const result = store.promote({ ...common, ...input, base: head.doc.version, review: fingerprint(proof), pins }, guard);
    return respond(result.id);
  } catch (error) {
    if (error instanceof DocumentError || error instanceof ExperimentFull)
      return { status: 422, body: { error: error instanceof DocumentError ? "replay" : "full" } };
    if (error instanceof ScopeError && error.message === "stale") return conflict();
    throw error;
  }
}
