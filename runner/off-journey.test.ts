import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recordOffJourney } from "./off-journey.ts";
import { startOffJourney } from "./off-journey-fixture.ts";
import { prFixture } from "./pr-evidence-fixture.ts";
import { importPrCI } from "./pr-source.ts";
import { fingerprint } from "./security-action-storage.ts";
import { criterion } from "./supervised-build-fixture.ts";
import { imageFixture } from "./supervised-compatibility-fixture.ts";
import { supervisedImages } from "./supervised-compatibility.ts";
import { privateJson } from "./workbench-release.ts";

// The English pointer journey uses the actual Git and container stages in
// supervised-publication.test.ts. Exercise the German keyboard path separately.
test("#252 OFF consultant checks the citations, decides, edits and inspects a recording in My Work", async t => {
  const journey = await startOffJourney(t, "de");
  assert.equal(journey.criterion, criterion);
  const f = prFixture(t, "recording");
  f.ci.revision = f.pr.head;
  f.local();
  f.result("success");
  assert.equal(importPrCI(f.source), "recorded");
  await journey.inspect(f.cfg, f.source, f.context.change.origin.issue.number, f.pr);
});

for (const route of ["supervised", "recording", "legacy"] as const) {
  test("#252 a private " + route + " snapshot cannot complete a milestone or survive a changed head", t => {
    const f = prFixture(t, route);
    const images = imageFixture();
    const host = { source: f.source, inventory: () => images };
    const { origin } = f.context.change;
    const review = { ...f.target(), factoryCommit: images.reviewed.runner.commit, installation: origin.installation.target,
      images: supervisedImages(images)!,
      issue: origin.issue.number, issueId: origin.issue.sourceId, repoId: origin.issue.repoId,
      generation: origin.generation, project: origin.project, policy: origin.policy, handover: origin.handover,
      specification: origin.specification.pin };
    const dir = () => {
      const path = mkdtempSync(join(tmpdir(), "off-review-"));
      t.after(() => rmSync(path, { force: true, recursive: true }));
      return path;
    };
    const first = dir();
    f.ci.revision = f.pr.head;
    assert.equal(f.local(), "recorded");
    f.result("success");
    assert.equal(importPrCI(f.source), "recorded");
    const capture = (path: string, login = "owner") => recordOffJourney(path, host, login, review);
    assert.equal(capture(first, "partial").engineering, "pending");
    f.controls.denied.add("ci");
    assert.equal(capture(first).engineering, "pending");
    f.controls.denied.clear();
    assert.deepEqual(readdirSync(first), []);
    const status = capture(first);
    const saved = privateJson(join(first, "engineering.json"));
    assert.deepEqual(status, { milestone: "pending", engineering: route === "supervised" ? "observed" : route,
      reference: fingerprint(saved) });
    assert.equal(saved.origin.handover, review.handover);
    assert.equal(saved.pr.head, review.head);
    assert.ok(saved.receipts.some((r: any) => r.kind === "acceptance" && r.state === "success"));
    assert.doesNotMatch(JSON.stringify(status), /PRIVATE_|owner|github|off-demo|sha256|[\/]features/);
    assert.throws(() => capture(first));
    if (route === "supervised") {
      assert.equal(recordOffJourney(dir(), host, "owner", { ...review, policy: fingerprint("changed") }).engineering, "stale");
      images.installed.admin.digest = "sha256:" + fingerprint("changed");
      assert.equal(capture(dir()).engineering, "pending");
      const approved = images.reviewed.admin.digest;
      images.reviewed.admin.digest = images.installed.admin.digest;
      assert.equal(capture(dir()).engineering, "stale");
      images.reviewed.admin.digest = approved;
      images.installed = structuredClone(images.reviewed);
    }
    assert.equal(f.advance(), "recorded");
    f.result("success");
    assert.equal(importPrCI(f.source), "recorded");
    assert.equal(capture(dir()).engineering, "stale");
    if (route === "supervised") {
      // The regular #250 policy permits a tested merge. This pilot requires the head itself.
      assert.equal(recordOffJourney(dir(), host, "owner", { ...review, head: f.pr.head }).engineering, "pending");
    }
    assert.equal(fingerprint(privateJson(join(first, "engineering.json"))), fingerprint(saved));
  });
}
