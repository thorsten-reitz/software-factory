// Offline OFF recording. The reviewed change and optional evidence exist
// independently of anything submitted through the contributor interface.
import type { TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import { checkoutRepository } from "./checkout-tree-fixture.ts";
import { localBriefFixture } from "./local-brief-fixture.ts";
import { localHandover, type LocalHost } from "./local-handover.ts";
import { fingerprint } from "./security-action-storage.ts";
import { queue } from "./supervised-queue.ts";
import { pilotGit } from "./workbench-release-sources.ts";

export async function localFixture(t: TestContext) {
  const { repository, commit: base } = checkoutRepository(t, {
    "src/roads.cjs": "module.exports = 1;",
    "features/PROJ-55-roads/spec.md": "Report disconnected road components.",
    "tests/roads.test.cjs": 'require("node:assert/strict").equal(require("../src/roads.cjs"), 2);',
  });
  const f = await localBriefFixture(t, base);
  const git = (args: string[], input?: string) => pilotGit(repository, args, input).toString().trim();
  const blob = git(["hash-object", "-w", "--stdin"], "module.exports = 2;");
  git(["update-index", "--cacheinfo", "100644", blob, "src/roads.cjs"]);
  const commit = git(["commit-tree", git(["write-tree"]), "-p", base, "-m", "Candidate"]);
  git(["update-ref", "refs/heads/road-review", commit]);
  const candidate = { ref: "branch:road-review", commit, evidence: fingerprint(["synthetic note", commit]) };
  const observed = { actor: "owner", claim: "", repo: f.issue.repo, repoId: f.issue.repoId, base, ...candidate };
  const registration: LocalHost = { briefHost: f.briefHost, candidate: {
    repository, observe: ref => ref === observed.ref ? { ...observed } : undefined,
  } };
  const connect = () => localHandover(() => f.cfg, () => [registration]);
  const worker = connect();
  const handle = createHandler(() => f.cfg, undefined, undefined, { local: worker.read });
  function record() {
    const row = queue(f.cfg).local.at(-1);
    if (row) Object.assign(observed, { actor: row.actor, claim: row.claim });
  }
  return { ...f, candidate, observed, connect, registrationLocal: registration, handle, local: worker, record };
}
