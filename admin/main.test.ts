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
/** Aufgezeichnete Antworten von GitHub pro Repo: GraphQL (repository), Specs, wartende Läufe; Fehler pro Repo */
let graphs: Record<string, any> = {};
let specAnswers: Record<string, any> = {};
let waitingRuns: Record<string, any[]> = {};
let pendingDeployments: Record<string, any[]> = {};
let ghFails: Record<string, string> = {};
let dockerDown = false;
const argValue = (cmd: string[], name: string) => cmd.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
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
    else if (bin === "gh" && a1 === "api" && a2 === "graphql") {
      const repo = `${argValue(cmd, "owner")}/${argValue(cmd, "name")}`;
      const query = argValue(cmd, "query") ?? "";
      if (ghFails[repo]) { code = 1; out = ghFails[repo]; }
      else if (query.includes("closedFactory")) out = JSON.stringify({ data: { repository: graphs[repo] ?? null } });
      else out = JSON.stringify({ data: { repository: specAnswers[repo] ?? {} } });
    }
    else if (bin === "gh" && a1 === "api") {
      const m = a2.match(/^repos\/([^/]+\/[^/]+)\/actions\/runs(?:\/(\d+)\/pending_deployments|\?status=waiting.*)$/);
      if (m && m[2]) out = JSON.stringify(pendingDeployments[m[2]] ?? []);
      else if (m) out = JSON.stringify({ total_count: (waitingRuns[m[1]] ?? []).length, workflow_runs: waitingRuns[m[1]] ?? [] });
      else { code = 1; out = `unexpected gh api ${a2}`; }
    }
    return {
      stdout: streamOf(code ? "" : out), stderr: streamOf(code ? out : ""), kill() {}, exited: Promise.resolve(code),
    };
  },
};

const {
  ATTENTION, adminSecret, createHandler, csrfToken, lastConfigError, logFilter, loginOf, parseShow, readAction,
  reconcileAction, requestStop, runnerHealth, sse, startAction, status,
} = await import("./main.ts");
const {
  board, deriveRepo, openPrerequisites, parseIndex, reportFields, resetBoardCache, runSummaries, sortCards, specPath, specsToRead,
  titleHasId, BOARD_QUERY,
} = await import("./board.ts");
const { ADMIN_TEXT } = await import("./strings.ts");
const { heldUntil, holdFile, stopDir } = await import("../runner/main.ts");

const DOMAIN = "sf-admin.example.org";
const cfg = (extra: Partial<Config> = {}): Config => ({
  repos: ["a/b", "c/d"], label: "factory", maxParallel: 2, model: "opus", workflow: "starter-kit", pollSeconds: 60,
  jobTimeoutMinutes: 90, image: "software-factory-job:latest", dataDir: mkdtempSync(join(tmpdir(), "sf-admin-")),
  containerMemory: "3g", maxReworks: 2, language: "de", factoryRepo: "me/software-factory",
  admin: { domain: DOMAIN, users: ["Thorsten-Reitz"], oauthClientId: "x" }, ...extra,
});
const reset = () => {
  calls.length = 0; containers = {}; improveRunning = false; dockerDown = false;
  graphs = {}; specAnswers = {}; waitingRuns = {}; pendingDeployments = {}; ghFails = {}; resetBoardCache();
};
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

