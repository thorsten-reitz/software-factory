// Tests für die Admin-Seite. Ausführen: node --test admin/main.test.ts (Node 22.6+; ohne systemd, Docker, GitHub)

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../runner/config.ts";

// ---------- Simulierte Befehle (Bun.spawn) ----------

type Call = { cmd: string[] };
const calls: Call[] = [];
/** Laufende Factory-Container: Name → [repo, issue, phase] */
let containers: Record<string, [string, number, string]> = {};
let improveRunning = false;
/** Laufender Triage-Lauf (#79): Repo und PRs, sonst null */
let triageRunning: { repo: string; prs: number[] } | null = null;
let systemctlShow = "ActiveState=active\nSubState=running\nNRestarts=0\nExecMainStatus=0\nActiveEnterTimestamp=Mon 2026-12-01 10:00:00 UTC\n";
let journal = "";
/** Aufgezeichnete Antworten von GitHub pro Repo: GraphQL (repository), Specs, wartende Läufe; Fehler pro Repo */
let graphs: Record<string, any> = {};
let specAnswers: Record<string, any> = {};
let waitingRuns: Record<string, any[]> = {};
let pendingDeployments: Record<string, any[]> = {};
let ghFails: Record<string, string> = {};
/** Aufgezeichnete Antworten der Abfrage für den Verlauf eines Issues: "repo#nr" → repository */
let issueAnswers: Record<string, any> = {};
/** Neueste Veröffentlichung je Repo (gh api repos/…/releases/latest --jq .tag_name) */
let releases: Record<string, string> = {};
let dockerDown = false;
/** gh repo list <owner> (#49): Besitzer → Repos */
let repoLists: Record<string, any[]> = {};
/** Factory-Repo (#69): URL von origin, Tags auf dem laufenden Commit, Antwort von GET repos/…/releases */
let originUrl = "";
let tagsAtCommit = "";
let allTags = "";
let releaseList: any[] | null = null;
/**
 * Aufgezeichnete Geschichte des Standard-Branches je Repo (#87): Commits älteste zuerst, je Commit INDEX.md (oder null), ob die
 * Spec-Datei da ist und der PR, mit dem er kam. truncated: GitHub meldet weitere Seiten. fail: Abfrage scheitert.
 */
type HistCommit = { oid: string; at: string; index: string | null; spec: boolean; pr?: { number: number; mergedAt: string; base?: string } };
let histories: Record<string, { commits: HistCommit[]; truncated?: boolean; fail?: string }> = {};
/** Aufgezeichnete Antwort der Abfrage für Releases und Deployments eines Merge-Commits (#88) */
let deliveryAnswers: Record<string, { repository?: any; errors?: any[]; fail?: string }> = {};
function historyAnswer(repo: string, cmd: string[], query: string): any {
  const h = histories[repo] ?? { commits: [] };
  const byOid = (oid: string) => h.commits.find((c) => c.oid === oid);
  const nodesOf = (cs: HistCommit[]) => [...cs].reverse().map((c) => ({ oid: c.oid, committedDate: c.at, url: `https://github.com/${repo}/commit/${c.oid}` }));
  // Abfrage je Repo (Übersicht): INDEX.md seitenweise, auf der ersten Seite die Geschichte jeder Spec-Datei (hier nur PROJ-3)
  if (query.includes("indexHistory") && !query.includes("$spec")) {
    const first = argValue(cmd, "ci") === "null";
    const target: any = { indexHistory: { pageInfo: { hasNextPage: !!h.truncated, endCursor: "cursor" }, nodes: first ? nodesOf(h.commits) : [] } };
    for (let k = 0; argValue(cmd, `p${k}`); k++) {
      target[`specHistory${k}`] = { pageInfo: { hasNextPage: false }, nodes: argValue(cmd, `p${k}`) === "features/PROJ-3-export/spec.md" ? nodesOf(h.commits.filter((c) => c.spec)) : [] };
    }
    return { defaultBranchRef: { name: "main", target } };
  }
  if (query.includes("indexText0")) {
    const out: any = {};
    for (let k = 0; argValue(cmd, `t${k}`); k++) { const c = byOid(argValue(cmd, `t${k}`)!.split(":")[0]); out[`indexText${k}`] = c?.index ? { text: c.index } : null; }
    return out;
  }
  if (query.includes("indexHistory")) {
    const first = argValue(cmd, "ci") === "null" && argValue(cmd, "cs") === "null";
    const page = (on: boolean) => (on ? { pageInfo: { hasNextPage: !!h.truncated, endCursor: "cursor" },
      nodes: first ? [...h.commits].reverse().map((c) => ({ oid: c.oid, committedDate: c.at, url: `https://github.com/${repo}/commit/${c.oid}` })) : [] } : undefined);
    return { defaultBranchRef: { name: "main", target: { indexHistory: page(argValue(cmd, "mi") === "true"), specHistory: page(argValue(cmd, "ms") === "true") } } };
  }
  const out: any = {};
  for (let k = 0; argValue(cmd, `i${k}`) || argValue(cmd, `o${k}`); k++) {
    if (query.includes("probeIndex")) {
      const c = byOid(argValue(cmd, `i${k}`)!.split(":")[0]);
      out[`probeIndex${k}`] = c?.index ? { text: c.index } : null;
      out[`probeSpec${k}`] = c?.spec ? { byteSize: 1200 } : null;
    } else {
      const c = byOid(argValue(cmd, `o${k}`)!);
      out[`landing${k}`] = { associatedPullRequests: { nodes: c?.pr ? [{ number: c.pr.number, url: `https://github.com/${repo}/pull/${c.pr.number}`,
        mergedAt: c.pr.mergedAt, baseRefName: c.pr.base ?? "main" }] : [] } };
    }
  }
  return out;
}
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
    else if (bin === "docker" && a1 === "ps" && cmd.includes("label=sf.triage=1")) out = triageRunning ? "sf-triage-a-b\n" : "";
    else if (bin === "docker" && a1 === "inspect" && a2 === "sf-triage-a-b" && triageRunning) {
      out = JSON.stringify([{ Config: { Labels: { "sf.triage": "1", "sf.repo": triageRunning.repo, "sf.prs": triageRunning.prs.join(",") } },
        State: { Running: true, StartedAt: "2026-12-10T10:00:00Z", FinishedAt: "", ExitCode: 0 } }]);
    }
    else if (bin === "docker" && a1 === "inspect") {
      const c = containers[a2];
      out = JSON.stringify([{ Config: { Labels: c ? { "sf.repo": c[0], "sf.issue": String(c[1]), "sf.phase": c[2], "sf.mode": "new" } : {} },
        State: { Running: true, StartedAt: "2026-12-01T10:00:00Z", FinishedAt: "", ExitCode: 0 } }]);
    }
    else if (bin === "docker" && a1 === "image") out = "2026-11-30T08:00:00Z\n";
    else if (bin === "systemctl" && a1 === "show") out = cmd.includes("--value") ? "inactive\n" : systemctlShow;
    else if (bin === "journalctl") out = journal;
    else if (bin === "git" && cmd.includes("rev-parse")) out = "9fdfc2b\n";
    else if (bin === "git" && cmd.includes("get-url")) out = originUrl + "\n";
    else if (bin === "git" && cmd.includes("--points-at")) out = tagsAtCommit;
    else if (bin === "git" && cmd.includes("tag") && cmd.includes("--list")) out = allTags;
    else if (bin === "git" && cmd.includes("rev-list")) out = "2\n";
    else if (bin === "gh" && a1 === "repo" && a2 === "list") {
      if (repoLists[cmd[3]]) out = JSON.stringify(repoLists[cmd[3]]); else { code = 1; out = `HTTP 404: owner ${cmd[3]} not found`; }
    }
    else if (bin === "gh" && a1 === "api" && a2 === "graphql") {
      const repo = `${argValue(cmd, "owner")}/${argValue(cmd, "name")}`;
      const query = argValue(cmd, "query") ?? "";
      if (ghFails[repo]) { code = 1; out = ghFails[repo]; }
      else if (query.includes("closedFactory")) out = JSON.stringify({ data: { repository: graphs[repo] ?? null } });
      else if (query.includes("deliveries")) {
        const d = deliveryAnswers[repo];
        if (!d || d.fail) { code = 1; out = d?.fail ?? "HTTP 403: Resource not accessible by integration"; }
        else out = JSON.stringify({ data: { repository: d.repository }, ...(d.errors ? { errors: d.errors } : {}) });
      }
      else if (/indexHistory|probeIndex|landing0|indexText0/.test(query)) {
        if (histories[repo]?.fail) { code = 1; out = histories[repo].fail!; } else out = JSON.stringify({ data: { repository: historyAnswer(repo, cmd, query) } });
      }
      else if (query.includes("LABELED_EVENT, ISSUE_COMMENT")) out = JSON.stringify({ data: { repository: issueAnswers[`${repo}#${argValue(cmd, "number")}`] ?? null } });
      else out = JSON.stringify({ data: { repository: specAnswers[repo] ?? {} } });
    }
    else if (bin === "gh" && a1 === "api") {
      const m = a2.match(/^repos\/([^/]+\/[^/]+)\/actions\/runs(?:\/(\d+)\/pending_deployments|\?status=waiting.*)$/);
      const rel = a2.match(/^repos\/([^/]+\/[^/]+)\/releases\/latest$/);
      if (/^repos\/[^/]+\/[^/]+\/releases\?per_page=50$/.test(a2)) { if (releaseList) out = JSON.stringify(releaseList); else { code = 1; out = "HTTP 404: Not Found"; } }
      else if (rel) { if (releases[rel[1]]) out = releases[rel[1]] + "\n"; else { code = 1; out = "HTTP 404: Not Found"; } }
      else if (m && m[2]) out = JSON.stringify(pendingDeployments[m[2]] ?? []);
      else if (m) out = JSON.stringify({ total_count: (waitingRuns[m[1]] ?? []).length, workflow_runs: waitingRuns[m[1]] ?? [] });
      else { code = 1; out = `unexpected gh api ${a2}`; }
    }
    return {
      stdout: streamOf(code ? "" : out), stderr: streamOf(code ? out : ""), kill() {}, exited: Promise.resolve(code),
    };
  },
};

const {
  ATTENTION, adminSecret, boardView, createHandler, csrfToken, lastConfigError, requestRepoAction, unitArgs, withRepoState, logFilter, loginOf, parseShow, readAction,
  reconcileAction, requestStop, runnerHealth, sse, startAction, status,
} = await import("./main.ts");
const {
  board, deriveRepo, openPrerequisites, parseIndex, reportFields, resetBoardCache, runSummaries, sortCards, specPath, specsToRead,
  titleHasId, BOARD_QUERY, depLevel, isDepBot, isSecurityUpdate, parseDepTitle,
} = await import("./board.ts");
const { ADMIN_TEXT } = await import("./strings.ts");
const { PAGE_JS, pageHtml } = await import("./page.ts");
// Include the workspace contract in the same entry point used by PR and release CI.
await import("./workspace-preference-api-tests.ts");
await import("./workspace-tests.ts");
await import("./workspace-map-tests.ts");
await import("./workspace-store-tests.ts");
await import("./workspace-delivery-store-tests.ts");
await import("./workspace-delivery-api-tests.ts");
await import("./workspace-assessment-store-tests.ts");
await import("./workspace-assessment-contract-tests.ts");
await import("./workspace-evidence-tests.ts");
await import("./workspace-assessment-view-tests.ts");
await import("./workspace-assessment-api-tests.ts");
await import("./workspace-document-store-tests.ts");
await import("./workspace-document-api-tests.ts");
await import("./workspace-context-view-tests.ts");
await import("./workspace-assistant-view-tests.ts");
await import("./workspace-assistant-tests.ts");
await import("./workspace-run-api-tests.ts");
await import("./workspace-run-view-tests.ts");
await import("./workspace-continuation-api-tests.ts");
await import("./workspace-continuation-view-tests.ts");
await import("./workspace-experiment-store-tests.ts");
await import("./workspace-experiment-view-tests.ts");
await import("./workspace-contribution-sources-tests.ts");
await import("./workspace-contribution-api-tests.ts");
await import("./workspace-handover-tests.ts");
await import("./workspace-facts-tests.ts");
await import("./workspace-scope-tests.ts");
await import("./workspace-security-api-tests.ts");
await import("./workspace-work-facts-tests.ts");
await import("./workspace-clarification-tests.ts");
await import("./workspace-queue-tests.ts");
await import("./workspace-pr-evidence-api-tests.ts");
await import("./workspace-perspective-preferences-tests.ts");
await import("./workspace-perspective-review-tests.ts");
await import("./workspace-perspective-api-tests.ts");
await import("./workspace-observations-tests.ts");
await import("./workspace-scenario-api-tests.ts");
await import("./workspace-measurement-api-tests.ts");
await import("./workspace-specialist-api-tests.ts");
await import("./workspace-changes-api-tests.ts");
await import("./workspace-usage-view-tests.ts");
await import("./workspace-local-view-tests.ts");
const { resetReleaseCache } = await import("./health.ts");
const {
  addRepoLabels, attachableFrom, codeownersCovers, knownOwners, operatingMode, plannedHere, repoCommand, resetRepoCaches, setupCheck,
  ADD_REPO_SCRIPT, REPO_CONTROL_SCRIPT,
} = await import("./repos.ts");
const {
  highestTag, notReversible, parseReleases, readReleaseState, releasesBetween, repoFromRemote, resetReleasesCache, rollbackTarget,
  sortReleases, versionView, fetchReleases, releaseFailure, withTags,
} = await import("./release.ts");
const { heldUntil, holdFile, stopDir } = await import("../runner/control.ts");

const DOMAIN = "sf-admin.example.org";
const cfg = (extra: Partial<Config> = {}): Config => ({
  repos: ["a/b", "c/d"], label: "factory", maxParallel: 2, model: "opus", workflow: "starter-kit", pollSeconds: 60,
  jobTimeoutMinutes: 90, image: "software-factory-job:latest", dataDir: mkdtempSync(join(tmpdir(), "sf-admin-")),
  containerMemory: "3g", maxReworks: 2, language: "de", factoryRepo: "me/software-factory",
  admin: { domain: DOMAIN, users: ["Thorsten-Reitz"], oauthClientId: "x" }, ...extra,
});
const reset = () => {
  calls.length = 0; containers = {}; improveRunning = false; triageRunning = null; dockerDown = false;
  graphs = {}; specAnswers = {}; waitingRuns = {}; pendingDeployments = {}; ghFails = {}; issueAnswers = {}; histories = {}; deliveryAnswers = {}; releases = {}; resetBoardCache(); resetReleaseCache();
  originUrl = ""; tagsAtCommit = ""; allTags = ""; releaseList = null; resetReleasesCache(); repoLists = {}; resetRepoCaches();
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
  number, title, url: `https://github.com/a/b/pull/${number}`, createdAt, isDraft: false, isCrossRepository: false, headRefName: head, author: { login: "someone" },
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
    { number: 50, url: "https://github.com/a/b/pull/50", isCrossRepository: false, headRefName: "factory/80", mergedAt: "2026-12-09T10:00:00Z" },
    { number: 49, url: "https://github.com/a/b/pull/49", isCrossRepository: false, headRefName: "feature/by-hand", mergedAt: "2026-12-09T09:00:00Z" },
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

// ---------- Abhängigkeits-Updates von Bots (#79) ----------

const depGraph = () => ({
  url: "https://github.com/a/b",
  prs: { nodes: [
    ghPr(30, "dependabot/maven/surefire", "build(deps): bump org.apache.maven.plugins:maven-surefire-plugin from 3.2.2 to 3.2.5", "2026-12-05T10:00:00Z", "SUCCESS", { author: { login: "dependabot" } }),
    ghPr(31, "dependabot/pip/cryptography", "Bump cryptography from 50.0.0 to 51.0.0 in the pip group", "2026-12-06T10:00:00Z", "FAILURE", { author: { login: "app/dependabot" } }),
    ghPr(32, "renovate/temurin", "chore(deps): update eclipse-temurin docker tag to v25", "2026-12-07T10:00:00Z", "PENDING", { author: { login: "renovate[bot]" } }),
    ghPr(33, "dependabot/npm/lodash", "Bump lodash from 4.17.20 to 4.17.21", "2026-12-04T10:00:00Z", "SUCCESS",
      { author: { login: "dependabot[bot]" }, labels: { nodes: [{ name: "dependencies" }, { name: "security" }] } }),
    ghPr(34, "renovate/jackson", "Update dependency com.fasterxml.jackson.core:jackson-databind to v2.15.1 [SECURITY]", "2026-12-04T11:00:00Z", "SUCCESS", { author: { login: "renovate[bot]" } }),
    ghPr(35, "renovate/factory-pipelines-1.x", "Update thorsten-reitz/factory-pipelines action to v1.4.0", "2026-12-03T10:00:00Z", "SUCCESS", { author: { login: "renovate[bot]" } }),
    ghPr(36, "factory/9", "Bump x from 1.0.0 to 2.0.0", "2026-12-02T10:00:00Z", "SUCCESS", { author: { login: "dependabot[bot]" } }),
    ghPr(37, "feature/y", "Mensch-PR", "2026-12-08T10:00:00Z"),
  ] },
});

test("Abhängigkeits-Updates: Bot-PRs in der Gruppe, Sicherheits-Updates, factory-pipelines und factory/-Branches bleiben Einträge", () => {
  const { items, deps } = derive({ graph: depGraph(), specs: {}, waiting: [], summaries: new Map() });
  assert.deepEqual(deps.map((d) => d.number), [30, 31, 32], "älteste zuerst");
  assert.deepEqual(items.map((i) => `${i.kind}:${i.number}`), ["pr:36", "pr:35", "pr:33", "pr:34", "pr:37"]);
  assert.deepEqual(deps[0], {
    number: 30, url: "https://github.com/a/b/pull/30", since: "2026-12-05T10:00:00Z", level: "patch",
    title: "build(deps): bump org.apache.maven.plugins:maven-surefire-plugin from 3.2.2 to 3.2.5",
    checks: { state: "success", passed: 4, total: 4 },
    dependency: "org.apache.maven.plugins:maven-surefire-plugin", from: "3.2.2", to: "3.2.5",
  });
  assert.equal(deps[1].level, "major");
  assert.equal(deps[1].checks.state, "failure");
  assert.deepEqual([deps[2].level, deps[2].dependency, deps[2].from, deps[2].to], ["major", "eclipse-temurin", undefined, "v25"]);
});

test("Abhängigkeits-Updates: zählen nicht als 'braucht dich' und ändern die Reihenfolge der Karten nicht", () => {
  const graph = depGraph();
  graph.prs.nodes = graph.prs.nodes.filter((p: any) => [30, 31, 32].includes(p.number));
  const old = derive({ graph, specs: {}, waiting: [], summaries: new Map() });
  assert.equal(old.items.length, 0);
  assert.equal(old.deps.length, 3);
  const fresh = derive({ graph: { url: "https://github.com/c/d", prs: { nodes: [ghPr(5, "feature/z", "Neu", "2026-12-10T11:00:00Z")] } }, specs: {}, waiting: [], summaries: new Map() });
  const card = (repo: string, d: { items: any[]; deps: any[] }) => ({ repo, url: `https://github.com/${repo}`, error: null, deploys: [], progress: [], done: [], pipelines: null, ...d });
  const cards = [card("a/b", old), card("c/d", fresh)];
  assert.deepEqual(sortCards(cards).map((c) => c.repo), ["c/d", "a/b"], "die alten Updates ziehen a/b nicht nach oben");
  assert.equal(cards.reduce((n, c) => n + c.items.length, 0), 1);
});

test("Abhängigkeits-Updates: Stufe aus dem Titel", () => {
  const p = (t: string) => parseDepTitle(t);
  assert.deepEqual(p("Bump lodash from 4.17.20 to 4.17.21"), { level: "patch", dependency: "lodash", from: "4.17.20", to: "4.17.21" });
  assert.deepEqual(p("build(deps-dev): bump vite from 5.1.0 to 5.2.0 in /web"), { level: "minor", dependency: "vite", from: "5.1.0", to: "5.2.0" });
  assert.deepEqual(p("Bump cryptography from 50.0.0 to 51.0.0 in the pip group"), { level: "major", dependency: "cryptography", from: "50.0.0", to: "51.0.0" });
  assert.equal(p("Bump eclipse-temurin from 21-jre to 25-jre").level, "major");
  assert.equal(p("Bump actions/checkout from v4 to v4.1.0").level, "minor");
  assert.equal(p("Update dependency foo to v5").level, "major");
  // Digest, Gruppe ohne Versionen, Unlesbares: unbekannt, ohne Angaben (die Seite zeigt dann den Titel)
  assert.deepEqual(p("Bump node from `1a2b3c4` to `5d6e7f8`"), { level: "unknown" });
  assert.deepEqual(p("chore(deps): update docker/build-push-action digest to 4f58ea7"), { level: "unknown" });
  assert.deepEqual(p("Bump the maven group across 1 directory with 3 updates"), { level: "unknown" });
  assert.deepEqual(p("Update all non-major dependencies"), { level: "unknown" });
  assert.deepEqual(p("Update dependency foo to v1.2.3"), { level: "unknown" });
  assert.deepEqual(p("Bump x from 1.2.3 to 1.2.3-rc1"), { level: "unknown" });
  assert.deepEqual(p("Weekly maintenance"), { level: "unknown" });
  assert.equal(depLevel("1.2", "1.2.1"), "patch");
  assert.equal(depLevel("abc", "1.0.0"), "unknown");
});

test("Abhängigkeits-Updates: Bots in jeder Schreibweise, Sicherheits-Signal aus Labels und Titel", () => {
  for (const l of ["dependabot[bot]", "app/dependabot", "dependabot", "renovate[bot]", "app/renovate", "renovate-bot"]) assert.ok(isDepBot(l), l);
  for (const l of ["someone", "github-actions[bot]", undefined]) assert.ok(!isDepBot(l), String(l));
  assert.ok(isSecurityUpdate({ title: "x", labels: { nodes: [{ name: "Security" }] } }));
  assert.ok(isSecurityUpdate({ title: "Update dependency x to v2 [SECURITY]" }));
  assert.ok(!isSecurityUpdate({ title: "Bump x from 1 to 2", labels: { nodes: [{ name: "dependencies" }] } }));
});

test("Abhängigkeits-Updates: die Seite rendert die Gruppe eingeklappt und hält sie über das Neuladen offen", () => {
  assert.match(PAGE_JS, /function depsNode\(c\)/);
  assert.match(PAGE_JS, /c\.repo \+ ":deps"/);
  assert.match(PAGE_JS, /openLists\.has\(key\)/);
  assert.match(PAGE_JS, /c\.pipelines \? pipelinesNode\(c\.pipelines\) : null,\s*depsNode\(c\)/);
  for (const lang of ["de", "en"] as const) for (const k of ["depsList", "level_patch", "level_minor", "level_major", "level_unknown", "depNoChecks"]) {
    assert.ok((ADMIN_TEXT[lang] as Record<string, string>)[k], `${lang}.${k}`);
  }
  assert.equal(ADMIN_TEXT.de.depsList, "Abhängigkeits-Updates ({n})");
  assert.equal(ADMIN_TEXT.en.level_unknown, "unknown");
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
  // Checkliste der Einrichtung (#49): eigene Zusatzabfragen (Umgebungen, Variablen), SETUP_TTL_MS im Cache; c/d hat
  // keine Board-Abfrage, also auch keine Checkliste
  const setupCalls = (repo: string) => gh.filter((cmd) => new RegExp(`^repos/${repo}/(environments|actions/variables)`).test(String(cmd[2]))).length;
  assert.ok(setupCalls("a/b") >= 1 && setupCalls("a/b") <= 4, String(setupCalls("a/b")));
  assert.equal(setupCalls("c/d"), 0);
  assert.equal(per("a/b") - setupCalls("a/b"), 4);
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
    for (const k of [...ATTENTION, "hold", "approval", "incident", "deployFailed", "pr", "todo", "spec"]) assert.ok(t[`kind_${k}`], k);
    for (const d of ["ok", "failed", "running", "waiting", "unknown"]) assert.ok(t[`deploy_${d}`], d);
    for (const c of ["success", "failure", "pending"]) assert.ok(t[`checks_${c}`], c);
    for (const a of ["safe", "careful"]) assert.ok(t[`assessment_${a}`], a);
    for (const r of ["success", "failed", "unknown"]) assert.ok(t[`action_${r}`], r);
  }
});

// ---------- Verlauf und Statistik (#50) ----------

const { classify, comparePeriods, computeStats, statRows, statsCommand, totals } = await import("./stats.ts");
const { buildTimeline, issueTimeline, parseIssueGraph, resetTimelineCache } = await import("./timeline.ts");
const { issueLists } = await import("./board.ts");
const { spawnSync } = await import("node:child_process");

const at = (s: string) => Date.parse(s);
const ev = (t: string, from: string | null, to: string, extra: Record<string, unknown> = {}) => ({ t, repo: "a/b", issue: 7, from, to, ...extra });
const metric = (t: string, phase: string, mode: string, status: string, seconds: number, extra: Record<string, unknown> = {}) =>
  ({ t, repo: "a/b", issue: 7, phase, mode, status, seconds, turns: 10, costUsd: 1, ...extra });
/** Ein fertiges Issue: Prüfung, Warteschlange, Bau mit Rückfrage, Antwort, Bau, Warteschlange, Abnahme, Review bis zum Merge */
const finishedEvents = () => [
  ev("2026-12-08T09:02:00.000Z", null, "new"),
  ev("2026-12-08T09:03:00.000Z", "new", "checking"),
  ev("2026-12-08T09:07:20.000Z", "checking", "approved"),
  ev("2026-12-08T09:18:00.000Z", "approved", "working"),
  ev("2026-12-08T09:49:10.000Z", "working", "question"),
  ev("2026-12-08T13:29:10.000Z", "question", "working"),
  ev("2026-12-08T14:00:10.000Z", "working", "accepting"),
  ev("2026-12-08T14:20:10.000Z", "accepting", "review"),
  ev("2026-12-09T09:00:00.000Z", "review", "done"),
];
const finishedRuns = () => [
  metric("2026-12-08T09:07:15.000Z", "check", "new", "approved", 240),
  metric("2026-12-08T09:49:05.000Z", "build", "new", "question", 1860),
  metric("2026-12-08T14:00:05.000Z", "build", "answer", "accepting", 1800),
  metric("2026-12-08T14:20:05.000Z", "accept", "new", "review", 600),
];
const changesOf = (evs: any[]) => evs.map((e) => ({ at: at(e.t), to: e.to, needs: e.needs }));

test("Lücken: Lauf ist Agent-Zeit, Rückfrage und Review warten auf dich, freigegeben und Arbeitsstatus ohne Lauf sind Warteschlange", () => {
  const evs = finishedEvents();
  const segs = classify(changesOf(evs), finishedRuns() as any, at(evs[0].t), at(evs[evs.length - 1].t));
  assert.deepEqual(segs.map((s) => s.run ? `agent:${s.run.phase}` : `${s.category}:${s.status}`), [
    "queued:new", "agent:check", "queued:approved", "agent:build", "you:question", "agent:build", "queued:accepting", "agent:accept", "you:review",
  ]);
  // Lückenlos und ohne Überlappung
  for (let i = 1; i < segs.length; i++) assert.equal(segs[i].start, segs[i - 1].end);
  const t = totals(segs);
  assert.equal(t.total, at("2026-12-09T09:00:00Z") - at("2026-12-08T09:02:00Z"));
  assert.equal(t.agent, 4595_000, "Läufe samt kurzer Takt-Lücken (unter 2 min) an ihren Rändern");
  assert.equal(t.queued, 1295_000, "neu 1 min, freigegeben 10 min 40 s, Abnahme wartet 9 min 55 s");
  assert.equal(t.you, 80390_000, "Rückfrage 3 h 40 min, Review bis zum Merge");
  assert.equal(t.other, 0);
  assert.equal(t.agent + t.you + t.queued + t.other, t.total);
});

test("Lücken: Warten mit Abhängigkeiten und pausiert sind anderes Warten, Warten ohne Abhängigkeit wartet auf dich", () => {
  const changes = [
    { at: at("2026-12-08T10:00:00Z"), to: "waiting", needs: [91] },
    { at: at("2026-12-08T11:00:00Z"), to: "waiting" },
    { at: at("2026-12-08T12:00:00Z"), to: "paused" },
    { at: at("2026-12-08T13:00:00Z"), to: "review" },
  ];
  const segs = classify(changes, [], at("2026-12-08T10:00:00Z"), at("2026-12-08T14:00:00Z"));
  assert.deepEqual(segs.map((s) => s.category), ["dependencies", "you", "paused", "you"]);
  assert.deepEqual(segs[0].needs, [91]);
  const t = totals(segs);
  assert.equal(t.other, 2 * 3600_000);
  assert.equal(t.you, 2 * 3600_000);
  assert.equal(t.agent + t.you + t.queued + t.other, t.total);
  assert.deepEqual(classify(changes, [], 5, 5), [], "ohne Dauer keine Abschnitte");
});

