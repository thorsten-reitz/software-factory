// Opaque public locators, not saved decisions. Recreate these only from the
// current principal's projection and match the full project and source identity.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import type { WorkFact } from "./workspace-work-facts.ts";
import type { WorkItem } from "./workspace-queue.ts";

const digest = (parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
// Only evidence links pin a reviewed PR head. Ordinary work bookmarks follow updates.
type Binding = { repoId: string; generation: string; head?: string };
export type Target = {
  project: string; repo: string; type: WorkItem["type"] | "review" | "spec"; number: number | null; id: string;
  binding?: Binding;
};
export type Context = { project: string; identity: string; ref: string };

// A closed item is no longer in the overview. Seal just enough to find it
// again without a bookmark database or accepting arbitrary GitHub lookups.
// Keep a stable identity for list restoration independent of the random IV.
export function workLinks(secret: () => string) {
  let key: Buffer | undefined;
  const getKey = () => key ??= createHmac("sha256", secret()).update("workspace/item/v1").digest();
  function linksFor(projects: string[], repo: string, type: Target["type"], number: number | null,
                    id?: string, binding?: Binding): Context[] {
    if (!id) return [];
    return projects.map(project => {
      const locator = { project, repo: repo.toLowerCase(), type, number, id };
      const payload = JSON.stringify({ ...locator, binding });
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", getKey(), iv);
      const data = Buffer.concat([iv, cipher.update(payload), cipher.final(), cipher.getAuthTag()]);
      return { project, identity: digest([JSON.stringify(locator)]), ref: data.toString("base64url") };
    });
  }
  function resolve(ref: string): Target | null {
    if (!/^[A-Za-z0-9_-]{40,2048}$/.test(ref)) return null;
    const data = Buffer.from(ref, "base64url");
    if (data.toString("base64url") !== ref) return null;
    const decipher = createDecipheriv("aes-256-gcm", getKey(), data.subarray(0, 12));
    try {
      decipher.setAuthTag(data.subarray(-16));
      const plain = Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]);
      return JSON.parse(plain.toString("utf8"));
    } catch {
      return null;
    }
  }
  return { linksFor, resolve };
}
export type LinkBuilder = ReturnType<typeof workLinks>["linksFor"];

// Browser history is private to this account and map revision. Store no login
// or grant data with the view state. This value never authorises a request.
export const historyScope = (login: string, revision: string) =>
  digest(["workspace-view-v1", login.toLowerCase(), revision]);

type Relation = "blocks" | "blockedBy" | "issue" | "pr";
type Related = Pick<WorkItem, "repo" | "type" | "number" | "title" | "contexts"> & { relation: Relation };

// Join only the rows actually returned by the permission-checked queue. Do not
// expose hidden edges, their count, raw source IDs, or provider text.
export function selectionFor(items: WorkItem[], facts: Map<string, WorkFact[]>, target: Target, ref: string) {
  const { binding: _, ...locator } = target;
  const identity = digest([JSON.stringify(locator)]);
  const item = items.find(row => row.contexts.some(context => context.identity === identity));
  if (!item) return null;
  const project = target.project;
  item.contexts.find(context => context.project === project)!.ref = ref;
  const rows = new Map(items.filter(row => row.contexts.length && row.type !== "draft")
    .map(row => [row.key.toLowerCase(), row]));
  const related = new Map<string, Related>();
  function connect(from: WorkItem, to: WorkItem | undefined, forward: Relation, reverse: Relation) {
    if (!to || to === from || (from !== item && to !== item)) return;
    const target = from === item ? to : from;
    const { repo, type, number, title, contexts } = target;
    related.set(target.key, { relation: from === item ? forward : reverse, repo, type, number, title, contexts });
  }
  for (const [repo, records] of facts) {
    for (const fact of records) {
      const from = rows.get((repo + "/" + fact.type + "/" + fact.number).toLowerCase());
      if (!from) continue;
      for (const blocker of fact.blockers ?? []) {
        connect(from, rows.get(blocker.repo.toLowerCase() + "/issue/" + blocker.number), "blockedBy", "blocks");
      }
      if (fact.factoryIssue) {
        connect(from, rows.get(repo.toLowerCase() + "/issue/" + fact.factoryIssue), "issue", "pr");
      }
    }
  }
  return { ref, project, source: item.type === "draft" ? "draft" : "github", item, related: [...related.values()] };
}
