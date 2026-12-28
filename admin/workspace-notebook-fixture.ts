// Synthetic notebook with two offerings, two shared projects and an
// independent project. No provider credentials or live network access.
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { readNotebook, type NotebookReader } from "../runner/context-notebook.ts";
import { watchScope } from "../runner/context-watch-access.ts";
import { watchStore } from "../runner/context-watch-store.ts";
import { adminSecret, createHandler } from "./main.ts";
import { watchFixture } from "./workspace-watch-fixture.ts";

export const commit = "a".repeat(40);
export const approved = "---\nkind: decision\nowner: Jules\nstate: approved\nchanged: 2026-09-23\nclassification: internal\n---\n" +
  "# Link–node geometry\n\nCheck endpoints. [Details](../checks.md)\n";
const proposal = "---\nkind: decision\nstate: draft\nsupersedes: approved.md\n---\n# Connected roads\nCount components.";
const handbook: Record<string, string> = {
  "decisions/approved.md": approved,
  "decisions/draft.md": proposal,
  "checks.md": "---\nkind: evidence\n---\n# Verification\n[Decision](decisions/approved.md#scope)",
};
const mission: Record<string, string> = {
  "mission.md": "---\nkind: mission\n---\n# Share evidence\n[Result](okr.md)",
  "okr.md": "---\nkind: okr\n---\n# KR 1\n[OFF](offering:off) [No](offering:outside)\n" +
    "[Details](context:handbook/checks.md) [Details](context:manuals/roads.md)",
};
const manuals: Record<string, string> = { "roads.md": "---\nkind: requirement\n---\n# Isolated requirement" };

export function notebookFixture(t?: TestContext) {
  const host = watchFixture(t);
  const { cfg, reader, blocked, calls } = host;
  const secret = adminSecret(cfg);
  cfg.contextProposals = { handbook: { appId: 701, installationId: 702, slug: "context-proposer", keyRef: "proposal" } };
  cfg.contextSources.handbook.readers.push("owner", "partial");
  cfg.contextSources.handbook.proposers.push("owner");
  cfg.contextSources.mission.readers.push("partial");
  cfg.contextSources.mission.repo = "example/charter";
  cfg.contextSources.mission.repoId = 7003;
  for (const id of ["handbook", "mission", "manuals"]) {
    const scope = watchScope(cfg, id)!;
    const instance = randomUUID(), target = { branch: "main", root: scope.source.root ?? "" };
    const binding = scope.binding(target, instance);
    watchStore(cfg, id).settle(undefined, undefined, {
      sourceId: id, instance, version: 1, binding, target, paused: false, removed: false, health: "current",
      attemptedAt: Date.now(), commit, history: [],
    }, {
      id: instance, actor: "keeper", action: "add", revision: scope.revision, binding, digest: "seed",
      at: Date.now(), status: "applied",
    });
  }
  const files = new Map([[7001, { ...handbook }], [7002, { ...manuals }], [7003, { ...mission }]]);
  const adapter: NotebookReader = {
    ...reader,
    async permission(source, actor) {
      return blocked.has(source.repo) ? "denied" : "write";
    },
    async list(source) {
      calls.push("list " + source.repo);
      return { paths: Object.keys(files.get(source.repoId)!), partial: false };
    },
    async document(source, target, rev, path) {
      calls.push(source.repo + "/" + target.root + "/" + path + "@" + rev);
      return files.get(source.repoId)?.[path];
    },
  };
  const browse = (login = "owner", query = "") => readNotebook(cfg, adapter, secret, login, query);
  const handler = createHandler(() => cfg, undefined, async () => [], { read: async () => [], historical: async () => null },
    undefined, undefined, adapter);
  return { ...host, secret, handler, adapter, browse, files };
}
