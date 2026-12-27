import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appendReceipt, initializeHistory, inspectHistory } from "../runner/action-history.ts";
import type { Config } from "../runner/config.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import type { ContributionSource } from "./workspace-contribution-sources.ts";
import { recordingHandover } from "./workspace-handover-fixture.ts";
import {
  handoverBinding, specificationPin, specifications, type Handover, type HandoverProvider, type HandoverScope,
} from "./workspace-handover.ts";

function example() {
  const project = "roads", repo = "off/r", generation = randomUUID();
  const scope: HandoverScope = { login: "reader", project, generation, repo, projects: [project] };
  const issue = (repo: string, number: number): ContributionSource => ({
    type: "issue", repo, repoId: "repo-" + repo, number, sourceId: "issue-" + number,
    title: "Same title", sourceRevision: "2026-12-10T10:00:00Z",
  });
  const fixture = recordingHandover(project, generation, "other", [issue(repo, 4), issue(repo, 7), issue("off/s", 7)]);
  const { provider, refs: [ref] } = fixture;
  const pin = specificationPin(ref);
  const [claim] = provider.records(scope, pin);
  const { item } = handoverBinding(ref, claim, scope.projects);
  const receipt = provider.history(scope, item)!.rows[0];
  const lookup = (overrides: Partial<HandoverProvider> = {}) => specifications({ ...provider, ...overrides }, scope, [pin]);
  return { ...fixture, ref, scope, claim, pin, receipt, lookup };
}

test("#195 immutable reviewed source and original work stay bound across rename, new revision and replay", () => {
  const { provider, ref, scope, refs, pin, lookup, confirm, replay } = example();
  const original = lookup();
  assert.equal(original[0].issue?.number, 7);
  assert.equal(specifications(provider, scope)[1].issue, undefined);
  for (const change of [
    { project: "another" }, { work: 200 }, { generation: randomUUID() }, { repo: "off/s" },
    { repoId: "another" }, { path: "features/PROJ-1/spec.md" }, { commit: "f".repeat(40) },
    { source: refs[1].source }, { source: { ...ref.source, fingerprint: fingerprint("changed") } },
  ]) {
    assert.notEqual(specificationPin({ ...ref, ...change }), pin);
    assert.deepEqual(lookup({ list: () => [{ ...ref, ...change }] }), []);
  }
  ref.title = "Revised display name";
  replay();
  confirm();
  assert.deepEqual(lookup(), [{ ...original[0], title: ref.title }]);
  assert.deepEqual(specifications(provider, scope).map(s => [s.revision, s.issue?.number]), [["v1", 7], ["v2", 4]]);
  assert.deepEqual(specifications(provider, scope, []), []);
  assert.doesNotMatch(JSON.stringify(lookup()), /OFF_HANDOVER_SENTINEL|features\/|request|recordDigest|commit|actor/);
});

test("#195 conflicting identities, terminal failures and unobserved claims leave the specification usable", () => {
  const { lookup, claim, receipt } = example();
  const check = (...claims: Handover[]) => {
    const rows = lookup({ records: () => claims });
    assert.equal(rows.length, 1);
    return rows[0].issue;
  };
  assert.deepEqual(check(claim, claim), claim.issue);
  for (const status of ["pending", "unresolved", "failed", "cancelled"] as const) {
    const earlier = { ...claim, status, issue: undefined };
    assert.equal(check(earlier), undefined);
    assert.equal(!!check(earlier, claim), status === "pending" || status === "unresolved");
  }
  for (const mismatch of [
    { format: "unknown" }, { pin: fingerprint("another pin") }, { request: fingerprint("another request") },
    ...[{ sourceId: "replacement" }, { number: 4 }, { repo: "off/s" }, { repoId: "other" }, { type: "pr" }]
      .map(fields => ({ issue: { ...claim.issue, ...fields } })),
  ]) {
    const changed = { ...claim, ...mismatch } as Handover;
    assert.equal(check(changed), undefined);
    assert.equal(check(claim, changed), undefined);
  }
  for (const change of [
    { kind: "approved" }, { kind: "dispatch" }, { operation: "model" }, { projects: [fingerprint("another")] },
    ...["request", "item", "scope", "source", "descriptor", "target", "result"].map(k => ({ [k]: fingerprint("other") })),
  ]) {
    assert.equal(lookup({ history: () => ({ status: "verified", rows: [{ ...receipt, ...change }] }) })[0].issue, undefined);
  }
  assert.equal(lookup({ history: () => ({ status: "verified", rows: [
    receipt, { ...receipt, result: fingerprint("other") },
  ] }) })[0].issue, undefined);
});

test("#195 revoke authority over a source or a decision independently, including current handling", () => {
  const { lookup, provider, access, scope } = example();
  access.decision = () => false;
  assert.equal(lookup()[0].issue, undefined);
  access.source = () => false;
  assert.deepEqual(lookup(), []);
  access.source = access.decision = () => true;
  const live = provider.provenance(scope);
  for (const flags of [{ destinations: ["restricted"] }, { audiences: ["private"] }]) {
    assert.deepEqual(lookup({ provenance: () => ({ ...live, current: row => ({ ...live.current(row)!, flags }) }) }), []);
  }
  assert.equal(lookup()[0].issue?.number, 7);
  assert.equal(lookup({ history: () => { throw Error("private receipt details"); } })[0].issue, undefined);
});

test("#195 a real #183 witness checks the observation on every read, including expiry and damage", t => {
  const root = mkdtempSync(join(tmpdir(), "sf-handover-history-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cfg = { dataDir: join(root, "data"), actionHistoryDays: 1 } as Config;
  mkdirSync(cfg.dataDir, { mode: 0o700 });
  initializeHistory(cfg);
  const { lookup, receipt } = example();
  let now = Date.now();
  const read = () => lookup({ history: (_, item) => inspectHistory(cfg, item, now) })[0];
  assert.equal(read().issue, undefined);
  const { sequence, ...input } = receipt;
  appendReceipt(cfg, { ...input, at: now });
  assert.equal(read().issue?.number, 7);
  now += 86_400_000;
  assert.equal(read().issue, undefined);
  now -= 86_400_000;
  const directory = join(cfg.dataDir, "action-events"), files = readdirSync(directory);
  assert.equal(files.length, 1);
  writeFileSync(join(directory, files[0]), "{}");
  assert.equal(read().issue, undefined);
});
