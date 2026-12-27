import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs, { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { registerSession, registration, sessionKey } from "./agent-limits.ts";
import type { Config } from "./config.ts";
import { executionItem, runKey, saveRun, sessionReadable, type Run } from "./execution-scope.ts";
import { fingerprint } from "./security-action-events.ts";

const repo = "off/shared", issue = 7, project = "roads", extra = "former";
const item = () => ({ repo, issue, sessionId: randomUUID() });
function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-session-scope-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const cfg = { dataDir } as Config, root = join(dataDir, "execution-runs");
  function run(s: ReturnType<typeof item>, projects: string[], mode: Run["mode"] = "initial", prior?: Run) {
    const session = sessionKey(s.sessionId);
    if (!prior || prior.session !== session) registerSession(cfg, { repo, issue, owner: "operator", session: s.sessionId,
      ...(mode === "child" && { parent: parent.sessionId }) });
    const id = runKey(randomUUID());
    const row: Run = {
      id, session, mode, at: Date.now(), repo: fingerprint(repo), item: executionItem(repo, issue),
      project: fingerprint(project), principal: fingerprint("principal"), checkpoint: fingerprint("checkpoint"),
      authority: { actor: fingerprint("actor"), service: fingerprint("host"), projects: projects.map(fingerprint) },
      registration: fingerprint(registration(cfg, session)), correlation: prior?.correlation ?? fingerprint(id),
      plan: fingerprint("plan"), limits: [], attempt: id, ...(prior && { previous: prior.id }),
      steps: [{ route: "model", operation: "model", effect: id, request: id, basis: id }],
    };
    saveRun(cfg, row);
    return row;
  }
  const parent = item();
  return { cfg, root, parent, run };
}

test("#196 plain history requires no protected store, incomplete and conflicting registrations stay unconfirmed", t => {
  const { cfg, parent, run } = fixture(t);
  const check = () => sessionReadable(cfg, parent, project, [project]);
  assert.equal(check(), true);
  assert.deepEqual(readdirSync(cfg.dataDir), []);
  registerSession(cfg, { repo, issue, owner: "operator", session: parent.sessionId });
  assert.throws(check, /Session scope unavailable/);
  run(parent, [project]);
  assert.equal(check(), true);
  for (const patch of [{ issue: 8 }, { repo: "off/other" }])
    assert.throws(() => sessionReadable(cfg, { ...parent, ...patch }, project, [project]), /Session scope unavailable/);
  assert.equal(sessionReadable(cfg, parent, extra, [project, extra]), false);
});

test("#196 protected session requires every original grant through resume, restore and delegation", t => {
  const { cfg, parent, run } = fixture(t);
  const initial = run(parent, [project]);
  const resume = run(parent, [project, extra], "resume", initial);
  const restore = run(parent, [project], "restore", resume);
  const child = item();
  run(child, [project], "child", restore);
  for (const s of [parent, child]) {
    assert.equal(sessionReadable(cfg, s, project, [project]), false);
    assert.equal(sessionReadable(cfg, s, project, [project, extra]), true);
  }
  const retry = item();
  run(retry, [project], "retry", restore);
  assert.equal(sessionReadable(cfg, retry, project, [project]), true);
  assert.equal(sessionReadable(cfg, parent, project, [project]), false);
});

test("#196 read only the selected execution indexes and reject damaged activation data", t => {
  const { cfg, root, parent, run } = fixture(t);
  const initial = run(parent, [project]);
  const resumed = run(parent, [project], "resume", initial);
  const other = run(item(), [project]);
  const damage = (id: string) => writeFileSync(join(root, "live-" + id, "entry.json"), "PRIVATE");
  damage(other.id);
  const reads: string[] = [], list = fs.readdirSync;
  try {
    fs.readdirSync = ((path, options) => {
      reads.push(String(path));
      return list(path, options);
    }) as typeof list;
    syncBuiltinESMExports();
    assert.equal(sessionReadable(cfg, parent, project, [project]), true);
  } finally {
    fs.readdirSync = list;
    syncBuiltinESMExports();
  }
  assert.ok(reads.length > 0 && !reads.includes(root));
  assert.ok(!reads.some(path => path.includes(other.id)));
  assert.deepEqual(readdirSync(cfg.dataDir).sort(), ["agent-limits", "execution-runs"]);
  damage(resumed.id);
  assert.throws(() => sessionReadable(cfg, parent, project, [project]), /^Error: Session scope unavailable$/);
});
