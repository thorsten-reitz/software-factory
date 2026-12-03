// Tests für die Admin-Seite. Ausführen: node --test admin/main.test.ts (Node 22.6+; ohne systemd, Docker, GitHub)

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../runner/main.ts";

// ---------- Simulierte Befehle (Bun.spawn) ----------

type Call = { cmd: string[] };
const calls: Call[] = [];
/** Laufende Factory-Container: Name → [repo, issue, phase] */
let containers: Record<string, [string, number, string]> = {};
let improveRunning = false;
let systemctlShow = "ActiveState=active\nSubState=running\nNRestarts=0\nExecMainStatus=0\nActiveEnterTimestamp=Mon 2026-12-01 10:00:00 UTC\n";
let journal = "";
let issueList: Record<string, unknown[]> = {};
let dockerDown = false;
const streamOf = (s: string) => new Blob([s]).stream();
(globalThis as any).Bun = {
  spawn(cmd: string[]) {
    calls.push({ cmd });
    let out = "";
    let code = 0;
    const [bin, a1, a2] = cmd;
    if (bin === "docker" && dockerDown) { code = 1; out = "Cannot connect to the Docker daemon"; }
    else if (bin === "docker" && a1 === "ps" && cmd.includes("label=software-factory=1")) out = Object.keys(containers).join("\n");
    else if (bin === "docker" && a1 === "ps" && cmd.includes("label=sf.improve=1")) out = improveRunning ? "sf-improve\n" : "";
    else if (bin === "docker" && a1 === "ps" && cmd.includes("label=sf.preview=1")) out = "";
    else if (bin === "docker" && a1 === "inspect") {
      const c = containers[a2];
      out = JSON.stringify([{ Config: { Labels: c ? { "sf.repo": c[0], "sf.issue": String(c[1]), "sf.phase": c[2], "sf.mode": "new" } : {} },
        State: { Running: true, StartedAt: "2026-12-01T10:00:00Z", FinishedAt: "", ExitCode: 0 } }]);
    }
    else if (bin === "docker" && a1 === "image") out = "2026-11-30T08:00:00Z\n";
    else if (bin === "systemctl" && a1 === "show") out = cmd.includes("--value") ? "inactive\n" : systemctlShow;
    else if (bin === "journalctl") out = journal;
    else if (bin === "git" && cmd.includes("rev-parse")) out = "9fdfc2b\n";
    else if (bin === "git" && cmd.includes("rev-list")) out = "2\n";
    else if (bin === "gh" && a1 === "issue") out = JSON.stringify(issueList[cmd[cmd.indexOf("-R") + 1]] ?? []);
    return {
      stdout: streamOf(code ? "" : out), stderr: streamOf(code ? out : ""), kill() {}, exited: Promise.resolve(code),
    };
  },
};

const {
  ATTENTION, adminSecret, createHandler, csrfToken, lastConfigError, logFilter, loginOf, parseShow, readAction,
  reconcileAction, requestStop, resetAttentionCache, runnerHealth, sse, startAction, status,
} = await import("./main.ts");
const { ADMIN_TEXT } = await import("./strings.ts");
const { heldUntil, holdFile, stopDir } = await import("../runner/main.ts");

const DOMAIN = "sf-admin.example.org";
const cfg = (extra: Partial<Config> = {}): Config => ({
  repos: ["a/b", "c/d"], label: "factory", maxParallel: 2, model: "opus", workflow: "starter-kit", pollSeconds: 60,
  jobTimeoutMinutes: 90, image: "software-factory-job:latest", dataDir: mkdtempSync(join(tmpdir(), "sf-admin-")),
  containerMemory: "3g", maxReworks: 2, language: "de", factoryRepo: "me/software-factory",
  admin: { domain: DOMAIN, users: ["Thorsten-Reitz"], oauthClientId: "x" }, ...extra,
});
const reset = () => { calls.length = 0; containers = {}; improveRunning = false; dockerDown = false; issueList = {}; resetAttentionCache(); };
const req = (path: string, init: RequestInit & { user?: string } = {}) => {
  const headers = new Headers(init.headers);
  if (init.user) headers.set("x-forwarded-user", init.user);
  return new Request(`http://127.0.0.1:4190${path}`, { ...init, headers });
};
/** Fängt die Log-Zeilen (JSON auf stdout) während fn ab */
async function captureLog<T>(fn: () => Promise<T> | T): Promise<{ result: T; lines: any[] }> {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (s: string) => { lines.push(String(s)); };
  try { return { result: await fn(), lines: lines.map((l) => JSON.parse(l)) }; } finally { console.log = orig; }
}

// ---------- Zugang ----------

