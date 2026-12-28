// Private work is versioned separately from the pull request and handover
// ledgers. The directory key binds the original lifetime of every project
// sharing the repository. An opaque draft ID conveys no authority.
import type { Config } from "../runner/config.ts";
import type { PassageRef } from "../runner/context-watch-passage.ts";
import type { FeatureForm } from "../runner/feature-specification.ts";
import type { FeatureTarget } from "../runner/feature-repository.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { sessionStore } from "../runner/workbench-session-store.ts";

export type DecisionPointer = { references: PassageRef[]; binding: string; version: number };
export type Draft = {
  id: string; date: string; at: number; form: FeatureForm; base: string; path: string;
  delivery?: string; origin?: DecisionPointer; existing?: string; priorDigest?: string;
};
export type FeatureScope = FeatureTarget & {
  generation: string; repoId: string; peers: [string,string][];
};
export const draftId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

export function featureDrafts(cfg: Config, scope: FeatureScope) {
  const key = fingerprint(["feature-drafts/v1", scope]);
  const directory = sessionStore<string[]>(cfg, key);
  function entry(id: string) {
    if (!draftId(id)) throw Error("Invalid draft");
    return sessionStore<Draft>(cfg, fingerprint([key, id]));
  }
  function list() {
    return (directory.read()?.value ?? []).flatMap(id => {
      const row = entry(id).read();
      if (!row) return [];
      const { at, form, origin } = row.value;
      // Do not disclose a private decision or derived title before the
      // notebook service re-authorises that specific saved version.
      return [{ id, at, version: row.version, title: origin ? undefined : form.title }];
    });
  }
  function save(draft: Draft, version: number) {
    const ids = directory.read(), values = ids?.value ?? [];
    if (!values.includes(draft.id)) {
      if (version || !directory.append(ids?.version ?? 0, [draft.id, ...values], draft.at)) return;
    }
    const item = entry(draft.id);
    return item.append(version, draft, draft.at) ? { version: version + 1, value: draft } : undefined;
  }
  return { list, save, read: (id: string) => entry(id).read() };
}
