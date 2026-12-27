// Join only the freshly verified, active issue paths. A GitHub bookmark
// identifies a work item. It cannot select or authorise a runner session.
import { createHmac } from "node:crypto";
import type { Config } from "../runner/config.ts";
import { sessionReadable } from "../runner/execution-scope.ts";
import { sessionMetadata, type Session } from "../runner/sessions.ts";
import { sourceTime } from "../runner/jobs.ts";
import type { workspacePrincipal } from "./workspace-access.ts";
import type { ContributionSource } from "./workspace-contribution-sources.ts";
import { sourceKey, type Association } from "./workspace-contribution-store.ts";
import type { contributionPaths } from "./workspace-specification-links.ts";
import type { LinkBuilder } from "./workspace-links.ts";
import { safeTitle } from "./workspace-queue.ts";
import { ScopeError } from "./workspace-scope-error.ts";

type Input = {
  cfg: Config; member: NonNullable<ReturnType<typeof workspacePrincipal>>; project: string; generation: string;
  ids: string[]; records: Map<string, ContributionSource>; paths: ReturnType<typeof contributionPaths>;
  known: Association["source"][]; session: string | null; secret: string; incomplete: boolean; linksFor: LinkBuilder;
  observe?: Parameters<typeof sessionMetadata>[1]; recheck: () => void;
};
type Group = {
  source: ContributionSource; deliveries: string[]; since: string | null; incomplete: boolean;
  sessions: Session[];
};
const locator = (repo: string, issue: number) => repo.toLowerCase() + "#" + issue;

// A name and number can have multiple historical bindings even when only
// one is currently in GitHub. A manifest cannot disambiguate those identities.
function conflicts(sources: Input["known"]) {
  const seen = new Map<string, string>(), ambiguous = new Set<string>();
  for (const source of sources) {
    if (source.type === "spec") continue;
    const key = locator(source.repo, source.number), id = sourceKey(source);
    if (seen.has(key) && seen.get(key) !== id) ambiguous.add(key);
    seen.set(key, id);
  }
  return ambiguous;
}

export function deliverySessions(input: Input) {
  const { cfg, member, project, generation, ids, records, paths, session, recheck } = input;
  const groups = new Map<string, Group>();
  const uncertain = new Set<string>(input.incomplete ? ids : []);
  const ambiguous = conflicts([...input.known, ...records.values()]);
  for (const [key, routes] of paths) {
    const source = records.get(key), deliveries = [...routes.keys()];
    if (source?.type !== "issue") {
      for (const id of deliveries) uncertain.add(id);
      continue;
    }
    const at = locator(source.repo, source.number);
    if (ambiguous.has(at)) {
      for (const id of deliveries) uncertain.add(id);
      continue;
    }
    const since = sourceTime(source.issueSince);
    groups.set(at, { source, deliveries, since, incomplete: !since, sessions: [] });
  }

  const reader = sessionMetadata(cfg.dataDir, input.observe);
  const memberships = member.memberships.map(p => p.id);
  if ([...groups.values()].some(group => group.since)) {
    const { sessions } = reader.scan((repo, issue) => !!groups.get(locator(repo, issue))?.since, (repo, issue, sessionId) => {
      if (!repo || !issue || !sessionId) {
        for (const group of groups.values()) group.incomplete = true;
        return;
      }
      try {
        if (!sessionReadable(cfg, { repo, issue, sessionId }, project, memberships)) return;
      } catch { /* The original grants could not be verified. */ }
      groups.get(locator(repo, issue))!.incomplete = true;
    });
    for (const row of sessions) {
      const group = groups.get(locator(row.repo, row.issue))!;
      try {
        if (!sessionReadable(cfg, row, project, memberships)) continue;
        if (row.createdAt < group.since!) group.incomplete = true;
        else group.sessions.push(row);
      } catch { group.incomplete = true; }
    }
  }
  recheck();
  const counts = (sessionCount: number, attemptCount: number, incomplete: boolean) => incomplete
    ? { sessionCount: null, attemptCount: null } : { sessionCount, attemptCount };
  let selected: Session | undefined;
  const items = [];
  for (const { source, deliveries, sessions, incomplete } of groups.values()) {
    const { repo, number, repoId, sourceId } = source;
    const [context] = input.linksFor([project], repo, "issue", number, sourceId, { repoId, generation });
    const visible = new Map(sessions.map(s => [s.sessionId, s]));
    const reference = (row: Session) => createHmac("sha256", input.secret).update(JSON.stringify([
      "workspace/delivery-session/v1", member.login.toLowerCase(), member.revision, project, generation,
      sourceKey(source), row.sessionId,
    ])).digest("hex");
    if (incomplete) for (const id of deliveries) uncertain.add(id);
    function retryParent(row: Session) {
      const parent = row.originalMode === "retry" && row.parentSessionId && visible.get(row.parentSessionId);
      return parent && parent.createdAt <= row.createdAt && parent.status !== "active" &&
        parent.parentSessionId !== row.sessionId ? parent : undefined;
    }
    const rows = sessions.sort((a, b) => a.createdAt.localeCompare(b.createdAt) ||
      Number(!!retryParent(a)) - Number(!!retryParent(b)) || a.sessionId.localeCompare(b.sessionId));
    items.push({
      repo, number, ref: context.ref, title: safeTitle(source.title, locator(repo, number)), deliveries,
      ...counts(rows.length, rows.reduce((n, s) => n + s.attempts.length, 0), incomplete),
      sessions: rows.map(row => {
        const id = reference(row);
        if (id === session) selected = row;
        const parent = retryParent(row);
        return { id, phase: row.phase, status: row.status, createdAt: row.createdAt,
          attemptCount: row.attempts.length, ...(parent && { retryOf: reference(parent) }) };
      }),
    });
  }
  function totals(delivery?: string) {
    let sessions = 0, attempts = 0;
    for (const item of items) {
      if (delivery && !item.deliveries.includes(delivery)) continue;
      sessions += item.sessionCount ?? 0;
      attempts += item.attemptCount ?? 0;
    }
    const incomplete = delivery ? uncertain.has(delivery) : uncertain.size > 0;
    return { ...counts(sessions, attempts, incomplete), incomplete };
  }
  const result = { ...totals(), items, deliveries: ids.map(delivery => ({ delivery, ...totals(delivery) })) };
  if (!session) return result;
  if (!selected) throw new ScopeError("not-found");
  // Read attempt files only after joining the selection to a visible row.
  const attempts = reader.attempts(selected).map(({ startedAt, endedAt, outcome }, i) =>
    ({ sequence: i + 1, startedAt, endedAt, outcome }));
  return { ...result, selection: { id: session, attempts } };
}