test("Login nur aus X-Forwarded-User und nur, wenn er in admin.users steht (Groß-/Kleinschreibung egal)", () => {
  const c = cfg();
  assert.equal(loginOf(c, req("/")), null);
  assert.equal(loginOf(c, req("/", { user: "someone-else" })), null);
  assert.equal(loginOf(c, req("/", { user: "thorsten-reitz" })), "thorsten-reitz");
  assert.equal(loginOf(cfg({ admin: { domain: DOMAIN, users: [], oauthClientId: "x" } }), req("/", { user: "thorsten-reitz" })), null);
});

test("Ohne berechtigten Login antwortet jede Route mit 403, auch Status und Log", async () => {
  reset();
  const handler = createHandler(() => cfg());
  for (const path of ["/", "/api/status", "/api/log", "/app.js"]) {
    const { result } = await captureLog(() => handler(req(path)));
    assert.equal(result.status, 403, path);
    const { result: other } = await captureLog(() => handler(req(path, { user: "mallory" })));
    assert.equal(other.status, 403, path);
  }
});

test("Seite: CSRF-Token im Kopf, Login maskiert, Sicherheits-Header gesetzt", async () => {
  reset();
  const c = cfg({ admin: { domain: DOMAIN, users: ["a<b"], oauthClientId: "x" } });
  const res = await createHandler(() => c)(req("/", { user: "a<b" }));
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes(`content="${csrfToken(adminSecret(c), "a<b")}"`));
  assert.ok(html.includes("a&lt;b") && !html.includes("a<b"));
  assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'self'/);
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("Aktionen nur mit passendem Origin und CSRF-Token", async () => {
  reset();
  const c = cfg();
  const handler = createHandler(() => c);
  const token = csrfToken(adminSecret(c), "thorsten-reitz");
  const post = (headers: Record<string, string>) =>
    captureLog(() => handler(req("/api/action/improve", { method: "POST", user: "thorsten-reitz", headers })));
  assert.equal((await post({})).result.status, 403);
  assert.equal((await post({ origin: `https://${DOMAIN}` })).result.status, 403);
  assert.equal((await post({ origin: "https://evil.example", "x-csrf-token": token })).result.status, 403);
  assert.equal((await post({ origin: `https://${DOMAIN}`, "x-csrf-token": "0".repeat(64) })).result.status, 403);
  const ok = await post({ origin: `https://${DOMAIN}`, "x-csrf-token": token });
  assert.equal(ok.result.status, 202);
  assert.ok(existsSync(join(c.dataDir, "improve-requested")));
  assert.deepEqual(ok.lines.map((l) => [l.event, l.login, l.action]), [["admin:action", "thorsten-reitz", "improve"]]);
  // Das Geheimnis bleibt über Neustarts gleich (Seite übersteht den Rollout)
  assert.equal(adminSecret(c), adminSecret(c));
});

// ---------- Runner-Zustand ----------

test("Runner-Zustand aus systemctl show: läuft, Crashloop, Konfigurationsfehler, gestoppt", () => {
  assert.equal(runnerHealth(parseShow("ActiveState=active\nSubState=running")), "running");
  assert.equal(runnerHealth(parseShow("ActiveState=activating\nSubState=auto-restart")), "restarting");
  assert.equal(runnerHealth(parseShow("ActiveState=failed\nExecMainStatus=78")), "config-error");
  assert.equal(runnerHealth(parseShow("ActiveState=failed\nExecMainStatus=1")), "failed");
  assert.equal(runnerHealth(parseShow("ActiveState=inactive\nExecMainStatus=0")), "stopped");
  const j = [
    JSON.stringify({ event: "runner:started" }),
    JSON.stringify({ event: "config:error", error: "Job-Image fehlt", fix: "docker build -t x ." }),
  ].join("\n");
  assert.deepEqual(lastConfigError(j), { error: "Job-Image fehlt", fix: "docker build -t x ." });
  assert.equal(lastConfigError("kein json\n"), null);
});

// ---------- Status ----------

