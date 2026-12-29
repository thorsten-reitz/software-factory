import assert from "node:assert/strict";
import { test } from "node:test";
import type { Config } from "./config.ts";
import { legacyDowngrade, legacyImages, supervisedImages } from "./supervised-compatibility.ts";
import { imageFixture } from "./supervised-compatibility-fixture.ts";

test("#251 every installed component must match its reviewed release, digest and reporting protocol", () => {
  const initial = supervisedImages(imageFixture());
  assert.match(initial!, /^[a-f0-9]{64}$/);
  assert.equal(supervisedImages(undefined), undefined);
  for (const tag of ["v0.6.0", "v0.8.0", "main", "v0.7.0-rc", "latest"])
    assert.equal(supervisedImages(imageFixture(tag)), undefined);
  for (const role of ["runner", "admin", "job"] as const) {
    for (const mutation of [{ version: "v0.7.1" }, { commit: "a".repeat(40) }, { protocol: "2" },
        { digest: "sha256:" + "0".repeat(64) }, { tag: "latest" }]) {
      const images = imageFixture();
      Object.assign(images.installed[role], mutation);
      assert.equal(supervisedImages(images), undefined);
    }
    const images = imageFixture();
    images.installed[role].digest = images.reviewed[role].digest = "sha256:" + "a".repeat(64);
    const updated = supervisedImages(images);
    assert.ok(updated && updated !== initial);
    images.installed[role].digest = images.reviewed[role].digest = "latest";
    assert.equal(supervisedImages(images), undefined);
  }
  for (const field of [{ commit: "abcdeff" }, { protocol: "unknown" }]) {
    const images = imageFixture();
    for (const set of [images.installed, images.reviewed])
      for (const component of Object.values(set)) Object.assign(component, field);
    assert.equal(supervisedImages(images), undefined);
  }
});

for (const [version,commit] of [
  ["v0.6.0","045135e8f873ebed730db1c51a203941be633676"],
  ["v0.6.2","f3f9737eba668dcafdd0d2ab86b42593ddfa0278"],
]) test("#251 #287 " + version + " requires pinned images and a separate enforceable hold for every protected repository", () => {
  const repo = "private-demo/network";
  const cfg = { repos: [repo], dataDir: "unused", paused: { [repo]: {} },
    securityProfiles: { mode: "foss", requiredSources: { "private-demo": "mandatory" } } } as Config;
  const images = imageFixture(version);
  assert.equal(images.reviewed.runner.commit,commit);
  assert.ok(legacyImages(images));
  assert.equal(supervisedImages(images),undefined);
  assert.equal(legacyImages(imageFixture("v0.6.1")),undefined);
  for (const role of ["runner","admin","job"] as const) {
    for (const change of [{version:"main"},{commit:"a".repeat(40)},{protocol:"2"},{digest:"sha256:"+"a".repeat(64)}]) {
      const mixed = structuredClone(images);
      Object.assign(mixed.installed[role],change);
      assert.equal(legacyImages(mixed),undefined);
    }
  }
  const unreviewed = structuredClone(images);
  for (const set of [unreviewed.installed,unreviewed.reviewed])
    for (const c of Object.values(set)) c.commit = "0".repeat(40);
  assert.equal(legacyImages(unreviewed),undefined);
  assert.ok(legacyDowngrade(cfg, repo, images));
  assert.equal(legacyDowngrade(cfg, repo, imageFixture()), false);
  assert.equal(legacyDowngrade({ ...cfg, paused: {} }, repo, images), false);
  assert.equal(legacyDowngrade({ ...cfg, enforcePolicies: false }, repo, images), false);
  assert.equal(legacyDowngrade(cfg, "private-demo/other", images), false);
  images.installed.admin = imageFixture().installed.admin;
  assert.equal(legacyDowngrade(cfg, repo, images), false);
});