test("Verlauf aus events.jsonl: jeder Lauf mit Phase, Modus, Ergebnis, Schritten; jede Lücke benannt; Grund eines Fehlschlags", () => {
  const evs = [...finishedEvents().slice(0, 4), ev("2026-12-08T09:49:10.000Z", "working", "failed"), ev("2026-12-08T10:30:00.000Z", "failed", "working"),
    ev("2026-12-08T11:00:10.000Z", "working", "accepting")];
  const runs = [...finishedRuns().slice(0, 1), metric("2026-12-08T09:49:05.000Z", "build", "new", "failed", 1860),
    metric("2026-12-08T11:00:05.000Z", "build", "retry", "accepting", 1500)];
  const details = [{ at: at("2026-12-08T09:49:05.040Z"), phase: "build", problem: "Pflicht-Checks nicht grün", detail: "npm test: 2 failed" }];
  const t = buildTimeline({ repo: "a/b", issue: 7, label: "factory", events: evs as any, runs: runs as any, details, graph: null, now: at("2026-12-08T12:00:00Z") });
  assert.equal(t.source, "events");
  assert.equal(t.open, true);
  const lines = t.entries.map((e: any) => e.kind === "run" ? `run:${e.phase}:${e.mode}:${e.result}` : e.kind === "gap" ? `gap:${e.category}:${e.status}` : e.kind);
  assert.deepEqual(lines, ["start", "gap:queued:new", "run:check:new:approved", "gap:queued:approved", "run:build:new:failed", "gap:you:failed",
    "gap:queued:working", "run:build:retry:accepting", "gap:queued:accepting"]);
  const failed: any = t.entries.find((e: any) => e.kind === "run" && e.result === "failed");
  assert.equal(failed.problem, "Pflicht-Checks nicht grün");
  assert.equal(failed.detail, "npm test: 2 failed");
  assert.equal(failed.turns, 10);
  assert.equal(t.totals.agent + t.totals.you + t.totals.queued + t.totals.other, t.totals.total);
  assert.equal(t.totals.total, at("2026-12-08T12:00:00Z") - at("2026-12-08T09:02:00Z"));
});

/** Antwort der Abfrage für den Verlauf: ein Issue von vor events.jsonl, Statuswechsel nur als Label-Wechsel */
const oldIssueAnswer = () => ({
  issue: {
    title: "PROJ-3 Altes Issue", url: "https://github.com/a/b/issues/40", createdAt: "2026-11-01T08:00:00Z", closedAt: "2026-11-02T12:00:00Z",
    labels: { nodes: [{ name: "factory" }, { name: "factory:done" }] },
    timelineItems: { nodes: [
      { __typename: "LabeledEvent", createdAt: "2026-11-01T09:00:00Z", label: { name: "factory" } },
      { __typename: "LabeledEvent", createdAt: "2026-11-01T09:00:30Z", label: { name: "factory:new" } },
      { __typename: "LabeledEvent", createdAt: "2026-11-01T09:01:00Z", label: { name: "factory:checking" } },
      { __typename: "IssueComment", createdAt: "2026-11-01T09:01:05Z", url: "https://github.com/a/b/issues/40#c1", body: "<!-- software-factory:claimed -->\\nÜbernommen", author: { login: "factory-bot" } },
      { __typename: "LabeledEvent", createdAt: "2026-11-01T09:05:00Z", label: { name: "factory:waiting" } },
      { __typename: "IssueComment", createdAt: "2026-11-01T09:05:02Z", url: "https://github.com/a/b/issues/40#c2", body: "<!-- software-factory:waiting:check -->\\n<!-- software-factory-needs: 39 -->", author: { login: "factory-bot" } },
      { __typename: "LabeledEvent", createdAt: "2026-11-01T15:00:00Z", label: { name: "factory:checking" } },
      { __typename: "LabeledEvent", createdAt: "2026-11-01T15:04:00Z", label: { name: "factory:question" } },
      { __typename: "IssueComment", createdAt: "2026-11-01T18:00:00Z", url: "https://github.com/a/b/issues/40#c3", body: "Antwort: B", author: { login: "alex" } },
      { __typename: "LabeledEvent", createdAt: "2026-11-01T18:01:00Z", label: { name: "factory:working" } },
      { __typename: "LabeledEvent", createdAt: "2026-11-01T18:40:00Z", label: { name: "factory:review" } },
      { __typename: "LabeledEvent", createdAt: "2026-11-02T12:00:30Z", label: { name: "factory:done" } },
    ] },
  },
  pullRequests: { nodes: [{ isCrossRepository: false, number: 41, url: "https://github.com/a/b/pull/41", state: "MERGED", mergedAt: "2026-11-02T12:00:00Z" }] },
});

test("Verlauf eines Issues von vor der Einführung: aus den Label-Wechseln und Kommentaren auf GitHub", async () => {
  reset();
  resetTimelineCache();
  const c = cfg();
  writeFileSync(join(c.dataDir, "metrics.jsonl"), [
    { ...metric("2026-11-01T09:05:00.000Z", "check", "new", "waiting", 230), issue: 40 },
    { ...metric("2026-11-01T15:04:00.000Z", "check", "dependencies-merged", "question", 230), issue: 40 },
    { ...metric("2026-11-01T18:40:00.000Z", "build", "answer", "review", 2300), issue: 40 },
  ].map((m) => JSON.stringify(m)).join("\n") + "\n");
  // events.jsonl hat Zeilen, aber nicht von Anfang an für dieses Issue
  writeFileSync(join(c.dataDir, "events.jsonl"), JSON.stringify({ t: "2026-11-02T12:00:30.000Z", repo: "a/b", issue: 40, from: "review", to: "done" }) + "\n");
  issueAnswers["a/b#40"] = oldIssueAnswer();
  const t = await issueTimeline(c, "a/b", 40, null, at("2026-12-10T12:00:00Z"));
  assert.equal(t.source, "github");
  assert.equal(t.title, "PROJ-3 Altes Issue");
  assert.equal(t.start, "2026-11-01T09:00:00.000Z", "Übergabe: Label factory");
  assert.equal(t.open, false);
  assert.equal(t.links.pr, "https://github.com/a/b/pull/41");
  assert.equal(t.links.checks, "https://github.com/a/b/pull/41/checks");
  const gaps = t.entries.filter((e: any) => e.kind === "gap").map((e: any) => `${e.category}:${e.status}`);
  assert.deepEqual(gaps, ["queued:new", "dependencies:waiting", "you:question", "you:review"]);
  assert.deepEqual((t.entries.find((e: any) => e.category === "dependencies") as any).needs, [39]);
  assert.equal(t.entries.filter((e: any) => e.kind === "run").length, 3);
  const comments = t.entries.filter((e: any) => e.kind === "comment");
  assert.deepEqual(comments.map((e: any) => e.login), ["alex"], "nur Kommentare von Menschen, ohne Inhalt");
  assert.ok(!JSON.stringify(t).includes("Antwort: B"));
  assert.equal(t.totals.agent + t.totals.you + t.totals.queued + t.totals.other, t.totals.total);
  // GitHub nicht erreichbar: trotzdem ein Verlauf aus den Dateien, mit Hinweis
  resetTimelineCache();
  ghFails["a/b"] = "HTTP 502";
  const partial = await issueTimeline(c, "a/b", 40, null, at("2026-12-10T12:00:00Z"));
  assert.ok(partial.error?.includes("HTTP 502"));
  assert.equal(partial.entries.filter((e: any) => e.kind === "run").length, 3);
});

test("Verlauf über /api/timeline: nur beobachtete Repos und gültige Nummern; Lauf-Zusammenfassung mit Grund aus runs/", async () => {
  reset();
  resetTimelineCache();
  const c = cfg();
  const h = createHandler(() => c);
  for (const [q, code] of [["repo=x/y&issue=7", 400], ["repo=a/b&issue=0", 400], ["repo=a/b&issue=abc", 400]] as const) {
    assert.equal((await h(req(`/api/timeline?${q}`, { user: "thorsten-reitz" }))).status, code, q);
  }
  writeFileSync(join(c.dataDir, "events.jsonl"), [ev("2026-12-08T09:02:00.000Z", null, "new"), ev("2026-12-08T09:03:00.000Z", "new", "checking"),
    ev("2026-12-08T09:07:20.000Z", "checking", "failed")].map((e) => JSON.stringify(e)).join("\n") + "\n");
  writeFileSync(join(c.dataDir, "metrics.jsonl"), JSON.stringify(metric("2026-12-08T09:07:15.000Z", "check", "new", "failed", 240)) + "\n");
  mkdirSync(join(c.dataDir, "runs"));
  writeFileSync(join(c.dataDir, "runs", "2026-12-08T09-07-15-010Z__a__b__7__check.json"), JSON.stringify({
    repo: "a/b", issue: 7, phase: "check", status: "failed", problem: "Kein Ergebnis (status.json fehlt)",
    result: null, errTail: "Error: GH_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789 ungültig", reported: {},
  }));
  issueAnswers["a/b#7"] = { issue: { title: "PROJ-7 Neu", url: "https://github.com/a/b/issues/7", createdAt: "2026-12-08T09:00:00Z", closedAt: null,
    labels: { nodes: [{ name: "factory" }, { name: "factory:failed" }] }, timelineItems: { nodes: [] } }, pullRequests: { nodes: [] } };
  const res = await h(req("/api/timeline?repo=a/b&issue=7", { user: "thorsten-reitz" }));
  assert.equal(res.status, 200);
  const t = await res.json();
  assert.equal(t.source, "events");
  const run = t.entries.find((e: any) => e.kind === "run");
  assert.equal(run.problem, "Kein Ergebnis (status.json fehlt)");
  assert.ok(run.detail.includes("ungültig") && !run.detail.includes("ghp_abcdefghij"), run.detail);
  assert.equal(t.entries[t.entries.length - 1].category, "you");
});

test("Listen In Arbeit und Fertig in den letzten 7 Tagen", () => {
  const graph = recorded();
  graph.factory.nodes.push(ghIssue(96, "PROJ-15 Wartet", "waiting", "2026-12-10T08:00:00Z"), ghIssue(97, "PROJ-16 Neu", "new", "2026-12-10T11:30:00Z"));
  graph.closedFactory = { nodes: [
    { number: 70, title: "PROJ-5 Fertig", url: "https://github.com/a/b/issues/70", closedAt: "2026-12-08T10:00:00Z", labels: { nodes: [{ name: "factory" }, { name: "factory:done" }] } },
    { number: 71, title: "PROJ-6 Alt", url: "https://github.com/a/b/issues/71", closedAt: "2026-11-20T10:00:00Z", labels: { nodes: [{ name: "factory" }, { name: "factory:done" }] } },
    { number: 72, title: "PROJ-7 Zu ohne Merge", url: "https://github.com/a/b/issues/72", closedAt: "2026-12-09T10:00:00Z", labels: { nodes: [{ name: "factory" }, { name: "factory:review" }] } },
    { number: 73, title: "PROJ-8 Neuer fertig", url: "https://github.com/a/b/issues/73", closedAt: "2026-12-10T10:00:00Z", labels: { nodes: [{ name: "factory" }, { name: "factory:done" }] } },
  ] };
  const { progress, done } = issueLists(graph, at("2026-12-10T12:00:00Z"));
  assert.deepEqual(progress.map((p) => `${p.number}:${p.status}`), ["96:waiting", "95:working", "97:new"], "am längsten wartend zuerst");
  assert.deepEqual(done.map((p) => p.number), [73, 70], "neueste zuerst, nur factory:done, nur 7 Tage");
  // Gleiche Antwort, Board-Einträge unverändert: In Arbeit zählt nicht zu "wartet auf dich"
  const { items } = deriveRepo("a/b", { graph, specs: recordedSpecs(), waiting: recordedWaiting(), summaries: recordedRuns() }, at("2026-12-10T12:00:00Z"));
  assert.ok(!items.some((i) => i.number === 95 || i.number === 96 || i.number === 97));
});

test("Status: In Arbeit mit laufendem Lauf (wievielter, Schritt) und den Abhängigkeiten eines wartenden Issues", async () => {
  reset();
  const c = cfg({ repos: ["a/b"] });
  const graph = recorded();
  graph.factory.nodes.push(ghIssue(96, "PROJ-15 Wartet", "waiting", "2026-12-10T08:00:00Z"));
  graphs["a/b"] = graph;
  containers = { "sf-a-b-95": ["a/b", 95, "build"] };
  mkdirSync(join(c.dataDir, "jobs", "a__b__95"), { recursive: true });
  writeFileSync(join(c.dataDir, "jobs", "a__b__95", "status.json"), JSON.stringify({ step: "tests" }));
  writeFileSync(join(c.dataDir, "metrics.jsonl"), JSON.stringify({ ...metric("2026-12-10T08:00:00.000Z", "check", "new", "approved", 200), issue: 95 }) + "\n");
  writeFileSync(join(c.dataDir, "events.jsonl"), JSON.stringify({ t: "2026-12-10T08:00:00.000Z", repo: "a/b", issue: 96, from: "checking", to: "waiting", needs: [95] }) + "\n");
  const s = await status(c, "thorsten-reitz");
  const card = s.board.repos.find((r: any) => r.repo === "a/b")!;
  const p95 = card.progress.find((p: any) => p.number === 95)!;
  assert.deepEqual(p95.run, { n: 2, startedAt: "2026-12-01T10:00:00Z", phase: "build" });
  assert.equal(p95.step, "tests");
  assert.deepEqual(card.progress.find((p: any) => p.number === 96)!.needs, [95]);
});

