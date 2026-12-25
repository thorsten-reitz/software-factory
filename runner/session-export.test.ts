import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { test, type TestContext } from "node:test";
import type { Config, Phase } from "./config.ts";
import { buildPrompt } from "./prompt.ts";
import { ExportError, prepareSessionExport } from "./session-export.ts";
import { render } from "./session-history.ts";
import { eligibleFor, SessionStore } from "./sessions.ts";

const repo = "off/off-evaluator", head = "a".repeat(40), pr = "https://github.com/" + repo + "/pull/157";
const title = "Trust policy evaluation";
const at = "2026-01-02T10:00:00.000Z", end = "2026-01-02T10:30:00.000Z";
const put = (dir: string, file: string, value: unknown) =>
  writeFileSync(join(dir, file), typeof value === "string" ? value : JSON.stringify(value));

function fixture(t: TestContext, phase: Phase = "build", task = "# " + title + "\n\nAssess the policy. Zürich.", source = repo) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-export-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = new SessionStore(dataDir);
  const rules = { enabled: true, prompts: true, evidence: true };
  const cfg = { dataDir, repos: [source], sessionExports: { [source]: rules }, workflow: "starter-kit" } as Config;
  const issue = { number: 142, title, labels: [], body: "Assess the policy.", url: "https://github.com/" + source + "/issues/142",
    comments: [{ body: "PRIVATE_COMMENT", author: { login: "human" }, createdAt: at }] };
  const { sessionId: id } = store.create({ repo: source, issue: 142, phase, role: "builder", originalMode: "new",
    driver: "claude-code", model: "opus", effort: "high" }, task);
  const root = store.path(id), dir = join(root, "attempts", "last");
  for (const attempt of ["first", "last"]) {
    const last = attempt === "last";
    store.recordAttempt(id, { schemaVersion: 1, sessionId: id, attempt, continues: last ? "first" : undefined,
      cliVersion: "PRIVATE-cli", imageDigest: "sha256:" + "b".repeat(64), nativeId: "PRIVATE-native",
      startedAt: at, outcome: "running" }, buildPrompt(cfg, source, issue, phase, "new", undefined, undefined, "en", last));
    store.finishAttempt(id, attempt, last ? "completed" : "interrupted", last ? end : at);
  }
  const s = store.update(id, { status: "completed", headSha: head, branch: "PRIVATE_branch" });
  const report = { attempt: "last", phase, status: "accepting", summary: "Published policy evaluation.",
    assumptions: ["Keep the existing vocabulary."], internal: "PRIVATE_DATA" };
  const facts = { reason: "PRIVATE_REASON", pr, buildCheck: { sha: head, result: "passed", at: end } };
  if (phase === "build" && source === repo) {
    put(dir, "facts.json", facts);
    put(dir, "report.json", report);
  }
  const run = (selection = {}) => prepareSessionExport(cfg, id, selection);
  const evidence = { sha: head, ok: true, results: [{ name: "unit tests", exit: 0, cmd: "PRIVATE_CMD", tail: "PRIVATE_LOG" }] };
  return { run, issue, cfg, rules, store, s, id, root, dir, facts, report, evidence };
}