test("Status: Läufe, Issues mit Aufmerksamkeit, Version, gesperrte Buttons bei aktiven Läufen", async () => {
  reset();
  containers = { "sf-a-b-7": ["a/b", 7, "build"] };
  issueList = {
    "a/b": [
      { number: 7, title: "Läuft", url: "https://github.com/a/b/issues/7", labels: [{ name: "factory" }, { name: "factory:working" }] },
      { number: 8, title: "Frage", url: "https://github.com/a/b/issues/8", labels: [{ name: "factory" }, { name: "factory:question" }] },
    ],
    "c/d": [{ number: 3, title: "Kaputt", url: "https://github.com/c/d/issues/3", labels: [{ name: "factory:failed" }] }],
  };
  const c = cfg();
  const s = await status(c, "thorsten-reitz");
  assert.equal(s.runner.health, "running");
  assert.deepEqual(s.runs.map((r) => [r.repo, r.issue, r.phase]), [["a/b", 7, "build"]]);
  assert.deepEqual(s.attention.map((i) => `${i.repo}#${i.number}:${i.status}`), ["a/b#8:question", "c/d#3:failed"]);
  assert.equal(s.version.onDisk, "9fdfc2b");
  assert.equal(s.version.behind, 2);
  assert.equal(s.can.rollout, false);
  assert.equal(s.can.restart, false);
  assert.equal(s.can.stop, true);
  assert.ok(ATTENTION.includes("review"));

  // Issues höchstens einmal pro Minute von GitHub
  const ghCalls = () => calls.filter((x) => x.cmd[0] === "gh").length;
  const before = ghCalls();
  await status(c, "thorsten-reitz");
  assert.equal(ghCalls(), before);

  // Ohne Läufe sind Rollout und Neustart frei; ohne Docker nicht
  containers = {};
  assert.equal((await status(c, "thorsten-reitz")).can.rollout, true);
  dockerDown = true;
  const down = await status(c, "thorsten-reitz");
  assert.equal(down.can.rollout, false);
  assert.match(String(down.dockerError), /Docker daemon/);
});

test("Status bei gestopptem Runner mit Konfigurationsfehler: Neustart möglich, Stoppen nicht", async () => {
  reset();
  const prev = systemctlShow;
  systemctlShow = "ActiveState=failed\nSubState=failed\nExecMainStatus=78\nNRestarts=0\n";
  journal = JSON.stringify({ event: "config:error", error: "Job-Image software-factory-job:latest fehlt", fix: "cd /opt/software-factory && sudo docker build …" }) + "\n";
  try {
    const s = await status(cfg(), "thorsten-reitz");
    assert.equal(s.runner.health, "config-error");
    assert.match(s.runner.configError?.fix ?? "", /docker build/);
    assert.equal(s.can.restart, true);
    assert.equal(s.can.stop, false);
  } finally { systemctlShow = prev; journal = ""; }
});

// ---------- Rollout und Neustart ----------

test("Rollout bei aktivem Lauf: 409 mit den Läufen, kein systemd-run, kein Haltesignal", async () => {
  reset();
  containers = { "sf-a-b-7": ["a/b", 7, "accept"] };
  const c = cfg();
  const { result, lines } = await captureLog(() => startAction(c, "rollout", "thorsten-reitz"));
  assert.equal(result.status, 409);
  assert.equal(result.body.error, "runs-active");
  assert.ok(!calls.some((x) => x.cmd[0] === "systemd-run"));
  assert.equal(heldUntil(c), 0);
  assert.equal(lines[0].result, "refused");
});

test("Verbesserungs-Lauf aktiv sperrt den Neustart ebenfalls", async () => {
  reset();
  improveRunning = true;
  const { result } = await captureLog(() => startAction(cfg(), "restart", "thorsten-reitz"));
  assert.equal(result.status, 409);
});

test("Rollout ohne Läufe: Haltesignal, eigene systemd-Unit, Ergebnis aus der Exit-Datei", async () => {
  reset();
  const c = cfg();
  const now = Date.parse("2026-12-03T10:00:00Z");
  const { result } = await captureLog(() => startAction(c, "rollout", "thorsten-reitz", now));
  assert.equal(result.status, 202);
  const run = calls.find((x) => x.cmd[0] === "systemd-run")!.cmd;
  assert.ok(run.includes(`--unit=sf-admin-rollout-${now}`));
  assert.ok(run.includes("--collect"));
  const script = run[run.length - 1];
  assert.match(script, /^\/usr\/local\/bin\/factory-rollout; echo \$\? > '.*exit-\d+'$/);
  assert.ok(heldUntil(c, now) > now, "Haltesignal gesetzt");

  // Zweite Aktion, solange die erste läuft: 409
  const busy = await captureLog(() => startAction(c, "restart", "thorsten-reitz", now + 1000));
  assert.equal(busy.result.status, 409);
  assert.equal(busy.result.body.error, "busy");

  // Exit-Datei 0 → Erfolg, Haltesignal weg, admin:action mit Login
  const a = readAction(c)!;
  writeFileSync(join(c.dataDir, "admin", `exit-${a.id}`), "0\n");
  const done = await captureLog(() => reconcileAction(c, now + 60_000));
  assert.equal(done.result?.result, "success");
  assert.ok(!existsSync(holdFile(c)));
  assert.deepEqual(done.lines.map((l) => [l.event, l.login, l.action, l.result]), [["admin:action", "thorsten-reitz", "rollout", "success"]]);
});