test("Status: Läufe, Board, Version, gesperrte Buttons bei aktiven Läufen", async () => {
  reset();
  containers = { "sf-a-b-7": ["a/b", 7, "build"] };
  const issue = (number: number, title: string, status: string, at: string) => ({
    number, title, url: `https://github.com/x/issues/${number}`, createdAt: at, updatedAt: at,
    labels: { nodes: [{ name: "factory" }, { name: `factory:${status}` }] }, timelineItems: { nodes: [] }, comments: { nodes: [] },
  });
  graphs = {
    "a/b": { url: "https://github.com/a/b", factory: { nodes: [
      issue(7, "Läuft", "working", "2026-12-01T10:00:00Z"), issue(8, "Frage", "question", "2026-12-01T11:00:00Z")] } },
    "c/d": { url: "https://github.com/c/d", factory: { nodes: [issue(3, "Kaputt", "failed", "2026-12-01T09:00:00Z")] } },
  };
  const c = cfg();
  const s = await status(c, "thorsten-reitz");
  assert.equal(s.runner.health, "running");
  assert.deepEqual(s.runs.map((r) => [r.repo, r.issue, r.phase]), [["a/b", 7, "build"]]);
  assert.deepEqual(s.board.repos.map((r) => [r.repo, r.items.map((i) => `${i.number}:${i.kind}`)]), [["c/d", ["3:failed"]], ["a/b", ["8:question"]]]);
  assert.equal(s.board.total, 2);
  assert.equal(s.version.onDisk, "9fdfc2b");
  assert.equal(s.version.behind, 2);
  assert.equal(s.can.rollout, false);
  assert.equal(s.can.restart, false);
  assert.equal(s.can.stop, true);
  assert.ok(ATTENTION.includes("review"));

  // Board höchstens einmal pro Minute und Repo von GitHub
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

// ---------- Board: Einträge aus aufgezeichneten Antworten von GitHub ----------

const INDEX = [
  "# Features",
  "",
  "| ID | Feature | Typ | Status | Ordner |",
  "|----|---------|-----|--------|--------|",
  "| PROJ-1 | Konventionen prüfen | Plattform | Done | features/PROJ-1-conventions-check/ |",
  "| PROJ-4 | Deploy nach staging | Plattform | Planned | features/PROJ-4-deploy-staging/ |",
  "| PROJ-9 | Metrik | Produkt | Planned | features/PROJ-9-metric/ |",
  "| PROJ-15 | Genre-Sortierung | Produkt | Planned | [features/PROJ-15-genre/](features/PROJ-15-genre/) |",
  "| PROJ-16 | Export | Produkt | Roadmap | |",
  "",
  "Nächste freie ID: PROJ-17",
].join("\n");
const SPEC_4 = [
  "# PROJ-4: Deploy nach staging", "", "**Status:** Planned", "",
  "## Voraussetzungen (Mensch)",
  "- [ ] Infisical-Projekt `shop` mit den Umgebungen `staging` und `production`",
  "- [x] GitHub-Umgebung `staging` existiert",
  "<!-- nur wenn: staging auf eigener VM -->",
  "- [ ] DNS: `staging.shop.example` zeigt auf den staging-Host",
  "",
  "## Akzeptanzkriterien",
  "- [ ] AK-1: kein To-do für den Menschen",
].join("\n");
const ghIssue = (number: number, title: string, status: string, labelledAt: string, extra: Record<string, any> = {}) => ({
  number, title, url: `https://github.com/a/b/issues/${number}`, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-10T11:00:00Z",
  labels: { nodes: [{ name: "factory" }, { name: `factory:${status}` }] },
  timelineItems: { nodes: [{ createdAt: "2026-12-01T00:00:00Z", label: { name: "factory:checking" } }, { createdAt: labelledAt, label: { name: `factory:${status}` } }] },
  comments: { nodes: [{ url: `https://github.com/a/b/issues/${number}#issuecomment-1`, createdAt: "2026-12-01T00:00:10Z" },
    { url: `https://github.com/a/b/issues/${number}#issuecomment-2`, createdAt: new Date(Date.parse(labelledAt) + 3000).toISOString() }] },
  ...extra,
});
const ghPr = (number: number, head: string, title: string, createdAt: string, rollup = "SUCCESS", extra: Record<string, any> = {}) => ({
  number, title, url: `https://github.com/a/b/pull/${number}`, createdAt, isDraft: false, headRefName: head, author: { login: "someone" },
  mergeable: "MERGEABLE", mergeStateStatus: "CLEAN",
  commits: { nodes: [{ commit: { statusCheckRollup: { state: rollup, contexts: {
    checkRunCount: 4, checkRunCountsByState: [{ state: rollup === "SUCCESS" ? "SUCCESS" : "IN_PROGRESS", count: 3 }, { state: "SKIPPED", count: 1 }],
    statusContextCount: 0, statusContextCountsByState: [] } } } }] },
  ...extra,
});
const deployment = (createdAt: string, state: string, ref: string, sha = "abc1234def") => ({
  createdAt, state, commitOid: sha, ref: { name: ref },
  latestStatus: { state, createdAt, logUrl: `https://github.com/a/b/actions/runs/${Date.parse(createdAt) / 1000}/job/1` },
});
/** Ein Repo mit jeder Art von Eintrag */
const recorded = () => ({
  url: "https://github.com/a/b",
  defaultBranchRef: { name: "main" },
  index: { text: INDEX },
  factory: { nodes: [
    ghIssue(85, "PROJ-9 Metrik im Runner oder in OFE?", "question", "2026-12-10T08:20:00Z"),
    ghIssue(91, "PROJ-10 Runner-Deadline", "review", "2026-12-10T11:10:00Z"),
    ghIssue(92, "PROJ-11 Abgelehnt", "rejected", "2026-12-10T10:00:00Z"),
    ghIssue(93, "PROJ-12 Kaputt", "failed", "2026-12-10T10:30:00Z"),
    ghIssue(94, "PROJ-13 Pause", "paused", "2026-12-10T10:45:00Z"),
    ghIssue(95, "PROJ-14 In Arbeit", "working", "2026-12-10T09:00:00Z"),
  ] },
  closedFactory: { nodes: [{ title: "PROJ-1 Konventionen prüfen" }] },
  incidents: { nodes: [
    { number: 60, title: "readyz rot (staging)", url: "https://github.com/a/b/issues/60", createdAt: "2026-12-10T11:48:00Z", labels: { nodes: [{ name: "incident" }] } },
    { number: 61, title: "Deploy production fehlgeschlagen", url: "https://github.com/a/b/issues/61", createdAt: "2026-12-10T11:50:00Z", labels: { nodes: [{ name: "deploy-failed" }] } },
    // Auch ein Factory-Issue: steht schon als Fehlschlag da, nicht doppelt
    { number: 93, title: "PROJ-12 Kaputt", url: "https://github.com/a/b/issues/93", createdAt: "2026-12-09T00:00:00Z", labels: { nodes: [{ name: "incident" }] } },
  ] },
  prs: { nodes: [
    ghPr(58, "factory/91", "PROJ-10 Runner-Deadline", "2026-12-10T07:00:00Z", "PENDING"),
    ghPr(112, "renovate/factory-pipelines", "Renovate: factory-pipelines v0.4.2", "2026-12-10T11:28:00Z", "SUCCESS", { author: { login: "renovate" } }),
    ghPr(113, "factory/index-status", "Status in features/INDEX.md", "2026-12-10T11:40:00Z"),
    ghPr(114, "factory/95", "PROJ-14 In Arbeit", "2026-12-10T09:00:00Z"),
  ] },
  merged: { nodes: [
    { number: 50, url: "https://github.com/a/b/pull/50", headRefName: "factory/80", mergedAt: "2026-12-09T10:00:00Z" },
    { number: 49, url: "https://github.com/a/b/pull/49", headRefName: "feature/by-hand", mergedAt: "2026-12-09T09:00:00Z" },
  ] },
  staging: { nodes: [deployment("2026-12-10T10:00:00Z", "ACTIVE", "main", "def4567aaa"), deployment("2026-12-08T10:00:00Z", "INACTIVE", "main")] },
  production: { nodes: [deployment("2026-12-08T12:00:00Z", "ACTIVE", "v0.3.0")] },
  release: { nodes: [] },
});
const recordedSpecs = () => ({
  "features/PROJ-4-deploy-staging/spec.md": { text: SPEC_4, changedAt: "2026-12-05T12:00:00Z" },
  "features/PROJ-15-genre/spec.md": { text: null, changedAt: "2026-12-06T12:00:00Z" },
});
const run = (phase: string, data: Record<string, unknown>) => ({ file: "x", issue: 0, phase, fields: reportFields(data) });
const recordedRuns = () => new Map<number, any[]>([
  [85, [run("check", { status: "question", reported: { question: "Wo sollen die Startzeiten erfasst werden?" },
    options: ["In OFE aus dem Ergebnis des Runners", "Metrik-Port im Runner", "Nur loggen"], recommend: 1 })]],
  [91, [
    run("accept", { status: "review", reported: { summary: "Abnahme bestanden" }, assessment: "careful",
      assessmentReason: "Alles grün, aber die Zeitzone ist geraten.", criteria: { passed: 17, total: 18 }, assumptions: ["Zeitzone UTC"] }),
    run("accept", { status: "working" }),
    run("build", { status: "accepting", reported: { summary: "Deadline pro Lauf, konfigurierbar." } }),
  ]],
  [80, [run("build", { status: "accepting", secrets: ["MAIL_API_KEY", "kein gültiger Name"] })]],
]);
const recordedWaiting = () => [{
  run: { id: 7, html_url: "https://github.com/a/b/actions/runs/7", display_title: "Release 0.4.0", name: "delivery", updated_at: "2026-12-10T10:55:00Z" },
  environments: ["production"],
}];
const derive = (over: Partial<{ graph: any; specs: any; waiting: any[]; summaries: Map<number, any[]> }> = {}) => deriveRepo("a/b", {
  graph: recorded(), specs: recordedSpecs(), waiting: recordedWaiting(), summaries: recordedRuns(), ...over,
});
const keys = (items: { kind: string; number?: number; title: string }[]) => items.map((i) => `${i.kind}:${i.number ?? i.title}`);

test("Board: jede Art von Eintrag aus aufgezeichneten Antworten, älteste zuerst", () => {
  const { items } = derive();
  assert.deepEqual(keys(items), [
    "todo:Infisical-Projekt `shop` mit den Umgebungen `staging` und `production`",
    "todo:DNS: `staging.shop.example` zeigt auf den staging-Host",
    "spec:PROJ-4 Deploy nach staging",
    "spec:PROJ-15 Genre-Sortierung",
    "todo:MAIL_API_KEY",
    "question:85",
    "rejected:92",
    "failed:93",
    "paused:94",
    "approval:Release 0.4.0",
    "review:91",
    "pr:112",
    "pr:113",
    "incident:60",
    "incident:61",
  ]);
  const by = (k: string) => items.find((i) => keys([i])[0] === k)!;
  // Wartezeit ab dem Wechsel des Labels, Link auf den Kommentar der Factory dazu
  assert.equal(by("question:85").since, "2026-12-10T08:20:00Z");
  assert.equal(by("question:85").url, "https://github.com/a/b/issues/85#issuecomment-2");
  assert.deepEqual(by("question:85").question, {
    text: "Wo sollen die Startzeiten erfasst werden?", options: ["In OFE aus dem Ergebnis des Runners", "Metrik-Port im Runner", "Nur loggen"], recommend: 1,
  });
  const review = by("review:91");
  assert.equal(review.url, "https://github.com/a/b/pull/58");
  assert.deepEqual(review.pr?.checks, { state: "pending", passed: 1, total: 4 });
  assert.deepEqual(review.summary, {
    assessment: "careful", assessmentReason: "Alles grün, aber die Zeitzone ist geraten.", built: "Deadline pro Lauf, konfigurierbar.",
    criteria: { passed: 17, total: 18 }, assumptions: ["Zeitzone UTC"], acceptance: { passed: true, round: 2 },
  });
  assert.equal(by("approval:Release 0.4.0").environment, "production");
  assert.equal(by("incident:61").label, "deploy-failed");
  assert.equal(by("pr:112").pr?.author, "renovate");
  assert.equal(by("pr:112").pr?.checks.state, "success");
  // Secret: staging ist nach dem Merge grün deployt, production nicht
  assert.deepEqual(by("todo:MAIL_API_KEY").secret, { name: "MAIL_API_KEY", environments: ["production"] });
  assert.equal(by("todo:MAIL_API_KEY").url, "https://github.com/a/b/pull/50");
  const pre = by("todo:DNS: `staging.shop.example` zeigt auf den staging-Host");
  assert.equal(pre.spec, "PROJ-4");
  assert.equal(pre.url, "https://github.com/a/b/blob/main/features/PROJ-4-deploy-staging/spec.md");
  assert.equal(by("spec:PROJ-15 Genre-Sortierung").since, "2026-12-06T12:00:00Z");
});

test("Board: jeder Eintrag verschwindet, wenn seine Ursache weg ist, ohne Zustand auf dem Server", () => {
  const without = (over: Parameters<typeof derive>[0]) => new Set(keys(derive(over).items));
  const graphWith = (f: (g: any) => void) => { const g = recorded(); f(g); return g; };
  // Rückfrage beantwortet: Label wieder working
  assert.ok(!without({ graph: graphWith((g) => { g.factory.nodes[0].labels.nodes[1].name = "factory:working"; }) }).has("question:85"));
  // Review gemergt: Issue zu, PR nicht mehr offen
  const merged = without({ graph: graphWith((g) => { g.factory.nodes.splice(1, 1); g.prs.nodes.splice(0, 1); }) });
  assert.ok(!merged.has("review:91") && !merged.has("pr:58"));
  // Freigabe erteilt, Incident geschlossen, PR gemergt
  assert.ok(!without({ waiting: [] }).has("approval:Release 0.4.0"));
  assert.ok(!without({ graph: graphWith((g) => { g.incidents.nodes.splice(0, 1); }) }).has("incident:60"));
  assert.ok(!without({ graph: graphWith((g) => { g.prs.nodes.splice(1, 1); }) }).has("pr:112"));
  // Voraussetzung abgehakt bzw. Plattform-Spec fertig
  const ticked = recordedSpecs();
  ticked["features/PROJ-4-deploy-staging/spec.md"].text = SPEC_4.replace("- [ ] DNS", "- [x] DNS");
  assert.equal([...without({ specs: ticked })].filter((k) => k.startsWith("todo:DNS")).length, 0);
  const done = without({ graph: graphWith((g) => { g.index.text = INDEX.replace("Plattform | Planned", "Plattform | Done"); }) });
  assert.equal([...done].filter((k) => k.startsWith("todo:Infisical") || k === "spec:PROJ-4 Deploy nach staging").length, 0);
  // Secret: nächster grüner Deploy in production
  assert.ok(!without({ graph: graphWith((g) => { g.production.nodes.unshift(deployment("2026-12-10T09:00:00Z", "ACTIVE", "v0.4.0")); }) }).has("todo:MAIL_API_KEY"));
  // Spec übergeben: Factory-Issue mit der ID am Anfang des Titels, offen oder geschlossen (PROJ-1 passt nicht auf PROJ-15)
  assert.ok(!without({ graph: graphWith((g) => { g.closedFactory.nodes.push({ title: "PROJ-15: Genre-Sortierung" }); }) }).has("spec:PROJ-15 Genre-Sortierung"));
  assert.equal(titleHasId("PROJ-15 Genre", "PROJ-1"), false);
  assert.equal(titleHasId("proj-15: Genre", "PROJ-15"), true);
});

test("Board: ohne Felder aus #46 bleibt ein Review eine Zeile und eine Rückfrage nur ihr Titel, keine Secret-To-dos", () => {
  const old = new Map<number, any[]>([
    [85, [run("check", { status: "question", reported: { question: "Frage mit Optionen als Fließtext" } })]],
    [91, [run("accept", { status: "review", reported: { summary: "ok" } })]],
    [80, [run("build", { status: "accepting", reported: { summary: "gebaut" } })]],
  ]);
  const { items } = derive({ summaries: old });
  const q = items.find((i) => i.number === 85)!;
  assert.equal(q.question, undefined);
  assert.equal(q.title, "PROJ-9 Metrik im Runner oder in OFE?");
  const r = items.find((i) => i.number === 91)!;
  assert.equal(r.summary, undefined);
  assert.ok(r.pr, "Check-Stand bleibt in der Zeile");
  assert.ok(!items.some((i) => i.secret));
  // Ganz ohne Zusammenfassungen ebenso
  assert.ok(!derive({ summaries: new Map() }).items.some((i) => i.question || i.summary || i.secret));
});

test("Felder der Lauf-Zusammenfassung (#46): oben oder unter reported, ungültige Werte fallen weg", () => {
  assert.deepEqual(reportFields({ status: "question", reported: { question: "Q?", options: ["A", "B"], recommend: 2 } }),
    { status: "question", question: "Q?", options: ["A", "B"], recommend: 2 });
  assert.deepEqual(reportFields({
    status: "review", options: ["nur eine"], recommend: 3, assessment: "great", assessmentReason: "  ",
    criteria: { passed: 5, total: 4 }, assumptions: [], secrets: ["OK_NAME", "A=B", "mit leerzeichen", "x".repeat(101), "OK_NAME"],
  }), { status: "review", options: ["nur eine"], secrets: ["OK_NAME"] });
  // Zugangsdaten in Texten werden entfernt
  assert.ok(!JSON.stringify(reportFields({ assumptions: ["Token ghp_abcdefghijklmnopqrstuvwxyz0123 benutzt"] })).includes("ghp_"));
  assert.deepEqual(reportFields(null), {});
});

test("Lauf-Zusammenfassungen: nur Dateien des Repos und der gefragten Issues, neueste zuerst", () => {
  const c = cfg();
  const dir = join(c.dataDir, "runs");
  mkdirSync(dir, { recursive: true });
  const write = (name: string, data: unknown) => writeFileSync(join(dir, name), JSON.stringify(data));
  write("2026-12-09T10-00-00-000Z__a__b__91__build.json", { status: "accepting", reported: { summary: "alt" } });
  write("2026-12-10T10-00-00-000Z__a__b__91__accept.json", { status: "review", assessment: "safe" });
  write("2026-12-10T10-00-00-000Z__a__bc__91__accept.json", { status: "review", assessment: "careful" });
  write("2026-12-10T10-00-00-000Z__a__b__92__accept.json", { status: "review" });
  write("kaputt.json", "{");
  const got = runSummaries(c, "a/b", new Set([91]));
  assert.deepEqual([...got.keys()], [91]);
  assert.deepEqual(got.get(91)!.map((r) => [r.phase, r.fields.assessment ?? r.fields.summary]), [["accept", "safe"], ["build", "alt"]]);
});

test("Deploy-Stand: Version, Ergebnis, Zeit und Link je Umgebung; wartende Freigabe markiert", () => {
  const { deploys } = derive();
  assert.deepEqual(deploys.map((d) => [d.environment, d.state, d.version, d.at]), [
    ["staging", "ok", "def4567", "2026-12-10T10:00:00Z"],
    ["production", "ok", "v0.3.0", "2026-12-08T12:00:00Z"],
  ]);
  assert.match(deploys[0].url ?? "", /^https:\/\/github\.com\/a\/b\/actions\/runs\//);
  assert.deepEqual(deploys[1].approval, { since: "2026-12-10T10:55:00Z", url: "https://github.com/a/b/actions/runs/7" });
  // Fehlgeschlagen; Freigabe an einer Umgebung ohne bisherigen Deploy; ohne Umgebungen nichts
  const g = recorded();
  g.staging.nodes.unshift(deployment("2026-12-10T12:00:00Z", "FAILURE", "main", "9999999aaa"));
  const w = [{ run: { html_url: "https://github.com/a/b/actions/runs/8", updated_at: "2026-12-10T12:00:00Z" }, environments: ["release"] }];
  const d2 = derive({ graph: g, waiting: w }).deploys;
  assert.deepEqual(d2.map((d) => [d.environment, d.state, d.version]), [["staging", "failed", "9999999"], ["production", "ok", "v0.3.0"], ["release", "waiting", null]]);
  assert.equal(derive({ graph: { url: "https://github.com/a/b" }, waiting: [] }).deploys.length, 0);
});

test("Karten: nach dem am längsten wartenden Eintrag, dann Fehler, dann Repos ohne Einträge", () => {
  const card = (repo: string, since: (string | null)[], error: string | null = null) =>
    ({ repo, url: `https://github.com/${repo}`, error, deploys: [], items: since.map((s) => ({ kind: "pr" as const, since: s, title: "", url: "" })) });
  const sorted = sortCards([
    card("x/leer", []), card("x/neu", ["2026-12-10T11:00:00Z"]), card("x/fehler", [], "boom"),
    card("x/alt", ["2026-12-09T11:00:00Z", "2026-12-10T11:30:00Z"]), card("x/ohne-zeit", [null]),
  ]);
  assert.deepEqual(sorted.map((c) => c.repo), ["x/alt", "x/neu", "x/ohne-zeit", "x/fehler", "x/leer"]);
});

test("INDEX.md, Spec-Pfade und Voraussetzungen", () => {
  assert.deepEqual(parseIndex(INDEX).map((r) => [r.id, r.type, r.status, r.folder]), [
    ["PROJ-1", "Plattform", "Done", "features/PROJ-1-conventions-check/spec.md"],
    ["PROJ-4", "Plattform", "Planned", "features/PROJ-4-deploy-staging/spec.md"],
    ["PROJ-9", "Produkt", "Planned", "features/PROJ-9-metric/spec.md"],
    ["PROJ-15", "Produkt", "Planned", "features/PROJ-15-genre/spec.md"],
    ["PROJ-16", "Produkt", "Roadmap", null],
  ]);
  assert.equal(specPath("PROJ-3-x"), "features/PROJ-3-x/spec.md");
  assert.equal(specPath("features/../../etc/passwd"), null);
  assert.equal(specPath('features/a"b/'), null);
  assert.deepEqual(openPrerequisites(SPEC_4), [
    "Infisical-Projekt `shop` mit den Umgebungen `staging` und `production`", "DNS: `staging.shop.example` zeigt auf den staging-Host",
  ]);
  assert.deepEqual(openPrerequisites("## Prerequisites (human)\r\n- [ ] Create the OAuth app\r\n## User Stories\r\n- [ ] no"), ["Create the OAuth app"]);
  // Zweite Abfrage: Text nur für Plattform-Specs, sonst nur das Datum; Specs mit Issue gar nicht
  assert.deepEqual(specsToRead(recorded()), [
    { path: "features/PROJ-4-deploy-staging/spec.md", text: true }, { path: "features/PROJ-15-genre/spec.md", text: false },
  ]);
});

test("Board über GitHub: wenige lesende Aufrufe pro Repo, Cache, Fehler bleibt auf seiner Karte", async () => {
  reset();
  const c = cfg();
  graphs = { "a/b": recorded() };
  specAnswers = { "a/b": {
    s0: { text: SPEC_4 },
    defaultBranchRef: { target: { h0: { nodes: [{ committedDate: "2026-12-05T12:00:00Z" }] }, h1: { nodes: [{ committedDate: "2026-12-06T12:00:00Z" }] } } },
  } };
  waitingRuns = { "a/b": [{ id: 7, html_url: "https://github.com/a/b/actions/runs/7", display_title: "Release 0.4.0", updated_at: "2026-12-10T10:55:00Z" }] };
  pendingDeployments = { "7": [{ environment: { name: "production" } }] };
  ghFails = { "c/d": "gh: Could not resolve to a Repository with the name 'c/d'. (HTTP 404)" };
  mkdirSync(join(c.dataDir, "runs"), { recursive: true });
  writeFileSync(join(c.dataDir, "runs", "2026-12-09T09-00-00-000Z__a__b__80__build.json"), JSON.stringify({ status: "accepting", secrets: ["MAIL_API_KEY"] }));

  const now = Date.parse("2026-12-10T12:00:00Z");
  const b = await board(c, now);
  assert.deepEqual(b.repos.map((r) => r.repo), ["a/b", "c/d"]);
  const [ab, cd] = b.repos;
  assert.equal(ab.error, null);
  assert.equal(b.total, ab.items.length);
  assert.deepEqual(keys(ab.items).slice(0, 5), keys(derive().items).slice(0, 5));
  assert.ok(ab.items.some((i) => i.kind === "approval"));
  assert.ok(ab.items.some((i) => i.secret?.name === "MAIL_API_KEY"));
  assert.match(cd.error ?? "", /Could not resolve/);
  assert.deepEqual(cd.items, []);

  // Nur lesende Aufrufe: GraphQL-Abfragen (keine Mutation) und GET auf die REST-API
  const gh = calls.filter((x) => x.cmd[0] === "gh").map((x) => x.cmd);
  assert.ok(gh.every((cmd) => cmd[1] === "api" && !cmd.some((a) => /^(-X|--method|--input)$/.test(a))));
  assert.ok(gh.filter((cmd) => cmd[2] === "graphql").every((cmd) => /^query\(/.test(argValue(cmd, "query") ?? "")));
  assert.ok(!/mutation/i.test(BOARD_QUERY));
  // a/b: Board-Abfrage, Specs, wartende Läufe, Umgebungen des einen wartenden Laufs; c/d: Board-Abfrage, wartende Läufe
  const per = (repo: string) => gh.filter((cmd) => cmd.join(" ").includes(repo.replace("/", "/")) ||
    (argValue(cmd, "owner") === repo.split("/")[0] && argValue(cmd, "name") === repo.split("/")[1])).length;
  assert.equal(per("a/b"), 4);
  assert.equal(per("c/d"), 2);

  // Innerhalb von 60 s kein weiterer Aufruf, danach wieder
  const before = calls.length;
  await board(c, now + 30_000);
  assert.equal(calls.length, before);
  await board(c, now + 61_000);
  assert.ok(calls.length > before);
});

test("Seite: Board-Abschnitt und Zähler im Kopf, Content Security Policy unverändert", async () => {
  reset();
  const res = await createHandler(() => cfg())(req("/", { user: "thorsten-reitz" }));
  const html = await res.text();
  assert.ok(html.includes('<section id="board"') && html.includes('id="needs"'));
  assert.ok(!html.includes('id="attention"') && !html.includes('id="repos"'));
  assert.equal(res.headers.get("content-security-policy"),
    "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  const js = await (await createHandler(() => cfg())(req("/app.js", { user: "thorsten-reitz" }))).text();
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(js), "Werte nur als Textknoten");
  assert.ok(js.includes("document.title"), "Zahl im Tab-Titel");
});

// ---------- Texte ----------

test("Texte der Seite: gleiche Schlüssel auf Deutsch und Englisch, alle Zustände und Status vorhanden", () => {
  assert.deepEqual(Object.keys(ADMIN_TEXT.de).sort(), Object.keys(ADMIN_TEXT.en).sort());
  for (const t of [ADMIN_TEXT.de, ADMIN_TEXT.en] as Record<string, string>[]) {
    for (const h of ["running", "restarting", "config-error", "failed", "stopped"]) assert.ok(t[`health_${h}`], h);
    for (const k of [...ATTENTION, "approval", "incident", "deployFailed", "pr", "todo", "spec"]) assert.ok(t[`kind_${k}`], k);
    for (const d of ["ok", "failed", "running", "waiting", "unknown"]) assert.ok(t[`deploy_${d}`], d);
    for (const c of ["success", "failure", "pending"]) assert.ok(t[`checks_${c}`], c);
    for (const a of ["safe", "careful"]) assert.ok(t[`assessment_${a}`], a);
    for (const r of ["success", "failed", "unknown"]) assert.ok(t[`action_${r}`], r);
  }
});
