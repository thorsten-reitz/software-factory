// Isolated OFF history, created before either delivery contribution exists.
// Use the runner's normal session and attempt writers without launching work.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SessionStore, type Session } from "../runner/sessions.ts";

export function sessionFixture(dataDir: string, r: string, s: string) {
  const store = new SessionStore(dataDir);
  const settings = { driver: "claude-code", model: "OFF_PRIVATE_MODEL", effort: "default" };
  const now = () => new Date().toISOString();
  function finish(session: Session, outcome: "interrupted" | "failed" | "completed") {
    const { sessionId, attempts } = session;
    const attempt = "OFF_PRIVATE_ATTEMPT_" + (attempts.length + 1);
    store.recordAttempt(sessionId, {
      schemaVersion: 1, sessionId, attempt, continues: attempts.at(-1), outcome: "running",
      startedAt: now(), imageDigest: "sha256:" + "a".repeat(64), cliVersion: "1.0", nativeId: "OFF_PRIVATE_NATIVE",
    }, "OFF_PRIVATE_PROMPT");
    store.finishAttempt(sessionId, attempt, outcome, now());
    return store.update(sessionId, { status: outcome === "interrupted" ? "paused" : outcome });
  }

  const build = store.create({ ...settings, repo: r, issue: 7, phase: "build", role: "builder", originalMode: "new" },
    "OFF_PRIVATE_TASK");
  finish(build, "interrupted");
  const road = finish(store.update(build.sessionId, { status: "active" }), "completed");
  const dir = store.path(road.sessionId);
  mkdirSync(join(dir, "native"));
  writeFileSync(join(dir, "native", "conversation.jsonl"), '"OFF_PRIVATE_TRANSCRIPT"\n');
  writeFileSync(join(dir, "evidence", "scenarios.md"), "OFF_PRIVATE_SCENARIOS");

  const check = { ...settings, repo: s, issue: 7, phase: "check", role: "checker" } as const;
  const parent = finish(store.create({ ...check, originalMode: "new" }, "OFF_PRIVATE_TASK"), "failed");
  const retry = finish(store.create({ ...check, originalMode: "retry", parentSessionId: parent.sessionId },
    "OFF_PRIVATE_TASK"), "completed");
  const unassigned = finish(store.create({ ...check, repo: r, issue: 4, originalMode: "new" },
    "OFF_PRIVATE_UNASSIGNED"), "completed");
  return { store, road, parent, retry, unassigned };
}
