// Disposable browser and service rehearsal. No App key or network access.
import type { TestContext } from "node:test";
import { watchHost } from "../runner/context-watch-access.ts";
import { tickWatches } from "../runner/context-watch-worker.ts";
import type { ContextSource, WatchObservation, WatchReader } from "../runner/context-watch.ts";
import { adoptionFixture, repo } from "../runner/security-adoption-fixture.ts";
import { createHandler } from "./main.ts";

export function watchFixture(t?: TestContext) {
  const base = adoptionFixture(t);
  const source: ContextSource = {
    organisation: "example", offering: "off", repo: "off-demo/context", repoId: 7001,
    branches: ["main", "reviewed"], maintainers: ["keeper", "manager"],
    readers: ["keeper", "reader"], proposers: ["reader"],
    app: { appId: 301, installationId: 302, slug: "context-reader", keyRef: "demo" },
  };
  const cfg = { ...base.cfg, contextSources: {
    handbook: source,
    mission: { ...source, offering: undefined, maintainers: ["owner"], readers: ["owner"], proposers: [] },
    manuals: { ...source, offering: "roads", repo, repoId: 7002, root: "guides",
      maintainers: ["owner", "partial"], readers: ["owner", "partial"], proposers: [] },
  } };
  const blocked = new Set<string>();
  const calls: string[] = [];
  const observation: { head: string; failure?: Exclude<WatchObservation["status"], "ok"> } = { head: "a".repeat(40) };
  const reader: WatchReader = {
    async permission(_, login) {
      return blocked.has(login) ? "denied" : login === "reader" ? "write" : "read";
    },
    async observe(s, target) {
      calls.push(s.repo + "/" + target.branch);
      if (observation.failure) return { status: observation.failure };
      if (target.root && target.root !== "guides") return { status: "missing" };
      return { status: "ok", commit: observation.head };
    },
    async document(_, target, sha, path) {
      calls.push(target.root + "/" + path + "@" + sha);
      if (path === "README.md") return "# Road connectivity\n\n" +
        (sha === "a".repeat(40) ? "Match endpoints." : "Count components.");
    },
  };
  const handler = createHandler(() => cfg, undefined, undefined, undefined, undefined, undefined, reader);
  return { ...base, cfg, reader, blocked, calls, observation, handler,
    tick: (now?: number) => tickWatches(cfg, watchHost(cfg, reader), now),
    advance: () => { observation.head = "b".repeat(40); } };
}