test("#111 deterministic standalone export survives cleanup and never republishes derived private notes", t => {
  const { store, id, issue, s, root, dir, run } = fixture(t);
  for (const d of ["workspace", "native", "scenarios", "attempts/last/work"]) {
    mkdirSync(join(root, d));
    put(root, d + "/hidden", "PRIVATE_DATA");
  }
  put(dir, "handover.md", "## Completed\nPRIVATE_REASONING\n## Decisions\nSCENARIO_MARKER");
  render(store, s);
  assert.match(readFileSync(join(root, "SESSION.md"), "utf8"), /PRIVATE_REASONING/);
  assert.match(readFileSync(join(root, "decisions.md"), "utf8"), /SCENARIO_MARKER/);
  const first = run(), { preview, files } = first;
  assert.equal(preview.path, "sessions/off-evaluator/142-trust-policy-evaluation/build-" + id);
  assert.match(preview.overview, /Published policy evaluation/);
  assert.ok(preview.overview.includes(pr) && preview.overview.includes("/commit/" + head));
  assert.match(preview.overview, /interrupted[\s\S]*completed/);
  assert.match(preview.overview, /opus/);
  assert.match(preview.overview, /Runner build check: \*\*passed/);
  assert.deepEqual(preview.files, files.map(f => ({ path: f.path, bytes: Buffer.byteLength(f.content) })));
  assert.equal(preview.digest, "sha256:" + createHash("sha256").update(JSON.stringify(files.map(f => [f.path, f.content]))).digest("hex"));
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE_|PRIVATE-|SCENARIO_MARKER|nativeId|imageDigest|taskDigest|localDays|pendingBackup|# Assignment/);
  issue.title = "A subsequent GitHub edit";
  store.pruneRecoverable(id);
  store.update(id, { preserve: true, pendingBackup: true });
  assert.deepEqual(run(), first);
  assert.ok(store.load(id).pendingBackup);
  assert.ok(!existsSync(join(root, ".writing")));
  rmSync(root, { recursive: true });
  const bundle = new Map(files.map(f => [f.path, f.content]));
  const read = (name: string) => bundle.get(preview.path + "/" + name)!;
  assert.equal(read("README.md"), preview.overview);
  assert.match(read("task.md"), /Zürich/);
  assert.match(read("decisions.md"), /Keep the existing vocabulary/);
  assert.equal(JSON.parse(read("session.json")).attempts.length, 2);
  for (const { path, content } of files) {
    assert.ok(path.startsWith(preview.path + "/"));
    for (const [, link] of content.matchAll(/\]\(([^)]+)\)/g)) {
      if (link.startsWith("https://github.com/" + repo + "/")) continue;
      assert.ok(bundle.has(posix.join(posix.dirname(path), link)), link);
    }
  }
});

