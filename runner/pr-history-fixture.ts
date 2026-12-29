import type { TestContext } from "node:test";
import type { BuildSetup } from "./check-build-fixture.ts";
import { installedFixture } from "./check-collector-fixture.ts";
import { installedCheckSource, pollOriginalChecks } from "./check-collector.ts";
import { checkScope } from "./check-scope.ts";
import { loadConfig } from "./config.ts";
import { readPrEvidence, readPrHistory } from "./pr-evidence.ts";
import { mergeFixture } from "./pr-merge-fixture.ts";
import { reviewFixture } from "./pr-reviews-fixture.ts";

// The very same response map drives the ordinary runner and the existing
// PR reader. Restart by reopening config and all stores on each operation.
export function historyFixture(t: TestContext, release?:string, setup?:BuildSetup) {
  const f = installedFixture(t,false,release,setup);
  const { cfg,id,watch,ci,target,path } = f;
  const { change } = checkScope(cfg,id)!;
  const reviews = reviewFixture(change), merge = mergeFixture(change);
  watch.history = { reviewers:reviews.roster,readers:["owner","auditor","partial"] };
  f.write();
  for (const [key,data] of reviews.responses) ci.responses.set(key,data);
  const poll = () => {
    f.record();
    return pollOriginalChecks(loadConfig(path));
  };
  const land = () => {
    for (const [key,data] of merge.responses) ci.responses.set(key,data);
    return poll();
  };
  const source = () => installedCheckSource(loadConfig(path),target.repoId,target.pr)!;
  const history = (login = "auditor") => readPrHistory(source(),login,target);
  const view = (login = "auditor") => readPrEvidence(source(),login,target);
  return { ...f,change,merge,reviews,poll,land,source,history,view };
}
