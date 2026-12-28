// All repository, admission and work observations are local to a disposable host.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initializeHistory, witnessPath } from "../runner/action-history.ts";
import type { Config } from "../runner/config.ts";
import { bootstrap } from "../runner/project-setup-repo-files.ts";
import type { RepositoryInspection, SetupRepositories } from "../runner/project-setup-repo.ts";
import { tickProjectSetup } from "../runner/project-setup-worker.ts";
import { createHandler } from "./main.ts";
import { activateWorkspace, previewWorkspace } from "./workspace-store.ts";

export function setupFixture(existing = false) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-setup-"));
  const organisation = { id: "example", name: "Example", defaults: { language: "en", theme: "light" } } as const;
  const repos = ["example/engine", "example/checks", "managed/strict"];
  const offerings = [{ id: "publish", name: "Data publishing" }, { id: "validate", name: "Data validation" }];
  const cfg = {
    dataDir, repos: [...repos], language: "en", label: "factory",
    admin: { domain: "factory.test", users: ["operator"], workspace: { enabled: true } },
    securityProfiles: { mode: "foss", requiredSources: { managed: "protected" } },
    projectSetup: {
      organisation, offerings: offerings.map(({ id }) => ({ id, leads: ["lead"] })),
      projects: [{ id: "off", leads: ["lead"], owners: ["lead"], members: [
        { login: "consultant", roles: ["contributor", "auditor"] }, { login: "auditor", roles: ["auditor"] },
      ], offerings: offerings.map(o => o.id), attach: repos.slice(0, 2), create: ["example/starter"] }],
    },
  } as Config;
  initializeHistory(cfg);
  if (existing) {
    const source = { draft: { organisation, offerings,
      projects: [{ id: "other", name: "Other project", repositories: ["managed/strict"], offerings: [] }],
      memberships: [{ project: "other", role: "owner", login: "someone" }] } };
    activateWorkspace(cfg, source, previewWorkspace(cfg, source).approval, "fixture", "host");
  }
  const faults = { owner: false, collision: false, timeout: false, admission: false, access: false };
  const counts = { created: 0, registered: 0, refresh: 0, pr: 0 };
  let marker = "";
  const observed = new Map<string, RepositoryInspection>();
  for (const [i, repo] of repos.entries()) observed.set(repo, { repo, id: 10 + i, visibility: "private", userId: 1,
    configuration: { language: "en", checks: true, preview: false, mode: "delivered", environments: ["test"] },
    files: [".factory/setup.json", "docs/PRD.md"], revision: "d".repeat(40), defaultBranch: "main", registered: true, paused: false });
  const repositories: SetupRepositories = {
    async inspect(login, repo) {
      if (faults.access || login !== "lead" || !observed.has(repo)) throw Error("repository-access");
      return structuredClone(observed.get(repo)!);
    },
    async preflight(login, input, checkpoint) {
      if (faults.owner || login !== "lead") throw Error("repository-owner");
      if (faults.collision || marker && marker !== checkpoint?.marker) throw Error("repository-collision");
      const { files, ...plan } = bootstrap(cfg, input);
      return { ...plan, userId: 1, ownerId: 2, files: Object.keys(files), tree: "a".repeat(40) };
    },
    async provision(login, input, checkpoint, save, guard) {
      await repositories.preflight(login, input, checkpoint);
      const { repo } = input;
      if (!checkpoint.started) {
        checkpoint = { ...checkpoint, started: true };
        await save(checkpoint);
        guard?.();
        marker = checkpoint.marker;
        counts.created++;
        observed.set(repo, { ...observed.get(repos[0])!, id: 21, repo, registered: false });
        if (faults.timeout) throw Error("repository-unavailable");
      }
      const repoState = await repositories.inspect(login, repo);
      await save({ ...checkpoint, id: repoState.id });
      counts.pr = 1;
      return { ...repoState, pullRequest: "https://github.com/" + repo + "/pull/1" };
    },
    async register(repo, id, login, guard) {
      const actual = await repositories.inspect(login, repo);
      if (actual.id !== id) throw Error("repository-changed");
      if (cfg.repos.includes(repo)) return;
      guard?.();
      counts.registered++;
      cfg.repos.push(repo);
      (cfg.paused ??= {})[repo] = { by: login };
      observed.set(repo, { ...actual, paused: true, registered: true });
    },
  };
  const services = { repositories, refresh: async () => {
    counts.refresh++;
    if (faults.admission) throw Error("offline");
  } };
  const handler = createHandler(() => cfg, undefined, async () => [], { read: async () => [], historical: async () => null },
    undefined, undefined, undefined, services);
  return { cfg, handler, faults, counts, services, observed,
    tick: () => tickProjectSetup(cfg, services),
    cleanup: () => {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(witnessPath(cfg), { recursive: true, force: true });
    },
  };
}
