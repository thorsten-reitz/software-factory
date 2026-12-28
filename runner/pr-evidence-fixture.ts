// Future supervised subjects from #243, never upgraded recorder receipts.
import type { TestContext } from "node:test";
import type { ExpectedCI, ObservedCI } from "./engineering-ci.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import { engineeringFixture } from "./engineering-fixture.ts";
import type { PrSource } from "./pr-source.ts";
import { fingerprint } from "./security-action-storage.ts";

export function prFixture(t: TestContext, route: "legacy" | "supervised" | "recording" = "supervised") {
  const f = engineeringFixture(t);
  const { context, host, originals, rerun, hidden } = f.first;
  const { checks, change, execution } = context, pr = change.pr!;
  change.origin.route = route;
  const ci = checks.find(c => c.kind === "check")!;
  const build = checks.find(c => c.control === "publication")!.execution;
  const controls = { access: true, requirements: fingerprint("initial checks"), denied: new Set<string>() };
  const expected: ExpectedCI = { name: "Road network", type: "run", check: ci, id: 42 };
  const rows: ObservedCI[] = [];
  function result(conclusion: string, status = "completed") {
    const at = f.now();
    const row: ObservedCI = { repo: pr.repo, repoId: pr.repoId, id: expected.id, type: expected.type,
      name: expected.name, revision: ci.revision, producer: ci.producer, source: ci.source,
      run: ci.run, attempt: ci.attempt, status, startedAt: at - 2000, expiresAt: at + 3600000,
      ...(status === "completed" && { conclusion, completedAt: at }),
      url: "https://github.com/" + pr.repo + "/actions/runs/" + ci.run + "/job/" + expected.id };
    rows.push(row);
    return row;
  }
  function local() {
    for (const c of checks) {
      if (c === ci) continue;
      if (["effect", "secret-scan", "test"].includes(c.kind)) c.execution = build;
      if (c.kind === "acceptance") c.execution = execution;
      rerun(c.control, "success");
    }
    return importEngineeringEvidence({ ...host, current: () => ({ ...context, checks: checks.filter(c => c !== ci) }) });
  }
  function advance() {
    pr.head = change.candidate!.commit = "e".repeat(40);
    change.candidate!.tree = "f".repeat(40);
    pr.merge = "1".repeat(40);
    ci.revision = pr.merge;
    ci.run = "790";
    expected.id++;
    return local();
  }
  Object.assign(ci, { run: "789", attempt: "1", producer: "github-actions", source: "app-1" });
  const source: PrSource = { ...host,
    read: () => ({ context, requirements: controls.requirements, ci: [expected], originals, rows }),
    permitted: (_, __, control) => controls.access && (!control || !controls.denied.has(control)),
  };
  const target = () => ({ repo: pr.repo, pr: pr.number, sourceId: pr.sourceId, head: pr.head });
  return { ...f, context, checks, originals, pr, source, expected, ci, rows, result, local, advance, target, controls, hidden };
}