/** Läufe und Statuswechsel relativ zu jetzt: Ereignis-Datei seit 20 Tagen, zwei gemergte Issues in den letzten 14 Tagen */
function statsData(dataDir: string, now: number) {
  const d = (days: number, h = 0) => new Date(now - days * 86400000 + h * 3600000).toISOString();
  const m = (t: string, issue: number, phase: string, mode: string, status: string, seconds: number, cost = 1, repo = "a/b") =>
    JSON.stringify({ t, repo, issue, phase, mode, status, seconds, turns: 12, costUsd: cost, model: "opus" });
  const e = (t: string, issue: number, from: string | null, to: string, repo = "a/b") => JSON.stringify({ t, repo, issue, from, to });
  writeFileSync(join(dataDir, "metrics.jsonl"), [
    m(d(25), 1, "check", "new", "question", 300), m(d(24), 1, "build", "new", "accepting", 1800, 3), m(d(24, 1), 1, "accept", "new", "review", 600),
    m(d(10), 2, "check", "new", "approved", 240), m(d(10, 1), 2, "build", "new", "accepting", 2000, 4), m(d(10, 2), 2, "accept", "new", "working", 500),
    m(d(10, 3), 2, "build", "rework", "accepting", 900), m(d(10, 4), 2, "accept", "new", "review", 400),
    m(d(6), 3, "check", "new", "approved", 200), m(d(6, 1), 3, "build", "new", "failed", 700), m(d(5), 3, "build", "retry", "accepting", 1500),
    m(d(5, 1), 3, "accept", "new", "review", 300),
    m(d(4), 9, "check", "new", "rejected", 100, 0.5, "c/d"),
    "kaputte Zeile",
  ].join("\n") + "\n");
  writeFileSync(join(dataDir, "events.jsonl"), [
    e(d(20), 5, "review", "done"), // Issue von vor der Datei: nicht ganz erfasst
    e(d(10, -1), 2, null, "new"), e(d(10, -0.95), 2, "new", "checking"), e(d(10, 0.02), 2, "checking", "approved"),
    e(d(10, 0.2), 2, "approved", "working"), e(d(10, 1.02), 2, "working", "accepting"), e(d(10, 2.02), 2, "accepting", "working"),
    e(d(10, 3.02), 2, "working", "accepting"), e(d(10, 4.02), 2, "accepting", "review"), e(d(9), 2, "review", "done"),
    e(d(6, -1), 3, null, "new"), e(d(6, -0.9), 3, "new", "checking"), e(d(6, 0.01), 3, "checking", "approved"), e(d(6, 0.5), 3, "approved", "working"),
    e(d(6, 1.01), 3, "working", "failed"), e(d(5, -1), 3, "failed", "working"), e(d(5, 0.01), 3, "working", "accepting"),
    e(d(5, 1.01), 3, "accepting", "review"), e(d(3), 3, "review", "done"),
  ].join("\n") + "\n");
}
const cli = (dataDir: string, args: string[]) => {
  const r = spawnSync(process.execPath, [...process.execArgv.filter((a) => !a.startsWith("--test")), join(import.meta.dirname, "..", "scripts", "factory-stats.ts"), ...args],
    { env: { ...process.env, FACTORY_METRICS: join(dataDir, "metrics.jsonl") }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

test("Statistik der Seite gleich der Ausgabe von factory-stats, für den Zeitraum davor und für vor/ab einem Datum", async () => {
  reset();
  const c = cfg();
  const now = Date.now();
  statsData(c.dataDir, now);
  const { statsFor } = await import("./main.ts");
  const prev = statsFor(c, { repo: "a/b", days: 14 }, now);
  assert.equal(prev.current.command, "factory-stats --tage 14 --repo a/b");
  assert.match(prev.previous.command, /^factory-stats --repo a\/b --seit \S+ --bis \S+$/);
  for (const side of [prev.current, prev.previous]) {
    const args = side.command.split(" ").slice(1);
    assert.deepEqual(JSON.parse(cli(c.dataDir, [...args, "--json"])), JSON.parse(JSON.stringify(side.summary)), side.command);
  }
  // Die neuen Zahlen: ab dem Beginn der Ereignis-Datei; der Zeitraum davor beginnt früher und hat keine
  assert.equal(prev.current.summary.ereignisse?.issues, 2);
  assert.equal(prev.previous.summary.ereignisse, null);
  const row = (rows: any[], key: string) => rows.find((r) => r.key === key);
  assert.equal(row(prev.previous.rows, "leadMedian").text, "–");
  assert.notEqual(row(prev.current.rows, "leadMedian").text, "–");
  assert.equal(row(prev.current.rows, "toReview").value, 2);
  // Die Zeile der Kommandozeile zeigt dieselben Texte
  const text = cli(c.dataDir, ["--tage", "14", "--repo", "a/b"]);
  assert.ok(text.includes(`Durchlaufzeit bis Merge      Median ${row(prev.current.rows, "leadMedian").text} (2 Issues)`), text);
  assert.ok(text.includes(`davon wartet auf dich      Median ${row(prev.current.rows, "youMedian").text}`), text);
  assert.ok(text.includes(`Laufzeit pro Aufgabe         Median ${row(prev.current.rows, "agentMedian").text}`), text);

  // Vor und ab einem Datum: je 14 Tage
  const split = new Date(now - 12 * 86400000).toISOString().slice(0, 10);
  const byDate = statsFor(c, { days: 14, split }, now);
  assert.equal(byDate.current.command, `factory-stats --seit ${split}T00:00:00.000Z --bis ${new Date(Date.parse(split) + 14 * 86400000).toISOString()}`);
  for (const side of [byDate.current, byDate.previous]) {
    assert.deepEqual(JSON.parse(cli(c.dataDir, [...side.command.split(" ").slice(1), "--json"])), JSON.parse(JSON.stringify(side.summary)), side.command);
  }
  assert.ok(byDate.current.summary.laeufe > 0 && byDate.previous.summary.laeufe > 0);
  // Über die Seite: nur erlaubte Zeiträume, Repos und Daten
  const h = createHandler(() => c);
  const get = (q: string) => h(req(`/api/stats?${q}`, { user: "thorsten-reitz" }));
  assert.equal((await get("days=14&repo=a/b")).status, 200);
  assert.equal((await get(`days=30&split=${split}`)).status, 200);
  for (const q of ["days=13", "repo=x/y", "split=gestern", "split=2026-13-45"]) assert.equal((await get(q)).status, 400, q);
});

test("Vergleichszeiträume und Kennzahlen aus Ereignissen", () => {
  const now = at("2026-12-10T12:00:00Z");
  const p = comparePeriods(14, null, now);
  assert.deepEqual(p.current, { days: 14 });
  assert.deepEqual(p.previous, { since: "2026-11-12T12:00:00.000Z", until: "2026-11-26T12:00:00.000Z" });
  const d = comparePeriods(7, "2026-12-01", now);
  assert.deepEqual(d, { current: { since: "2026-12-01T00:00:00.000Z", until: "2026-12-08T00:00:00.000Z" },
    previous: { since: "2026-11-24T00:00:00.000Z", until: "2026-12-01T00:00:00.000Z" } });
  // Durchlaufzeit und Teile eines fertigen Issues: genau die Summen der Zeitleiste
  const s = computeStats(finishedRuns() as any, finishedEvents() as any, { since: "2026-12-08T09:02:00.000Z", until: "2026-12-10" }, now);
  assert.equal(s.ereignisse?.issues, 1);
  assert.equal(s.ereignisse?.durchlaufzeitMedianSek, 86280);
  assert.equal(s.ereignisse?.wartetAufDichMedianSek, 80390);
  assert.equal(s.ereignisse?.warteschlangeMedianSek, 1295);
  assert.equal(statRows(s, "de").find((r) => r.key === "leadMedian")?.text, "23 h 58 min");
  // Zeitraum beginnt vor der ersten Zeile: keine Zahl, sondern "–"
  const early = computeStats(finishedRuns() as any, finishedEvents() as any, { since: "2026-12-01", until: "2026-12-10" }, now);
  assert.equal(early.ereignisse, null);
  assert.equal(statRows(early, "en").find((r) => r.key === "youMedian")?.text, "–");
  assert.equal(computeStats(finishedRuns() as any, null, {}, now).ereignisse, null, "ohne events.jsonl");
});

test("Seite: Statistik-Abschnitt, Texte für Phasen, Modi, Ergebnisse und Kennzahlen in beiden Sprachen", async () => {
  reset();
  const html = await (await createHandler(() => cfg())(req("/", { user: "thorsten-reitz" }))).text();
  assert.ok(html.includes('id="stats"') && html.includes('id="stats-repo"') && html.includes('id="stats-date"'));
  for (const t of [ADMIN_TEXT.de, ADMIN_TEXT.en] as Record<string, string>[]) {
    for (const m of ["new", "answer", "change-request", "retry", "rework", "resume", "dependencies-merged", "update", "reverify"]) assert.ok(t[`mode_${m}`], m);
    for (const r of ["approved", "waiting", "question", "rejected", "failed", "accepting", "review", "working", "paused", "reverify", "unresolved"]) assert.ok(t[`result_${r}`], r);
    for (const g of ["you", "queued", "dependencies", "paused", "other"]) assert.ok(t[`gap_${g}`], g);
    for (const p of ["new", "checking", "approved", "working", "accepting"]) assert.ok(t[`prog_${p}`], p);
    for (const r of statRows(computeStats([], null, {}), "de")) assert.ok(t[`stat_${r.key}`], r.key);
  }
});

// ---------- Gesundheit: Checks, Pipelines-Version, Kapazität, Grafana (#51) ----------

const {
  capacity, checksView, compareVersions, environmentsFrom, grafanaLinks, parseDockerSize, parseSize, pipelineCalls, pipelinesView,
  MIN_RESERVE_BYTES,
} = await import("./health.ts");
const { readdirSync } = await import("node:fs");
const GiB = 1024 ** 3;

const hcState = (checks: any[], extra: Record<string, unknown> = {}) => ({ healthchecks: { at: "2026-12-10T11:59:00.000Z", checks, ...extra } });
const hcCheck = (name: string, status: string, extra: Record<string, unknown> = {}) =>
  ({ name, slug: name, tags: "", status, lastPing: "2026-12-10T10:00:00+00:00", ...extra });
const incidentsCfg = (extra: Partial<Config> = {}) => cfg({ repos: ["a/b", "c/d"],
  incidents: { enabled: true, projects: { shop: "a/b", "shop-admin": "c/d", fremd: "x/nicht-beobachtet" } }, ...extra });

test("Checks: Zuordnung wie beim Incident-Intake, überfällige und ausgefallene zuerst, ohne Repo unter 'nicht zugeordnet'", () => {
  const view = checksView(incidentsCfg(), hcState([
    hcCheck("shop-production-readyz", "up"),
    hcCheck("shop-production-backup", "grace", { lastPing: "2026-12-09T03:00:00+00:00" }),
    hcCheck("restore-test", "down", { tags: "prod shop" }),
    hcCheck("shop-admin-staging-readyz", "new", { lastPing: null }),
    hcCheck("factory-heartbeat", "up"),
    hcCheck("fremd-production-readyz", "paused"),
    hcCheck("shop-x", "started"),
  ]) as any)!;
  assert.deepEqual(view.byRepo["a/b"].map((c) => `${c.name}:${c.state}`),
    ["restore-test:down", "shop-production-backup:late", "shop-production-readyz:up", "shop-x:up"]);
  assert.equal(view.byRepo["a/b"].find((c) => c.state === "late")!.lastPing, "2026-12-09T03:00:00+00:00");
  assert.deepEqual(view.byRepo["c/d"].map((c) => `${c.name}:${c.state}`), ["shop-admin-staging-readyz:never"], "längster Namensanfang");
  assert.deepEqual(view.unassigned.map((c) => `${c.name}:${c.project}:${c.repo}`),
    ["fremd-production-readyz:fremd:x/nicht-beobachtet", "factory-heartbeat::null"], "nicht verworfen, mit Projekt, wenn bekannt");
  // Ohne Intake oder ohne Stand (kein HEALTHCHECKS_API_KEY beim Runner): ausgeblendet
  assert.equal(checksView(cfg(), hcState([hcCheck("shop-x", "up")]) as any), null);
  assert.equal(checksView(incidentsCfg(), {}), null);
  // Quelle nicht erreichbar: letzter Stand bleibt, mit Fehler
  const err = checksView(incidentsCfg(), hcState([hcCheck("shop-x", "down")], { error: "HTTP 503", errorAt: "2026-12-10T12:00:00Z" }) as any)!;
  assert.equal(err.error, "HTTP 503");
  assert.equal(err.byRepo["a/b"][0].state, "down");
});

const workflows = (files: Record<string, string>) => ({ entries: Object.entries(files).map(([name, text]) => ({ name, object: { text } })) });

test("Pipelines-Version: Aufrufe aus den Workflows, Vergleich mit der neuesten Veröffentlichung, offener Renovate-PR", () => {
  const calls = pipelineCalls(workflows({
    "delivery.yml": "jobs:\n  delivery:\n    uses: thorsten-reitz/factory-pipelines/.github/workflows/delivery.yml@v0.4.0\n",
    "ci.yml": "jobs:\n  ci:\n    uses: 'thorsten-reitz/factory-pipelines/.github/workflows/checks.yml@0123456789abcdef0123456789abcdef01234567' # v0.4.2\n",
    "own.yml": "jobs:\n  x:\n    uses: actions/checkout@v4\n    steps:\n      - uses: thorsten-reitz/factory-pipelines/.github/actions/setup@main\n",
    "README.md": "uses: thorsten-reitz/factory-pipelines/x.yml@v9",
  }));
  assert.deepEqual(calls.map((c) => `${c.file}:${c.ref.slice(0, 7)}:${c.version}`),
    ["delivery.yml:v0.4.0:v0.4.0", "ci.yml:0123456:v0.4.2", "own.yml:main:null"]);
  assert.equal(compareVersions("v0.4.0", "v0.4.2"), -1);
  assert.equal(compareVersions("0.10.0", "v0.9.3"), 1);
  assert.equal(compareVersions("v0.4.2", "v0.4.2"), 0);
  assert.equal(compareVersions("v1", "v1.4.0"), 0, "Haupt-Tag folgt jeder 1.x");
  assert.equal(compareVersions("main", "v1.0.0"), null);
  const prs = recorded().prs.nodes;
  const view = pipelinesView(calls, "v0.4.2", prs)!;
  assert.deepEqual(view.versions, ["v0.4.0", "v0.4.2"]);
  assert.equal(view.outdated, true);
  assert.deepEqual(view.bump, { number: 112, url: "https://github.com/a/b/pull/112", title: "Renovate: factory-pipelines v0.4.2" });
  assert.deepEqual(view.unknown, ["main"]);
  const current = pipelinesView(pipelineCalls(workflows({ "d.yml": "    uses: o/factory-pipelines/.github/workflows/delivery.yml@v0.4.2" })), "v0.4.2", [])!;
  assert.equal(current.outdated, false);
  assert.equal(current.bump, undefined);
  assert.equal(pipelinesView(pipelineCalls(workflows({ "d.yml": "uses: o/factory-pipelines/x.yml@v0.4.0" })), null, [])!.outdated, false, "neueste unbekannt: keine Warnung");
  assert.equal(pipelinesView([], "v0.4.2", prs), null, "ohne Aufruf zeigt die Karte nichts");
  assert.deepEqual(pipelineCalls(null), []);
});

test("Bump-PR der Factory (#68): ein normaler PR-Eintrag, kein Issue-PR, keine Abhängigkeitsgruppe; die Pipelines-Zeile verlinkt ihn", () => {
  const graph = recorded();
  graph.prs.nodes.push(ghPr(120, "factory/pipelines-v9.9.9", "ci: factory-pipelines to v9.9.9", "2026-12-10T11:40:00Z", "PENDING", { author: { login: "owner" } }));
  const { items, deps } = derive({ graph });
  assert.ok(items.some((i: any) => i.kind === "pr" && i.number === 120));
  assert.ok(!deps.some((d) => d.number === 120));
  const view = pipelinesView(pipelineCalls(workflows({ "d.yml": "uses: thorsten-reitz/factory-pipelines/x.yml@v0.4.0" })), "v9.9.9", graph.prs.nodes)!;
  assert.equal(view.bump?.number, 120, "der Bump der Factory vor dem von Renovate");
});

test("pull requests from forks with the branch name of the factory are other people's: on the board and for the pipelines", () => {
  const fork = { isCrossRepository: true, author: { login: "stranger" } };
  const pr = (graph: any) => derive({ graph }).items.find((i: any) => i.kind === "review" && i.number === 91)?.pr?.number;
  const graph: any = recorded();
  graph.prs.nodes.unshift(ghPr(130, "factory/91", "Not the factory's", "2026-12-10T06:00:00Z", "SUCCESS", fork),
    ghPr(131, "factory/pipelines-v9.9.9", "Not a bump", "2026-12-10T06:00:00Z", "SUCCESS", fork));
  assert.equal(pr(graph), 58);
  assert.ok(derive({ graph }).items.some((i: any) => i.kind === "pr" && i.number === 130), "listed like any other pull request");
  const uses = pipelineCalls(workflows({ "d.yml": "uses: thorsten-reitz/factory-pipelines/x.yml@v0.4.0" }));
  assert.equal(pipelinesView(uses, "v9.9.9", graph.prs.nodes)!.bump?.number, 112);
  // Alone: the issue in review has no pull request
  graph.prs.nodes = graph.prs.nodes.filter((p: any) => p.number !== 58);
  assert.equal(pr(graph), undefined);
  // A merged one does not turn the secrets of the issue's build into to-dos
  graph.merged.nodes = graph.merged.nodes.map((p: any) => ({ ...p, isCrossRepository: true }));
  assert.ok(!derive({ graph }).items.some((i: any) => i.title === "MAIL_API_KEY"));
});

test("Board über GitHub: Pipelines-Version aus derselben Abfrage, neueste Veröffentlichung höchstens einmal pro Stunde", async () => {
  reset();
  const graph = recorded();
  (graph as any).workflows = workflows({ "delivery.yml": "    uses: thorsten-reitz/factory-pipelines/.github/workflows/delivery.yml@v0.4.0" });
  graphs["a/b"] = graph;
  graphs["c/d"] = { ...recorded(), url: "https://github.com/c/d", workflows: null };
  releases["thorsten-reitz/factory-pipelines"] = "v0.4.2";
  const c = cfg();
  const first = await board(c, at("2026-12-10T12:00:00Z"));
  const ab = first.repos.find((r) => r.repo === "a/b")!;
  assert.equal(ab.pipelines?.latest, "v0.4.2");
  assert.equal(ab.pipelines?.outdated, true);
  assert.equal(ab.pipelines?.bump?.number, 112);
  assert.equal(first.repos.find((r) => r.repo === "c/d")!.pipelines, null);
  const releaseCalls = () => calls.filter((x) => x.cmd[0] === "gh" && String(x.cmd[2]).endsWith("/releases/latest")).length;
  assert.equal(releaseCalls(), 1);
  resetBoardCache();
  await board(c, at("2026-12-10T12:30:00Z"));
  assert.equal(releaseCalls(), 1, "nach 30 Minuten noch aus dem Cache");
  resetBoardCache();
  await board(c, at("2026-12-10T13:01:00Z"));
  assert.equal(releaseCalls(), 2, "nach einer Stunde neu");
  // Veröffentlichung nicht abrufbar: Version ohne Vergleich, die Karte lädt
  reset();
  graphs["a/b"] = graph;
  const noRelease = (await board(c, at("2026-12-10T14:00:00Z"))).repos.find((r) => r.repo === "a/b")!;
  assert.deepEqual(noRelease.pipelines?.versions, ["v0.4.0"]);
  assert.equal(noRelease.pipelines?.latest, null);
  assert.equal(noRelease.error, null);
});

test("Kapazität: Budget nach den Konventionen, Zeilen und Reserve ergeben den Arbeitsspeicher, Warnungen bei Reserve und Platte", () => {
  assert.equal(parseSize("3g"), 3 * GiB);
  assert.equal(parseSize("1500m"), 1500 * 1024 ** 2);
  assert.equal(parseSize("1.5GB"), 1.5 * GiB);
  assert.equal(parseSize("768MiB"), 768 * 1024 ** 2);
  assert.equal(parseSize("viel"), null);
  assert.equal(parseDockerSize("38.2GB"), 38.2e9);
  assert.equal(parseDockerSize("1.5kB"), 1500);
  assert.equal(parseDockerSize("0B"), 0);
  const envs = environmentsFrom([
    { project: "omnomnomily-staging", memory: 768 * 1024 ** 2 }, { project: "omnomnomily-staging", memory: 512 * 1024 ** 2 },
    { project: "off-engine-staging", memory: 1.3 * GiB }, { project: "factory-observability", memory: 512 * 1024 ** 2 },
    { project: "bastel-production", memory: 0 },
  ]);
  assert.deepEqual(envs.map((e) => [e.name, e.unlimited]), [["omnomnomily-staging", 0], ["off-engine-staging", 0], ["bastel-production", 1]]);
  const c = capacity({ totalBytes: 16 * GiB, maxParallel: 2, containerMemory: "3g", observability: true, previews: 1, environments: envs,
    disk: { usedPct: 61, dataBytes: 12e9, dockerBytes: 38e9 } });
  assert.deepEqual(c.lines.map((l) => [l.key, Math.round((l.bytes / GiB) * 100) / 100]),
    [["agents", 6], ["observability", 1.5], ["system", 1], ["previews", 0.5], ["environments", 2.55]]);
  assert.equal(c.lines.reduce((n, l) => n + l.bytes, 0) + c.reserveBytes, 16 * GiB);
  assert.equal(Math.round((c.reserveBytes / GiB) * 100) / 100, 4.45);
  assert.deepEqual(c.warnings, ["unlimited"]);
  // Standard-Server ohne Vorschauen und Umgebungen: etwa 7,5 GB (Rechnung in conventions/README.md)
  const std = capacity({ totalBytes: 16 * GiB, maxParallel: 2, containerMemory: "3g", observability: true, previews: 0, environments: [], disk: null });
  assert.equal(std.reserveBytes, 7.5 * GiB);
  // Ohne Observability-Stack keine Zeile dafür; Reserve unter 1 GB und Platte über 85 %: Warnungen
  const small = { totalBytes: 7.5 * GiB, maxParallel: 2, containerMemory: "3g", observability: false, previews: 0, environments: [],
    disk: { usedPct: 86, dataBytes: null, dockerBytes: null } };
  const tight = capacity(small);
  assert.ok(!tight.lines.some((l) => l.key === "observability"));
  assert.ok(tight.reserveBytes < MIN_RESERVE_BYTES);
  assert.deepEqual(tight.warnings, ["reserve", "disk"]);
  assert.deepEqual(capacity({ ...small, totalBytes: 8 * GiB, disk: { usedPct: 85, dataBytes: null, dockerBytes: null } }).warnings, [],
    "genau 1 GB und 85 %: noch keine Warnung");
});

test("Grafana: Links nur mit observability.domain; Projektname aus incidents.projects, sonst der Repo-Name", () => {
  assert.equal(grafanaLinks(cfg()), null);
  const g = grafanaLinks(incidentsCfg({ observability: { domain: "grafana.example.org" } }))!;
  assert.equal(g.project("a/b"), "https://grafana.example.org/d/factory-projekt/projekt?var-projekt=shop");
  assert.equal(g.project("e/off-engine"), "https://grafana.example.org/d/factory-projekt/projekt?var-projekt=off-engine");
  assert.equal(g.host, "https://grafana.example.org/d/factory-projekt/projekt");
  assert.equal(grafanaLinks(cfg({ observability: { domain: "evil.example/x?y" } })), null);
});

test("Status: Checks je Karte aus dem Zustand des Runners, Kapazität, Grafana; ohne Schlüssel und Stack ausgeblendet, nichts schlägt fehl", async () => {
  reset();
  graphs["a/b"] = recorded();
  graphs["c/d"] = { ...recorded(), url: "https://github.com/c/d" };
  const key = process.env.HEALTHCHECKS_API_KEY;
  delete process.env.HEALTHCHECKS_API_KEY; // Die Seite hat keinen Schlüssel, die Checks kommen aus runner.json
  try {
    const plain = cfg();
    const s0 = await status(plain, "thorsten-reitz");
    assert.equal(s0.health.checks, null);
    assert.equal(s0.health.grafana, null);
    assert.ok(s0.board.repos.every((r: any) => r.checks === null && r.grafana === null));
    assert.ok(s0.health.capacity && s0.health.capacity.lines.length >= 4, "Kapazität auch ohne Observability-Stack");
    const c = incidentsCfg({ observability: { domain: "grafana.example.org" } });
    writeFileSync(join(c.dataDir, "runner.json"), JSON.stringify(hcState([hcCheck("shop-production-backup", "down"), hcCheck("factory-heartbeat", "up")])));
    const s = await status(c, "thorsten-reitz");
    const ab = s.board.repos.find((r: any) => r.repo === "a/b")!;
    assert.deepEqual(ab.checks!.map((x: any) => x.state), ["down"]);
    assert.equal(s.board.repos.find((r: any) => r.repo === "c/d")!.checks!.length, 0);
    assert.deepEqual(s.health.checks!.unassigned.map((x: any) => x.name), ["factory-heartbeat"]);
    assert.equal(ab.grafana, "https://grafana.example.org/d/factory-projekt/projekt?var-projekt=shop");
    assert.ok(s.health.capacity!.lines.some((l: any) => l.key === "observability"));
    // Docker nicht erreichbar: Karte und Kapazität laden trotzdem, Umgebungen als unbekannt markiert
    reset();
    graphs["a/b"] = recorded();
    dockerDown = true;
    const { resetCapacityCache } = await import("./health.ts");
    resetCapacityCache();
    const down = await status(c, "thorsten-reitz");
    assert.equal(down.health.capacity!.environmentsUnknown, true);
    assert.ok(down.board.repos.length === 2);
  } finally { process.env.HEALTHCHECKS_API_KEY = key; dockerDown = false; }
});

test("Die Admin-Seite liest kein Secret: kein secrets.env, kein Schlüssel von healthchecks.io oder Grafana im Code", () => {
  for (const f of readdirSync(import.meta.dirname).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
    const src = readFileSync(join(import.meta.dirname, f), "utf8");
    for (const secret of ["secrets.env", "HEALTHCHECKS_API_KEY", "GRAFANA_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) {
      assert.ok(!src.includes(secret), `${f} enthält ${secret}`);
    }
  }
});

test("Texte für Checks und Kapazität in beiden Sprachen", () => {
  for (const t of [ADMIN_TEXT.de, ADMIN_TEXT.en] as Record<string, string>[]) {
    for (const s of ["up", "late", "down", "paused", "never", "unknown"]) assert.ok(t[`check_${s}`], s);
    for (const k of ["agents", "observability", "system", "previews", "environments", "reserve"]) assert.ok(t[`cap_${k}`], k);
  }
});

// ---------- Versionen, Rollout und Weg zurück (#69) ----------

const rel = (tag: string, body = "", extra: Record<string, unknown> = {}) => ({
  tag_name: tag, name: tag, html_url: `https://github.com/me/software-factory/releases/tag/${tag}`,
  published_at: "2026-12-01T10:00:00Z", body, draft: false, prerelease: false, ...extra,
});
const GENERATED_NR = "## What's Changed\n### Not reversible\n* Neues Format von events.jsonl by @me in #80\n### Changes\n* Kleinkram by @me in #81\n\n**Full Changelog**: …";
const writeState = (c: Config, state: Record<string, unknown>) => writeFileSync(join(c.dataDir, "release.json"), JSON.stringify(state));

test("Versionsvergleich: numerisch je Stelle, nur Tags vX.Y.Z, höchster Tag eines Commits", () => {
  const tags = ["v1.10.0", "v1.9.0", "main", "v2.0.0", "v1.2", "v1.9.10", "v0.1.0"];
  assert.deepEqual(sortReleases(tags.map((tag) => ({ tag }))).map((r) => r.tag), ["v0.1.0", "v1.9.0", "v1.9.10", "v1.10.0", "v2.0.0"]);
  assert.equal(highestTag(["v1.2.0", "", "v1.10.0", "v1.9.9"]), "v1.10.0");
  assert.equal(highestTag(["", "nightly"]), null);
  const list = parseReleases(["v1.0.0", "v1.1.0", "v1.2.0", "v1.3.0"].map((t) => rel(t)));
  assert.deepEqual(releasesBetween(list, "v1.1.0", "v1.3.0").map((r) => r.tag), ["v1.2.0", "v1.3.0"], "nach from bis einschließlich to");
  assert.deepEqual(releasesBetween(list, "v1.3.0", "v1.3.0"), []);
  assert.deepEqual(releasesBetween(list, "v1.2.0", null).map((r) => r.tag), ["v1.3.0"]);
});

test("Not reversible: Abschnitt unter der festen Überschrift, jede Ebene, bis zur nächsten Überschrift", () => {
  assert.equal(notReversible(GENERATED_NR), "* Neues Format von events.jsonl by @me in #80");
  assert.equal(notReversible("## Not reversible\n\nevents.jsonl hat ein neues Format.\n#### Details\nmehr\n## Changes\n* x"),
    "events.jsonl hat ein neues Format.\n#### Details\nmehr", "tiefere Überschriften gehören dazu");
  assert.equal(notReversible("# NOT REVERSIBLE\r\nDatenordner\r\n"), "Datenordner");
  assert.equal(notReversible("### Not reversible\n### Changes\n* x"), "", "Überschrift ohne Text zählt trotzdem");
  assert.equal(notReversible("Dieser PR ist not reversible\n* Not reversible"), null, "nur als Überschrift");
  assert.equal(notReversible("## Changes\n* x"), null);
  assert.equal(notReversible(""), null);
});

test("Veröffentlichungen von GitHub: ohne Entwürfe und Vorabversionen, sortiert, Links nur https, lange Notizen gekürzt", () => {
  const list = parseReleases([
    rel("v1.1.0"), rel("v1.0.0", GENERATED_NR), rel("v1.2.0", "", { draft: true }), rel("v1.3.0-rc1", "", { prerelease: true }),
    rel("v1.1.1", "x".repeat(10_000), { html_url: "javascript:alert(1)" }), { tag_name: 5 }, null,
  ]);
  assert.deepEqual(list.map((r) => r.tag), ["v1.0.0", "v1.1.0", "v1.1.1"]);
  assert.ok(list[0].notReversible?.includes("events.jsonl"));
  assert.equal(list[1].notReversible, null);
  assert.equal(list[2].url, "");
  assert.ok(list[2].body.length < 6100);
  assert.deepEqual(parseReleases({ message: "Not Found" }), []);
});

test("Repo der Veröffentlichungen aus der URL von origin", () => {
  assert.equal(repoFromRemote("https://github.com/me/software-factory.git"), "me/software-factory");
  assert.equal(repoFromRemote("https://github.com/me/software-factory"), "me/software-factory");
  assert.equal(repoFromRemote("git@github.com:Me/software-factory.git\n"), "Me/software-factory");
  assert.equal(repoFromRemote("ssh://git@github.com/me/sf.git"), "me/sf");
  assert.equal(repoFromRemote("https://gitlab.com/me/sf.git"), null);
  assert.equal(repoFromRemote(""), null);
});

test("Ziel für den Weg zurück: die vorige Version, nur wenn sie älter ist; nach main die zuletzt installierte", () => {
  assert.equal(rollbackTarget({ mode: "release", version: "v1.2.0", previous: "v1.1.0" }), "v1.1.0");
  assert.equal(rollbackTarget({ mode: "release", version: "v1.10.0", previous: "v1.9.0" }), "v1.9.0");
  assert.equal(rollbackTarget({ mode: "release", version: "v1.1.0", previous: "v1.2.0" }), null, "nach dem Weg zurück: Rollout ist der Weg nach vorn");
  assert.equal(rollbackTarget({ mode: "release", version: "v1.2.0", previous: null }), null);
  assert.equal(rollbackTarget({ mode: "main", version: null, previous: "v1.2.0" }), "v1.2.0");
  assert.equal(rollbackTarget({ mode: "release", version: "v1.2.0", previous: "main" }), null);
  assert.equal(rollbackTarget({}), null);
});

test("release.json: nur gültige Werte, fehlt die Datei, ist nichts bekannt", () => {
  const c = cfg();
  assert.deepEqual(readReleaseState(c), {});
  writeState(c, { mode: "release", version: "v1.2.0", previous: "$(rm -rf /)", commit: "abc1234", at: "2026-12-10T10:00:00Z" });
  assert.deepEqual(readReleaseState(c), { mode: "release", version: "v1.2.0", previous: null, commit: "abc1234", at: "2026-12-10T10:00:00Z" });
});

test("Abschnitt Version: Notizen zwischen laufender und neuester Version, nicht Umkehrbares vor dem Weg zurück", () => {
  const list = parseReleases([
    rel("v1.1.0"), rel("v1.2.0", "## Not reversible\nNeues Format im Datenordner"), rel("v1.3.0", "## Changes\n* x"), rel("v1.4.0", GENERATED_NR),
  ]);
  const v = versionView({ mode: "release", version: "v1.3.0", previous: "v1.1.0" }, "v1.3.0", list);
  assert.equal(v.current, "v1.3.0");
  assert.equal(v.latest?.tag, "v1.4.0");
  assert.deepEqual(v.between.map((r) => r.tag), ["v1.4.0"]);
  assert.equal(v.back?.target, "v1.1.0");
  // Zurückgenommen werden v1.2.0 und v1.3.0; nur v1.2.0 ist markiert. v1.4.0 ist nicht installiert und zählt nicht.
  assert.deepEqual(v.back?.notReversible.map((n) => [n.tag, n.text]), [["v1.2.0", "Neues Format im Datenordner"]]);

  const newest = versionView({ mode: "release", version: "v1.4.0", previous: "v1.3.0" }, "v1.4.0", list);
  assert.deepEqual(newest.between, []);
  assert.deepEqual(newest.back?.notReversible.map((n) => n.tag), ["v1.4.0"]);

  // Vor dem ersten versionierten Rollout (keine release.json): Version aus dem Tag des laufenden Commits
  const legacy = versionView({}, "v1.2.0", list);
  assert.equal(legacy.current, "v1.2.0");
  assert.deepEqual(legacy.between.map((r) => r.tag), ["v1.3.0", "v1.4.0"]);
  assert.equal(legacy.back, null);

  // main: keine Notizen dazwischen, Weg zurück zur zuletzt installierten Version
  const dev = versionView({ mode: "main", version: null, previous: "v1.3.0" }, null, list);
  assert.equal(dev.current, null);
  assert.deepEqual(dev.between, []);
  assert.equal(dev.back?.target, "v1.3.0");
  assert.deepEqual(dev.back?.notReversible.map((n) => n.tag), ["v1.4.0"]);

  const none = versionView({}, null, [], "HTTP 404");
  assert.equal(none.latest, null);
  assert.equal(none.releasesError, "HTTP 404");
});

test("Veröffentlichungen höchstens alle 10 Minuten von GitHub; Fehler behält die letzte Liste", async () => {
  reset();
  releaseList = [rel("v1.0.0")];
  const t0 = Date.parse("2026-12-10T10:00:00Z");
  const ghCalls = () => calls.filter((x) => x.cmd[0] === "gh").length;
  assert.deepEqual((await fetchReleases("me/sf", t0)).releases.map((r) => r.tag), ["v1.0.0"]);
  await fetchReleases("me/sf", t0 + 60_000);
  assert.equal(ghCalls(), 1);
  releaseList = null;
  const failed = await fetchReleases("me/sf", t0 + 11 * 60_000);
  assert.deepEqual(failed.releases.map((r) => r.tag), ["v1.0.0"]);
  assert.match(String(failed.error), /404/);
  assert.equal(ghCalls(), 2);
});

test("Status: laufende, neueste und vorige Version; Weg zurück gesperrt, solange ein Lauf aktiv ist", async () => {
  reset();
  originUrl = "https://github.com/me/software-factory.git";
  tagsAtCommit = "v1.2.0\n";
  releaseList = [rel("v1.1.0", GENERATED_NR), rel("v1.2.0"), rel("v1.3.0")];
  const c = cfg();
  writeFileSync(join(c.dataDir, "runner.json"), JSON.stringify({ version: "9fdfc2b" }));
  writeState(c, { mode: "release", version: "v1.2.0", previous: "v1.1.0", commit: "9fdfc2b" });
  const s = await status(c, "thorsten-reitz");
  assert.equal(s.version.repo, "me/software-factory");
  assert.equal(s.version.runningTag, "v1.2.0");
  assert.equal(s.version.current, "v1.2.0");
  assert.equal(s.version.latest?.tag, "v1.3.0");
  assert.deepEqual(s.version.between.map((r) => r.tag), ["v1.3.0"]);
  assert.equal(s.version.back?.target, "v1.1.0");
  assert.deepEqual(s.version.back?.notReversible, [], "v1.1.0 selbst wird nicht zurückgenommen");
  assert.equal(s.can.back, true);
  assert.ok(calls.some((x) => x.cmd[0] === "gh" && x.cmd[2] === "repos/me/software-factory/releases?per_page=50"));

  containers = { "sf-a-b-7": ["a/b", 7, "build"] };
  assert.equal((await status(c, "thorsten-reitz")).can.back, false);

  // Ohne vorige Version kein Knopf
  containers = {};
  writeState(c, { mode: "release", version: "v1.2.0", previous: null });
  assert.equal((await status(c, "thorsten-reitz")).can.back, false);
});

test("Ohne Zugriff auf die Releases kommt die neueste Version aus den Git-Tags; fehlende Notizen sind kenntlich", async () => {
  reset();
  originUrl = "https://github.com/me/software-factory.git";
  releaseList = null;
  allTags = "v0.3.1\nv0.10.0\nv0.9.0\nvorlage\nv1.0.0-rc1\n";
  const c = cfg();
  writeFileSync(join(c.dataDir, "runner.json"), JSON.stringify({ version: "9fdfc2b" }));
  writeState(c, { mode: "release", version: "v0.9.0", previous: "v0.3.1" });
  const v = (await status(c, "thorsten-reitz")).version;
  assert.match(String(v.releasesError), /404/);
  assert.equal(v.releasesAccess, null, "ein beliebiger Fehler ist kein fehlender Zugriff der App");
  assert.deepEqual([v.latest?.tag, v.latest?.notesMissing, v.latest?.url], ["v0.10.0", true, "https://github.com/me/software-factory/releases/tag/v0.10.0"]);
  assert.deepEqual(v.between.map((r) => r.tag), ["v0.10.0"]);
  assert.deepEqual(v.back?.unknown, ["v0.9.0"], "ob der Weg zurück alles zurücknimmt, ist ohne Notizen unbekannt");
  // Die Aktion hält dasselbe Ziel fest, das factory-rollout aus den Tags wählt
  const out = await captureLog(() => createHandler(() => c)(req("/api/action/rollout", { method: "POST", user: "thorsten-reitz",
    headers: { origin: `https://${DOMAIN}`, "x-csrf-token": csrfToken(adminSecret(c), "thorsten-reitz") } })));
  assert.equal(out.lines.find((l) => l.result === "started")?.to, "v0.10.0");

  // Bekannte Notizen bleiben, nur Neueres kommt aus den Tags; ohne Fehler zählt allein GitHub
  const known = parseReleases([rel("v0.9.0", "alt")]);
  assert.deepEqual(withTags(known, ["v0.9.0", "v0.10.0", "v0.10.0"], null).map((r) => [r.tag, r.body, !!r.notesMissing, r.url === ""]),
    [["v0.9.0", "alt", false, known[0].url === ""], ["v0.10.0", "", true, true]]);
  reset();
  originUrl = "https://github.com/me/software-factory.git";
  releaseList = [rel("v0.9.0")];
  allTags = "v0.9.0\nv0.10.0\n";
  assert.equal((await status(c, "thorsten-reitz")).version.latest?.tag, "v0.9.0");
});

test("Fehlender Zugriff der GitHub App wird mit App und Repo benannt, andere Fehler bleiben Fehlertext", async () => {
  const { AppAccessError } = await import("../runner/github-app.ts");
  assert.deepEqual(releaseFailure(new AppAccessError("factory-tr", "me/sf")).access, { app: "factory-tr", repo: "me/sf" });
  assert.deepEqual(releaseFailure(new Error("gh api: HTTP 502")), { error: "Error: gh api: HTTP 502", access: null });
  // Darstellung mit den echten Funktionen der Seite
  class Node { tag: string; children: any[] = []; attrs: Record<string, string> = {}; constructor(tag: string) { this.tag = tag; }
    text(): string { return this.children.flat(9).filter((x) => x != null).map((x) => (x instanceof Node ? x.text() : String(x))).join(""); }
    find(tag: string): Node[] { return this.children.flat(9).flatMap((x) => (x instanceof Node ? [...(x.tag === tag ? [x] : []), ...x.find(tag)] : [])); } }
  const el = (tag: string, attrs: Record<string, string>, ...children: any[]) => Object.assign(new Node(tag), { attrs, children });
  const part = (from: string, to: string) => PAGE_JS.slice(PAGE_JS.indexOf(from), PAGE_JS.indexOf(to, PAGE_JS.indexOf(from)));
  for (const lang of ["de", "en"] as const) {
    let shown = new Node("none");
    const render = new Function("T", "el", "fill", "time", "releaseNode", part("const fmt =", "\n") + "\n" + part("function notReversibleNode", "function releaseNode") +
      part("function backWarnings", "function renderRepoOptions") + "return renderVersion;")(
      ADMIN_TEXT[lang], el, (_id: string, ...children: any[]) => { shown = el("section", {}, ...children); }, String, () => null);
    const show = (tags: string[], access: any, error: string | null) => {
      render({ version: { running: "9fdfc2b", onDisk: "9fdfc2b", behind: null, imageCreated: null, ...versionView({}, null, withTags([], tags, "me/sf"), error, access) } });
      return shown;
    };
    const denied = show(["v0.3.1"], { app: "factory-tr", repo: "me/sf" }, "Error: GitHub App: HTTP 404");
    assert.match(denied.text(), /v0\.3\.1/);
    assert.match(denied.text(), /factory-tr.*me\/sf/);
    assert.ok(!denied.text().includes(ADMIN_TEXT[lang].versionNoRelease));
    assert.ok(denied.text().includes(ADMIN_TEXT[lang].releasesFromTags));
    assert.deepEqual(denied.find("a").map((a) => a.attrs.href),
      ["https://github.com/me/sf/releases/tag/v0.3.1", "https://github.com/apps/factory-tr/installations/new"]);
    const unknown = show([], null, "Error: HTTP 502").text();
    assert.ok(unknown.includes(ADMIN_TEXT[lang].versionUnknown) && unknown.includes("HTTP 502"));
    assert.ok(!unknown.includes(ADMIN_TEXT[lang].versionNoRelease), "ein Fehler heißt nicht: keine Veröffentlichung");
    assert.ok(show([], null, null).text().includes(ADMIN_TEXT[lang].versionNoRelease));
  }
});

test("Weg zurück: ohne vorige Version und bei aktivem Lauf abgelehnt, sonst fester Befehl mit den Versionen im Log", async () => {
  reset();
  const c = cfg();
  const now = Date.parse("2026-12-10T12:00:00Z");
  const none = await captureLog(() => startAction(c, "back", "thorsten-reitz", now));
  assert.equal(none.result.status, 409);
  assert.equal(none.result.body.error, "no-previous");
  assert.equal(heldUntil(c, now), 0);
  assert.ok(!calls.some((x) => x.cmd[0] === "systemd-run"));

  writeState(c, { mode: "release", version: "v1.2.0", previous: "v1.1.0", commit: "9fdfc2b" });
  containers = { "sf-a-b-7": ["a/b", 7, "build"] };
  const busy = await captureLog(() => startAction(c, "back", "thorsten-reitz", now));
  assert.equal(busy.result.status, 409);
  assert.equal(busy.result.body.error, "runs-active");
  assert.equal(heldUntil(c, now), 0);
  assert.deepEqual(busy.lines.map((l) => [l.event, l.action, l.result, l.from, l.to]), [["admin:action", "back", "refused", "v1.2.0", "v1.1.0"]]);
  assert.ok(!calls.some((x) => x.cmd[0] === "systemd-run"));

  containers = {};
  const ok = await captureLog(() => startAction(c, "back", "thorsten-reitz", now));
  assert.equal(ok.result.status, 202);
  assert.ok(heldUntil(c, now) > now, "Haltesignal wie beim Rollout");
  const run = calls.find((x) => x.cmd[0] === "systemd-run")!.cmd;
  assert.ok(run.includes(`--unit=sf-admin-back-${now}`));
  assert.match(run[run.length - 1], /^\/usr\/local\/bin\/factory-rollout --previous; echo \$\? > '.*exit-\d+'$/, "Version nicht aus der Anfrage");
  assert.deepEqual(ok.lines.map((l) => [l.action, l.result, l.from, l.to]), [["back", "started", "v1.2.0", "v1.1.0"]]);

  // factory-rollout schreibt die neue release.json; das Ende nennt die installierte Version
  writeState(c, { mode: "release", version: "v1.1.0", previous: "v1.2.0", commit: "1111111" });
  writeFileSync(join(c.dataDir, "admin", `exit-${readAction(c)!.id}`), "0\n");
  const done = await captureLog(() => reconcileAction(c, now + 60_000));
  assert.deepEqual(done.lines.map((l) => [l.action, l.result, l.from, l.to, l.installed]), [["back", "success", "v1.2.0", "v1.1.0", "v1.1.0"]]);
  assert.ok(!existsSync(holdFile(c)));
});

test("Rollout über die Seite: neueste Version im Log, Weg zurück per POST nur mit Origin und CSRF-Token", async () => {
  reset();
  originUrl = "git@github.com:me/software-factory.git";
  releaseList = [rel("v1.2.0"), rel("v1.3.0")];
  const c = cfg();
  writeState(c, { mode: "main", version: null, previous: "v1.2.0", commit: "9fdfc2b" });
  const handler = createHandler(() => c);
  const token = csrfToken(adminSecret(c), "thorsten-reitz");
  const post = (path: string, headers: Record<string, string>) => req(path, { method: "POST", user: "thorsten-reitz", headers });
  const denied = await captureLog(() => handler(post("/api/action/back", { origin: `https://${DOMAIN}` })));
  assert.equal(denied.result.status, 403);
  assert.ok(!calls.some((x) => x.cmd[0] === "systemd-run"));

  const rollout = await captureLog(() => handler(post("/api/action/rollout", { origin: `https://${DOMAIN}`, "x-csrf-token": token })));
  assert.equal(rollout.result.status, 202);
  assert.deepEqual(rollout.lines.map((l) => [l.action, l.result, l.from, l.to]), [["rollout", "started", "main 9fdfc2b", "v1.3.0"]]);
  const cmd = calls.find((x) => x.cmd[0] === "systemd-run")!.cmd;
  assert.match(cmd[cmd.length - 1], /^\/usr\/local\/bin\/factory-rollout; /);

  // Während der Rollout läuft, ist auch der Weg zurück gesperrt
  const back = await captureLog(() => handler(post("/api/action/back", { origin: `https://${DOMAIN}`, "x-csrf-token": token })));
  assert.equal(back.result.status, 409);
  assert.equal((await back.result.json()).error, "busy");
});

test("Seite: Version und Weg zurück nur als Text, Skript gültig, Texte in beiden Sprachen", async () => {
  const { PAGE_JS } = await import("./page.ts");
  assert.doesNotThrow(() => new Function(PAGE_JS), "Skript der Seite lässt sich parsen");
  assert.ok(PAGE_JS.includes('"/api/action/" + kind') && PAGE_JS.includes('action("back"'));
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(PAGE_JS));
  for (const t of [ADMIN_TEXT.de, ADMIN_TEXT.en] as Record<string, string>[]) {
    for (const k of ["action_back", "backTo", "confirmBack", "backWarning", "notReversibleIn", "versionLatest", "versionNewer", "confirmRolloutTo"]) assert.ok(t[k], k);
  }
});

// ---------- Warten auf CI und Zeit je Bau-Schritt (#59) ----------

test("Warten auf CI: eigene Art in der Zeitleiste (statt Warteschlange), Zahlen in Statistik und factory-stats", async () => {
  const t0 = at("2026-12-08T10:00:00Z");
  const iso = (min: number) => new Date(t0 + min * 60_000).toISOString();
  const lines = [
    { t: iso(30), repo: "a/b", issue: 7, phase: "build", mode: "new", status: "accepting", seconds: 1500, turns: 9, costUsd: 1, model: "opus",
      steps: { architecture: 300, implementing: 900, verifying: 300 } },
    { t: iso(50), repo: "a/b", issue: 7, phase: "accept", mode: "new", status: "review", seconds: 600, turns: 5, costUsd: 1, model: "opus" },
    // CI vom Push (Minute 29) bis Minute 65: Die Abnahme (40–50) läuft parallel, danach wartet das Issue nur noch auf CI
    { t: iso(65), kind: "ci", repo: "a/b", issue: 7, sha: "abc1234", result: "green", seconds: 36 * 60, checks: "required" },
  ];
  const changes = [{ at: t0, to: "new" }, { at: t0 + 60_000, to: "working" }, { at: t0 + 30 * 60_000, to: "accepting" }, { at: t0 + 65.5 * 60_000, to: "review" }];
  const segs = classify(changes as any, lines as any, t0, t0 + 70 * 60_000);
  const t = totals(segs);
  assert.equal(t.total, t.agent + t.you + t.queued + t.ci + t.other, "die Teile ergeben die Summe");
  assert.equal(t.ci, 15 * 60_000, "50–65: wartet auf CI");
  assert.ok(segs.some((s) => s.category === "ci" && s.status === "accepting"));
  assert.ok(!segs.some((s) => s.category === "ci" && s.run), "ein Lauf geht vor");
  // Statistik: Läufe zählen ohne die CI-Zeilen; Wartezeit und Schritte als eigene Zahlen
  const s = computeStats(lines as any, null, {}, t0 + 70 * 60_000);
  assert.equal(s.laeufe, 2);
  assert.deepEqual(s.ci, { commits: 1, medianSek: 2160, schnittSek: 2160, rot: 0, ohneErgebnis: 0 });
  assert.deepEqual(s.schritte, { architecture: { laeufe: 1, medianSek: 300 }, implementing: { laeufe: 1, medianSek: 900 }, verifying: { laeufe: 1, medianSek: 300 } });
  const rows = statRows(s, "de");
  assert.equal(rows.find((r) => r.key === "ciWaitMedian")?.text, "36 min (1)");
  assert.equal(rows.find((r) => r.key === "step_implementing")?.text, "15,0 Min. (1)");
  const { ADMIN_TEXT } = await import("./strings.ts");
  for (const r of rows) for (const l of ["de", "en"] as const) assert.ok((ADMIN_TEXT[l] as any)["stat_" + r.key], `${l}: Text für stat_${r.key}`);
  // factory-stats zeigt dieselben Zahlen
  const dir = mkdtempSync(join(tmpdir(), "sf-ci-"));
  writeFileSync(join(dir, "metrics.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const text = cli(dir, []);
  assert.ok(text.includes("Läufe insgesamt              2"), text);
  assert.ok(text.includes("Wartezeit auf CI             Median 36 min · Schnitt 36 min (1 Commits)"), text);
  assert.ok(text.includes("Schritt Umsetzung          Median 15,0 Min. (1 Läufe)"), text);
});

// ---------- Filter nach Modell und Aufwand einer Phase (#61) ----------

test("factory-stats filtert nach dem Modell bzw. Aufwand einer Phase; Seite und Kommandozeile rechnen gleich", () => {
  const t = (h: number) => new Date(at("2026-12-01T10:00:00Z") + h * 3600_000).toISOString();
  const run = (h: number, issue: number, phase: string, mode: string, status: string, model: string, effort: string | null = null) =>
    ({ t: t(h), repo: "a/b", issue, phase, mode, status, seconds: 600, turns: 3, costUsd: 1, model, effort });
  const lines = [
    run(0, 1, "check", "new", "approved", "opus"), run(1, 1, "build", "new", "accepting", "opus", "high"), run(2, 1, "accept", "new", "review", "opus"),
    run(3, 2, "check", "new", "approved", "opus"), run(4, 2, "build", "new", "accepting", "sonnet"), run(5, 2, "accept", "new", "working", "opus"),
    run(6, 2, "build", "rework", "accepting", "sonnet"), run(7, 2, "accept", "new", "review", "opus"),
    run(8, 2, "build", "update", "review", "haiku"),
    { t: t(9), kind: "ci", repo: "a/b", issue: 2, sha: "abc1234", result: "green", seconds: 300, checks: "required" },
  ];
  const sonnet = computeStats(lines as any, null, { model: "build=sonnet" });
  assert.equal(sonnet.laeufe, 6, "nur Issue 2, alle seine Läufe");
  assert.equal(sonnet.abnahme.zurueckgegeben, 1);
  assert.equal(sonnet.ci.commits, 1);
  assert.deepEqual(sonnet.modelle, { check: { opus: 1 }, build: { sonnet: 2 }, accept: { opus: 2 }, update: { haiku: 1 } });
  assert.equal(computeStats(lines as any, null, { model: "update=haiku" }).laeufe, 6, "update = Bau im Modus update");
  assert.equal(computeStats(lines as any, null, { effort: "build=high" }).laeufe, 3);
  assert.equal(computeStats(lines as any, null, { effort: "build=default" }).laeufe, 6, "ohne Aufwand: default");
  assert.equal(computeStats(lines as any, null, { model: "build=opus", effort: "build=high" }).laeufe, 3);
  assert.equal(computeStats(lines as any, null, { model: "accept=sonnet" }).laeufe, 0);
  const dir = mkdtempSync(join(tmpdir(), "sf-models-"));
  writeFileSync(join(dir, "metrics.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  assert.deepEqual(JSON.parse(cli(dir, ["--modell", "build=sonnet", "--json"])), JSON.parse(JSON.stringify(sonnet)));
  const text = cli(dir, ["--modell", "build=sonnet"]);
  assert.ok(text.includes("Modell build=sonnet") && text.includes("build                      sonnet 2"), text);
  assert.equal(statsCommand({ days: 14, model: "build=sonnet", effort: "build=high" }), "factory-stats --tage 14 --modell build=sonnet --aufwand build=high");
});

// ---------- Triage der Abhängigkeits-Updates (#79) ----------

const { requestTriage, triageAllowed } = await import("./main.ts");
const { updateRunnerState } = await import("../runner/control.ts");
const { readTriageRequests, triageRequestDir, triageRequestFile, triageStateDir } = await import("../runner/triage.ts");
const { isTriage } = await import("./stats.ts");

const HEAD30 = "3".repeat(40), HEAD31 = "4".repeat(40);
/** Repo a/b mit den Updates 30, 31, 32 (Bot-PRs), einem Sicherheits-Update (33) und einem Menschen-PR (37) */
const triageGraph = () => {
  const g = depGraph();
  g.prs.nodes = g.prs.nodes.filter((p: any) => [30, 31, 32, 33, 37].includes(p.number));
  g.prs.nodes.find((p: any) => p.number === 30).headRefOid = HEAD30;
  g.prs.nodes.find((p: any) => p.number === 31).headRefOid = HEAD31;
  return g;
};
/** Konfiguration, in der der Runner `factory-bot` als eigenen Login meldet und `alex` in allowedUsers steht */
const triageCfg = () => {
  const c = cfg({ allowedUsers: ["Alex"], admin: { domain: DOMAIN, users: ["thorsten-reitz", "alex", "factory-bot", "viewer"], oauthClientId: "x" } });
  updateRunnerState(c, { login: "factory-bot" });
  return c;
};
const triagePost = async (c: Config, user: string, body: unknown, headers: Record<string, string> = {}) => {
  const handler = createHandler(() => c);
  const token = csrfToken(adminSecret(c), user);
  return captureLog(async () => {
    const res = await handler(req("/api/triage", { method: "POST", user, body: JSON.stringify(body),
      headers: { origin: `https://${DOMAIN}`, "x-csrf-token": token, "content-type": "application/json", ...headers } }));
    return { status: res.status, body: await res.json() };
  });
};

test("Triage anfordern: nur Logins, denen der Runner vertraut (allowedUsers und sein eigener Login); andere sehen keinen Knopf", async () => {
  reset();
  graphs = { "a/b": triageGraph() };
  const c = triageCfg();
  assert.equal(triageAllowed(c, "alex"), true, "allowedUsers, Groß-/Kleinschreibung egal");
  assert.equal(triageAllowed(c, "Factory-Bot"), true, "Login des Runners");
  assert.equal(triageAllowed(c, "viewer"), false, "nur admin.users genügt nicht");
  assert.equal(triageAllowed(cfg(), "thorsten-reitz"), false, "ohne allowedUsers und ohne Login des Runners niemand");
  assert.equal((await status(c, "viewer")).can.triage, false);
  assert.equal((await status(c, "alex")).can.triage, true);
  const refused = await triagePost(c, "viewer", { repo: "a/b", pr: 30 });
  assert.equal(refused.result.status, 403);
  assert.equal(refused.result.body.error, "not-trusted");
  assert.deepEqual(readTriageRequests(c), [], "keine Anfrage geschrieben");
  // Gefälschte Anfrage ohne CSRF-Token oder von fremdem Origin: abgewiesen, bevor sie gelesen wird
  assert.equal((await triagePost(c, "alex", { repo: "a/b", pr: 30 }, { "x-csrf-token": "0".repeat(64) })).result.status, 403);
  assert.equal((await triagePost(c, "alex", { repo: "a/b", pr: 30 }, { origin: "https://evil.example" })).result.status, 403);
  assert.deepEqual(readTriageRequests(c), []);
  // Der Login des Runners wird so geschrieben, wie der Runner ihn kennt
  const ok = await triagePost(c, "Factory-Bot", { repo: "a/b", pr: 30 });
  assert.equal(ok.result.status, 202);
  assert.equal(readTriageRequests(c)[0].login, "factory-bot");
});

test("Triage anfordern: nur Repos und Updates, die das Board gerade zeigt; eine zweite Anfrage bewirkt nichts", async () => {
  reset();
  graphs = { "a/b": triageGraph() };
  const c = triageCfg();
  for (const [body, code, error] of [
    [{ repo: "x/y", pr: 30 }, 400, "bad-repo"],              // nicht beobachtet
    [{ repo: "a/b" }, 400, "bad-pr"],
    [{ repo: "a/b", pr: "30" }, 400, "bad-pr"],
    [{ repo: "a/b", pr: 33 }, 409, "not-on-board"],          // Sicherheits-Update: normaler Eintrag, kein Update der Gruppe
    [{ repo: "a/b", pr: 37 }, 409, "not-on-board"],          // PR eines Menschen
    [{ repo: "a/b", pr: 99 }, 409, "not-on-board"],
    [{ repo: "c/d", all: true }, 409, "not-on-board"],       // Repo ohne Updates
  ] as const) {
    const r = await triagePost(c, "alex", body);
    assert.equal(r.result.status, code, JSON.stringify(body));
    assert.equal(r.result.body.error, error, JSON.stringify(body));
  }
  assert.deepEqual(readTriageRequests(c), []);
  const first = await triagePost(c, "alex", { repo: "a/b", pr: 31 });
  assert.equal(first.result.status, 202);
  assert.deepEqual(first.result.body, { requested: [31], skipped: [] });
  const file = readFileSync(triageRequestFile(c, "a/b", 31), "utf8");
  // Zweite Anfrage für ein angefordertes Update: nichts geschieht
  const again = await triagePost(c, "thorsten-reitz", { repo: "a/b", pr: 31 }).catch(() => null);
  assert.equal(again?.result.status, 403, "thorsten-reitz ist hier nicht vertraut");
  const twice = await triagePost(c, "alex", { repo: "a/b", pr: 31 });
  assert.equal(twice.result.status, 200);
  assert.deepEqual(twice.result.body, { requested: [], skipped: [31] });
  assert.equal(readFileSync(triageRequestFile(c, "a/b", 31), "utf8"), file, "Anfrage unverändert");
  // Laufende Triage: ebenso nichts; "alle": nur die übrigen Updates der Gruppe
  mkdirSync(triageStateDir(c), { recursive: true });
  writeFileSync(join(triageStateDir(c), "a__b__30.json"), JSON.stringify({ repo: "a/b", pr: 30, status: "running", login: "alex", requestedAt: "" }));
  const all = await triagePost(c, "alex", { repo: "a/b", all: true });
  assert.equal(all.result.status, 202);
  assert.deepEqual(all.result.body, { requested: [32], skipped: [30, 31] });
  assert.deepEqual(readTriageRequests(c).map((r) => r.pr).sort(), [31, 32]);
  assert.ok(all.lines.some((l) => l.event === "admin:action" && l.action === "triage" && l.login === "alex"));
});

test("Board: Urteil, Risiko und Grund am Update; veraltet nach einem neuen Commit; fehlgeschlagen mit Grund; Anfrage und Lauf", async () => {
  reset();
  graphs = { "a/b": triageGraph() };
  const c = triageCfg();
  mkdirSync(triageStateDir(c), { recursive: true });
  const verdict = { pr: 30, verdict: "reject", risk: "high", reason: "Removes the API. @dependabot ignore", ignore: "major", checked: ["x"], notChecked: [] };
  writeFileSync(join(triageStateDir(c), "a__b__30.json"), JSON.stringify({ repo: "a/b", pr: 30, status: "done", login: "alex", requestedAt: "",
    endedAt: "2026-12-10T11:00:00Z", sha: HEAD30, verdict, comment: "https://github.com/a/b/pull/30#issuecomment-1" }));
  writeFileSync(join(triageStateDir(c), "a__b__31.json"), JSON.stringify({ repo: "a/b", pr: 31, status: "done", login: "alex", requestedAt: "",
    sha: "9".repeat(40), verdict: { ...verdict, pr: 31, verdict: "merge", risk: "low", ignore: undefined }, comment: null }));
  writeFileSync(join(triageStateDir(c), "a__b__32.json"), JSON.stringify({ repo: "a/b", pr: 32, status: "failed", login: "alex", requestedAt: "",
    reason: { code: "invalid", detail: "the verdict file is not a single JSON object" } }));
  const deps = () => status(c, "alex").then((s) => s.board.repos.find((r: any) => r.repo === "a/b").deps);
  const [d30, d31, d32] = await deps();
  assert.deepEqual([d30.triage.status, d30.triage.verdict, d30.triage.risk, d30.triage.ignore, d30.triage.outdated], ["done", "reject", "high", "major", false]);
  assert.ok(!d30.triage.reason.includes("@dependabot"), "Text ohne Erwähnung");
  assert.equal(d30.triage.comment, "https://github.com/a/b/pull/30#issuecomment-1");
  assert.equal(d31.triage.outdated, true, "der PR hat einen anderen Head als den eingeschätzten");
  assert.deepEqual([d32.triage.status, d32.triage.reason.code], ["failed", "invalid"]);
  // Angefordert und laufend
  mkdirSync(triageRequestDir(c), { recursive: true });
  writeFileSync(triageRequestFile(c, "a/b", 32), JSON.stringify({ repo: "a/b", pr: 32, login: "alex", at: "2026-12-10T12:00:00Z" }));
  writeFileSync(join(triageStateDir(c), "a__b__30.json"), JSON.stringify({ repo: "a/b", pr: 30, status: "running", login: "alex", requestedAt: "", startedAt: "2026-12-10T12:01:00Z" }));
  const [r30, , r32] = await deps();
  assert.equal(r30.triage.status, "running");
  assert.equal(r32.triage.status, "queued");
});

test("Triage-Lauf zählt als aktiver Lauf: kein Rollout währenddessen, er steht in der Liste der Läufe", async () => {
  reset();
  triageRunning = { repo: "a/b", prs: [30, 31] };
  const c = cfg();
  const s = await status(c, "thorsten-reitz");
  assert.deepEqual(s.triage.map((t: any) => [t.repo, t.prs]), [["a/b", [30, 31]]]);
  assert.equal(s.can.rollout, false);
  const { result } = await captureLog(() => startAction(c, "restart", "thorsten-reitz"));
  assert.equal(result.status, 409);
  assert.equal(result.body.error, "runs-active");
});

test("Seite: Triage-Knöpfe nur mit can.triage, Urteil und Fehlschlag am Update, Texte in beiden Sprachen", () => {
  assert.match(PAGE_JS, /last && last\.can\.triage && !pending\(d\)/);
  assert.match(PAGE_JS, /last && last\.can\.triage && open\.length > 1/);
  assert.match(PAGE_JS, /post\("\/api\/triage"/);
  assert.match(PAGE_JS, /T\.triageOutdated/);
  const keys = ["triage", "triageAll", "confirmTriageAll", "triageRequested", "triageAlready", "triageRun", "triage_queued", "triage_running",
    "triage_failed", "triageOutdated", "triageComment", "verdict_merge", "verdict_reject", "verdict_delay", "risk_low", "risk_medium", "risk_high",
    "ignore_version", "ignore_major", "delayUntil", "stat_triageRuns", "stat_triagePrs", "stat_triageFailed", "stat_triageCost",
    ...["invalid", "no-result", "cli", "timeout", "comment", "inputs", "start", "lost", "not-watched", "untrusted", "not-open", "not-dependency"].map((k) => `triageReason_${k}`)];
  for (const lang of ["de", "en"] as const) for (const k of keys) assert.ok((ADMIN_TEXT[lang] as Record<string, string>)[k], `${lang}.${k}`);
});

test("Statistik: Triage-Läufe sind eine eigene Phase und zählen nicht in den Zahlen der Issues", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  const runs = [
    { t: "2026-12-10T10:00:00Z", repo: "a/b", issue: 7, phase: "build", status: "accepting", seconds: 600, turns: 10, costUsd: 2, model: "opus" },
    { t: "2026-12-10T11:00:00Z", kind: "triage", phase: "triage", repo: "a/b", prs: [30, 31], status: "done", seconds: 300, turns: 5, costUsd: 0.5, model: "sonnet", effort: "low" },
    { t: "2026-12-10T11:30:00Z", kind: "triage", phase: "triage", repo: "a/b", prs: [32], status: "failed", seconds: 60, turns: 1, costUsd: 0.1, model: "sonnet" },
  ];
  assert.ok(isTriage(runs[1] as any) && !isTriage(runs[0] as any));
  const s = computeStats(runs as any, null, {}, now);
  assert.equal(s.laeufe, 1, "nur der Lauf des Issues");
  assert.equal(s.fehlgeschlagen, 0, "die fehlgeschlagene Triage zählt nicht als fehlgeschlagener Lauf");
  assert.equal(s.kostenGegenwertUsd, 2);
  assert.deepEqual(Object.keys(s.modelle), ["build"]);
  assert.deepEqual(s.triage, { laeufe: 2, prs: 3, fehlgeschlagen: 1, kostenGegenwertUsd: 0.6, modelle: { "sonnet/low": 1, sonnet: 1 } });
  const rows = statRows(s, "de");
  assert.equal(rows.find((r) => r.key === "triageRuns")?.text, "2");
  assert.equal(rows.find((r) => r.key === "triageCost")?.text, "0,60 $");
  // Auch mit Filter auf ein Repo bleibt die Triage im eigenen Abschnitt
  assert.equal(computeStats(runs as any, null, { repo: "a/b" }, now).triage.laeufe, 2);
});

// ---------- Aktionen vom Board (#48) ----------

const { readActionRequests, actionRequestDir, actionStateDir, actionResultFile, itemKey } = await import("../runner/actions.ts");
const { requestBoardAction } = await import("./main.ts");
const Q85 = "https://github.com/a/b/issues/85#issuecomment-2";
/** Board mit einer Plattform-Spec, deren Factory-Issue (#96) mit einer Rückfrage wartet, und den Optionen der Rückfrage #85 */
const actGraph = () => {
  const g = recorded();
  g.factory.nodes.push(ghIssue(96, "PROJ-4 Deploy nach staging", "question", "2026-12-10T09:30:00Z"));
  // Incident, das schon an die Factory übergeben ist und in Arbeit steht
  g.factory.nodes.push(ghIssue(97, "readyz rot (production)", "working", "2026-12-10T09:40:00Z"));
  g.incidents.nodes.push({ number: 97, title: "readyz rot (production)", url: "https://github.com/a/b/issues/97", createdAt: "2026-12-10T09:00:00Z",
    labels: { nodes: [{ name: "incident" }, { name: "factory" }] } });
  return g;
};
const actCfg = () => {
  const c = triageCfg();
  specAnswers = { "a/b": { s0: { text: SPEC_4 }, defaultBranchRef: { target: { h0: { nodes: [{ committedDate: "2026-12-05T12:00:00Z" }] } } } } };
  mkdirSync(join(c.dataDir, "runs"), { recursive: true });
  writeFileSync(join(c.dataDir, "runs", "2026-12-10T08-20-00-000Z__a__b__85__check.json"), JSON.stringify({
    status: "question", options: ["In OFE aus dem Ergebnis des Runners", "Metrik-Port im Runner", "Nur loggen"], recommend: 1,
    reported: { status: "question", question: "Wo sollen die Startzeiten erfasst werden?" } }));
  return c;
};
const boardPost = async (c: Config, user: string, body: unknown, headers: Record<string, string> = {}) => {
  const handler = createHandler(() => c);
  const token = csrfToken(adminSecret(c), user);
  return captureLog(async () => {
    const res = await handler(req("/api/board", { method: "POST", user, body: JSON.stringify(body),
      headers: { origin: `https://${DOMAIN}`, "x-csrf-token": token, "content-type": "application/json", ...headers } }));
    return { status: res.status, body: await res.json() };
  });
};
const answer85 = (extra: Record<string, unknown> = {}) => ({ action: "answer", repo: "a/b", issue: 85, status: "question", comment: Q85, option: "B", ...extra });
const requests = (c: Config) => readActionRequests(c).map((r) => r.request);

test("Board: Kommentar der Factory je Eintrag (Zustand für Aktionen); To-do einer Spec kennt ihr wartendes Issue", () => {
  const { items } = deriveRepo("a/b", { graph: actGraph(), specs: recordedSpecs(), waiting: [], summaries: recordedRuns() });
  const by = (k: string) => items.find((i) => `${i.kind}:${i.number ?? i.title}` === k)!;
  assert.equal(by("question:85").comment, Q85);
  assert.equal(by("review:91").comment, "https://github.com/a/b/issues/91#issuecomment-2");
  assert.equal(by("failed:93").comment, "https://github.com/a/b/issues/93#issuecomment-2");
  const todo = items.find((i) => i.kind === "todo" && !i.secret)!;
  assert.deepEqual(todo.issue, { number: 96, url: "https://github.com/a/b/issues/96", comment: "https://github.com/a/b/issues/96#issuecomment-2" });
  // Kommentare anderer Logins (nicht der gh-Login der Seite) sind nicht der Kommentar der Factory
  const g = actGraph();
  g.factory.nodes[0].comments.nodes[1].viewerDidAuthor = false;
  g.factory.nodes[0].comments.nodes.push({ url: "https://github.com/a/b/issues/85#issuecomment-3", createdAt: "2026-12-10T08:20:05Z", viewerDidAuthor: true });
  const again = deriveRepo("a/b", { graph: g, specs: recordedSpecs(), waiting: [], summaries: recordedRuns() }).items;
  assert.equal(again.find((i) => i.number === 85)!.comment, "https://github.com/a/b/issues/85#issuecomment-3");
  assert.match(BOARD_QUERY, /comments\(last: 20\) \{ nodes \{ url body createdAt updatedAt viewerDidAuthor author \{ login \} \} \}/);
  const config = { ...actCfg(), githubApps: { a: {
    appId: 1, installationId: 2, slug: "a-factory", keyRef: "a-app",
    legacyLogin: "factory-bot", legacyMarkersBefore: "2026-12-11T00:00:00Z",
  } } };
  const current = actGraph();
  const q = current.factory.nodes[0].comments.nodes;
  Object.assign(q[1], { body: "<!-- software-factory:question:check -->", author: { login: "factory-bot" }, viewerDidAuthor: false });
  q.push({ ...q[1], url: "https://github.com/a/b/issues/85#issuecomment-88", author: { login: "another-app[bot]" }, viewerDidAuthor: true });
  const migrated = deriveRepo("a/b", { graph: current, specs: recordedSpecs(), waiting: [], summaries: recordedRuns(), config });
  assert.equal(migrated.items.find((i) => i.number === 85)!.comment, Q85);
});

test("Aktionen: nur Logins, denen der Runner vertraut; andere sehen keine Steuerelemente, ihre Anfrage wird abgewiesen", async () => {
  reset();
  graphs = { "a/b": actGraph() };
  const c = actCfg();
  assert.equal((await status(c, "viewer")).can.act, false);
  assert.equal((await status(c, "alex")).can.act, true);
  assert.equal((await status(c, "factory-bot")).can.act, true);
  const refused = await boardPost(c, "viewer", answer85());
  assert.equal(refused.result.status, 403);
  assert.equal(refused.result.body.error, "not-trusted");
  assert.deepEqual(requests(c), [], "keine Anfrage geschrieben");
  assert.ok(refused.lines.some((l) => l.event === "admin:action" && l.login === "viewer" && l.result === "refused" && l.reason === "not-trusted"));
  // Ohne CSRF-Token oder von fremdem Origin: abgewiesen, bevor die Anfrage gelesen wird
  assert.equal((await boardPost(c, "alex", answer85(), { "x-csrf-token": "0".repeat(64) })).result.status, 403);
  assert.equal((await boardPost(c, "alex", answer85(), { origin: "https://evil.example" })).result.status, 403);
  assert.deepEqual(requests(c), []);
});

test("Aktionen: nur Einträge, die das Board zeigt, im gezeigten Zustand; Option und Text werden geprüft", async () => {
  reset();
  graphs = { "a/b": actGraph() };
  const c = actCfg();
  const cases: [Record<string, unknown>, number, string][] = [
    [answer85({ repo: "x/y" }), 400, "bad-repo"],
    [answer85({ action: "merge" }), 400, "bad-action"],
    [answer85({ action: "close" }), 400, "bad-action"],
    [answer85({ action: "approve" }), 400, "bad-action"],
    [answer85({ action: "edit" }), 400, "bad-action"],
    [answer85({ issue: 92 }), 409, "not-on-board"],                                       // abgelehnt: keine Antwort vom Board
    [answer85({ issue: 95 }), 409, "not-on-board"],                                       // in Arbeit
    [answer85({ comment: "https://github.com/a/b/issues/85#issuecomment-1" }), 409, "stale"], // ältere Rückfrage
    [answer85({ status: "review" }), 409, "stale"],
    [answer85({ option: "D" }), 400, "bad-option"],
    [answer85({ option: undefined }), 400, "empty"],
    [answer85({ text: "x".repeat(2001) }), 400, "too-long"],
    [{ action: "change", repo: "a/b", issue: 91, status: "review", comment: "https://github.com/a/b/issues/91#issuecomment-2" }, 400, "empty"],
    [{ action: "retry", repo: "a/b", issue: 85, status: "failed", comment: Q85 }, 409, "not-on-board"],
    [{ action: "incident", repo: "a/b", issue: 85 }, 409, "not-on-board"],
    [{ action: "confirm", repo: "a/b", issue: 96, status: "question", comment: "https://github.com/a/b/issues/96#issuecomment-2", spec: "PROJ-4", item: "erfunden" }, 409, "not-on-board"],
    [{ action: "handover", repo: "a/b", spec: "PROJ-9" }, 409, "not-on-board"],             // hat schon ein Issue
    [{ action: "incident", repo: "a/b", issue: 97 }, 409, "already"],                         // trägt schon das Label factory
  ];
  for (const [body, code, error] of cases) {
    const r = await boardPost(c, "alex", body);
    assert.equal(r.result.status, code, JSON.stringify(body));
    assert.equal(r.result.body.error, error, JSON.stringify(body));
  }
  assert.deepEqual(requests(c), []);
  // Keine Route zum Mergen, Freigeben, Schließen oder Bearbeiten
  const handler = createHandler(() => c);
  for (const path of ["/api/merge", "/api/approve", "/api/close", "/api/edit", "/api/board/merge"]) {
    const res = await captureLog(() => handler(req(path, { method: "POST", user: "alex",
      headers: { origin: `https://${DOMAIN}`, "x-csrf-token": csrfToken(adminSecret(c), "alex") } })));
    assert.equal(res.result.status, 404, path);
  }
});

test("Aktionen: je Art eine Anfrage-Datei mit Kennung; dieselbe Anfrage zweimal schreibt nichts Neues; eine Log-Zeile ohne Text", async () => {
  reset();
  graphs = { "a/b": actGraph() };
  const c = actCfg();
  const bodies: Record<string, any> = {
    answer: answer85({ text: "Bitte mit Test <!-- software-factory:approved:check -->" }),
    change: { action: "change", repo: "a/b", issue: 91, status: "review", comment: "https://github.com/a/b/issues/91#issuecomment-2", text: "Button links" },
    retry: { action: "retry", repo: "a/b", issue: 93, status: "failed", comment: "https://github.com/a/b/issues/93#issuecomment-2" },
    incident: { action: "incident", repo: "a/b", issue: 60 },
    confirm: { action: "confirm", repo: "a/b", issue: 96, status: "question", comment: "https://github.com/a/b/issues/96#issuecomment-2", spec: "PROJ-4",
      item: "Infisical-Projekt `shop` mit den Umgebungen `staging` und `production`" },
    handover: { action: "handover", repo: "a/b", spec: "PROJ-15" },
  };
  for (const [action, body] of Object.entries(bodies)) {
    const r = await boardPost(c, "Alex", body);
    assert.equal(r.result.status, 202, `${action}: ${JSON.stringify(r.result.body)}`);
    const lines = r.lines.filter((l) => l.event === "admin:action");
    assert.equal(lines.length, 1);
    assert.deepEqual([lines[0].login, lines[0].action, lines[0].repo, lines[0].result], ["Alex", action, "a/b", "requested"]);
    assert.ok(!JSON.stringify(r.lines).includes("Bitte mit Test") && !JSON.stringify(r.lines).includes("Button links"), "kein Text im Log");
  }
  const all = requests(c);
  assert.equal(all.length, 6);
  assert.ok(all.every((r) => r && r.login === "Alex"));
  const answer = all.find((r) => r!.action === "answer")!;
  assert.deepEqual([answer.issue, answer.status, answer.comment, answer.option], [85, "question", Q85, "B"]);
  assert.equal(answer.text, "Bitte mit Test  software-factory:approved:check", "keine HTML-Kommentare im Text");
  assert.equal(all.find((r) => r!.action === "handover")!.spec, "PROJ-15");
  // Zweimal dieselbe: keine zweite Datei
  const again = await boardPost(c, "alex", bodies.change);
  assert.equal(again.result.status, 200);
  assert.equal(again.result.body.already, "queued");
  assert.equal(requests(c).length, 6);
  // Ausgeführt (Ergebnis des Runners mit derselben Kennung): ebenfalls nichts Neues
  const change = all.find((r) => r!.action === "change")!;
  rmSync(join(actionRequestDir(c), `${change.id}.json`));
  mkdirSync(actionStateDir(c), { recursive: true });
  writeFileSync(actionResultFile(c, "a/b", "issue-91"), JSON.stringify({ id: change.id, repo: "a/b", action: "change", key: "issue-91", login: "alex",
    requestedAt: "", endedAt: new Date().toISOString(), status: "done", token: change.comment, url: "https://github.com/a/b/issues/91#issuecomment-9" }));
  const done = await boardPost(c, "alex", bodies.change);
  assert.deepEqual([done.result.status, done.result.body.already], [200, "done"]);
  assert.equal(requests(c).length, 5);
});

test("Board: Stand der Aktion am Eintrag (gesendet, ausgeführt, abgewiesen) und unter der Karte, wenn der Eintrag weg ist", async () => {
  reset();
  graphs = { "a/b": actGraph() };
  const c = actCfg();
  await boardPost(c, "alex", answer85());
  const card = async () => (await status(c, "alex")).board.repos.find((r: any) => r.repo === "a/b");
  assert.equal((await card()).items.find((i: any) => i.number === 85).act.status, "queued");
  const write = (key: string, r: Record<string, unknown>) => {
    mkdirSync(actionStateDir(c), { recursive: true });
    writeFileSync(actionResultFile(c, "a/b", key), JSON.stringify({ id: "0".repeat(16), repo: "a/b", key, login: "alex", requestedAt: "",
      endedAt: new Date().toISOString(), ...r }));
  };
  rmSync(actionRequestDir(c), { recursive: true, force: true });
  write("issue-85", { action: "answer", status: "done", token: Q85, url: "https://github.com/a/b/issues/85#issuecomment-7" });
  write("issue-93", { action: "retry", status: "refused", token: "https://github.com/a/b/issues/93#issuecomment-1", reason: { code: "stale", detail: "working" } });
  write("spec-PROJ-77", { action: "handover", status: "done", token: "spec-PROJ-77", url: "https://github.com/a/b/issues/120" });
  write("issue-91", { action: "change", status: "done", token: "https://github.com/a/b/issues/91#issuecomment-1" });   // anderer Stand: nicht zeigen
  const k = await card();
  const act = (n: number) => k.items.find((i: any) => i.number === n).act;
  assert.deepEqual([act(85).status, act(85).url], ["done", "https://github.com/a/b/issues/85#issuecomment-7"]);
  assert.deepEqual([act(93).status, act(93).reason.code, act(93).reason.detail], ["refused", "stale", "working"]);
  assert.equal(act(91), undefined);
  assert.deepEqual(k.actions.map((a: any) => [a.action, a.target, a.view.status]), [["handover", "PROJ-77", "done"]]);
});

test("Seite: Steuerelemente nur mit can.act, Formulare überstehen das Neuladen, Texte in beiden Sprachen", () => {
  assert.doesNotThrow(() => new Function(PAGE_JS));
  assert.match(PAGE_JS, /const canAct = \(\) => !!\(last && last\.can && last\.can\.act\)/);
  assert.match(PAGE_JS, /if \(canAct\(\) && !pending\)/);
  assert.match(PAGE_JS, /post\("\/api\/board", payload\)/);
  assert.match(PAGE_JS, /closest\("#board \.act-form"\)/);
  assert.match(PAGE_JS, /i\.kind === "incident" && i\.number && !i\.handed/);
  for (const bad of [/\/api\/merge/, /pr merge/, /\/api\/close/, /\bapprove\b/]) assert.ok(!bad.test(PAGE_JS), String(bad));
  const keys = ["act_sendAnswer", "act_noteOrOther", "act_answerText", "act_change", "act_changeText", "act_retry", "act_retryText", "act_send",
    "act_cancel", "act_incident", "act_confirm", "act_handover", "confirmIncident", "confirmTodo", "confirmHandover", "act_queued", "act_refused",
    "act_failed", "actLink", "actNote", ...["answer", "change", "retry", "incident", "confirm", "handover"].flatMap((a) => [`actDone_${a}`, `actName_${a}`]),
    ...["not-watched", "untrusted", "closed", "stale", "no-pr", "options", "already", "not-planned", "no-spec", "error"].map((r) => `actReason_${r}`),
    ...["stale", "not-on-board", "not-trusted", "empty", "too-long", "bad-option", "no-pr", "already"].map((e) => `error_${e}`)];
  for (const lang of ["de", "en"] as const) for (const key of keys) assert.ok((ADMIN_TEXT[lang] as Record<string, string>)[key], `${lang}.${key}`);
  assert.equal(itemKey({ action: "answer", issue: 85 }), "issue-85");
});

// ---------- Nach einem Umzug angehaltene Issues (#126) ----------

const { setState } = await import("../runner/issues.ts");
const { withHolds } = await import("./main.ts");
/** Laufendes (#95), pausiertes, Review- (#91), fehlgeschlagenes (#93) und übergebenes Incident-Issue (#97) angehalten */
const heldCfg = () => {
  const c = actCfg();
  for (const [n, hold] of [[95, "no_checkpoint"], [91, "ambiguous_remote"], [93, "publication_unconfirmed"], [97, "uncertain_write"]] as const)
    setState(c, "a/b", n, { restoreHold: hold, lastSession: "11111111-1111-4111-8111-111111111111" });
  return c;
};

test("#126 angehaltene Issues stehen als eigener Eintrag auf dem Board, statt unter einem Status, für den nichts geschieht", async () => {
  reset();
  graphs = { "a/b": actGraph() };
  const c = heldCfg();
  const card = (await status(c, "alex")).board.repos.find((r: any) => r.repo === "a/b");
  const held = card.items.filter((i: any) => i.kind === "hold").map((i: any) => [i.number, i.stage, i.hold]).sort((a: any, b: any) => a[0] - b[0]);
  assert.deepEqual(held, [[91, "review", "ambiguous_remote"], [93, "failed", "publication_unconfirmed"], [95, "working", "no_checkpoint"], [97, "working", "uncertain_write"]]);
  for (const n of [91, 93, 95, 97]) {
    assert.equal(card.items.filter((i: any) => i.number === n).length, 1, `#${n} nur einmal`);
    assert.ok(!card.progress.some((p: any) => p.number === n), `#${n} nicht in Arbeit`);
    assert.equal(card.items.find((i: any) => i.number === n).url, `https://github.com/a/b/issues/${n}`);
    const lane = card.lanes.find((l: any) => l.number === n);
    assert.deepEqual([lane.status, lane.group, lane.marks.at(-1).phase], ["hold", "active", "human"]);
  }
  assert.ok(card.items.some((i: any) => i.kind === "question" && i.number === 85), "andere Einträge bleiben");
  assert.ok(card.items.every((i: any, n: number, all: any[]) => !n || !i.since || !all[n - 1].since || Date.parse(all[n - 1].since) <= Date.parse(i.since)), "nach Wartezeit sortiert");
  // Ohne Halt bleibt die Karte dieselbe, eine unlesbare Zustandsdatei verdeckt nichts
  const plain = { ...card, items: [{ kind: "failed", number: 1, title: "x", url: "u", since: null }], progress: [] } as any;
  assert.equal(withHolds(c, plain), plain);
  writeFileSync(join(c.dataDir, "state", "a__b__1.json"), "{");
  assert.equal(withHolds(c, plain), plain);
});

test("#126 Freigeben: nur im gezeigten Zustand und nur für vertraute Logins; andere Aktionen gelten für ein angehaltenes Issue nicht", async () => {
  reset();
  graphs = { "a/b": actGraph() };
  const c = heldCfg();
  const body = { action: "release", repo: "a/b", issue: 95, status: "working", hold: "no_checkpoint" };
  assert.equal((await boardPost(c, "viewer", body)).result.body.error, "not-trusted");
  for (const [change, error] of [
    [{ issue: 85, status: "question" }, "not-on-board"],                                // nicht angehalten
    [{ hold: "merged" }, "stale"], [{ hold: undefined }, "stale"], [{ status: "accepting" }, "stale"],
    [{ action: "retry", issue: 93, status: "failed", comment: "https://github.com/a/b/issues/93#issuecomment-2" }, "not-on-board"],
    [{ action: "change", issue: 91, status: "review", comment: "https://github.com/a/b/issues/91#issuecomment-2", text: "x" }, "not-on-board"],
  ] as const) {
    const r = await boardPost(c, "alex", { ...body, ...change });
    assert.deepEqual([r.result.status, r.result.body.error], [409, error], JSON.stringify(change));
  }
  assert.deepEqual(requests(c), []);
  assert.equal((await boardPost(c, "alex", body)).result.status, 202);
  const [r] = requests(c);
  assert.deepEqual([r!.action, r!.issue, r!.status, r!.hold, r!.login], ["release", 95, "working", "no_checkpoint", "alex"]);
  const item = async () => (await status(c, "alex")).board.repos.find((x: any) => x.repo === "a/b").items.find((i: any) => i.number === 95);
  assert.equal((await item()).act.status, "queued");
  // Vom Runner freigegeben: wieder in Arbeit, das Ergebnis steht eine Weile unter der Karte
  rmSync(join(actionRequestDir(c), `${r!.id}.json`));
  setState(c, "a/b", 95, {});
  mkdirSync(actionStateDir(c), { recursive: true });
  writeFileSync(actionResultFile(c, "a/b", "issue-95"), JSON.stringify({ id: r!.id, repo: "a/b", action: "release", key: "issue-95", login: "alex",
    requestedAt: "", endedAt: new Date().toISOString(), status: "done", token: "no_checkpoint", url: "https://github.com/a/b/issues/95" }));
  const card = (await status(c, "alex")).board.repos.find((x: any) => x.repo === "a/b");
  assert.ok(!card.items.some((i: any) => i.number === 95) && card.progress.some((p: any) => p.number === 95));
  assert.deepEqual(card.actions.map((a: any) => [a.action, a.target, a.view.status]), [["release", "#95", "done"]]);
});

test("#126 Seite: Grund und Folge der Freigabe für jeden Halt und jeden Status in beiden Sprachen", () => {
  assert.match(PAGE_JS, /if \(i\.kind === "hold"\) return confirmButton\(T\.act_release/);
  const holds = ["ambiguous_remote", "publication_unconfirmed", "stopped", "missing_pause", "conflicting_pause", "pause_changed", "unusable_pause",
    "no_checkpoint", "uncertain_write", "merged", "detached", "other"].map((k) => `hold_${k}`);
  const stages = [...ATTENTION, "new", "checking", "approved", "working", "accepting", "waiting"].map((k) => `release_${k}`);
  for (const lang of ["de", "en"] as const) for (const k of [...holds, ...stages, "act_release", "confirmRelease", "actDone_release", "actName_release", "cta_hold", "next_hold"])
    assert.ok((ADMIN_TEXT[lang] as Record<string, string>)[k], `${lang}.${k}`);
});

// ---------- GitHub-Board optional (#77) ----------

test("GitHub-Board: aus ohne project, sonst der Zustand, den der Runner für genau dieses Board meldet", async () => {
  assert.deepEqual(boardView(cfg(), {}), { state: "off" });
  assert.deepEqual(boardView(cfg(), { board: { state: "ready", project: "org/3" } }), { state: "off" }, "Config zählt, nicht ein alter Zustand");
  const withBoard = cfg({ project: { owner: "org", number: 3 } });
  assert.deepEqual(boardView(withBoard, {}), { state: "pending", project: "org/3" });
  assert.deepEqual(boardView(withBoard, { board: { state: "ready", project: "org/1" } }), { state: "pending", project: "org/3" });
  assert.equal(boardView(withBoard, { board: { state: "ready", project: "org/3", at: "x" } }).state, "ready");
  const down = boardView(withBoard, { board: { state: "unreachable", project: "org/3", error: "HTTP 403 GH_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789", at: "x" } });
  assert.equal(down.state, "unreachable");
  assert.doesNotMatch(down.error ?? "", /ghp_/);
  // Die Seite zeigt den Zustand unter "Zustand" in beiden Sprachen
  reset();
  const c = cfg({ repos: [] });
  writeFileSync(join(c.dataDir, "runner.json"), JSON.stringify({ board: { state: "off", at: "x" } }));
  assert.deepEqual((await status(c, "thorsten-reitz")).projectBoard, { state: "off" });
  assert.match(PAGE_JS, /projectBoardNode/);
  for (const k of ["projectBoardOff", "projectBoardReady", "projectBoardPending", "projectBoardUnreachable"]) {
    assert.ok((ADMIN_TEXT.de as any)[k] && (ADMIN_TEXT.en as any)[k], k);
  }
});

// ---------- Repos anbinden, pausieren, abhängen, Checkliste (#49) ----------

const systemdRuns = () => calls.filter((c) => c.cmd[0] === "systemd-run");
const writeRunner = (c: Config, login = "factory-bot") => writeFileSync(join(c.dataDir, "runner.json"), JSON.stringify({ login }));

test("Besitzer-Regel: Login der Factory, Besitzer beobachteter Repos, admin.repoOwners; sonst nicht angeboten", () => {
  const c = cfg({ repos: ["a/b", "Org/x"], admin: { domain: DOMAIN, users: ["thorsten-reitz"], oauthClientId: "x", repoOwners: ["Partner", "bad name"] } });
  assert.deepEqual(knownOwners(c, "factory-bot"), ["a", "factory-bot", "org", "partner"]);
  assert.deepEqual(knownOwners(c, undefined), ["a", "org", "partner"]);
  const listed = [
    { nameWithOwner: "a/b", visibility: "PRIVATE" },            // schon angebunden
    { nameWithOwner: "a/new", visibility: "PRIVATE" },
    { nameWithOwner: "Partner/tool", visibility: "PUBLIC", description: "x" },
    { nameWithOwner: "stranger/evil", visibility: "PUBLIC" },   // unbekannter Besitzer
    { nameWithOwner: "a/old", isArchived: true },
    { nameWithOwner: "a/b c" },                                 // ungültiger Name
  ];
  assert.deepEqual(attachableFrom(c, knownOwners(c, "factory-bot"), listed).map((r) => r.repo), ["a/new", "Partner/tool"]);
});

test("Anbinden: nur angebotene Repos; gefälschte Anfrage für einen unbekannten Besitzer abgewiesen; schon angebunden ändert nichts", async () => {
  reset();
  const c = cfg({ repos: ["a/b"] });
  writeRunner(c);
  repoLists = { "a": [{ nameWithOwner: "a/b" }, { nameWithOwner: "a/new", visibility: "PRIVATE" }], "factory-bot": [] };
  const listed = await createHandler(() => c)(req("/api/repos/attachable", { user: "thorsten-reitz" }));
  assert.deepEqual((await listed.json()).repos.map((r: any) => r.repo), ["a/new"]);

  const forged = await captureLog(() => requestRepoAction(c, "thorsten-reitz", { action: "attach", repo: "stranger/evil" }));
  assert.equal(forged.result.status, 409);
  assert.equal(forged.result.body.error, "not-offered");
  assert.equal(systemdRuns().length, 0);
  assert.ok(forged.lines.some((l) => l.event === "admin:action" && l.action === "attach" && l.repo === "stranger/evil" && l.result === "refused"));

  for (const repo of ["a/new; rm -rf /", "../etc", "a/..", "", 7]) {
    const r = await requestRepoAction(c, "thorsten-reitz", { action: "attach", repo });
    assert.equal(r.status, 400, String(repo));
  }
  assert.equal((await requestRepoAction(c, "thorsten-reitz", { action: "merge", repo: "a/b" })).status, 400);

  const already = await captureLog(() => requestRepoAction(c, "thorsten-reitz", { action: "attach", repo: "A/B" }));
  assert.equal(already.result.status, 200);
  assert.equal(already.result.body.result, "already-attached");
  assert.equal(systemdRuns().length, 0, "schon angebunden: kein Skript");
  assert.ok(already.lines.some((l) => l.event === "admin:action" && l.result === "already-attached"));

  const ok = await captureLog(() => requestRepoAction(c, "thorsten-reitz", { action: "attach", repo: "a/new" }));
  assert.equal(ok.result.status, 202);
  const unit = systemdRuns()[0].cmd;
  const shell = unit.indexOf("-c");
  assert.equal(unit[shell - 1], "/bin/sh");
  assert.doesNotMatch(unit[shell + 1], /a\/new/, "der Repo-Name steht nicht im Shell-Text");
  assert.deepEqual(unit.slice(shell + 2), ["sf-admin", ADD_REPO_SCRIPT, "a/new"]);
  assert.equal(readAction(c)?.repo, "a/new");
  assert.equal(readAction(c)?.kind, "attach");
  assert.equal(ok.lines.filter((l) => l.event === "admin:action").length, 1);
  // Eine Aktion zur Zeit
  assert.equal((await requestRepoAction(c, "thorsten-reitz", { action: "repair", repo: "a/b" })).status, 409);
});

test("Befehle der Repo-Aktionen: feste Skripte, Repo und Login als eigene Argumente", () => {
  assert.deepEqual(repoCommand("repair", "a/b", "x"), [ADD_REPO_SCRIPT, "a/b"]);
  assert.deepEqual(repoCommand("pause", "a/b", "thorsten-reitz"), [REPO_CONTROL_SCRIPT, "pause", "a/b", "thorsten-reitz"]);
  assert.deepEqual(repoCommand("pause", "a/b", "bad login;"), [REPO_CONTROL_SCRIPT, "pause", "a/b"]);
  assert.deepEqual(repoCommand("resume", "a/b", "x"), [REPO_CONTROL_SCRIPT, "resume", "a/b"]);
  assert.deepEqual(repoCommand("detach", "a/b", "x"), [REPO_CONTROL_SCRIPT, "detach", "a/b"]);
  assert.throws(() => repoCommand("detach", "a/b; id", "x"));
  assert.deepEqual(unitArgs(["s", "a/b"], "/d/exit-1"), ["/bin/sh", "-c", `"$@"; echo $? > '/d/exit-1'`, "sf-admin", "s", "a/b"]);
});

test("Pausieren und Fortsetzen: nur angebundene Repos; schon so meldet Erfolg; Karte zeigt wer und seit wann; keine Triage", async () => {
  reset();
  const c = cfg({ repos: ["a/b"] });
  assert.equal((await requestRepoAction(c, "thorsten-reitz", { action: "pause", repo: "x/y" })).body.error, "not-attached");
  const p = await requestRepoAction(c, "thorsten-reitz", { action: "pause", repo: "a/b" });
  assert.equal(p.status, 202);
  assert.deepEqual(systemdRuns()[0].cmd.slice(-4), [REPO_CONTROL_SCRIPT, "pause", "a/b", "thorsten-reitz"]);
  const paused = cfg({ repos: ["a/b"], paused: { "a/b": { by: "thorsten-reitz", at: "2026-12-10T10:00:00Z" } }, incidents: { enabled: true, projects: { app: "a/b" } } });
  assert.equal((await requestRepoAction(paused, "thorsten-reitz", { action: "pause", repo: "a/b" })).body.result, "already-paused");
  assert.equal((await requestRepoAction(c, "thorsten-reitz", { action: "resume", repo: "a/b" })).body.result, "not-paused");
  const card = withRepoState(paused, { repo: "a/b" } as any);
  assert.deepEqual(card.paused, { by: "thorsten-reitz", at: "2026-12-10T10:00:00Z" });
  assert.deepEqual(card.incidentProjects, ["app"]);
  assert.equal(withRepoState(c, { repo: "a/b" } as any).paused, null);
  writeRunner(paused, "thorsten-reitz");
  const t = await requestTriage({ ...paused, allowedUsers: ["thorsten-reitz"] }, "thorsten-reitz", { repo: "a/b", all: true });
  assert.equal(t.status, 409);
  assert.equal(t.body.error, "paused");
});

test("Abhängen: abgewiesen, solange ein Lauf des Repos aktiv ist; sonst repo-control.sh detach", async () => {
  reset();
  const c = cfg({ repos: ["a/b", "c/d"] });
  containers = { "sf-a-b-7": ["a/b", 7, "build"] };
  const busy = await captureLog(() => requestRepoAction(c, "thorsten-reitz", { action: "detach", repo: "a/b" }));
  assert.equal(busy.result.status, 409);
  assert.equal(busy.result.body.error, "runs-active");
  assert.deepEqual(busy.result.body.runs, ["sf-a-b-7"]);
  assert.equal(systemdRuns().length, 0);
  triageRunning = { repo: "a/b", prs: [3] };
  containers = {};
  assert.equal((await requestRepoAction(c, "thorsten-reitz", { action: "detach", repo: "a/b" })).body.error, "runs-active", "auch ein Triage-Lauf");
  triageRunning = null;
  containers = { "sf-c-d-1": ["c/d", 1, "build"] };
  const ok = await requestRepoAction(c, "thorsten-reitz", { action: "detach", repo: "a/b" });
  assert.equal(ok.status, 202, "ein Lauf eines anderen Repos stört nicht");
  assert.deepEqual(systemdRuns()[0].cmd.slice(-3), [REPO_CONTROL_SCRIPT, "detach", "a/b"]);
  dockerDown = true;
  const c2 = cfg({ repos: ["a/b"] });
  assert.equal((await requestRepoAction(c2, "thorsten-reitz", { action: "detach", repo: "a/b" })).status, 503, "ohne Docker kein Abhängen");
});

test("Repo-Aktionen: nur aus admin.users, nur POST von der eigenen Seite mit CSRF-Token", async () => {
  reset();
  const c = cfg({ repos: ["a/b"] });
  const handler = createHandler(() => c);
  const secret = adminSecret(c);
  const body = JSON.stringify({ action: "pause", repo: "a/b" });
  const post = (headers: Record<string, string>, user = "thorsten-reitz") => handler(req("/api/repos", { method: "POST", user, headers, body }));
  assert.equal((await post({ origin: `https://${DOMAIN}`, "x-csrf-token": csrfToken(secret, "someone") }, "someone")).status, 403, "nicht in admin.users");
  assert.equal((await post({ origin: "https://evil.example", "x-csrf-token": csrfToken(secret, "thorsten-reitz") })).status, 403, "fremder Origin");
  assert.equal((await post({ origin: `https://${DOMAIN}` })).status, 403, "ohne CSRF-Token");
  assert.equal((await post({ origin: `https://${DOMAIN}`, "x-csrf-token": csrfToken(secret, "other") })).status, 403, "Token eines anderen Logins");
  assert.equal(systemdRuns().length, 0);
  assert.equal((await post({ origin: `https://${DOMAIN}`, "x-csrf-token": csrfToken(secret, "thorsten-reitz") })).status, 202);
  assert.equal(systemdRuns().length, 1);
});

// Abfrage des Boards für die Checkliste: ein vollständig eingerichtetes, betriebenes Projekt
const FULL_OPS = "**Betriebsart:** betrieben. Dieses Projekt betreibt app selbst.\n\n| Umgebung | Host | Domain |\n|---|---|---|\n| test | GitHub-Runner | – |\n| staging | Factory-Server | s.example |\n| production | eigene VM | app.example |\n";
const fullGraph = () => ({
  defaultBranchRef: { name: "main" },
  repoLabels: { nodes: addRepoLabels().map((name) => ({ name })) },
  setupFile: { text: JSON.stringify({ install: "npm ci", checks: { test: "npm test" } }) },
  deliveryFile: { text: "{}" },
  operationsFile: { text: FULL_OPS },
  codeowners: { text: "/.github/ @owner\n/.factory/delivery.json @owner\n/deploy/ @owner\n" },
  workflows: { entries: [{ name: "delivery.yml", object: { text: "jobs:\n  d:\n    uses: thorsten-reitz/factory-pipelines/.github/workflows/delivery.yml@v0.4.0\n" } }] },
});
const fullExtras = () => ({
  environments: [
    { name: "staging", protection_rules: [{ type: "branch_policy" }], deployment_branch_policy: { custom_branch_policies: true } },
    { name: "production", protection_rules: [{ type: "required_reviewers" }], deployment_branch_policy: { custom_branch_policies: true } },
  ],
  branchPolicies: { staging: ["main"], production: ["main"] },
  variables: ["INFISICAL_PROJECT_ID", "INFISICAL_IDENTITY_ID"],
  boardLinked: true,
  errors: {},
});
const opsCfg = (extra: Partial<Config> = {}) => cfg({ repos: ["a/b"], project: { owner: "a", number: 1 }, incidents: { enabled: true, projects: { app: "a/b" } }, ...extra });
const item = (s: any, key: string) => s.items.find((i: any) => i.key === key);

test("Checkliste: vollständig eingerichtet heißt vollständig; Labels kommen aus add-repo.sh", () => {
  const labels = addRepoLabels();
  for (const l of ["factory", "factory:new", "factory:review", "factory:paused", "incident", "deploy-failed"]) assert.ok(labels.includes(l), l);
  assert.equal(labels.length, 15);
  const s = setupCheck(opsCfg(), "a/b", fullGraph(), fullExtras());
  assert.equal(s.mode, "operated");
  assert.deepEqual(s.items.filter((i: any) => i.state !== "ok").map((i: any) => i.key), []);
  assert.equal(s.complete, true);
});

test("Checkliste: jeder Punkt meldet, was fehlt, und wer es behebt", () => {
  const c = opsCfg();
  const g = () => fullGraph();
  const x = () => fullExtras();
  // Labels
  const noLabel = g(); noLabel.repoLabels.nodes = noLabel.repoLabels.nodes.filter((l: any) => l.name !== "factory:waiting");
  assert.deepEqual(item(setupCheck(c, "a/b", noLabel, x()), "labels"), { key: "labels", state: "open", detail: "factory:waiting", fix: "repair" });
  // Umgebungen: fehlt (Reparieren), nicht auf den Standard-Branch begrenzt (Reparieren), ohne Pflicht-Prüfer (von Hand)
  const noEnv = x(); noEnv.environments = noEnv.environments.filter((e) => e.name !== "production");
  assert.equal(item(setupCheck(c, "a/b", g(), noEnv), "environments").fix, "repair");
  assert.match(item(setupCheck(c, "a/b", g(), noEnv), "environments").detail, /production: missing/);
  const otherBranch = x(); otherBranch.branchPolicies.staging = ["develop"];
  assert.match(item(setupCheck(c, "a/b", g(), otherBranch), "environments").detail, /staging: not limited to main/);
  const noReviewer = x(); noReviewer.environments[1].protection_rules = [];
  assert.deepEqual(item(setupCheck(c, "a/b", g(), noReviewer), "environments"), { key: "environments", state: "open", detail: "production: no required reviewer", fix: "human" });
  assert.equal(item(setupCheck(c, "a/b", g(), { ...x(), environments: null, errors: { environments: "HTTP 403" } }), "environments").state, "unknown");
  // Board: entfällt ohne Board (#77), offen wenn nicht verknüpft, nicht lesbar ohne Scope
  assert.deepEqual(item(setupCheck(opsCfg({ project: undefined }), "a/b", g(), x()), "board"), { key: "board", state: "na", detail: "no-board" });
  assert.equal(item(setupCheck(c, "a/b", g(), { ...x(), boardLinked: false }), "board").fix, "repair");
  assert.equal(item(setupCheck(c, "a/b", g(), { ...x(), boardLinked: null, errors: { board: "INSUFFICIENT_SCOPES" } }), "board").state, "unknown");
  // setup.json: fehlt, ungültig, ohne Check
  for (const [text, detail] of [[null, "missing"], ["{", "invalid"], ['{"checks": {}}', "no-checks"], ['{"checks": ["npm test"]}', "no-checks"]] as const) {
    const gg: any = g(); gg.setupFile = text === null ? null : { text };
    assert.deepEqual(item(setupCheck(c, "a/b", gg, x()), "setup"), { key: "setup", state: "open", detail, fix: "human", command: "/init" });
  }
  // delivery.json
  const noDelivery: any = g(); noDelivery.deliveryFile = null;
  assert.equal(item(setupCheck(c, "a/b", noDelivery, x()), "delivery").detail, "missing");
  // Aufruf-Workflow
  const noWorkflow: any = g(); noWorkflow.workflows = { entries: [{ name: "ci.yml", object: { text: "jobs: {}" } }] };
  assert.equal(item(setupCheck(c, "a/b", noWorkflow, x()), "workflow").state, "open");
  // CODEOWNERS: fehlt, deckt deploy/ nicht ab; * deckt alles ab; letzte Regel ohne Besitzer hebt auf
  const noOwners: any = g(); noOwners.codeowners = null;
  assert.equal(item(setupCheck(c, "a/b", noOwners, x()), "codeowners").detail, "missing");
  const partial: any = g(); partial.codeowners = { text: ".github/ @o\n.factory/delivery.json @o\n" };
  assert.equal(item(setupCheck(c, "a/b", partial, x()), "codeowners").detail, "deploy/");
  assert.ok(codeownersCovers("* @owner", "deploy/compose.yml"));
  assert.ok(codeownersCovers("/.github/ @o", ".github/workflows/delivery.yml"));
  assert.ok(codeownersCovers("deploy/** @o", "deploy/compose.yml"));
  assert.ok(!codeownersCovers("* @o\n/deploy/", "deploy/compose.yml"));
  assert.ok(!codeownersCovers("/docs/ @o", ".factory/delivery.json"));
  // Infisical-Variablen
  assert.deepEqual(item(setupCheck(c, "a/b", g(), { ...x(), variables: ["INFISICAL_PROJECT_ID"] }), "infisical"),
    { key: "infisical", state: "open", detail: "INFISICAL_IDENTITY_ID", fix: "human" });
  // Incident-Intake: entfällt, wenn aus; offen mit Befehl, wenn an und nicht zugeordnet
  assert.equal(item(setupCheck(opsCfg({ incidents: { enabled: false } }), "a/b", g(), x()), "incidents").state, "na");
  const unmapped = opsCfg({ incidents: { enabled: true, projects: {} } });
  assert.deepEqual(item(setupCheck(unmapped, "a/b", g(), x()), "incidents"),
    { key: "incidents", state: "open", fix: "human", command: "./scripts/enable-operations.sh --repo a/b" });
  // Betrieb auf diesem Server: offen mit Befehl, solange enable-operations.sh nicht gelaufen ist; entfällt ohne Umgebung hier
  assert.equal(item(setupCheck(unmapped, "a/b", g(), x()), "operations").command, "./scripts/enable-operations.sh --repo a/b");
  assert.equal(item(setupCheck(c, "a/b", g(), x()), "operations").state, "ok");
  const elsewhere: any = g(); elsewhere.operationsFile = { text: FULL_OPS.replace("Factory-Server", "eigene VM") };
  assert.deepEqual(item(setupCheck(c, "a/b", elsewhere, x()), "operations"), { key: "operations", state: "na", detail: "not-here" });
  assert.ok(plannedHere(cfg({ preview: { host: "203.0.113.7", password: "x" } }), "| staging | 203.0.113.7 | s |"));
  assert.equal(setupCheck(unmapped, "a/b", g(), x()).complete, false);
});

test("Checkliste: was für die Betriebsart nicht gilt, entfällt (ausgeliefert, kein Dienst)", () => {
  assert.equal(operatingMode("**Betriebsart:** ausgeliefert, nicht betrieben."), "delivered");
  assert.equal(operatingMode("**Operating mode:** delivered, not deployed."), "delivered");
  assert.equal(operatingMode("**Betriebsart:** kein Dienst"), "none");
  assert.equal(operatingMode("**Operating mode:** deployed."), "operated");
  assert.equal(operatingMode(null), "unknown");
  const delivered: any = fullGraph(); delivered.operationsFile = { text: "**Betriebsart:** ausgeliefert, nicht betrieben." };
  const s = setupCheck(opsCfg(), "a/b", delivered, { boardLinked: true, errors: {} } as any);
  for (const k of ["environments", "infisical", "incidents", "operations"]) assert.equal(item(s, k).state, "na", k);
  assert.equal(item(s, "delivery").state, "ok");
  assert.equal(s.complete, true, "ohne Umgebungen und Variablen vollständig");
  const none: any = fullGraph(); none.operationsFile = { text: "**Betriebsart:** kein Dienst" }; none.deliveryFile = null;
  assert.equal(item(setupCheck(opsCfg(), "a/b", none, { errors: {} } as any), "delivery").state, "na");
});

test("Checkliste auf der Karte: mit der Abfrage des Boards, Zusatzabfragen gecacht, Fehler bleiben in der Checkliste", async () => {
  reset();
  const c = cfg({ repos: ["a/b"] });
  graphs["a/b"] = { ...fullGraph(), url: "https://github.com/a/b", factory: { nodes: [] } };
  const first = (await board(c)).repos[0];
  assert.equal(first.error, null, "Fehler der Zusatzabfragen nicht im Fehler der Karte");
  assert.ok(first.setup);
  assert.equal(item(first.setup, "environments").state, "unknown");
  const extra = calls.filter((x) => x.cmd[1] === "api" && /environments|variables/.test(String(x.cmd[2]))).length;
  assert.ok(extra >= 1 && extra <= 3, String(extra));
  resetBoardCache();
  calls.length = 0;
  await board(c);
  assert.equal(calls.filter((x) => x.cmd[1] === "api" && /environments|variables/.test(String(x.cmd[2]))).length, 0, "Zusatzabfragen aus dem Cache");
  assert.match(BOARD_QUERY, /repoLabels: labels\(first: 100\)/);
  assert.match(PAGE_JS, /function setupNode/);
  for (const k of ["setupComplete", "setupOpen", "repoRepair", "repoPause", "repoResume", "repoDetach", "confirmAttach", "repoPaused", "detachIncidents"]) {
    assert.ok((ADMIN_TEXT.de as any)[k] && (ADMIN_TEXT.en as any)[k], k);
  }
});

// ---------- Fakten je Versuch und je Head (#86) ----------

const SHA_A = "a".repeat(40), SHA_B = "b".repeat(40);
const { detailFor, runFacts } = await import("./timeline.ts");
const { dedupeFacts, headFacts } = await import("./stats.ts");
const attemptRun = (attempt: string, start: string, end: string, t: string, extra: Record<string, unknown> = {}) =>
  metric(t, "build", "rework", "accepting", Math.round((at(end) - at(start)) / 1000), { attempt, origin: "build", startedAt: start, endedAt: end, reportedAt: end, ...extra });
const ciLine = (t: string, head: string, result: string, extra: Record<string, unknown> = {}) =>
  ({ t, kind: "ci", repo: "a/b", issue: 7, sha: head.slice(0, 7), head, result, seconds: 60, checks: "required", ...extra });

test("#86 EC-5: zwei Korrekturen derselben Phase unter 2 Minuten: jede Zusammenfassung gehört zu genau einem Versuch", () => {
  const runs = [
    attemptRun("k1", "2026-12-08T10:00:00.000Z", "2026-12-08T10:01:00.000Z", "2026-12-08T10:01:10.000Z"),
    attemptRun("k2", "2026-12-08T10:01:30.000Z", "2026-12-08T10:02:00.000Z", "2026-12-08T10:02:05.000Z"),
  ];
  // Über Kreuz: Die Datei von k1 liegt näher am Ende von k2 und umgekehrt; die alte Regel (Nähe) läge daneben
  const details = [
    { at: at("2026-12-08T10:02:04.000Z"), phase: "build", attempt: "k1", summary: "eins" },
    { at: at("2026-12-08T10:01:11.000Z"), phase: "build", attempt: "k2", summary: "zwei" },
    { at: at("2026-12-08T10:01:10.500Z"), phase: "build", summary: "alt, ohne Schlüssel" },
  ];
  assert.equal(detailFor(runs[0] as any, details)?.summary, "eins");
  assert.equal(detailFor(runs[1] as any, details)?.summary, "zwei");
  const t = buildTimeline({ repo: "a/b", issue: 7, label: "factory", events: [ev("2026-12-08T09:59:00.000Z", null, "working")] as any, runs: runs as any,
    details, graph: null, now: at("2026-12-08T10:10:00.000Z") });
  const entries: any[] = t.entries.filter((e) => e.kind === "run");
  assert.deepEqual(entries.map((e) => [e.attempt, e.summary]), [["k1", "eins"], ["k2", "zwei"]]);
  // Ein Lauf ohne Schlüssel (vor #86) nimmt nie die Zusammenfassung eines neuen Versuchs
  assert.equal(detailFor(metric("2026-12-08T10:01:11.000Z", "build", "new", "accepting", 60) as any, details)?.summary, "alt, ohne Schlüssel");
});

test("#86 EC-6 und AK-10: CI eines alten Heads zählt nie für den neuen; unresolved ergibt kein Accepted", () => {
  const built = attemptRun("k1", "2026-12-08T10:00:00.000Z", "2026-12-08T10:30:00.000Z", "2026-12-08T10:30:10.000Z",
    { buildCheck: { result: "passed", sha: SHA_A, at: "2026-12-08T10:30:05.000Z" } });
  const accept = (sha: string, decision: string, t: string) => metric(t, "accept", "new", decision === "passed" ? "review" : decision, 600,
    { attempt: `acc-${t}`, startedAt: new Date(at(t) - 600_000).toISOString(), endedAt: t, acceptance: { decision, sha, at: t } });
  // Grün für A, dann rebased der Runner auf B; die Abnahme für B ist bestanden, B hat noch kein Gate
  const lines = [built, ciLine("2026-12-08T10:40:00.000Z", SHA_A, "green"), accept(SHA_B, "passed", "2026-12-08T11:00:00.000Z")];
  let heads = headFacts(lines as any, "a/b", 7);
  assert.deepEqual(heads.map((h) => [h.sha, h.built, h.ci?.result ?? null, h.acceptance?.decision ?? null, h.accepted]),
    [[SHA_A, true, "green", null, false], [SHA_B, false, null, "passed", false]]);
  // Erst ein grünes Gate für genau B macht B angenommen
  heads = headFacts([...lines, ciLine("2026-12-08T11:05:00.000Z", SHA_B, "green", { rebase: true })] as any, "a/b", 7);
  assert.deepEqual(heads.map((h) => h.accepted), [false, true]);
  assert.equal(heads[1].ci?.rebase, true);
  // Keine Checks gilt als gültiges Gate, rot und Zeitüberschreitung nicht
  assert.equal(headFacts([accept(SHA_A, "passed", "2026-12-08T11:00:00.000Z"), ciLine("2026-12-08T11:05:00.000Z", SHA_A, "none")] as any, "a/b", 7)[0].accepted, true);
  for (const r of ["red", "timeout"]) {
    assert.equal(headFacts([accept(SHA_A, "passed", "2026-12-08T11:00:00.000Z"), ciLine("2026-12-08T11:05:00.000Z", SHA_A, r)] as any, "a/b", 7)[0].accepted, false, r);
  }
  // AK-10: unresolved bei grünem Gate
  const unresolved = headFacts([accept(SHA_A, "unresolved", "2026-12-08T11:00:00.000Z"), ciLine("2026-12-08T11:05:00.000Z", SHA_A, "green")] as any, "a/b", 7);
  assert.deepEqual([unresolved[0].acceptance?.decision, unresolved[0].accepted], ["unresolved", false]);
  // In der Zeitleiste dieselben Fakten
  const t = buildTimeline({ repo: "a/b", issue: 7, label: "factory", events: [ev("2026-12-08T09:59:00.000Z", null, "working")] as any, runs: lines as any,
    details: [], graph: null, now: at("2026-12-08T12:00:00.000Z") });
  assert.deepEqual(t.heads.map((h) => h.accepted), [false, false]);
});

test("#86 AK-13: doppelte Fakten zählen einmal; gleiche Zeitstempel verschiedener Quellen bleiben", () => {
  const run = attemptRun("k1", "2026-12-08T10:00:00.000Z", "2026-12-08T10:30:00.000Z", "2026-12-08T10:30:10.000Z");
  const later = { ...run, t: "2026-12-08T10:35:00.000Z" }; // dieselbe Auswertung nach einem Neustart erneut geschrieben
  const ci1 = ciLine("2026-12-08T10:40:00.000Z", SHA_A, "green");
  const sameTime = ciLine("2026-12-08T10:40:00.000Z", SHA_B, "green");
  const old = metric("2026-12-08T11:00:00.000Z", "check", "new", "approved", 60);
  const lines = [run, later, ci1, { ...ci1 }, sameTime, old, { ...old }];
  assert.equal(dedupeFacts(lines as any).length, 5, "Versuch und CI-Ergebnis einmal; zwei alte Zeilen ohne Schlüssel bleiben beide");
  const s = computeStats(lines as any, null, {}, at("2026-12-09T00:00:00.000Z"));
  assert.equal(s.laeufe, 3);
  assert.equal(s.ci.commits, 2);
  const t = buildTimeline({ repo: "a/b", issue: 7, label: "factory", events: [ev("2026-12-08T09:59:00.000Z", null, "working")] as any, runs: lines as any,
    details: [], graph: null, now: at("2026-12-08T12:00:00.000Z") });
  assert.equal(t.entries.filter((e) => e.kind === "ci").length, 2, "zwei Heads mit derselben Zeit");
  assert.equal(t.heads.length, 2);
});

test("#86 AK-14/15: alte Zeilen bleiben sichtbar und gelten als ungefähr; unbekannte Felder stören nicht", () => {
  const old = metric("2026-12-08T10:30:00.000Z", "build", "new", "accepting", 1800, { steps: { implementing: 1200 } });
  const fresh = attemptRun("k1", "2026-12-08T11:00:00.000Z", "2026-12-08T11:20:00.000Z", "2026-12-08T11:20:30.000Z",
    { futureField: { x: 1 }, stepLog: [{ step: "implementing", at: "2026-12-08T11:01:00.000Z" }, { step: "Bad Step", at: "2026-12-08T11:02:00.000Z" }] });
  assert.deepEqual(runFacts(old as any), { approximate: true });
  const f = runFacts(fresh as any);
  assert.equal(f.approximate, undefined);
  assert.deepEqual(f.stepLog, [{ step: "implementing", at: "2026-12-08T11:01:00.000Z" }], "nur gültige Schritte");
  assert.equal(f.evaluatedAt, "2026-12-08T11:20:30.000Z");
  const t = buildTimeline({ repo: "a/b", issue: 7, label: "factory", events: [ev("2026-12-08T09:59:00.000Z", null, "working")] as any, runs: [old, fresh] as any,
    details: [], graph: null, now: at("2026-12-08T12:00:00.000Z") });
  const runs: any[] = t.entries.filter((e) => e.kind === "run");
  // Die Minute vor dem alten Lauf ist eine kurze Lücke und zählt zum Lauf. Der neue Lauf endet mit dem Container (Docker), nicht
  // mit seiner Auswertung: Die Zeit danach gehört hier zum Status (working ohne Container = Warteschlange)
  assert.deepEqual(runs.map((r) => [r.at, r.approximate ?? false]), [["2026-12-08T09:59:00.000Z", true], ["2026-12-08T11:00:00.000Z", false]]);
  assert.equal(t.totals.agent, (60 + 1800 + 1200) * 1000);
  const s = computeStats([old, fresh] as any, null, {}, at("2026-12-09T00:00:00.000Z"));
  assert.equal(s.laeufe, 2);
  assert.equal(s.schritte.implementing?.laeufe, 1);
});

// ---------- Neues Layout: Statusleiste, Wartet auf dich, Zeitleiste, Detail, Drilldowns (#85) ----------

const { indexByIssue, issueLane, repoLanes, specLane } = await import("./overview.ts");
const { FILLED_ICONS, PAGE_CSS, TOKENS } = await import("./page.ts");

test("Zeitleiste (#85): Phasen aus Statuswechseln und Läufen, Gates mit Beleg, Kopf jetzt; vor dem ersten Ereignis nichts", () => {
  const evs = finishedEvents().slice(0, 8); // bis accepting → review, noch offen
  const now = at("2026-12-08T15:00:00.000Z");
  const index = indexByIssue(evs as any, [...finishedRuns(), { t: "2026-12-08T14:30:00.000Z", repo: "a/b", issue: 7, kind: "ci", result: "green" }] as any);
  const l = issueLane("a/b", { number: 7, title: "X", url: "https://github.com/a/b/issues/7", status: "review", since: evs[7].t, open: true }, index.get("a/b#7"), now);
  assert.equal(l.history, "events");
  assert.deepEqual(l.segs.map((s: any) => s.phase), ["wait", "clar", "wait", "build", "wait", "human", "wait", "build", "wait", "accept", "wait", "review"]);
  // Lückenlos vom ersten Ereignis bis jetzt, keine Minute davor
  assert.equal(l.segs[0].from, at(evs[0].t));
  assert.equal(l.segs.at(-1).to, now);
  for (let i = 1; i < l.segs.length; i++) assert.equal(l.segs[i].from, l.segs[i - 1].to);
  assert.deepEqual(l.marks.map((m: any) => `${m.type}:${m.phase}:${new Date(m.at).toISOString().slice(11, 19)}`), [
    "start:clar:09:02:00", "tri:clar:09:03:15", "gate:clar:09:07:15", "tri:build:09:18:05", "open:build:09:49:05",
    "tri:build:13:30:05", "gate:build:14:00:05", "tri:accept:14:10:05", "gate:accept:14:20:05", "head:review:15:00:00"]);
  // Fertig: Ende als großer Kreis, kein Kopf, nichts nach dem Ende
  const done = issueLane("a/b", { number: 7, title: "X", url: "https://github.com/a/b/issues/7", status: "done", since: "2026-12-09T09:00:00.000Z", open: false },
    indexByIssue(finishedEvents() as any, finishedRuns() as any).get("a/b#7"), at("2026-12-10T00:00:00.000Z"));
  assert.equal(done.marks.at(-1).type, "end");
  assert.ok(!done.marks.some((m: any) => m.type === "head"));
  assert.ok(done.segs.at(-1).to <= at("2026-12-09T09:00:00.000Z"));
});

test("Zeitleiste (#85): ohne events.jsonl nur der aktuelle Status seit dem Label; Spec ohne Beleg gestrichelt; laufender Lauf", () => {
  const now = at("2026-12-10T12:00:00.000Z");
  const q = issueLane("a/b", { number: 85, title: "Q", url: "https://github.com/a/b/issues/85", status: "question", since: "2026-12-10T08:20:00Z", open: true }, undefined, now);
  assert.equal(q.history, "label");
  assert.deepEqual(q.segs, [{ from: at("2026-12-10T08:20:00Z"), to: now, phase: "human" }]);
  assert.deepEqual(q.marks.map((m: any) => m.type), ["head"]);
  const w = issueLane("a/b", { number: 95, title: "W", url: "https://github.com/a/b/issues/95", status: "working", since: "2026-12-10T09:00:00Z", open: true,
    run: { n: 2, startedAt: "2026-12-10T11:00:00Z", phase: "build" } }, undefined, now);
  assert.deepEqual(w.segs.map((s: any) => s.phase), ["wait", "build"]);
  assert.equal(w.marks.at(-1).phase, "build");
  const old = issueLane("a/b", { number: 5, title: "D", url: "https://github.com/a/b/issues/5", status: "done", since: "2026-12-09T00:00:00Z", open: false }, undefined, now);
  assert.deepEqual(old.segs, []);
  assert.deepEqual(old.marks.map((m: any) => m.type), ["end"]);
  const sp = specLane("a/b", { spec: "PROJ-4", title: "PROJ-4 Deploy", url: "https://github.com/a/b/blob/main/features/x", since: "2026-12-05T12:00:00Z" }, now);
  assert.deepEqual(sp.segs.map((s: any) => s.phase), ["unknown"]);
  assert.equal(specLane("a/b", { spec: "PROJ-5", title: "PROJ-5 X", url: "https://x", since: null }, now).segs.length, 0);
});

test("Zeitleiste (#85): eine Zeile je Factory-Issue (wartet auf dich, in Arbeit, fertig) und je nicht übergebener Spec", () => {
  const d = derive();
  const lanes = repoLanes({ repo: "a/b", url: "https://github.com/a/b", ...d } as any, new Map(), at("2026-12-10T12:00:00Z"));
  const ids = lanes.map((l: any) => l.kind === "spec" ? l.spec : l.number);
  assert.deepEqual([...ids].sort(), [85, 91, 92, 93, 94, 95, "PROJ-15", "PROJ-4"].sort((a: any, b: any) => String(a).localeCompare(String(b))));
  assert.equal(new Set(lanes.map((l: any) => l.key)).size, lanes.length);
  assert.ok(lanes.every((l: any) => /^https:\/\//.test(l.url)));
  assert.equal(lanes.find((l: any) => l.number === 85).url, "https://github.com/a/b/issues/85");
});

test("Status (#85): 10 Repos × 100 Issues ohne Abfrage je Issue; ein 'jetzt' und Plätze; Projektion schnell", async () => {
  reset();
  const repos = Array.from({ length: 10 }, (_, i) => `o/r${i}`);
  const c = cfg({ repos });
  const statuses = ["question", "review", "failed", "working", "accepting", "waiting", "approved", "checking", "new", "paused"];
  const events: string[] = [];
  for (const r of repos) {
    graphs[r] = { url: `https://github.com/${r}`, defaultBranchRef: { name: "main" }, index: null,
      factory: { nodes: Array.from({ length: 100 }, (_, n) => ghIssue(n + 1, `PROJ-${n + 1} Aufgabe ${n + 1}`, statuses[n % 10], "2026-12-10T08:00:00Z", { url: `https://github.com/${r}/issues/${n + 1}` })) },
      closedFactory: { nodes: [] }, incidents: { nodes: [] }, prs: { nodes: [] }, merged: { nodes: [] }, deployments: { nodes: [] } };
    for (let n = 1; n <= 100; n++) {
      events.push(JSON.stringify({ t: "2026-12-10T06:00:00.000Z", repo: r, issue: n, from: null, to: "new" }));
      events.push(JSON.stringify({ t: "2026-12-10T08:00:00.000Z", repo: r, issue: n, from: "new", to: statuses[(n - 1) % 10] }));
    }
  }
  writeFileSync(join(c.dataDir, "events.jsonl"), events.join("\n") + "\n");
  const s: any = await status(c, "thorsten-reitz");
  assert.ok(Number.isFinite(Date.parse(s.now)));
  assert.equal(s.slots, c.maxParallel);
  assert.equal(s.board.repos.length, 10);
  for (const card of s.board.repos) {
    assert.equal(card.lanes.length, 100, card.repo);
    for (const l of card.lanes) assert.equal(l.marks.at(-1).at, Date.parse(s.now), "ein 'jetzt' für alle Zeilen");
  }
  const perIssue = calls.filter((x) => x.cmd[0] === "gh" && (argValue(x.cmd, "query") ?? "").includes("LABELED_EVENT, ISSUE_COMMENT"));
  assert.equal(perIssue.length, 0, "keine Abfrage je Issue");
  assert.equal(calls.filter((x) => x.cmd[0] === "gh" && /indexHistory|probeIndex|landing0|deliveries/.test(argValue(x.cmd, "query") ?? "")).length, 0,
    "keine Belege (#87, #88) beim Laden der Übersicht");
  assert.ok(calls.filter((x) => x.cmd[0] === "gh").length <= 10 * 6, "wenige Aufrufe je Repo");
  // Die Projektion selbst: 1000 Zeilen aus 2000 Ereignissen
  const t0 = performance.now();
  const index = indexByIssue(events.map((l) => JSON.parse(l)), []);
  for (const card of s.board.repos) repoLanes(card, index, Date.now());
  assert.ok(performance.now() - t0 < 500, `Projektion ${Math.round(performance.now() - t0)} ms`);
});

/** Kontrast nach WCAG 2 */
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("Design-Tokens (#85): Werte aus dem Issue, Text in beiden Themes mindestens 4,5:1, gefüllte Icons lesbar", () => {
  assert.equal(TOKENS.light.ground, "#E9ECF0"); assert.equal(TOKENS.navy.ground, "#08101E");
  assert.equal(TOKENS.light.build, "#2F5BD3"); assert.equal(TOKENS.navy.ship, "#3FB884");
  assert.deepEqual(Object.keys(TOKENS.light).sort(), Object.keys(TOKENS.navy).sort());
  for (const [name, t] of Object.entries(TOKENS) as [string, Record<string, string>][]) {
    const pairs: [string, string][] = [];
    for (const fg of ["fg", "muted"]) for (const bg of ["tile", "soft", "sel", "urgent", "foot", "ground"]) pairs.push([fg, bg]);
    for (const bg of ["tile", "soft", "sel", "urgent"]) pairs.push(["accent", bg]);
    for (const fg of ["okText", "warnText", "failText"]) for (const bg of ["tile", "soft", "sel"]) pairs.push([fg, bg]);
    pairs.push(["accentFg", "accent"]);
    for (const [phase, glyph] of Object.entries(FILLED_ICONS)) pairs.push([glyph, phase]);
    for (const [fg, bg] of pairs) assert.ok(contrast(t[fg], t[bg]) >= 4.5, `${name}: ${fg} auf ${bg} ${contrast(t[fg], t[bg]).toFixed(2)}`);
  }
});

test("Seite (#85): zwei Schriftgrößen, Theme und Drilldowns in localStorage, Suche mit / und Esc, keine Statustext-Spalte in Zeilen", () => {
  const sizes = new Set([...PAGE_CSS.matchAll(/font(?:-size)?:\s*(\d+)px/g)].map((m) => m[1]));
  assert.deepEqual([...sizes].sort(), ["12", "14"]);
  assert.ok(!/box-shadow:\s*0\s+\d/.test(PAGE_CSS), "keine Schlagschatten");
  for (const k of ['"sf-theme"', '"sf-groups"', '"sf-window"', '"sf-lang"', "prefers-color-scheme", "prefers-reduced-motion"]) assert.ok(PAGE_JS.includes(k) || PAGE_CSS.includes(k), k);
  assert.match(PAGE_JS, /ev\.key !== "\/"/);
  assert.match(PAGE_JS, /ev\.key === "Escape"/);
  // Zeile: Icon (Status als Tooltip und Name), ID, Titel. Kein sichtbarer Status nach dem Titel.
  assert.match(PAGE_JS, /r\.btn\.replaceChildren\(icon\([^\n]*\), el\("span", \{ class: "mono" \}, id\), el\("span", \{ class: "ttl" \}, title\)\);/);
  assert.match(PAGE_JS, /"aria-label", fmt\("rowAria"/);
  // Übersicht aus /api/status; /api/timeline nur für die gewählte Zeile
  assert.equal((PAGE_JS.match(/"\/api\/timeline\?"/g) ?? []).length, 1);
  assert.match(PAGE_JS, /const tl = l\.kind === "issue" \? timelineOf\(c\.repo, l\.number\) : null;/);
  assert.ok(!/setAttribute\("style"|style=/.test(PAGE_JS), "Stile nur per CSSOM (CSP)");
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(PAGE_JS));
});

test("Seite (#85): Aufbau, Sprache über ?lang, Statistik in der Sprache der Seite, CSP unverändert", async () => {
  reset();
  const h = createHandler(() => cfg());
  const de = await (await h(req("/", { user: "thorsten-reitz" }))).text();
  for (const id of ['id="needs"', 'id="queue"', 'id="search"', '<section id="board"', 'id="groups"', 'id="detail"', 'id="drills"', 'data-drill="stats"', 'data-drill="system"', 'data-drill="log"'])
    assert.ok(de.includes(id), id);
  assert.match(de, /<html lang="de">/);
  assert.ok(de.includes('<section id="stats" class="drill" hidden>') && de.includes('<section id="log" class="drill" hidden>'), "Drilldowns zu");
  const resEn = await h(req("/?lang=en", { user: "thorsten-reitz" }));
  const en = await resEn.text();
  assert.match(en, /<html lang="en">/);
  assert.ok(en.includes(ADMIN_TEXT.en.searchPlaceholder) && en.includes('data-lang="de"'));
  assert.equal(resEn.headers.get("content-security-policy"),
    "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  assert.match(await (await h(req("/?lang=xx", { user: "thorsten-reitz" }))).text(), /<html lang="de">/);
  const stats = await (await h(req("/api/stats?days=14&lang=en", { user: "thorsten-reitz" }))).json();
  assert.ok(stats.current.rows.length > 0);
  for (const k of ["sb_needs", "sb_slots", "sb_prereq", "cta_question", "noMatch", "rowAria", "hist_title", "q_source", "q_observed", "ph_wait", "nowAt", "drill_system"])
    assert.ok((ADMIN_TEXT.de as any)[k] && (ADMIN_TEXT.en as any)[k], k);
});

// ---------- Feedback zu v0.2.0: Statusgruppen, Drilldowns als Modal, beobachtete Repos, Dreiecke ----------

/** Eine Funktion aus dem Skript der Seite herauslösen und mit ihren Abhängigkeiten auswerten (kein DOM nötig) */
const pageFn = (name: string, prelude = "") => {
  const m = PAGE_JS.match(new RegExp("\\nfunction " + name + "\\([^]*?\\n}\\n"));
  assert.ok(m, name);
  return new Function(prelude + m![0] + "; return " + name + ";")();
};

test("Statusgruppen: jede Zeile in genau einer Gruppe (fertig geschlossen, Spec und new geplant, alles dazwischen aktiv)", async () => {
  const { laneGroup } = await import("./overview.ts");
  const expect: Record<string, string> = {
    done: "closed", new: "planned", checking: "active", approved: "active", working: "active", accepting: "active", waiting: "active",
    question: "active", rejected: "active", failed: "active", review: "active", paused: "active",
  };
  for (const [status, group] of Object.entries(expect)) assert.equal(laneGroup("issue", status, status !== "done"), group, status);
  assert.equal(laneGroup("issue", "review", false), "closed", "geschlossen ist geschlossen");
  assert.equal(laneGroup("spec", "spec", true), "planned");
  const d = derive();
  const lanes = repoLanes({ repo: "a/b", url: "https://github.com/a/b", ...d } as any, new Map(), at("2026-12-10T12:00:00Z"));
  assert.ok(lanes.every((l: any) => ["closed", "planned", "active"].includes(l.group)));
  for (const l of lanes as any[]) assert.equal(l.group, laneGroup(l.kind, l.status, l.open), l.key);
  assert.ok(lanes.filter((l: any) => l.kind === "spec").every((l: any) => l.group === "planned"));
});

test("Statusgruppen: Filter und Zahl der ausgeblendeten Zeilen je Gruppe; Suche zuerst, gewählte Zeile bleibt", () => {
  const filterLanes = pageFn("filterLanes", 'const GROUPS = ["closed", "planned", "active"];');
  const lanes = [
    ...Array.from({ length: 86 }, (_, i) => ({ key: "a/b#" + i, group: "closed", title: i === 3 ? "Login" : "x" })),
    { key: "a/b:PROJ-4", group: "planned", title: "Login spec" }, { key: "a/b#200", group: "planned", title: "y" },
    { key: "a/b#300", group: "active", title: "Login bug" },
  ];
  const all = () => true;
  const def = filterLanes(lanes, all, new Set(["planned", "active"]), null);
  assert.equal(def.shown.length, 3);
  assert.deepEqual(def.hidden, { closed: 86, planned: 0, active: 0 });
  const none = filterLanes(lanes, all, new Set(), null);
  assert.deepEqual(none.hidden, { closed: 86, planned: 2, active: 1 });
  assert.equal(none.shown.length, 0);
  // Mit Suche zählen nur Treffer
  const q = filterLanes(lanes, (l: any) => l.title.includes("Login"), new Set(["active"]), null);
  assert.deepEqual(q.shown.map((l: any) => l.key), ["a/b#300"]);
  assert.deepEqual(q.hidden, { closed: 1, planned: 1, active: 0 });
  // Die gewählte Zeile (z. B. aus "Wartet auf dich" angeklickt) bleibt sichtbar und zählt nicht als ausgeblendet
  const sel = filterLanes(lanes, all, new Set(["active"]), "a/b:PROJ-4");
  assert.ok(sel.shown.some((l: any) => l.key === "a/b:PROJ-4"));
  assert.equal(sel.hidden.planned, 1);
});

test("Statusgruppen auf der Seite: drei Kästchen neben der Suche, Vorgabe gespeichert, Leiste und Wartet auf dich ungefiltert", async () => {
  reset();
  const h = createHandler(() => cfg());
  for (const lang of ["de", "en"] as const) {
    const html = await (await h(req("/?lang=" + lang, { user: "thorsten-reitz" }))).text();
    for (const g of ["closed", "planned", "active"]) {
      assert.ok(html.includes(`data-group="${g}"`), g);
      assert.ok(html.includes(ADMIN_TEXT[lang][`grp_${g}` as "grp_closed"]), lang + " " + g);
      assert.ok((ADMIN_TEXT[lang] as any)["grpHidden_" + g].includes("{n}"));
    }
    assert.ok(html.indexOf('data-group="active"') < html.indexOf('id="search"'), "neben der Suche");
    assert.ok(html.includes('id="grp-hidden"'));
  }
  assert.match(PAGE_JS, /let groupsOn = new Set\(\["planned", "active"\]\);/);
  assert.match(PAGE_JS, /store\.set\("sf-groups"/);
  // Zähler und Karten aus allen Einträgen, nur die Suche filtert die Karten
  assert.match(PAGE_JS, /renderBar\(s, \{ needs: items\.length, prereq, unreachable \}\);/);
  assert.match(PAGE_JS, /const cards = renderQueue\(items, q\);/);
  assert.ok(!PAGE_JS.slice(PAGE_JS.indexOf("function queueItems"), PAGE_JS.indexOf("// ---------- Detail")).includes("groupsOn"), "Karten ohne Gruppenfilter");
});

test("Drilldowns als Modal: eines zur Zeit, Esc, Schließen und Klick daneben, Fokus zurück, Seite rollt nicht, Inhalt bleibt im DOM", async () => {
  reset();
  const h = createHandler(() => cfg());
  const html = await (await h(req("/", { user: "thorsten-reitz" }))).text();
  const dialog = html.slice(html.indexOf('<dialog id="drill"'), html.indexOf("</dialog>"));
  assert.ok(dialog.length > 0);
  for (const id of ["stats", "system", "watched", "log"]) {
    assert.ok(html.includes(`data-drill="${id}" aria-haspopup="dialog"`), id);
    assert.ok(dialog.includes(`<section id="${id}" class="drill" hidden>`), "im Modal: " + id);
    assert.ok(dialog.includes(`data-tab="${id}"`), "Wechsel im Modal: " + id);
  }
  assert.equal((html.match(/<dialog/g) ?? []).length, 1, "ein Modal für alle");
  assert.ok(dialog.includes('id="drill-close"') && dialog.includes(ADMIN_TEXT.de.drill_close));
  assert.ok(dialog.includes('id="log-pause"') && dialog.includes('id="stats-repo"'));
  assert.match(PAGE_JS, /dlg\.showModal\(\)/, "Fokus im Modal, Seite dahinter inert, Esc schließt");
  assert.match(PAGE_JS, /function drillClosed\(\) \{[^]*?classList\.remove\("modal-open"\)[^]*?o\.focus\(/, "Fokus zurück zum Knopf, Seite rollt wieder");
  assert.match(PAGE_JS, /dlg\.addEventListener\("close", drillClosed\);/);
  assert.match(PAGE_JS, /ev\.newState === "closed"\) drillClosed\(\)/, "Esc räumt auch ohne close-Ereignis auf");
  assert.match(PAGE_JS, /ev\.target === dlg && downOutside/, "Klick daneben");
  assert.match(PAGE_JS, /classList\.add\("modal-open"\)/);
  assert.match(PAGE_CSS, /html\.modal-open \{ overflow: hidden; \}/);
  assert.match(PAGE_CSS, /dialog#drill::backdrop/);
  assert.ok(!PAGE_JS.includes("sf-drills"), "Modal beim Laden zu");
  // Ein Modal: Öffnen eines anderen ersetzt den Inhalt
  const applyDrill = pageFn("applyDrill", "");
  const els: Record<string, any> = { "drill-title": {} };
  for (const id of ["stats", "system", "watched", "log"]) els[id] = { hidden: true };
  const tabs = ["stats", "system", "watched", "log"].map((id) => ({ id, a: {} as any, getAttribute: () => id, setAttribute(k: string, v: string) { this.a[k] = v; }, textContent: id }));
  const doc = { getElementById: (id: string) => els[id], querySelectorAll: () => tabs, querySelector: (q: string) => tabs.find((t) => q.includes('"' + t.id + '"')) };
  const run = (open: string | null) => new Function("document", "DRILL_IDS", "drillOpen", "(" + applyDrill.toString() + ")()")(doc, ["stats", "system", "watched", "log"], open);
  run("system");
  assert.deepEqual(Object.entries(els).filter(([k, v]) => k !== "drill-title" && !v.hidden).map(([k]) => k), ["system"]);
  run("log");
  assert.deepEqual(Object.entries(els).filter(([k, v]) => k !== "drill-title" && !v.hidden).map(([k]) => k), ["log"]);
  assert.equal(tabs.find((t) => t.id === "log")!.a["aria-current"], "true");
  assert.equal(els["drill-title"].textContent, "log");
  run(null);
  assert.ok(["stats", "system", "watched", "log"].every((id) => els[id].hidden));
  for (const k of ["drill_close", "drill_closeAria", "drill_reposSub"]) assert.ok((ADMIN_TEXT.de as any)[k] && (ADMIN_TEXT.en as any)[k], k);
});

test("Beobachtete Repos: eine Liste aller Repos mit Zustand, Reparieren, Pause/Fortsetzen, Abhängen, Checkliste, neben dem Anbinden", async () => {
  reset();
  const h = createHandler(() => cfg());
  const html = await (await h(req("/?lang=en", { user: "thorsten-reitz" }))).text();
  const sec = html.slice(html.indexOf('<section id="watched"'), html.indexOf('<section id="log"'));
  assert.ok(sec.includes('id="repolist"') && sec.includes('id="attach"'), "Liste und Anbinden nebeneinander");
  assert.ok(sec.includes(ADMIN_TEXT.en.reposList) && sec.includes(ADMIN_TEXT.en.reposAttachNew));
  assert.ok(!html.slice(html.indexOf('<section id="system"'), html.indexOf('<section id="watched"')).includes('id="attach"'), "nicht mehr unter System");
  // Jedes beobachtete Repo, auch eines ohne Karte, mit den Aktionen aus #49 und seiner Checkliste
  assert.match(PAGE_JS, /const list = s\.repos\.map\(\(r\) => cards\.get\(r\) \?\?/);
  const item = PAGE_JS.slice(PAGE_JS.indexOf("function repoItem"), PAGE_JS.indexOf("function renderRepoList"));
  assert.match(item, /repoActionsNode\(c\)/);
  assert.match(item, /setupNode\(c\)/);
  assert.match(item, /c\.paused \? \["warn", T\.repoState_paused\]/);
  const actions = PAGE_JS.slice(PAGE_JS.indexOf("function repoActionsNode"), PAGE_JS.indexOf("/** Anbinden"));
  for (const a of ['btn("repair"', 'btn("resume"', 'btn("pause"', 'btn("detach"', "confirm(question)", "last.can.repos"]) assert.ok(actions.includes(a), a);
  // Der Kopf jeder Gruppe zeigt den Stand der Einrichtung als Knopf, der die Liste öffnet
  assert.match(PAGE_JS, /depsNode\(c\), setupButton\(c\),/);
  assert.match(PAGE_JS, /openDrill\("watched", ev\.currentTarget\)/);
  assert.match(PAGE_JS, /renderRepoList\(s\);/);
  for (const k of ["reposList", "reposAttachNew", "repoState_active", "repoState_paused", "repoState_error"]) assert.ok((ADMIN_TEXT.de as any)[k] && (ADMIN_TEXT.en as any)[k], k);
});

test("Dreiecke: kein Kreis an derselben Stelle; Farbe der Phase, Rand in der Farbe des Grunds", () => {
  const visibleMarks = pageFn("visibleMarks", "");
  const p = (type: string, x: number) => ({ m: { type }, x });
  const out = visibleMarks([p("start", 10), p("tri", 10.3), p("gate", 40), p("tri", 60), p("open", 61), p("tri", 99.5), p("head", 100)], 1.2);
  assert.deepEqual(out.map((q: any) => q.m.type + "@" + q.x), ["tri@10.3", "gate@40", "tri@60", "tri@99.5"]);
  assert.match(PAGE_JS, /trackNodes\(l, now, r\.track\.clientWidth\)/);
  assert.match(PAGE_CSS, /\.mk-tri \{[^}]*background: var\(--tile\);[^}]*clip-path/);
  assert.match(PAGE_CSS, /\.mk-tri::after \{[^}]*background: var\(--c\)/);
  assert.match(PAGE_CSS, /\.lane\.sel \.mk-tri \{ background: var\(--sel\); \}/);
  assert.ok(!/\.mk-tri[^}]*var\(--fg\)/.test(PAGE_CSS), "nicht mehr schwarz");
});

// ---------- Belege aus git und GitHub (#87) ----------

const { evidenceOf, featureGates, reviewFacts } = await import("./timeline.ts");
const { specRefOf } = await import("../runner/feature-index.ts");

const indexText = (status: string | null) => ["# Features", "", "| ID | Feature | Status | Ordner |", "|---|---|---|---|",
  "| PROJ-1 | Login | Done | features/PROJ-1-login/ |", ...(status ? [`| PROJ-3 | Export | ${status} | features/PROJ-3-export/ |`] : []), ""].join("\n");
const oid = (n: number) => n.toString(16).padStart(40, "0");
/**
 * Geschichte mit `n` Commits (je einer pro Stunde ab Sonntag): ab `listed` steht PROJ-3 als Roadmap im Index, ab `complete`
 * als Planned mit Spec-Datei; spätere Commits ändern nur Text. `pr`: Commit → PR, mit dem er kam.
 */
function history(n: number, listed: number, complete: number, prs: Record<number, HistCommit["pr"]> = {}): HistCommit[] {
  return Array.from({ length: n }, (_, i) => ({
    oid: oid(i + 1), at: new Date(at("2026-12-06T00:00:00Z") + i * 3600_000).toISOString(),
    index: indexText(i >= complete ? "Planned" : i >= listed ? "Roadmap" : null), spec: i >= complete, ...(prs[i] ? { pr: prs[i] } : {}),
  }));
}
const evidenceCalls = () => calls.filter((x) => x.cmd[0] === "gh" && /indexHistory|probeIndex|landing0/.test(argValue(x.cmd, "query") ?? ""));
const specIssue = (extra: Record<string, unknown> = {}, prs: any[] = []) => ({
  defaultBranchRef: { name: "main" },
  issue: { title: "PROJ-3 Export", url: "https://github.com/a/b/issues/7", createdAt: "2026-12-08T09:00:00Z", closedAt: null,
    body: "Spec: features/PROJ-3-export/spec.md\n\nBitte bauen.", labels: { nodes: [{ name: "factory" }, { name: "factory:review" }] },
    timelineItems: { pageInfo: { hasNextPage: false }, nodes: [] }, ...extra },
  pullRequests: { nodes: prs },
});
const HEAD = "a".repeat(40), OLD = "b".repeat(40), MERGE = "c".repeat(40);
const review = (id: number, login: string, state: string, t: string, commit = HEAD) =>
  ({ databaseId: id, state, submittedAt: t, url: `https://github.com/a/b/pull/12#pullrequestreview-${id}`, author: { login }, commit: { oid: commit } });
const pr12 = (reviews: any[], merged: string | null = null, extra: Record<string, unknown> = {}) => ({
  isCrossRepository: false, number: 12, url: "https://github.com/a/b/pull/12", state: merged ? "MERGED" : "OPEN", mergedAt: merged, headRefOid: HEAD, baseRefName: "main",
  mergeCommit: merged ? { oid: MERGE } : null, reviews: { pageInfo: { hasNextPage: false }, nodes: reviews }, ...extra,
});

test("the timeline leaves out a merged pull request from a fork with the branch name of the factory", () => {
  const g = parseIssueGraph({ data: { repository: specIssue({}, [pr12([], "2026-12-10T07:00:00Z", { number: 130, isCrossRepository: true }), pr12([])]) } })!;
  assert.deepEqual(g.prs.map((p) => [p.number, p.mergedAt]), [[12, null]]);
});

test("#87 Spec-Verbindung: genau eine Zeile 'Spec:'; mehrere verschiedene sind mehrdeutig; Titel zählt nicht", () => {
  assert.deepEqual(specRefOf("Spec: features/PROJ-3-export/spec.md"), { id: "PROJ-3", path: "features/PROJ-3-export/spec.md" });
  assert.deepEqual(specRefOf("Spec: `features/PROJ-3-export/spec.md`\nsiehe Spec: features/PROJ-3-export/spec.md"), { id: "PROJ-3", path: "features/PROJ-3-export/spec.md" });
  assert.equal(specRefOf("Spec: features/PROJ-3-a/spec.md\nSpec: features/PROJ-4-b/spec.md"), "ambiguous");
  assert.equal(specRefOf("Bug ohne Spec"), null);
  const e = evidenceOf(parseIssueGraph({ data: { repository: specIssue({ title: "Umbenannt", body: "Spec: features/PROJ-3-a/spec.md\nSpec: features/PROJ-4-b/spec.md" }) } }), null, () => true);
  assert.equal(e.spec, null);
  assert.ok(e.incomplete.includes("spec-ambiguous"));
  assert.equal(e.planned.quality, "unknown");
});

test("#87 AK-1: im Index am Montag, Spec am Dienstag vollständig, Text am Donnerstag geändert: Specified bleibt Dienstag", async () => {
  reset();
  // 6 Tage Geschichte, ein Commit je Stunde: Montag 10 Uhr in den Index (Roadmap), Dienstag 9 Uhr Spec (per PR #5, gemergt 11 Uhr), danach Textänderungen
  const listed = 24 + 10, complete = 48 + 9;
  histories["a/b"] = { commits: history(24 * 6, listed, complete, { [complete]: { number: 5, mergedAt: "2026-12-08T11:00:00Z" } }) };
  const g = await featureGates("a/b", { id: "PROJ-3", path: "features/PROJ-3-export/spec.md" });
  assert.deepEqual(g.incomplete, []);
  assert.equal(g.planned.at, "2026-12-07T10:00:00.000Z", "Montag: erster Commit mit der ID im Index");
  assert.deepEqual([g.planned.quality, g.planned.source, g.planned.commit], ["source", "commit", oid(listed + 1)]);
  assert.equal(g.planned.url, `https://github.com/a/b/commit/${oid(listed + 1)}`);
  assert.equal(g.specified.at, "2026-12-08T11:00:00.000Z", "Dienstag: Merge des PRs, mit dem die Spec kam");
  assert.deepEqual([g.specified.quality, g.specified.source, g.specified.url], ["source", "pr-merge", "https://github.com/a/b/pull/5"]);
  const n = evidenceCalls().length;
  assert.ok(n <= 6, `${n} Abfragen für 144 Commits`);
  // Feature mit Spec in einem Commit: eine gemeinsame Zeit
  reset();
  histories["a/b"] = { commits: history(30, 12, 12) };
  const same = await featureGates("a/b", { id: "PROJ-3", path: "features/PROJ-3-export/spec.md" });
  assert.equal(same.planned.at, same.specified.at);
  // Noch nicht im Index: unbekannt, ohne Zeit
  reset();
  histories["a/b"] = { commits: history(20, 99, 99) };
  const none = await featureGates("a/b", { id: "PROJ-3", path: "features/PROJ-3-export/spec.md" });
  assert.deepEqual([none.planned.at, none.planned.quality, none.specified.quality], [null, "unknown", "unknown"]);
});

test("#87 Gates: schon vor der gelesenen Geschichte da heißt 'zuerst gesehen' und unvollständig; Fehler: unbekannt", async () => {
  reset();
  histories["a/b"] = { commits: history(10, 0, 4), truncated: true };
  const g = await featureGates("a/b", { id: "PROJ-3", path: "features/PROJ-3-export/spec.md" });
  assert.deepEqual([g.planned.firstObserved, g.planned.quality, g.planned.at], [true, "observed", "2026-12-06T00:00:00.000Z"]);
  assert.equal(g.specified.quality, "source", "die Spec kam später: belegt");
  assert.deepEqual(g.incomplete, ["history-truncated"]);
  reset();
  histories["a/b"] = { commits: [], fail: "HTTP 403: Resource not accessible by integration" };
  const f = await featureGates("a/b", { id: "PROJ-3", path: "features/PROJ-3-export/spec.md" });
  assert.deepEqual([f.planned.at, f.specified.at, f.incomplete], [null, null, ["history-error"]]);
});

test("#87 AK-2: begonnenes Review ergibt kein Gate; Freigabe für den Head mit Review-ID; zurückgenommene und veraltete bleiben sichtbar", () => {
  const trusted = (l: string) => ["alice", "bob"].includes(l);
  const pending = reviewFacts(parseIssueGraph({ data: { repository: specIssue({}, [pr12([review(1, "alice", "PENDING", null as any)])]) } })!.prs[0], trusted);
  assert.deepEqual(pending.map((r) => [r.state, r.counts, r.why]), [["pending", false, "pending"]]);
  assert.equal(evidenceOf(parseIssueGraph({ data: { repository: specIssue({}, [pr12([review(1, "alice", "PENDING", null as any)])]) } }), null, trusted).approved, null);
  const g = parseIssueGraph({ data: { repository: specIssue({}, [pr12([
    review(10, "alice", "APPROVED", "2026-12-09T09:00:00Z", OLD),
    review(11, "bob", "APPROVED", "2026-12-09T10:00:00Z"),
    review(12, "bob", "CHANGES_REQUESTED", "2026-12-09T11:00:00Z"),
    review(13, "mallory", "APPROVED", "2026-12-09T11:30:00Z"),
    review(14, "carol", "DISMISSED", "2026-12-09T11:45:00Z"),
    review(15, "alice", "COMMENTED", "2026-12-09T11:50:00Z"),
    review(16, "alice", "APPROVED", "2026-12-09T12:00:00Z"),
  ])]) } });
  const e = evidenceOf(g, null, trusted);
  assert.deepEqual(e.reviews.map((r) => `${r.id}:${r.state}:${r.counts ? "zählt" : r.why ?? ""}`),
    ["10:approved:outdated", "11:approved:withdrawn", "12:changes:", "13:approved:untrusted", "14:dismissed:dismissed", "16:approved:zählt"]);
  assert.deepEqual([e.approved!.review, e.approved!.at, e.approved!.login, e.approved!.quality, e.approved!.source],
    [16, "2026-12-09T12:00:00.000Z", "alice", "source", "review"]);
  assert.equal(e.approved!.url, "https://github.com/a/b/pull/12#pullrequestreview-16");
  assert.equal(e.merged, null, "Freigabe ist kein Merge");
});

test("#87 AK-3 und EC-2: Merge ohne belegte Freigabe; geschlossen ohne Merge zählt weder als freigegeben noch als ausgeliefert", () => {
  const merged = evidenceOf(parseIssueGraph({ data: { repository: specIssue({ closedAt: "2026-12-10T08:00:00Z" },
    [pr12([review(20, "alex", "APPROVED", "2026-12-09T12:00:00Z")], "2026-12-10T07:59:00Z")]) } }), null, (l) => l === "alice");
  assert.equal(merged.approved, null, "Freigabe eines nicht vertrauenswürdigen Logins");
  assert.deepEqual(merged.merged, { at: "2026-12-10T07:59:00Z", url: "https://github.com/a/b/pull/12", commit: MERGE, pr: 12 });
  assert.ok(PAGE_JS.includes('"ev_mergedUnproven"') && ADMIN_TEXT.en.ev_mergedUnproven.includes("approval not proven"));
  const closed = evidenceOf(parseIssueGraph({ data: { repository: specIssue({ closedAt: "2026-12-10T08:00:00Z" },
    [pr12([review(21, "alice", "APPROVED", "2026-12-09T12:00:00Z")], null, { state: "CLOSED" })]) } }), null, (l) => l === "alice");
  assert.deepEqual([closed.approved, closed.merged, closed.closedUnmerged, closed.reviews[0].why], [null, null, true, "closed"]);
});

test("#87 AK-4/5: jedes Gate mit Güte, Quelle und Link; Fehler und gekürzte Listen zeigen 'unvollständig', die Zeile bleibt", async () => {
  reset();
  resetTimelineCache();
  const c = cfg({ allowedUsers: ["alice"] });
  histories["a/b"] = { commits: history(40, 5, 20) };
  deliveryAnswers["a/b"] = { repository: { deliveries: { deployments: { nodes: [] } }, recentDeployments: { nodes: [] }, releases: { nodes: [] } } };
  issueAnswers["a/b#7"] = specIssue({ timelineItems: { pageInfo: { hasNextPage: true }, nodes: [] } },
    [pr12([review(30, "alice", "APPROVED", "2026-12-09T12:00:00Z")], "2026-12-10T07:59:00Z", { reviews: { pageInfo: { hasNextPage: true }, nodes: [review(30, "alice", "APPROVED", "2026-12-09T12:00:00Z")] } })]);
  const t = await issueTimeline(c, "a/b", 7, null, at("2026-12-10T12:00:00Z"));
  const e = t.evidence;
  for (const g of [e.planned, e.specified, e.approved!]) {
    assert.ok(["source", "observed", "approx", "unknown"].includes(g.quality));
    assert.ok(g.source && g.source !== "none", JSON.stringify(g));
    assert.match(g.url!, /^https:\/\/github\.com\/a\/b\//);
  }
  assert.deepEqual(e.incomplete.sort(), ["reviews-truncated", "timeline-truncated"]);
  // Reviews ohne Berechtigung: Teilantwort mit Fehler; der Rest bleibt
  const partial = parseIssueGraph({ data: { repository: specIssue({}, [{ ...pr12([]), reviews: null }]) },
    errors: [{ path: ["repository", "pullRequests", "nodes", 0, "reviews"], message: "Resource not accessible" }] });
  assert.deepEqual(evidenceOf(partial, null, () => true).incomplete, ["reviews-error"]);
  // Geschichte nicht lesbar: Gates unbekannt, der übrige Verlauf und die Freigabe bleiben
  resetTimelineCache();
  histories["a/b"] = { commits: [], fail: "HTTP 403" };
  const f = await issueTimeline(c, "a/b", 7, null, at("2026-12-10T12:00:00Z"));
  assert.deepEqual([f.evidence.planned.at, f.evidence.planned.quality], [null, "unknown"]);
  assert.ok(f.evidence.incomplete.includes("history-error"));
  assert.equal(f.evidence.approved!.review, 30);
  assert.equal(f.title, "PROJ-3 Export");
});

test("#87 Last: Belege nur für das gewählte Issue, gecacht; gefundene Gates fragen nie wieder", async () => {
  reset();
  resetTimelineCache();
  const c = cfg({ allowedUsers: ["alice"] });
  histories["a/b"] = { commits: history(40, 5, 20) };
  issueAnswers["a/b#7"] = specIssue({}, [pr12([])]);
  const t0 = at("2026-12-10T12:00:00Z");
  await issueTimeline(c, "a/b", 7, null, t0);
  const first = calls.filter((x) => x.cmd[0] === "gh").length;
  assert.ok(first >= 2 && first <= 7, `erstes Öffnen: ${first} Aufrufe`);
  await issueTimeline(c, "a/b", 7, null, t0 + 30_000);
  assert.equal(calls.filter((x) => x.cmd[0] === "gh").length, first, "im Cache: kein Aufruf");
  await issueTimeline(c, "a/b", 7, null, t0 + 3600_000);
  assert.equal(calls.filter((x) => x.cmd[0] === "gh").length, first + 1, "später: nur Issue und PR neu, die Gates nicht");
  assert.ok(calls.filter((x) => x.cmd[0] === "gh").every((x) => x.cmd[1] === "api" && x.cmd[2] === "graphql" && /^query\(/.test(argValue(x.cmd, "query") ?? "")),
    "nur lesende Abfragen");
});

// ---------- Auslieferung mit Beleg (#88) ----------

const { deliveryOf, namesChange } = await import("./board.ts");
const OTHER = "d".repeat(40), LATER = "e".repeat(40);
const merge88 = { commit: MERGE, pr: 12, mergedAt: "2026-12-10T08:00:00Z", feature: "PROJ-3" };
let depId = 100;
const deploy88 = (env: string, commit: string, createdAt: string, statuses: [string, string, string?][], description = "") => ({
  databaseId: depId++, environment: env, createdAt, description, commitOid: commit, ref: { name: "main" },
  statuses: { pageInfo: { hasNextPage: false }, nodes: statuses.map(([state, t, desc]) => ({ state, createdAt: t, description: desc ?? "", logUrl: `https://github.com/a/b/actions/runs/${depId}` })) },
});
const release = (tag: string, commit: string, publishedAt: string, description = "", extra: Record<string, unknown> = {}) =>
  ({ tagName: tag, name: tag, url: `https://github.com/a/b/releases/tag/${tag}`, publishedAt, isDraft: false, tagCommit: { oid: commit }, description, ...extra });
const deliveryRepo = (own: any[], recent: any[], rels: any[], more = false) => ({
  deliveries: { deployments: { pageInfo: { hasNextPage: false }, nodes: own } },
  recentDeployments: { nodes: recent },
  releases: { pageInfo: { hasNextPage: more }, nodes: rels },
});

test("#88 Verweis: nur ausdrücklich (#12, /pull/12, PROJ-3); #120, PROJ-30 und &#12; zählen nicht", () => {
  for (const t of ["Deploy #12", "fix (#12)", "https://github.com/a/b/pull/12", "proj-3 export", "PROJ-3: Export"]) assert.ok(namesChange(t, merge88), t);
  for (const t of ["Deploy #120", "PROJ-30", "x&#12;", "#1", "issue 12", ""]) assert.ok(!namesChange(t, merge88), t);
});

test("#88 AK-1/2: nur Merge-Commit oder Verweis verlängert die Zeile; Sammel-Release und fremder letzter staging-Deploy nicht", () => {
  // (a) späteres Sammel-Release enthält den Commit nur in seiner Geschichte; (b) zuletzt nach staging deployt: ein anderes Issue
  const collective = release("v2.0", LATER, "2026-12-11T09:00:00Z", "Sammel-Release mit allem seit v1.9 (#13, #120)");
  const otherStaging = deploy88("staging", OTHER, "2026-12-11T10:00:00Z", [["SUCCESS", "2026-12-11T10:05:00Z"]], "Deploy #13");
  const none = deliveryOf(deliveryRepo([], [otherStaging], [collective]), merge88);
  assert.deepEqual([none.state, none.releases, none.deploys, none.incomplete], ["read", [], [], []]);
  // Mit Beleg: Deploy desselben SHA, Release am Merge-Commit, Release mit Verweis
  const own = deploy88("staging", MERGE, "2026-12-10T08:02:00Z", [["IN_PROGRESS", "2026-12-10T08:02:10Z"], ["SUCCESS", "2026-12-10T08:06:00Z"]]);
  const d = deliveryOf(deliveryRepo([own], [otherStaging, own], [collective, release("v1.9.1", OTHER, "2026-12-10T12:00:00Z", "Enthält PROJ-3"), release("v1.9", MERGE, "2026-12-10T09:00:00Z")]), merge88);
  assert.deepEqual(d.deploys.map((x) => [x.environment, x.result, x.successAt, x.link]), [["staging", "success", "2026-12-10T08:06:00Z", "sha"]], "einmal, trotz zweier Listen");
  assert.deepEqual(d.releases.map((r) => [r.tag, r.at, r.link]), [["v1.9", "2026-12-10T09:00:00Z", "sha"], ["v1.9.1", "2026-12-10T12:00:00Z", "reference"]]);
  assert.ok(d.deploys[0].url?.startsWith("https://"));
});

test("#88 AK-3/4: nur Release zeigt Tag und Zeit; Deploy Umgebung und belegtes Ergebnis; Fehlschlag und Rollback bleiben, früherer Erfolg mit Umgebung", () => {
  const rel = deliveryOf(deliveryRepo([], [], [release("v1.9", MERGE, "2026-12-10T09:00:00Z")]), merge88);
  assert.deepEqual([rel.releases.length, rel.deploys.length], [1, 0], "ein Release belegt keinen Deploy");
  const ds = [
    deploy88("staging", MERGE, "2026-12-10T08:02:00Z", [["SUCCESS", "2026-12-10T08:06:00Z"], ["INACTIVE", "2026-12-11T08:00:00Z"]]),
    deploy88("production", MERGE, "2026-12-10T10:00:00Z", [["FAILURE", "2026-12-10T10:04:00Z"]]),
    deploy88("production", MERGE, "2026-12-10T11:00:00Z", [["SUCCESS", "2026-12-10T11:05:00Z"], ["INACTIVE", "2026-12-10T12:00:00Z", "Rolled back to v1.8"]]),
    deploy88("production", MERGE, "2026-12-10T13:00:00Z", [["WAITING", "2026-12-10T13:00:05Z"]]),
  ];
  const both = deliveryOf(deliveryRepo(ds, [], [release("v1.9", MERGE, "2026-12-10T09:00:00Z")]), merge88);
  assert.equal(both.releases.length, 1);
  assert.deepEqual(both.deploys.map((x) => `${x.environment}:${x.result}:${x.successAt ?? "-"}`), [
    "staging:success:2026-12-10T08:06:00Z", "production:failure:-", "production:rolled-back:2026-12-10T11:05:00Z", "production:waiting:-"]);
  assert.equal(both.deploys[2].resultAt, "2026-12-10T12:00:00Z");
  for (const k of ["ev_release", "ev_deploy", "ev_deployOk", "dres_rolled-back", "dres_failure", "ev_deployApproval", "ev_deliveryUnknown"]) {
    assert.ok((ADMIN_TEXT.de as any)[k] && (ADMIN_TEXT.en as any)[k], k);
  }
  assert.ok(PAGE_JS.includes('"dres_" + x.result') && PAGE_JS.includes('"ev_link_" + x.link'));
});

test("#88 AK-5/6: ohne Zugriff auf Deployments 'unbekannt' mit Hinweis, der Rest der Zeile bleibt; nur für gemergte Issues; offline", async () => {
  reset();
  resetTimelineCache();
  const c = cfg({ allowedUsers: ["alice"] });
  histories["a/b"] = { commits: history(30, 3, 10) };
  issueAnswers["a/b#7"] = specIssue({ closedAt: "2026-12-10T08:01:00Z" }, [pr12([review(40, "alice", "APPROVED", "2026-12-09T12:00:00Z")], "2026-12-10T08:00:00Z")]);
  const t = await issueTimeline(c, "a/b", 7, null, at("2026-12-10T12:00:00Z"));
  assert.deepEqual([t.evidence.delivery?.state, t.evidence.delivery?.deploys.length], ["unknown", 0]);
  assert.ok(t.evidence.incomplete.includes("deployments-error"));
  assert.deepEqual([t.evidence.approved?.review, t.evidence.merged?.commit, t.evidence.specified.quality], [40, MERGE, "source"], "Rest bleibt");
  // Releases ohne Berechtigung (Teilantwort): Deploys bleiben, Releases als Lücke genannt
  resetTimelineCache();
  deliveryAnswers["a/b"] = { repository: { ...deliveryRepo([deploy88("staging", MERGE, "2026-12-10T08:02:00Z", [["SUCCESS", "2026-12-10T08:06:00Z"]])], [], []), releases: null },
    errors: [{ path: ["repository", "releases"], message: "Resource not accessible" }] };
  const p = await issueTimeline(c, "a/b", 7, null, at("2026-12-10T12:00:00Z"));
  assert.deepEqual([p.evidence.delivery?.state, p.evidence.delivery?.deploys.length], ["read", 1]);
  assert.ok(p.evidence.incomplete.includes("releases-error"));
  const deliveryCalls = calls.filter((x) => (argValue(x.cmd, "query") ?? "").includes("deliveries"));
  assert.ok(deliveryCalls.every((x) => argValue(x.cmd, "oid") === MERGE), "gefragt wird nach dem Merge-Commit");
  // Nicht gemergt: keine Abfrage, kein Abschnitt nach dem Merge
  reset();
  resetTimelineCache();
  issueAnswers["a/b#7"] = specIssue({ closedAt: "2026-12-10T08:01:00Z" }, [pr12([], null, { state: "CLOSED" })]);
  const closed = await issueTimeline(c, "a/b", 7, null, at("2026-12-10T12:00:00Z"));
  assert.equal(closed.evidence.delivery, null);
  assert.equal(calls.filter((x) => (argValue(x.cmd, "query") ?? "").includes("deliveries")).length, 0);
  assert.ok(!process.env.GH_TOKEN || calls.every((x) => !x.cmd.some((a) => a.includes(process.env.GH_TOKEN!))));
});

test("#88 Freigabe einer Umgebung: Eintrag 'Freigabe' trägt den Commit des wartenden Laufs, das Detail ordnet ihn dem Merge zu", () => {
  const graph = recorded();
  const waiting = [{ run: { id: 5, html_url: "https://github.com/a/b/actions/runs/5", head_sha: MERGE, updated_at: "2026-12-10T09:00:00Z", name: "deploy" }, environments: ["production"] }];
  const { items } = deriveRepo("a/b", { graph, specs: recordedSpecs(), waiting, summaries: recordedRuns() }, at("2026-12-10T12:00:00Z"));
  const appr = items.find((i) => i.kind === "approval")!;
  assert.deepEqual([appr.environment, appr.sha, appr.since], ["production", MERGE, "2026-12-10T09:00:00Z"]);
  assert.ok(PAGE_JS.includes("i.sha !== ev.merged.commit"));
});

test("Stufen-Verlauf: eine Wartezeit ist eine Zeile, mit Ende; Grund 'kein Platz' nur mit Beleg; laufender Lauf ist kein Warten", () => {
  // Wie PROJ-12: übergeben (new), Runner setzt checking und startet sofort; der Container läuft noch
  const evs = [ev("2026-12-11T08:26:00.000Z", null, "new"), ev("2026-12-11T08:26:20.000Z", "new", "checking")];
  const base = { repo: "a/b", issue: 7, label: "factory", events: evs as any, details: [], graph: null, now: at("2026-12-11T08:30:00Z") };
  const gaps = (t: any) => t.entries.filter((e: any) => e.kind === "gap");
  // Ohne laufenden Container: eine Zeile (nicht je Status), sie dauert an, kein erfundener Grund
  let t = buildTimeline({ ...base, runs: [] });
  assert.equal(gaps(t).length, 1);
  assert.equal(gaps(t)[0].until, undefined);
  assert.equal(gaps(t)[0].reason, undefined);
  // Mit dem laufenden Prüf-Lauf (sofort gestartet): kein Warten mehr, der Lauf steht als laufend da
  t = buildTimeline({ ...base, runs: [], live: { phase: "check", mode: "new", startedAt: "2026-12-11T08:26:28Z", readyAt: "2026-12-11T08:26:21Z", slotWait: false } });
  assert.equal(gaps(t).length, 1, "new und checking: eine Zeile");
  assert.equal(gaps(t)[0].until, "2026-12-11T08:26:20.000Z", "endet, wo die Zeile des Laufs beginnt (Takt zählt zum Lauf)");
  assert.equal(gaps(t)[0].reason, undefined, "sofort gestartet: kein 'kein freier Platz'");
  assert.deepEqual(t.entries.filter((e: any) => e.kind === "run").map((e: any) => e.result), ["running"]);
  // Längere Wartezeit, die mit dem Start endet: eine Zeile mit Ende; Grund nur, wenn der Lauf ihn belegt
  const later = { phase: "check", mode: "new", startedAt: "2026-12-11T08:29:00Z" };
  t = buildTimeline({ ...base, runs: [], live: { ...later, slotWait: false } });
  assert.equal(gaps(t).length, 1);
  assert.equal(gaps(t)[0].until, "2026-12-11T08:29:00.000Z");
  assert.equal(gaps(t)[0].ms, 3 * 60_000);
  assert.equal(gaps(t)[0].reason, undefined);
  t = buildTimeline({ ...base, runs: [], live: { ...later, slotWait: true } });
  assert.equal(gaps(t)[0].reason, "slot");
  // Ältere Zeilen ohne sf.slot-wait: readyAt weit vor dem Start schreibt nur markReady; kurz davor: unbekannt
  const done = (readyAt: string) => ({ t: "2026-12-11T08:29:30Z", repo: "a/b", issue: 7, phase: "check", mode: "new", status: "approved", seconds: 30,
    startedAt: "2026-12-11T08:29:00Z", endedAt: "2026-12-11T08:29:30Z", readyAt });
  t = buildTimeline({ ...base, runs: [done("2026-12-11T08:26:20Z")] as any });
  assert.equal(gaps(t)[0].reason, "slot");
  assert.equal(gaps(t)[0].until, "2026-12-11T08:29:00.000Z");
  t = buildTimeline({ ...base, runs: [done("2026-12-11T08:28:59Z")] as any });
  assert.equal(gaps(t)[0].reason, undefined);
  // Seite: Grund nur aus reason, Ende als Text in beiden Sprachen
  assert.match(PAGE_JS, /e\.reason === "slot" \? T\.gapNoSlot : ""/);
  for (const k of ["gapUntil", "gapOngoing", "result_running"]) { assert.ok((ADMIN_TEXT as any).de[k] && (ADMIN_TEXT as any).en[k], k); }
});

test("Wartet auf dich: Karten bewegen sich, ohne dass eine Karte oder die Seite höher wird", () => {
  const rule = (sel: string) => PAGE_CSS.match(new RegExp(sel.replace(/[.*>]/g, "\\$&") + "\\s*\\{([^}]*)\\}"))?.[1] ?? "";
  // Eine Karte klappt auf Breite 0 zusammen; ihr Inhalt behält die Breite von vorher, statt in eine schmale Spalte umzubrechen
  assert.match(rule(".qcard.leaving"), /flex-basis:\s*0/);
  assert.match(rule(".qcard.leaving > *"), /width:\s*var\(--w\)/);
  assert.match(PAGE_JS, /n\.style\.setProperty\("--w", /);
  // Eine neue Karte blendet nur ein: kein Versatz, der eine Scrollleiste (und damit Höhe) erzeugen könnte
  assert.ok(!/transform/.test(rule(".qcard.entering")), rule(".qcard.entering"));
  // Während der Bewegung: Höhe der Reihe festgehalten, keine neue Scrollleiste; danach wieder frei
  assert.match(PAGE_JS, /function holdQueue\(box\)/);
  assert.match(PAGE_JS, /box\.style\.minHeight = box\.offsetHeight \+ "px"/);
  assert.match(rule(".queue.moving.noscroll"), /overflow-x:\s*hidden/);
  // Reduzierte Bewegung: keine Übergänge, Karten gehen sofort, nichts wird festgehalten
  assert.match(PAGE_CSS, /prefers-reduced-motion: reduce\) \{ \.qcard \{ transition: none; \} \}/);
  assert.match(PAGE_JS, /if \(n\.isConnected && !reducedMotion\.matches\) \{\s*holdQueue\(box\);/);
  assert.match(PAGE_JS, /"qcard" \+ \(queueDrawn && !reducedMotion\.matches \? " entering" : ""\)/);
});

test("Zeitleiste: Planung und Spec auf der Zeile, mit denselben Zeiten wie der Stufen-Verlauf; je Repo gelesen, nicht je Issue", async () => {
  const { issueLane } = await import("./overview.ts");
  const { knownGates, refreshRepoGates } = await import("./timeline.ts");
  reset(); resetTimelineCache();
  // Montag 10 Uhr in den Index (Commit ohne PR), Dienstag 9 Uhr Spec vollständig (PR #5, gemergt 11 Uhr)
  const listed = 24 + 10, complete = 48 + 9;
  histories["a/b"] = { commits: history(24 * 6, listed, complete, { [complete]: { number: 5, mergedAt: "2026-12-08T11:00:00Z" } }) };
  const spec = { id: "PROJ-3", path: "features/PROJ-3-export/spec.md" };
  const detail = await featureGates("a/b", spec);
  calls.length = 0;
  assert.equal(knownGates("a/b", spec.path), null, "vorher unbekannt");
  await refreshRepoGates("a/b", [spec], at("2026-12-11T08:00:00Z"));
  const g = knownGates("a/b", spec.path)!;
  assert.deepEqual([g.planned.at, g.planned.source, g.planned.commit], [detail.planned.at, detail.planned.source, detail.planned.commit]);
  assert.deepEqual([g.specified.at, g.specified.source, g.specified.url], [detail.specified.at, detail.specified.source, detail.specified.url]);
  assert.ok(evidenceCalls().length + calls.filter((x) => /indexText0/.test(argValue(x.cmd, "query") ?? "")).length <= 8, "wenige Abfragen je Repo");
  assert.equal(refreshRepoGates("a/b", [spec], at("2026-12-11T08:01:00Z")), null, "endgültig: keine weitere Abfrage");
  // Zeile: übergeben Mittwoch 08:26, Prüfung läuft. Planung Montag 10 Uhr bis Dienstag 11 Uhr, Spec bis zur Übergabe.
  const evs = indexByIssue([ev("2026-12-09T08:26:00.000Z", null, "new"), ev("2026-12-09T08:26:20.000Z", "new", "checking")] as any, []);
  const row = { number: 7, title: "PROJ-3 Export", url: "https://github.com/a/b/issues/7", status: "checking", since: "2026-12-09T08:26:20Z", open: true };
  const lane = issueLane("a/b", row, evs.get("a/b#7"), at("2026-12-09T09:00:00Z"), g);
  const span = (phase: string) => lane.segs.filter((s) => s.phase === phase).map((s) => [new Date(s.from).toISOString(), new Date(s.to).toISOString()]);
  assert.deepEqual(span("plan"), [["2026-12-07T10:00:00.000Z", "2026-12-08T11:00:00.000Z"]]);
  assert.deepEqual(span("spec"), [["2026-12-08T11:00:00.000Z", "2026-12-09T08:26:00.000Z"]]);
  assert.deepEqual(lane.marks.filter((m) => m.type === "gate").map((m) => m.phase), ["plan", "spec"]);
  // Ohne Gates: wie bisher, keine geratene Spanne
  const bare = issueLane("a/b", row, evs.get("a/b#7"), at("2026-12-09T09:00:00Z"), null);
  assert.ok(!bare.segs.some((s) => s.phase === "plan" || s.phase === "spec"));
  // Nur "zuerst gesehen" (Geschichte abgeschnitten): keine Planungs-Spanne
  const seen = { ...g, planned: { ...g.planned, quality: "observed" as const, firstObserved: true } };
  assert.ok(!issueLane("a/b", row, evs.get("a/b#7"), at("2026-12-09T09:00:00Z"), seen).segs.some((s) => s.phase === "plan"));
  // Seite: eine Spanne, die vor dem Fenster beginnt, wird links abgeschnitten und nennt ihre Länge
  assert.match(PAGE_JS, /if \(s\.from < start && !clipped\) clipped = s;/);
});

test("Status: Gates je Repo im Hintergrund; danach Planung und Spec auf der Zeile; keine Abfrage je Issue", async () => {
  reset(); resetTimelineCache();
  const c = cfg();
  histories["a/b"] = { commits: history(24 * 4, 10, 30, { 30: { number: 5, mergedAt: "2026-12-07T08:00:00Z" } }) };
  graphs["a/b"] = { url: "https://github.com/a/b", defaultBranchRef: { name: "main" }, index: { text: indexText("In Progress") },
    factory: { nodes: [ghIssue(7, "PROJ-3 Export", "checking", "2026-12-10T08:00:00Z")] },
    closedFactory: { nodes: [] }, incidents: { nodes: [] }, prs: { nodes: [] }, merged: { nodes: [] }, deployments: { nodes: [] } };
  writeFileSync(join(c.dataDir, "events.jsonl"), JSON.stringify({ t: new Date(Date.now() - 3600_000).toISOString(), repo: "a/b", issue: 7, from: null, to: "new" }) + "\n");
  const first: any = await status(c, "thorsten-reitz");
  const lane = (s: any) => s.board.repos.find((r: any) => r.repo === "a/b").lanes.find((l: any) => l.number === 7);
  assert.ok(!lane(first).segs.some((x: any) => x.phase === "plan"), "noch nicht gelesen: wie bisher");
  for (let i = 0; i < 100 && !lane(await status(c, "thorsten-reitz")).segs.some((x: any) => x.phase === "plan"); i++) await new Promise((r) => setTimeout(r, 5));
  const later: any = await status(c, "thorsten-reitz");
  assert.deepEqual(lane(later).segs.filter((x: any) => x.phase === "spec").map((x: any) => new Date(x.from).toISOString()), ["2026-12-07T08:00:00.000Z"]);
  assert.equal(calls.filter((x) => x.cmd[0] === "gh" && (argValue(x.cmd, "query") ?? "").includes("LABELED_EVENT, ISSUE_COMMENT")).length, 0, "keine Abfrage je Issue");
});

test("Repos: Reihenfolge nach Name oder letzter Aktivität (jüngste oben), stabil zwischen zwei Aktualisierungen", () => {
  const repoActivity = pageFn("repoActivity");
  const orderRepos = new Function("const repoActivity = " + repoActivity.toString() + ";\n" + PAGE_JS.match(/\nfunction orderRepos\([^]*?\n}\n/)![0] + "; return orderRepos;")();
  const now = at("2026-12-11T10:00:00Z");
  const lane = (from: string, extra: Record<string, unknown> = {}) => ({ segs: [{ from: at(from), to: now, phase: "wait" }], marks: [{ at: now, type: "head" }], since: null, ...extra });
  const repos = [
    { repo: "z/old", lanes: [lane("2026-12-09T08:00:00Z")], items: [] },
    { repo: "a/quiet", lanes: [], items: [{ since: "2026-12-10T08:00:00Z" }] },
    { repo: "m/busy", lanes: [lane("2026-12-08T08:00:00Z"), lane("2026-12-11T09:30:00Z")], items: [] },
    { repo: "b/none", lanes: [], items: [] },
  ];
  const names = (rs: any[]) => rs.map((r) => r.repo);
  assert.deepEqual(names(orderRepos(repos, "name", now)), ["a/quiet", "b/none", "m/busy", "z/old"]);
  assert.deepEqual(names(orderRepos(repos, "activity", now)), ["m/busy", "a/quiet", "z/old", "b/none"]);
  // "jetzt" (Marke head, offenes Ende einer Spanne) zählt nicht, sonst wäre jedes offene Repo gleich aktiv
  assert.equal(repoActivity(repos[0], now), at("2026-12-09T08:00:00Z"));
  // Laufender Lauf und Gate zählen
  assert.equal(repoActivity({ lanes: [lane("2026-12-01T00:00:00Z", { run: { startedAt: "2026-12-11T09:59:00Z" } })] }, now), at("2026-12-11T09:59:00Z"));
  // Nächste Aktualisierung 5 s später, dieselben Daten: dieselbe Reihenfolge, auch bei Gleichstand (nach Name)
  const tie = [{ repo: "y/two", lanes: [lane("2026-12-10T08:00:00Z")] }, { repo: "x/one", lanes: [lane("2026-12-10T08:00:00Z")] }];
  assert.deepEqual(names(orderRepos([...repos, ...tie], "activity", now + 5000)), names(orderRepos([...tie, ...repos].reverse(), "activity", now)));
  assert.deepEqual(names(orderRepos(tie, "activity", now)), ["x/one", "y/two"]);
  // Seite: Wahl neben Suche und Statusgruppen, in localStorage; Statusleiste und Queue unberührt
  assert.match(pageHtml(ADMIN_TEXT.de as any, "u", "c", "de"), /<\/fieldset>\s*<label class="order">[^]*?<select id="order" data-k="order">[^]*?<label class="search">/);
  assert.match(PAGE_JS, /store\.set\("sf-order", repoOrder\)/);
  assert.match(PAGE_JS, /orderRepos\(s\.board\.repos, repoOrder, now\)/);
  assert.ok(!/orderRepos|folded/.test(PAGE_JS.match(/\nfunction renderQueue\([^]*?\n}\n/)![0] + PAGE_JS.match(/\nfunction queueItems\([^]*?\n}\n/)![0]));
  for (const k of ["orderLabel", "order_name", "order_activity", "foldAll", "unfoldAll", "foldRepo", "unfoldRepo", "foldForced", "foldCount"]) assert.ok((ADMIN_TEXT as any).de[k] && (ADMIN_TEXT as any).en[k], k);
});

test("Repos: einklappbar; Kopfzeile bleibt; gewählte Zeile oder Treffer der Suche halten offen; alle ein- und ausklappen", () => {
  const groupOpen = pageFn("groupOpen");
  const f = new Set(["a/b"]);
  assert.equal(groupOpen("c/d", f, false, false, 3), true);
  assert.equal(groupOpen("a/b", f, false, false, 3), false, "eingeklappt");
  assert.equal(groupOpen("a/b", f, true, false, 3), true, "enthält die gewählte Zeile");
  assert.equal(groupOpen("a/b", f, false, true, 2), true, "Treffer der Suche");
  assert.equal(groupOpen("a/b", f, false, true, 0), false, "Suche ohne Treffer hier");
  // Kopfzeile: Knopf mit aria-expanded vor dem Namen, Fakten (Einrichtung, Pipelines, Updates) bleiben; nur die Zeilen gehen
  assert.match(PAGE_JS, /function groupHead\(c, open, n\)/);
  assert.match(PAGE_JS, /"aria-expanded": open \? "true" : "false"/);
  assert.match(PAGE_JS, /g\.rows\.hidden = !open;/);
  assert.match(PAGE_JS, /g\.head\.replaceChildren\(\.\.\.groupHead\(c, open, f\.shown\.length\)\)/);
  assert.doesNotMatch(PAGE_JS, /store\.(get|set)\("sf-folded"/, "keine Repo-Namen im gemeinsamen Browserspeicher");
  assert.match(PAGE_JS, /b\.onclick = \(\) => setFolded\(repos, !all\);/);
  assert.match(pageHtml(ADMIN_TEXT.en as any, "u", "c", "en"), /<button id="fold-all" type="button" class="fold-all" data-k="fold-all"><\/button>/);
});
await import("./workspace-work-tests.ts");
await import("./workspace-answer-tests.ts");
