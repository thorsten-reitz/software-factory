// Scope the item first. A valid locator for a different project, or even
// a previously accepted pin, is never by itself permission to show a link.
import type { Config } from "../runner/config.ts";
import { sameRevision } from "../runner/issue-revision.ts";
import { contextSources } from "./workspace-context-sources.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import { contextConnections } from "./workspace-context-connections.ts";
import { contextStore, ContextCollision, contributors, validNote, type ContextChange, type Pin } from "./workspace-context-store.ts";
import { resolveContribution } from "./workspace-contribution-api.ts";
import { contributionSources, type ContributionSource } from "./workspace-contribution-sources.ts";
import { sourceKey, uuid, validRevision } from "./workspace-contribution-store.ts";
import { documentAccess, type Current } from "./workspace-document-api.ts";
import { documentStore } from "./workspace-document-store.ts";
import { experimentLinks } from "./workspace-experiment-api.ts";
import type { workspaceSecurity } from "./workspace-security.ts";
import { historyScope, workLinks } from "./workspace-links.ts";
import { safeTitle, type QueueSources } from "./workspace-queue.ts";
import { ScopeError } from "./workspace-scope-error.ts";

const hidden = (): never => { throw new ScopeError("not-found"); };
const invalid = { status: 400, body: { error: "invalid" } };
const hash = (s: string) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
function change(value: unknown): value is ContextChange {
  const c = value as ContextChange;
  if (!c || typeof c !== "object" || Object.keys(c).length !== 5 || !uuid(c.requestId) || !hash(c.base)) return false;
  if (c.action === "notes") return validNote(c.decisions) && validNote(c.question);
  return ["pin", "repin", "remove"].includes(c.action) && typeof c.source === "string" &&
    typeof c.sourceRevision === "string";
}

