// Only the host writes here. A single published event is both the activation
// and the history record. There is no second pointer to repair after a crash.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { regular } from "./archive-files.ts";
import type { Config } from "./config.ts";
import { canonicalJSON, type Pin } from "./security-catalogue.ts";
import type { ImpactReplay } from "./security-impact.ts";
import type { PolicyPin } from "./security-local.ts";
import { digest, ensure } from "./security-manifest.ts";

export type Baseline = {
  settings: Config["securityProfiles"];
  managedProjects?: string[];
  pins: (PolicyPin & { project: string })[];
  heads: { source: string; digest: string; staging: string; experiments?: string[] }[];
};
export type Decision = {
  project: string; binding: string; candidate: PolicyPin; predecessor: PolicyPin | null;
  author: string; reviewer: string; actor: string; approvedAt: number;
  effectiveAt: number; expiresAt: number; correlation: string; review: string;
  outcome: "approved" | "refused"; reason: string; at: number;
  baseline: Baseline; impact: ImpactReplay; affected: string[]; unchanged: string[];
};
export type Resolution = Pick<Decision,
  "project" | "binding" | "candidate" | "predecessor" | "actor" | "correlation" | "at" | "reason"
> & { outcome: "active" | "invalidated" };
// One atomic application with the independent release reference, never a
// synthetic approval request or an owner signature.
export type Automatic = Omit<Decision, "review" | "outcome" | "reason" | "actor"> & {
  actor: "factory"; outcome: "automatic"; reason: "organisation-rule";
  rule: Pin; mandatoryBaseline: Pin;
};
export type Event = Decision | Resolution | Automatic;
export type Journal = { events: Event[]; head: string };
export function activeDecisions(journal: Journal, binding: string) {
  const active = new Map<string, Resolution | Automatic>();
  for (const event of journal.events) {
    if (event.binding === binding && (event.outcome === "active" || event.outcome === "automatic"))
      active.set(event.project, event);
  }
  return active;
}

export function previouslyAutomatic(journal: Journal) {
  return new Set(journal.events.filter(e => e.outcome === "automatic").map(e => e.project));
}

function privateDirectory(path: string) {
  const st = lstatSync(path);
  ensure(st.isDirectory() && (process.platform === "win32" || (!(st.mode & 0o077) && st.uid === process.getuid!())));
}
const directory = (cfg: Config) => join(cfg.dataDir, "policy-adoption");
const slot = (n: number) => String(n).padStart(12, "0");
const maxEvent = 16 * 1024 * 1024;

export function readJournal(cfg: Config): Journal {
  const root = directory(cfg);
  const events: Event[] = [];
  let head = "";
  if (!lstatSync(root, { throwIfNoEntry: false })) return { events, head };
  privateDirectory(root);
  const pending = new Map<string, Decision>();
  for (const name of readdirSync(root).filter(n => !n.startsWith(".tmp-")).sort()) {
    ensure(name === slot(events.length + 1));
    const path = join(root, name);
    privateDirectory(path);
    const bytes = regular(join(path, "event.json"), maxEvent, true).data;
    const { previous, event, hash } = JSON.parse(bytes.toString()) as { previous: string; event: Event; hash: string };
    ensure(previous === head && hash === digest(canonicalJSON({ previous, event })) &&
      event.project && event.binding && event.actor && event.correlation && event.candidate.digest);
    if (event.outcome === "automatic") {
      ensure(event.actor === "factory" && event.reason === "organisation-rule" && !("review" in event) &&
        event.rule.id && event.rule.revision > 0 && event.mandatoryBaseline.id && event.mandatoryBaseline.revision > 0 &&
        event.author && event.reviewer && event.author !== event.reviewer && event.impact.bindingRevision === event.binding &&
        event.impact.targets.length === 1 && event.impact.targets[0] === event.project &&
        event.at >= event.effectiveAt && event.at < event.expiresAt);
    } else if (event.outcome === "approved" || event.outcome === "refused") {
      ensure(!pending.has(event.correlation) && event.impact.bindingRevision === event.binding);
      if (event.outcome === "approved") pending.set(event.correlation, event);
    } else {
      const request = pending.get(event.correlation);
      ensure(request && (event.outcome === "active" || event.outcome === "invalidated") &&
        request.project === event.project && request.binding === event.binding && request.actor === event.actor &&
        canonicalJSON(request.candidate) === canonicalJSON(event.candidate) &&
        canonicalJSON(request.predecessor) === canonicalJSON(event.predecessor));
      pending.delete(event.correlation);
    }
    events.push(event);
    head = hash;
  }
  return { events, head };
}

export function publishEvent(cfg: Config, journal: Journal, event: Event) {
  const root = directory(cfg);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  privateDirectory(root);
  const body = { previous: journal.head, event };
  const json = canonicalJSON({ ...body, hash: digest(canonicalJSON(body)) });
  ensure(Buffer.byteLength(json) <= maxEvent);
  const tmp = join(root, ".tmp-" + randomUUID());
  mkdirSync(tmp, { mode: 0o700 });
  try {
    writeFileSync(join(tmp, "event.json"), json, { mode: 0o600, flag: "wx", flush: true });
    // A rename cannot replace a nonempty directory. Concurrent writers that
    // saw the same head compete for one slot. The loser rereads confirmed state.
    renameSync(tmp, join(root, slot(journal.events.length + 1)));
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
}
