// Project a summary from the same verified session manifests and attempt
// metadata used by deliveries. No session files, logs or task text are sent.
import { createHmac } from "node:crypto";
import type { Config } from "../runner/config.ts";
import { contributionStore, linked, sourceKey } from "./workspace-contribution-store.ts";
import type { ContributionSource } from "./workspace-contribution-sources.ts";
import { deliverySessions } from "./workspace-delivery-sessions.ts";
import type { Current } from "./workspace-document-api.ts";
import type { LinkBuilder } from "./workspace-links.ts";
import { safeTitle, type QueueSources } from "./workspace-queue.ts";
import { ScopeError } from "./workspace-scope-error.ts";
import { specificationLinks } from "./workspace-specification-links.ts";

type Kind = "session" | "result" | "experiment";
type SessionFacts = { phase: string; status: string; createdAt: string };
type Attempt = { sequence: number; outcome: string; startedAt: string; endedAt?: string };
type Connection = { id: string; kind: Kind; label: string } & Partial<SessionFacts>;

export function contextConnections(cfg: Config, member: ReturnType<Current>["member"], project: string,
    generation: string, source: ContributionSource, secret: string, sources: QueueSources, linksFor: LinkBuilder,
    selected: string | null, recheck: () => void) {
  const { login, revision } = member;
  const connections: Connection[] = [];
  type Detail = { summary: string; attempts?: Attempt[]; locator?: string };
  let detail: (Connection & Detail) | undefined;
  function offer(kind: Kind, key: string, label: string, inspect: () => Detail,
                 facts?: SessionFacts) {
    const id = createHmac("sha256", secret).update(JSON.stringify([
      "workspace/connection/v1", login.toLowerCase(), revision, project, generation,
      sourceKey(source), source.sourceRevision, kind, key,
    ])).digest("hex");
    const row = { id, kind, label, ...facts };
    if (id === selected) detail = { ...row, ...inspect() };
    connections.push(row);
  }

  const { repo, repoId, type, number, sourceId, sourceRevision } = source;
  if (source.type === "issue" && source.issueSince) {
    const key = sourceKey(source);
    // An item can have history before it is linked to any delivery. A
    // verified specification route or old direct link can expose ambiguity
    // in legacy manifests which recorded only the repository and number.
    const known = contributionStore(cfg.dataDir, project, generation).index()
      .filter(e => e.source.repo === repo.toLowerCase()).map(e => e.source);
    if (sources.handovers) {
      const access = new Map(member.repositories.filter(r => r.projects.includes(project)).map(r => [r.repo.toLowerCase(), r]));
      const edges = contributionStore(cfg.dataDir, project, generation, "spec").index().filter(linked);
      const allowed = specificationLinks(sources.handovers, login, project, generation, access).read(edges, repo);
      for (const row of allowed.refs.values()) if (row.issue) known.push(row.issue);
    }
    const input = {
      cfg, member, project, generation, ids: [], records: new Map([[key, source]]),
      paths: new Map([[key, new Map()]]), known, secret, linksFor,
      incomplete: false, observe: sources.observeSessionRead, recheck,
    };
    const view = deliverySessions({ ...input, session: null });
    for (const s of view.items[0]?.sessions ?? []) {
      const label = s.phase + " · " + s.status + " · " + s.createdAt;
      const facts = { phase: s.phase, status: s.status, createdAt: s.createdAt };
      const inspect = (last = false) => {
        const result = deliverySessions({ ...input, session: s.id });
        if (!("selection" in result)) throw new ScopeError("not-found");
        const attempts = last ? result.selection.attempts.slice(-1) : result.selection.attempts;
        return { summary: label, attempts };
      };
      offer("session", s.id, label, inspect, facts);
      if (s.attemptCount && s.status !== "active")
        offer("result", s.id, label, () => inspect(true), facts);
    }
  }
  // The experiment provider owns its own grants. It returns only an
  // approved display summary for this exact object and actor.
  let experiments: ReturnType<NonNullable<QueueSources["experiments"]>> = [];
  try {
    experiments = sources.experiments?.({
      login, project, generation, repo, repoId, type, number, sourceId, sourceRevision,
    }) ?? [];
  } catch { /* An unavailable optional provider cannot disable editing. */ }
  for (const row of experiments) {
    if (!row.id || !row.label || typeof row.summary !== "string" || row.summary.length > 4000) continue;
    offer("experiment", row.id, safeTitle(row.label, repo + "#" + number),
      () => ({ summary: row.summary, ...(row.locator && { locator: row.locator }) }));
  }
  recheck();
  if (selected && !detail) throw new ScopeError("not-found");
  return { connections, ...(detail && { detail }) };
}