test("Fehlgeschlagene Aktion und Aktion ohne Exit-Datei (Server-Neustart)", async () => {
  reset();
  const c = cfg();
  const now = Date.parse("2026-12-03T10:00:00Z");
  await captureLog(() => startAction(c, "restart", "thorsten-reitz", now));
  writeFileSync(join(c.dataDir, "admin", `exit-${readAction(c)!.id}`), "1\n");
  assert.equal((await captureLog(() => reconcileAction(c, now + 5_000))).result?.result, "failed");

  await captureLog(() => startAction(c, "restart", "thorsten-reitz", now + 100_000));
  // Unit nicht mehr aktiv (Mock: inactive), keine Exit-Datei, länger als 15 s her → unbekannt
  assert.equal((await captureLog(() => reconcileAction(c, now + 100_000 + 20_000))).result?.result, "unknown");
  assert.ok(!existsSync(holdFile(c)));
});

// ---------- Einzelnen Lauf stoppen ----------

test("Stoppen: nur gültige Namen laufender Läufe und nur bei laufendem Runner", async () => {
  reset();
  containers = { "sf-a-b-7": ["a/b", 7, "build"] };
  const c = cfg();
  const r = (name: unknown, health: any = "running") => captureLog(() => requestStop(c, "thorsten-reitz", name, health)).then((x) => x.result);
  assert.equal((await r("../../etc/passwd")).status, 400);
  assert.equal((await r(42)).status, 400);
  assert.equal((await r("sf-a-b-7", "stopped")).status, 409);
  assert.equal((await r("sf-a-b-8")).status, 409);
  const ok = await r("sf-a-b-7");
  assert.equal(ok.status, 202);
  assert.equal(JSON.parse(readFileSync(join(stopDir(c), "sf-a-b-7.json"), "utf8")).login, "thorsten-reitz");
  const s = await status(c, "thorsten-reitz");
  assert.equal(s.runs[0].stopping, true);
});

// ---------- Log ----------

test("Log-Filter: Zugangsdaten entfernt, nur Fehler, nur ein Repo", () => {
  const all = logFilter({});
  assert.ok(!all("token ghp_abcdefghijklmnopqrstuvwxyz0123")!.includes("ghp_"));
  assert.ok(!all("GH_TOKEN=geheim123")!.includes("geheim123"));
  assert.equal(all("x GH_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123 y"), "x GH_TOKEN=[entfernt] y");
  const errors = logFilter({ errors: true });
  assert.equal(errors(JSON.stringify({ event: "tick:error", error: "x" })) !== null, true);
  assert.equal(errors(JSON.stringify({ event: "job:started" })), null);
  assert.equal(errors("    at run (runner/main.ts)") !== null, true, "Stacktraces gehören zu Fehlern");
  const repo = logFilter({ repo: "a/b" });
  assert.equal(repo(JSON.stringify({ event: "job:started", repo: "a/b" })) !== null, true);
  assert.equal(repo(JSON.stringify({ event: "job:started", repo: "c/d" })), null);
  assert.equal(repo("kein json"), null);
});

test("Log-Stream: Zeilen als Server-Sent Events, bereinigt, mit Ende-Ereignis", async () => {
  reset();
  journal = [JSON.stringify({ event: "runner:started" }), "GH_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123", ""].join("\n");
  try {
    const res = sse(["journalctl", "-u", "software-factory"], logFilter({}));
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    const body = await res.text();
    assert.ok(body.includes('data: {"event":"runner:started"}\n\n'));
    assert.ok(!body.includes("ghp_"));
    assert.ok(body.includes("event: end"));
  } finally { journal = ""; }
});

test("Log nur für beobachtete Repos filterbar", async () => {
  reset();
  const res = await createHandler(() => cfg())(req("/api/log?repo=fremd/repo", { user: "thorsten-reitz" }));
  assert.equal(res.status, 400);
});

// ---------- Texte ----------

test("Texte der Seite: gleiche Schlüssel auf Deutsch und Englisch, alle Zustände und Status vorhanden", () => {
  assert.deepEqual(Object.keys(ADMIN_TEXT.de).sort(), Object.keys(ADMIN_TEXT.en).sort());
  for (const t of [ADMIN_TEXT.de, ADMIN_TEXT.en] as Record<string, string>[]) {
    for (const h of ["running", "restarting", "config-error", "failed", "stopped"]) assert.ok(t[`health_${h}`], h);
    for (const s of ATTENTION) assert.ok(t[`status_${s}`], s);
    for (const r of ["success", "failed", "unknown"]) assert.ok(t[`action_${r}`], r);
  }
});