test("#111 explicit selection and independent host grants control build instructions and verified checks", t => {
  const { rules, root, run, evidence, dir, facts, report } = fixture(t);
  const extra = { prompts: true, evidence: true };
  assert.ok(run(extra).preview.diagnostics.some(d => /unavailable/.test(d)));
  put(root, "evidence/verify.json", evidence);
  put(root, "evidence/verify.md", "PRIVATE_LOG");
  const full = run(extra);
  assert.match(JSON.stringify(full), /# Assignment/);
  assert.match(JSON.stringify(full), /Follow the factory playbook/);
  assert.match(JSON.stringify(full), /unit tests/);
  assert.doesNotMatch(JSON.stringify(full), /PRIVATE|\/factory\/workflows|\/work\/repo|## History/);
  assert.deepEqual(run(extra), full);
  const base = run();
  assert.doesNotMatch(JSON.stringify(base), /unit tests|# Assignment/);
  assert.notEqual(full.preview.digest, base.preview.digest);
  put(dir, "report.json", { ...report, summary: "Updated summary" });
  assert.notEqual(base.preview.digest, run().preview.digest);
  put(root, "evidence/verify.json", { ...evidence, sha: "b".repeat(40) });
  assert.throws(() => run(extra), /does not match/);
  put(dir, "facts.json", { ...facts, buildCheck: { result: "failed", sha: head } });
  assert.match(run(extra).preview.overview, /Runner build check: \*\*failed/);
  assert.doesNotMatch(JSON.stringify(run(extra)), /unit tests/);
  rules.prompts = rules.evidence = false;
  assert.throws(() => run({ prompts: true }), /approval/);
  assert.throws(() => run({ evidence: true }), /approval/);
  assert.ok(!eligibleFor("export", "prompt"));
  assert.ok(!eligibleFor("export", "summary", ["prompt"], { phase: "build", prompts: true }));
  assert.ok(!eligibleFor("export", "prompt", ["scenarios"], { phase: "build", prompts: true }));
});

test("#111 check and acceptance free text stays private even with every optional grant", t => {
  for (const phase of ["check", "accept"] as const) {
    const { root, dir, run, report } = fixture(t, phase);
    for (const f of ["SESSION.md", "decisions.md"]) put(root, f, "# Decisions\nPRIVATE notes");
    put(dir, "report.json", { ...report, summary: "SCENARIO_MARKER" });
    put(dir, "prompt.md", "PRIVATE prompt");
    assert.doesNotMatch(JSON.stringify(run()), /PRIVATE|SCENARIO_MARKER/);
    assert.match(run().preview.overview, /No runner-confirmed verification/);
    assert.throws(() => run({ prompts: true }), /approval/);
    assert.throws(() => run({ evidence: true }), /approval/);
  }
});

test("#111 safe paths for multiple owners, non-Latin and hostile titles", t => {
  const name = "# [題名](https://example.org/) ![⚠](image)\n\n~~~\n<a href='page'>link</a>";
  const a = fixture(t, "build", name), b = fixture(t, "build", name, "other/off-evaluator");
  assert.notEqual(a.run().preview.path, b.run().preview.path);
  for (const f of [a, b]) {
    const { preview, files } = f.run();
    assert.match(preview.path, /^sessions\/off-evaluator\/142-[a-z0-9-]+\/build-[a-f0-9-]{36}$/);
    assert.ok(files.every(x => !x.path.includes("..") && !x.path.includes("\\")));
    assert.doesNotMatch(preview.overview, /^\[題名\]/m);
    assert.ok(preview.overview.includes(f.s.repo));
  }
  assert.match(fixture(t, "build", "# 題名").run().preview.path, /142-issue\//);
  assert.match(fixture(t, "build", "# " + "A".repeat(600)).run().preview.path, /142-a{64}\//);
  assert.match(fixture(t, "build", "# Basic authentication for private repositories").run().preview.path, /private-repositories/);
});

test("#111 unsafe content cannot leak via paths, summaries, selected files, metadata or errors", t => {
  const { root, dir, facts, report, run } = fixture(t);
  const refuse = (fn: () => unknown) => assert.throws(fn, (e: Error) => {
    assert.ok(e instanceof ExportError);
    assert.doesNotMatch(e.message, /PRIVATE|secret-value|SCENARIO_MARKER|outside|[a-z]:\\|\/tmp\//i);
    return true;
  });
  for (const value of ["token=secret-value", "PRIVATE_NOTES", "_PRIVATE_ISSUE", "SCENARIO_MARKER", "file:///etc/passwd",
    "TMPDIR=C:\\Users\\outside", "path:/etc/factory/key", "AUTH=/root/secrets.env", "sk-" + "a".repeat(25), "/var/lib/software-factory/secret",
    "<think>outside</think>", "[outside](javascript:alert(1))", "../../outside", "x\u202ey"]) {
    put(dir, "report.json", { ...report, summary: value });
    refuse(run);
  }
  put(dir, "report.json", report);
  for (const bad of [pr + "/../pull/1", "https://example.com/pull/12", pr + "?secret=secret-value", "javascript:outside"]) {
    put(dir, "facts.json", { ...facts, pr: bad });
    refuse(run);
  }
  put(dir, "facts.json", facts);
  put(root, "decisions.md", "# Decisions\nKeep the parser API.");
  assert.match(JSON.stringify(run()), /Keep the parser API/);
  put(root, "decisions.md", "# Decisions\nPRIVATE_NOTES");
  refuse(run);
  put(root, "decisions.md", "# Decisions\n");
  put(dir, "prompt.md", "API_KEY=secret-value");
  run();
  refuse(() => run({ prompts: true }));
  put(dir, "facts.json", "{PRIVATE_BROKEN_INPUT");
  refuse(run);
  refuse(fixture(t, "build", "# ../../outside").run);
  refuse(fixture(t, "build", "# Correct title\n\npassword=secret-value").run);
});

test("#111 known key formats, host paths inside Markdown and private tags block the export", t => {
  const { dir, report, run } = fixture(t);
  const attempt = (summary: string) => {
    put(dir, "report.json", { ...report, summary });
    return run;
  };
  // Assembled here, so that no scanner mistakes this file for a leak.
  const body = "a1B2c3D4e5".repeat(4), upper = "A1B2C3D4E5".repeat(4), hex = "0a1b2c3d".repeat(4);
  const keys = [["sk_", "live_", body], ["rk_", "live_", body], ["wh", "sec_", body], ["AI", "za", body], ["gl", "pat-", body],
    ["np", "m_", body], ["h", "f_", body], ["AS", "IA", upper.slice(0, 16)], ["AGE-", "SECRET-KEY-1", upper],
    ["SG", ".", body, ".", body], ["st", ".", hex, ".", hex, ".", hex]].map(parts => parts.join(""));
  const values = ["passwd=", "pwd: ", "passphrase: ", "Passwort: ", "Kennwort="].map(name => name + "hunter22222");
  const paths = ["**/var/lib/software-factory/state**", "_/etc/software-factory/config.json_", "|/opt/software-factory|",
    "a,/home/operator/notes", "<code>/root/notes</code>", "\u201e/srv/data\u201c", "x;/tmp", "**C:\\notes**", "**~/notes**"];
  const tags = ["<thinking>", "</thinking>", "<" + "antml:thinking>"];
  for (const value of [...keys, ...values, "Cookie: session=" + hex, ...paths, ...tags])
    assert.throws(attempt("Changed the parser. " + value + " Done."), /Export blocked/, value);
  // Similar everyday text stays exportable.
  for (const value of ["Set the password in the vault", "docs/etc/notes.md", "src/home/index.ts", "npm_config_registry", "the pwd command",
    "cookie banner: declined", "a thinking step", "{host}/etc", "https://example.org/home/start"])
    assert.ok(attempt("Changed the parser. " + value + " Done.")().files.length, value);
});

test("#111 API routes are not host paths, while folders of a server or job stay private", t => {
  const { dir, report, run } = fixture(t);
  const attempt = (summary: string) => {
    put(dir, "report.json", { ...report, summary });
    return run;
  };
  for (const value of ["`GET /v1/reports`", "POST /v1/reports/search", "(/artifacts/sha256/{hex})", "/users/42/roles", "/home", "/data", "/factory resume"])
    assert.ok(attempt("Added " + value + " to the API.")().preview.overview.includes("Added"), value);
  for (const value of ["/var/lib/x", "/home/operator/x", "`/Users/operator/x`", "/data/state/x", "/work/repo/x", "/scenarios/scenarios.md", "/media/usb/x",
    "/usr/local/bin/x", "/opt", "D:/dev/x", "\\\\nas\\share", "../x"])
    assert.throws(attempt("Read " + value + " first."), /Export blocked: host path in the builder summary\./, value);
});

test("#111 a refusal names the rule, the source and the line, never the matched text", t => {
  const message = (run: () => unknown) => {
    try { run(); } catch (e) { return (e as Error).message; }
    return assert.fail("Not refused");
  };
  const after = ". Review the source before sharing it.";
  assert.equal(message(fixture(t, "build", "# Title\r\n\r\nFirst line\r\n\r\n/etc/hosts and token=secret-value").run),
    "Export blocked: possible credential in task.md, line 5" + after);
  assert.equal(message(fixture(t, "build", "# Title\n\nText\n/etc/hosts").run), "Export blocked: host path in task.md, line 4" + after);
  assert.equal(message(fixture(t, "build", "# Title\n\nhttp://name:" + "secret-value@host").run), "Export blocked: unsafe link in task.md, line 3" + after);
  assert.equal(message(fixture(t, "build", "# Read ~/notes").run), "Export blocked: host path in the task title" + after);
  const { dir, report, run } = fixture(t);
  put(dir, "report.json", { ...report, assumptions: ["Fine", "See javascript:outside"] });
  assert.equal(message(run), "Export blocked: unsafe link in the builder assumptions, line 2" + after);
  // Only the scan shared with the archives and the runner's redaction know a GitHub token.
  put(dir, "report.json", { ...report, summary: "One\n\ngithub" + "_pat_" + "a1".repeat(12) });
  assert.equal(message(run), "Export blocked: possible credential in the builder summary, line 3" + after);
  put(dir, "report.json", { ...report, summary: "One\u200bword" });
  assert.equal(message(run), "Export blocked: hidden or control character in the builder summary" + after);
  put(dir, "report.json", report);
  put(dir, "prompt.md", "# Assignment\n\nRead /srv/data");
  assert.equal(message(() => run({ prompts: true })), "Export blocked: host path in the build instructions of attempt 2, line 3" + after);
});

test("#111 the export says how the run ended without publishing a private report", t => {
  const expected = {
    check: [["approved", {}, "approved", "approved"], ["waiting", {}, "waiting", "approved, waiting for other issues"],
      ["question", {}, "question", "ended with a question"], ["rejected", {}, "rejected", "rejected"]],
    build: [["accepting", {}, "built", "built"], ["review", {}, "updated", "branch updated"], ["question", {}, "question", "ended with a question"]],
    accept: [["review", {}, "passed", "passed"], ["review", { unresolved: true }, "unresolved", "unresolved, left to a human"],
      ["working", {}, "rework", "returned for rework"], ["working", { update: true }, "passed", "passed"], ["question", {}, "question", "ended with a question"]],
  } as const;
  for (const phase of ["check", "build", "accept"] as const) {
    const { dir, run, report, facts } = fixture(t, phase);
    const shown = (value: object) => {
      put(dir, "report.json", { ...report, summary: "SUMMARY_TEXT", question: "PRIVATE_QUESTION", ...value });
      const { preview, files } = run(), read = (name: string) => files.find(f => f.path.endsWith("/" + name))!.content;
      assert.doesNotMatch(JSON.stringify(files), /PRIVATE/);
      if (phase !== "build") assert.doesNotMatch(JSON.stringify(files), /SUMMARY/);
      return { result: JSON.parse(read("session.json")).result, overview: preview.overview, attempt: read("attempts/02.md"), first: read("attempts/01.md") };
    };
    for (const [status, extra, result, text] of expected[phase]) {
      const got = shown({ status, ...extra });
      assert.equal(got.result, result);
      assert.ok(got.overview.includes("**" + phase + " · " + text + "**") && got.overview.includes("| completed · " + text + " |"), got.overview);
      assert.ok(got.attempt.includes("**completed · " + text + "**") && got.first.includes("**interrupted**"));
    }
    // Unknown words, another attempt or another phase never reach the page.
    for (const bad of [{ status: "constructor" }, { status: "PRIVATE_STATUS" }, { status: ["approved"] }, { attempt: "first", status: "question" }, { phase: "other", status: "question" }]) {
      const got = shown(bad);
      assert.equal(got.result, undefined);
      assert.ok(got.overview.includes("**" + phase + " · completed**"));
    }
    if (phase === "build") {
      put(dir, "facts.json", { ...facts, buildCheck: { result: "reverify", sha: head } });
      assert.equal(shown({ status: "accepting" }).result, "reverify");
      put(dir, "facts.json", { ...facts, buildCheck: { result: "failed", sha: head } });
      assert.equal(shown({ status: "accepting" }).result, undefined);
    }
  }
});

test("#111 titles and reports wrap as plain text, and long lines of a document are broken between words", t => {
  const long = "word ".repeat(60).trim();
  const task = ["# PROJ-3: Import [recipes] #7", "", long, "", "- [ ] " + long, "", "\u0060\u0060\u0060json", "{ \"key\": \"" + long + "\" }", "\u0060\u0060\u0060", "", long, "", "x".repeat(200)].join("\r\n");
  const { dir, report, run } = fixture(t, "build", task);
  put(dir, "report.json", { ...report, summary: "Added <b>a_b</b> & `code <i>`: see (https://example.org).\n1. first\n\n# not a *heading*, a stray ` and C:x \\d for @owner, $x$ :tada:",
    assumptions: ["- [Keep](https://example.org)", "Second\n> one"] });
  // Escaping must not turn harmless text into something the final check takes for a path.
  const summary = "**Option B:** keep it, **a:**_b_ and paths without `.`/`..`, see ..*, ~*x* or [c]:[d]";
  const { preview, files } = run(), read = (name: string) => files.find(f => f.path.endsWith("/" + name))!.content;
  put(dir, "report.json", { ...report, summary });
  assert.ok(run().preview.overview.includes("> \\*\\*Option B:\\*\\* keep it"));
  assert.ok(preview.overview.startsWith("# PROJ-3: Import \\[recipes\\] \\#7\n\n[off/off-evaluator#142]"));
  assert.ok(preview.overview.includes("\n> Added \\<b\\>a\\_b\\</b\\> \\& `code <i>`: see (`https://example.org`).  \n> 1\\. first\n>\n" +
    "> \\# not a \\*heading\\*, a stray \\` and C:x &#92;d for `@owner`, `$x$` `:tada`:\n"), preview.overview);
  assert.ok(read("decisions.md").endsWith("\n- \\- \\[`Keep](https://example.org`)\n- Second \\> one\n"), read("decisions.md"));
  const lines = read("task.md").split("\n");
  assert.deepEqual(lines.slice(0, 5), ["# Task snapshot", "", "    # PROJ-3: Import [recipes] #7", "", "    " + "word ".repeat(18).trim()]);
  assert.ok(lines.includes("    - [ ] " + "word ".repeat(17).trim()) && lines.includes("          " + "word ".repeat(17).trim()));
  // Code and unbreakable words keep their line. Everything else fits, and no word is lost.
  assert.deepEqual(lines.filter(line => line.length > 94).map(line => line.slice(4, 14)), ['{ "key": "', "x".repeat(10)]);
  assert.equal(read("task.md").replace(/\s+/g, " "), "# Task snapshot " + task.replace(/\s+/g, " ") + " ");
  assert.ok(lines.every(line => !line || line.startsWith("    ") || line === "# Task snapshot"));
  // Rendering stays linear, so an odd report cannot hold the session's writer lock for long.
  for (const odd of ["`" + "word ".repeat(36_000), "$" + ",".repeat(180_000) + "x"]) {
    put(dir, "report.json", { ...report, summary: odd });
    const start = performance.now();
    run();
    assert.ok(performance.now() - start < 3000);
  }
});

test("#111 verified checks keep any single-line name a project can choose", t => {
  const { root, run, evidence } = fixture(t);
  const save = (...names: unknown[]) => put(root, "evidence/verify.json", { ...evidence, results: names.map(name => ({ name, exit: 0 })) });
  const names = ["e2e (chromium)", "build & test", "unit/api", "check #1", "[lint] <strict>", "@scope/pkg: test"];
  save(...names);
  const text = run({ evidence: true }).files.find(f => f.path.endsWith("/verification.md"))!.content;
  for (const name of names) assert.ok(text.includes("\n- `" + name + "` · exit 0"), name);
  for (const bad of ["", " ", "a`b", "a\nb", "x".repeat(101), 7, "token=secret-value"]) {
    save(bad);
    assert.throws(() => run({ evidence: true }), ExportError, String(bad));
  }
});

test("#111 block incomplete sessions, wrong policy, locks, linked inputs and damaged records", t => {
  const { root, cfg, store, dir, s, id, run } = fixture(t);
  assert.throws(() => prepareSessionExport({ ...cfg, sessionExports: undefined }, id), /disabled/);
  assert.throws(() => prepareSessionExport({ ...cfg, repos: [] }, id), /disabled/);
  assert.throws(() => prepareSessionExport(cfg, "../" + id), ExportError);
  assert.throws(() => run({ prompts: "true" }), /selection/);
  assert.throws(() => store.withSnapshot(id, run), ExportError);
  for (const status of ["active", "paused", "stopped", "failed"] as const) {
    store.update(id, { status });
    assert.throws(run, /completed/);
  }
  store.update(id, { status: "completed" });
  store.markQuarantined(id, "PRIVATE_REASON");
  assert.throws(run, /quarantined/);
  store.releaseQuarantine(id);
  const attempt = JSON.parse(readFileSync(join(dir, "attempt.json"), "utf8"));
  put(dir, "attempt.json", { ...attempt, outcome: "running", endedAt: undefined });
  assert.throws(run, /Incomplete/);
  put(dir, "attempt.json", attempt);
  linkSync(join(dir, "facts.json"), join(dir, "extra"));
  assert.throws(run, ExportError);
  rmSync(join(dir, "extra"));
  renameSync(join(root, "evidence"), join(root, "other"));
  symlinkSync(join(root, "other"), join(root, "evidence"), "junction");
  assert.throws(() => run({ evidence: true }), ExportError);
  assert.ok(!existsSync(join(root, ".writing")));
  put(root, "session.json", { ...s, driver: "PRIVATE_driver" });
  assert.throws(run, /internal factory text in the generated README\.md, line \d+\./);
  put(root, "session.json", s);
  put(root, "task.md", "Changed original");
  assert.throws(run, ExportError);
});
