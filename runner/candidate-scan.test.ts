import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { candidateScannerRevision, scanCandidate } from "./candidate-scan.ts";
import { digest } from "./security-manifest.ts";

function host(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-scan-"));
  const { FACTORY_GITLEAKS: path, FACTORY_GITLEAKS_SHA256: pin } = process.env;
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    if (path) process.env.FACTORY_GITLEAKS = path;
    else delete process.env.FACTORY_GITLEAKS;
    if (pin) process.env.FACTORY_GITLEAKS_SHA256 = pin;
    else delete process.env.FACTORY_GITLEAKS_SHA256;
  });
  writeFileSync(join(root, "roads.cjs"), "module.exports = [1, 2];");
  return root;
}

test("#246 no fallback for an absent or unpinned candidate scanner", t => {
  const root = host(t);
  delete process.env.FACTORY_GITLEAKS_SHA256;
  assert.equal(candidateScannerRevision(), undefined);
  assert.equal(scanCandidate(root, () => true).status, "unavailable");
  process.env.FACTORY_GITLEAKS_SHA256 = "a".repeat(64);
  process.env.FACTORY_GITLEAKS = join(root, "absent");
  assert.equal(scanCandidate(root, () => true).status, "unavailable");
});

test("#246 a zero exit without the scanner's observed report cannot verify a candidate", {
  skip: process.platform !== "linux" && "pending Linux scanner protocol check",
}, t => {
  const root = host(t), tools = mkdtempSync(join(tmpdir(), "sf-scan-protocol-"));
  t.after(() => rmSync(tools, { recursive: true, force: true }));
  const path = join(tools, "incomplete");
  const script = '#!/bin/sh\nif [ "$1" = version ]; then echo 8.30.0; else echo "scanned ~24 bytes in 1ms, no leaks found" >&2; fi\n';
  writeFileSync(path, script, { mode: 0o700 });
  process.env.FACTORY_GITLEAKS = path;
  process.env.FACTORY_GITLEAKS_SHA256 = digest(script);
  assert.equal(scanCandidate(root, () => true).status, "unavailable");
});

test("#246 the pinned Gitleaks scanner observes all approved files and rejects inline exemptions", {
  skip: process.env.FACTORY_DOCKER_TEST !== "1" && "pending Linux Gitleaks exercise",
}, t => {
  const root = host(t), revision = candidateScannerRevision();
  assert.ok(revision);
  assert.match(readFileSync(new URL("../image/Dockerfile", import.meta.url), "utf8"), /^ARG GITLEAKS_VERSION=8\.30\.0$/m);
  assert.deepEqual(scanCandidate(root, () => true), { status: "passed", revision });
  assert.equal(scanCandidate(root, () => false).status, "unavailable");
  writeFileSync(join(root, "package-lock.json"), "{}");
  assert.equal(scanCandidate(root, () => true).status, "unavailable");
  rmSync(join(root, "package-lock.json"));
  const value = "xoxb-" + "123456789012-1234567890123-ABcDefGhIJKlMNopQRstUVwx";
  writeFileSync(join(root, "roads.cjs"), 'const slack = "' + value + '"; // gitleaks:' + 'allow\n');
  assert.deepEqual(scanCandidate(root, () => true), { status: "failed", revision });
  writeFileSync(join(root, ".gitleaksignore"), "untrusted\n");
  assert.equal(scanCandidate(root, () => true).status, "unavailable");
  rmSync(join(root, ".gitleaksignore"));
  process.env.FACTORY_GITLEAKS_SHA256 = "0".repeat(64);
  assert.notEqual(candidateScannerRevision(), revision);
  assert.equal(scanCandidate(root, () => true).status, "unavailable");
});