export async function contextRequest(current: Current, req: Request, params: URLSearchParams,
    secret: (cfg: Config) => string, security: ReturnType<typeof workspaceSecurity>, sources: QueueSources = {}) {
  const write = req.method === "POST";
  if (!write && req.method !== "GET") throw new ScopeError("denied");
  const revision = params.get("revision"), ref = params.get("ref"), scope = params.get("scope");
  const repo = params.get("repo"), number = params.get("number"), connection = params.get("connection");
  const search = repo !== null || number !== null;
  if (!revision || !ref || !scope ||
      (search && (!repo || !number || !/^[1-9][0-9]*$/.test(number) || +number > 2147483647 || connection !== null)) ||
      (connection !== null && !hash(connection)) || (write && (search || connection)) ||
      params.size !== (search ? 5 : connection ? 4 : 3)) return invalid;
  const { cfg, member } = current(revision);
  const { login } = member;
  if (scope !== historyScope(login, revision)) return hidden();
  const key = secret(cfg), links = workLinks(() => key), item = links.resolve(ref);
  if (!item?.binding || (item.type !== "issue" && item.type !== "pr") || !item.number) return hidden();
  const { project } = item;
  const { access, projects, generation, check, grant, lookup } = documentAccess(current, cfg, member, secret, item, write);
  if (item.binding.generation !== generation) return hidden();
  const identity = { project, generation, repo: item.repo, type: item.type, number: item.number,
    repoId: item.binding.repoId, sourceId: item.id };
  const store = contextStore(cfg.dataDir, identity);
  const document = documentStore(cfg.dataDir, identity);
  const tokenKey = key + "/workspace/context/v1/" + JSON.stringify([revision, project, generation, sourceKey(identity)]);
  const verify = () => check(document.projects());
  let input: ContextChange | undefined;
  if (write) {
    if (!access.answer || !postAllowed(cfg, req, tokenKey, login)) throw new ScopeError("denied");
    const value = await readWorkspaceJson(req, 64 * 1024).catch(() => undefined);
    if (!change(value)) return invalid;
    input = value;
  }
  verify();
  const root = await resolveContribution(cfg, access.repo, generation, item, verify, sources.contributions ??
    ((cfg, repo, numbers) => contributionSources(cfg, repo, numbers, undefined, true, true)));
  if (write && root.terminal) throw new ScopeError("stale");
  const read = sources.contributions ?? contributionSources;
  const origin = (s: ContributionSource) => ({
    repo: s.repo.toLowerCase(), repoId: s.repoId, number: s.number, type: s.type, sourceId: s.sourceId,
  });
  const same = (s: ContributionSource) => sourceKey(s) === sourceKey(root);
  let index = store.read(), replayed = false;
  check(index.projects);
  const find = repo && number ? { repo: (lookup(repo) ?? hidden()).repo, number: +number } : undefined;
  const { rows, failed, requirePin } = await contextSources(cfg, sources, index.pins, grant, verify, find);
  const visible = (pin: Pin) => !!grant(pin) && rows.has(sourceKey(pin.origin));
  const notesReadable = (state: typeof index) => contributors(state.pins, state.notes.lineage).every(visible);
  if (input) {
    const notes = input.action === "notes";
    let selected: { origin: Pin["origin"]; projects: typeof projects; current: string } | undefined;
    if (input.action !== "notes") {
      const target = links.resolve(input.source);
      if (!target?.binding || target.project !== project || (target.type !== "issue" && target.type !== "pr")) return hidden();
      if (!validRevision(target.type, input.sourceRevision)) return invalid;
      const access = lookup(target.repo) ?? hidden();
      if (!access.editable) throw new ScopeError("denied");
      const live = await resolveContribution(cfg, access.repo, generation, target, verify, read);
      if (same(live)) return hidden();
      selected = { origin: origin(live), projects: access.projects, current: live.sourceRevision };
      rows.set(sourceKey(live), live);
    }
    try {
      const saved = store.save(login, revision, projects, input, selected, state => {
        verify();
        check(state.projects);
        const pins = state.pins.filter(pin => !!grant(pin));
        if (notes) {
          for (const pin of contributors(state.pins, state.notes.lineage)) requirePin(pin);
          check(state.projects, pins);
          pins.forEach(requirePin);
        } else if (selected) {
          const existing = state.pins.find(p => sourceKey(p.origin) === sourceKey(selected!.origin));
          if (existing) check(state.projects, [existing]);
        }
        return pins;
      });
      index = saved.index;
      replayed = saved.replayed;
    } catch (error) {
      if (error instanceof ContextCollision) return { status: 422, body: { error: "replay" } };
      throw error;
    }
  }

  const editable = verify() && check(index.projects) && !root.terminal;
  function row(s: ContributionSource, pin?: Pin) {
    const { repo, number, type, sourceId, repoId, sourceRevision } = s;
    const [link] = links.linksFor([project!], repo, type, number, sourceId, { generation, repoId });
    const access = pin ? grant(pin) : lookup(repo);
    const pinned = sameRevision(type, pin?.pinned ?? undefined, sourceRevision) ? sourceRevision : pin?.pinned;
    return { repo, number, type, ref: link.ref, sourceRevision, editable: editable && !!access?.editable,
      title: safeTitle(s.title, repo + "#" + number), ...(pinned && { pinned }) };
  }
  const attached = index.pins.flatMap(pin => {
    const s = rows.get(sourceKey(pin.origin));
    return s && pin.pinned && visible(pin) ? [row(s, pin)] : [];
  });
  let candidate;
  if (repo && number) {
    const current = [...rows.values()].find(s => s.repo.toLowerCase() === repo.toLowerCase() && s.number === +number);
    if (!current && failed.has(repo.toLowerCase())) throw new ScopeError("unavailable");
    if (!current || same(current)) return hidden();
    const pin = index.pins.find(p => sourceKey(p.origin) === sourceKey(current));
    if (pin && !visible(pin)) return hidden();
    candidate = row(current, pin);
  }
  const related = contextConnections(cfg, member, project, generation, root, key, {
    ...sources,
    experiments: target => {
      const provided = sources.experiments?.(target) ?? [];
      if (!access.answer || !verify() || !check(index.projects) ||
          !index.pins.every(p => visible(p) && grant(p)?.editable)) return provided;
      return [...provided, ...experimentLinks(cfg, identity, login, revision, key, security, access.repo, check, visible)];
    },
  }, links.linksFor, connection, verify);
  const version = store.version(index);
  if (version !== store.version(store.read())) throw new ScopeError("stale");
  const notesAvailable = notesReadable(index);
  const notesEditable = editable && notesAvailable && index.pins.every(p => !grant(p) || (visible(p) && grant(p)?.editable));
  const { decisions, question } = notesAvailable ? index.notes : { decisions: "", question: "" };
  const repositories = member.repositories.filter(r => r.projects.includes(project) && r.answer).map(r => r.repo);
  verify();
  return { status: 200, body: {
    login, revision, ref, project, version, editable, ...(editable && { token: csrfToken(tokenKey, login) }),
    notesAvailable, notesEditable, decisions, question, repositories, sources: attached, ...related,
    ...(candidate && { candidate }), ...(replayed && { replayed }),
  } };
}
