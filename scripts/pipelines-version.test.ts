// One place for the factory-pipelines version (issue #67).
//
// conventions/pipelines-version holds the version new projects get, one line `vX.Y.Z`. No other file may
// name a concrete version of factory-pipelines as the current one; they say "the pinned version", read the
// file (`/init`, scripts/enable-operations.sh), use `$FACTORY_PIPELINES_VERSION` (job image) or write a
// placeholder (`<PIPELINES_VERSION>`, `{{PIPELINES_VERSION}}`, `vX.Y.Z`).
//
// Allowed: history, i.e. the version from which something exists. Write it as "since vX.Y.Z" (English) or
// "ab vX.Y.Z" (German), the word directly before the version, e.g. "CI (factory-pipelines since v0.4.0)
// skips …". Anything else is a current mention.
//
// What counts as a version of factory-pipelines (the rest of the repo names versions of other tools):
// - any `vX.Y` or `vX.Y.Z` on a line that says "pipelines" (any case), and `factory-pipelines-X.Y.Z`
//   (the folder of an unpacked release);
// - the current version from the file, wherever it appears.
// Test files (fixtures) and the exceptions below are not checked.
//
// Run: node --test scripts/pipelines-version.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const VERSION_FILE = "conventions/pipelines-version";

/** Paths (prefixes) that are not checked, each with its reason. */
const SKIP_PATHS: [string, string][] = [
  [VERSION_FILE, "the one place"],
  ["docs/proposals/", "historic proposals, they describe the plan at the time"],
];
/** Single lines that are not checked: [file, text on the line, reason]. */
const SKIP_LINES: [string, string, string][] = [
  ["docs/hostinger-vps-setup.md", "Kommentar `# v0.4.2`", "example of a SHA pin with version comment (could be `# vX.Y.Z`)"],
  ["admin/health.ts", "Vergleich zweier Versionen (v0.4.2", "example inputs of the version comparison"],
];

const VERSION = /(?<![\w.])v\d+\.\d+(?:\.\d+)?(?![\w.]*\d)/g;
const RELEASE_FOLDER = /factory-pipelines-\d+\.\d+\.\d+/g;
const HISTORIC = /\b(?:since|ab)\s+$/i;

/** Current mentions of a factory-pipelines version in one text: [line number, match]. */
export function currentMentions(text: string, current: string): [number, string][] {
  const found: [number, string][] = [];
  text.split("\n").forEach((line, i) => {
    const aboutPipelines = /pipelines/i.test(line);
    for (const m of line.matchAll(VERSION)) {
      if (HISTORIC.test(line.slice(0, m.index))) continue;
      if (aboutPipelines || m[0] === current) found.push([i + 1, m[0]]);
    }
    for (const m of line.matchAll(RELEASE_FOLDER)) found.push([i + 1, m[0]]);
  });
  return found;
}

function current(): string {
  return readFileSync(join(ROOT, VERSION_FILE), "utf8").trim();
}

function repoFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: ROOT, encoding: "utf8" });
  return [...new Set(out.split("\0").filter(Boolean))]
    .filter((f) => !/\.test\.(ts|mjs|js)$/.test(f))
    .filter((f) => !SKIP_PATHS.some(([p]) => f === p || (p.endsWith("/") && f.startsWith(p))));
}

test("conventions/pipelines-version holds exactly one version vX.Y.Z", () => {
  const raw = readFileSync(join(ROOT, VERSION_FILE), "utf8");
  assert.match(raw, /^v\d+\.\d+\.\d+\r?\n?$/, `${VERSION_FILE} must be one line like v1.2.3, is ${JSON.stringify(raw)}`);
});

test("no other file names a concrete factory-pipelines version as the current one", () => {
  const cur = current();
  const problems: string[] = [];
  for (const file of repoFiles()) {
    let text: string;
    try {
      text = readFileSync(join(ROOT, file), "utf8");
    } catch {
      continue; // deleted in the working tree, or not a regular file
    }
    if (text.includes("\0")) continue; // binary
    const lines = text.split("\n");
    for (const [n, match] of currentMentions(text, cur)) {
      if (SKIP_LINES.some(([f, part]) => f === file && lines[n - 1].includes(part))) continue;
      problems.push(`${file}:${n}: ${match}`);
    }
  }
  assert.deepEqual(problems, [],
    `Name the version only in ${VERSION_FILE}. Elsewhere say "the pinned version" or use a placeholder; ` +
    `history is written "since vX.Y.Z" / "ab vX.Y.Z" (see the comment at the top of this test).\n` + problems.join("\n"));
});

test("the pattern tells current mentions from history and other tools", () => {
  const cur = "v0.4.2";
  const flagged = (s: string) => currentMentions(s, cur).map(([, m]) => m);
  // current mentions
  assert.deepEqual(flagged("factory-pipelines v0.4.0 deploys all three tiers"), ["v0.4.0"]);
  assert.deepEqual(flagged("uses: thorsten-reitz/factory-pipelines/.github/workflows/delivery.yml@v0.4.0"), ["v0.4.0"]);
  assert.deepEqual(flagged("REPO=\"\"; PIPELINES=v0.3.1"), ["v0.3.1"]);
  assert.deepEqual(flagged("Noch nicht in factory-pipelines (Stand v0.4)"), ["v0.4"]);
  assert.deepEqual(flagged("stellen beim Wechsel auf v0.4.2 um"), ["v0.4.2"], "the current version needs no context");
  assert.deepEqual(flagged("tar -xz && /opt/factory-pipelines-0.4.2/host/install.sh"), ["factory-pipelines-0.4.2"]);
  assert.deepEqual(flagged("factory-pipelines since v0.4.0, and v0.4.2 now"), ["v0.4.2"]);
  // history and placeholders
  assert.deepEqual(flagged("CI (factory-pipelines since v0.4.0) skips checks"), []);
  assert.deepEqual(flagged("Die Checks von factory-pipelines (ab v0.3.1) richten das JDK ein"), []);
  assert.deepEqual(flagged("| Vorlagen in factory-pipelines | ab v0.2 |"), []);
  assert.deepEqual(flagged("factory-pipelines/<PIPELINES_VERSION>/schema and {{PIPELINES_VERSION}}, vX.Y.Z"), []);
  assert.deepEqual(flagged("factory-pipelines/v0/schema/delivery.schema.json"), [], "floating major tag");
  // other tools
  assert.deepEqual(flagged("FROM mcr.microsoft.com/playwright:v1.65.0-noble"), []);
  assert.deepEqual(flagged("image: prom/prometheus:v3.2.1"), []);
});
