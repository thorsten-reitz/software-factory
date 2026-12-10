// HTML, CSS und JavaScript der Admin-Seite. Kein Build-Schritt, keine externen Dateien (CSP: nur 'self').
// Alle Werte aus Status und Log kommen per textContent auf die Seite, nie als HTML. Kein Markdown, keine Bilder von außen;
// Links nur mit https (el()).

import type { AdminText } from "./strings.ts";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
/** JSON in einem <script type="application/json">: "<" maskieren, damit kein </script> den Block beendet */
const safeJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

export function pageHtml(t: AdminText, login: string, csrf: string, lang: string): string {
  return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="csrf" content="${escapeHtml(csrf)}">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(t.title)}</title>
<link rel="stylesheet" href="/app.css">
<script type="application/json" id="texts">${safeJson(t)}</script>
<script src="/app.js" defer></script>
</head>
<body>
<header>
  <h1>${escapeHtml(t.title)}</h1>
  <div class="who"><span>${escapeHtml(t.loggedInAs.replace("{login}", login))}</span> · <a href="/oauth2/sign_out">${escapeHtml(t.logout)}</a></div>
  <div id="updated" class="muted"></div>
  <div id="needs" class="needs"></div>
</header>
<main>
  <p id="error" class="banner bad" hidden></p>
  <section id="board" class="wide"><h2>${escapeHtml(t.board)}</h2><div class="body"></div></section>
  <section id="runner"><h2>${escapeHtml(t.runner)}</h2><div class="body"></div></section>
  <section id="actions"><h2>${escapeHtml(t.actions)}</h2><div class="body"></div></section>
  <section id="runs"><h2>${escapeHtml(t.runs)}</h2><div class="body"></div></section>
  <section id="version"><h2>${escapeHtml(t.version)}</h2><div class="body"></div></section>
  <section id="state"><h2>${escapeHtml(t.state)}</h2><div class="body"></div></section>
  <section id="log" class="wide">
    <h2>${escapeHtml(t.log)}</h2>
    <div class="controls">
      <label><input type="checkbox" id="log-errors"> ${escapeHtml(t.errorsOnly)}</label>
      <select id="log-repo"><option value="">${escapeHtml(t.allRepos)}</option></select>
      <button type="button" id="log-pause">${escapeHtml(t.pause)}</button>
      <span id="log-state" class="muted"></span>
    </div>
    <pre id="log-lines" class="log"></pre>
  </section>
</main>
</body>
</html>
`;
}

export const PAGE_CSS = `
:root { --bg: #f7f7f5; --card: #fff; --fg: #1d1d1b; --muted: #6b6b66; --line: #e2e2dc; --ok: #1b7f3b; --warn: #9a6700; --bad: #b3261e; --accent: #2f5bd3; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #161615; --card: #1f1f1d; --fg: #ececea; --muted: #a0a09a; --line: #34342f; --ok: #5cc27c; --warn: #e0b341; --bad: #ff7b72; --accent: #8fb0ff; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
header { padding: 16px; border-bottom: 1px solid var(--line); background: var(--card); }
h1 { font-size: 18px; margin: 0 0 4px; }
h2 { font-size: 14px; margin: 0 0 8px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
main { display: grid; gap: 12px; padding: 12px 16px 32px; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); max-width: 1400px; margin: 0 auto; }
section { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; min-width: 0; }
section.wide, #error { grid-column: 1 / -1; }
a { color: var(--accent); }
.muted { color: var(--muted); font-size: 13px; }
.who { font-size: 13px; }
.pill { display: inline-block; padding: 2px 10px; border-radius: 999px; font-weight: 600; font-size: 13px; border: 1px solid currentColor; }
.ok { color: var(--ok); } .warn { color: var(--warn); } .bad { color: var(--bad); }
.banner { margin: 0; padding: 8px 12px; border-radius: 6px; border: 1px solid currentColor; }
ul { margin: 0; padding-left: 18px; } li { margin: 2px 0; overflow-wrap: anywhere; }
.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 6px 0; }
button { font: inherit; padding: 6px 12px; border-radius: 6px; border: 1px solid var(--line); background: var(--bg); color: var(--fg); cursor: pointer; }
button.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
button:disabled { opacity: .45; cursor: not-allowed; }
code, pre { font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
pre.log, pre.output { margin: 8px 0 0; padding: 8px; background: var(--bg); border: 1px solid var(--line); border-radius: 6px; max-height: 420px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.controls { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.line-error { color: var(--bad); }
details summary { cursor: pointer; }
h2.sub { margin-top: 10px; }
.needs { font-weight: 700; margin-top: 4px; }
.card { border-top: 1px solid var(--line); padding: 8px 0; }
.card:first-child { border-top: 0; padding-top: 0; }
.card-head { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: baseline; }
.card-head .repo { font-weight: 700; }
.deploy { font-size: 13px; }
.items { margin: 6px 0 0; }
.item { display: grid; grid-template-columns: 6.5em 7.5em 1fr; gap: 2px 10px; align-items: baseline; padding: 2px 0; }
.item .wait { text-align: right; color: var(--muted); font-size: 13px; white-space: nowrap; }
.item .kind { font-size: 11px; padding: 0 8px; text-align: center; }
.item .what { min-width: 0; overflow-wrap: anywhere; }
.item .more { grid-column: 3; color: var(--muted); font-size: 13px; }
details.review > summary { list-style: none; }
details.review > summary::-webkit-details-marker { display: none; }
details.review > summary .what::after { content: " ▸"; color: var(--muted); }
details.review[open] > summary .what::after { content: " ▾"; }
.summary-card { grid-column: 1 / -1; margin: 4px 0 6px calc(14em + 20px); padding: 8px 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); font-size: 13px; }
.summary-card div { margin: 2px 0; overflow-wrap: anywhere; }
.summary-card .indent { padding-left: 14px; }
@media (max-width: 640px) {
  .item { grid-template-columns: 5em 1fr; }
  .item .kind { grid-column: 2; justify-self: start; }
  .item .what, .item .more { grid-column: 1 / -1; }
  .summary-card { margin-left: 0; }
}
`;

export const PAGE_JS = `
"use strict";
const T = JSON.parse(document.getElementById("texts").textContent);
const CSRF = document.querySelector('meta[name="csrf"]').content;
const LANG = document.documentElement.lang;
const fmt = (key, vars = {}) => String(T[key] ?? key).replace(/\\{(\\w+)\\}/g, (_, n) => (vars[n] ?? ""));
const time = (iso) => (iso ? new Date(iso).toLocaleString(LANG) : "–");
function duration(iso) {
  const m = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000));
  if (m >= 2880) return Math.floor(m / 1440) + " d " + Math.floor((m % 1440) / 60) + " h";
  return m >= 60 ? Math.floor(m / 60) + " h " + (m % 60) + " min" : m + " min";
}
/** Element bauen. Texte immer als Textknoten, Links nur https. */
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "href") { if (/^https:\\/\\//.test(v)) { e.href = v; e.rel = "noreferrer"; e.target = "_blank"; } }
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}
const body = (id) => document.querySelector("#" + id + " .body");
const fill = (id, ...nodes) => body(id).replaceChildren(...nodes.flat().filter(Boolean));

let last = null;
let repoOptionsFilled = false;

async function post(path, payload) {
  const res = await fetch(path, {
    method: "POST", credentials: "same-origin",
    headers: { "content-type": "application/json", "x-csrf-token": CSRF },
    body: JSON.stringify(payload ?? {}),
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (res.status === 403) { alert(T.csrf); return null; }
  if (!res.ok) { alert(fmt("actionError", { error: data.error ?? res.status })); return null; }
  return data;
}

function renderRunner(s) {
  const r = s.runner;
  const cls = r.health === "running" ? "ok" : r.health === "restarting" ? "warn" : "bad";
  const stale = r.health === "running" && r.tickAt && Date.now() - Date.parse(r.tickAt) > Math.max(10 * 60000, 5 * r.pollSeconds * 1000);
  fill("runner",
    el("div", { class: "row" }, el("span", { class: "pill " + cls }, T["health_" + r.health] ?? r.health),
      el("span", { class: "muted" }, r.since ? fmt("since", { time: time(r.since) }) : "")),
    r.restarts ? el("div", { class: "muted" }, fmt("restarts", { n: r.restarts })) : null,
    r.health === "running" ? el("div", {}, r.tickAt ? fmt("lastTick", { time: time(r.tickAt) }) : T.noTick) : null,
    stale ? el("p", { class: "banner warn" }, T.staleTick) : null,
    r.configError ? el("div", { class: "banner bad" }, el("div", {}, r.configError.error),
      r.configError.fix ? el("div", {}, T.fix + ": ", el("code", {}, r.configError.fix)) : null) : null,
  );
}

function renderVersion(s) {
  const v = s.version;
  const pending = v.running && v.onDisk && v.running !== v.onDisk;
  fill("version",
    el("div", {}, T.versionRunning + ": ", el("code", {}, v.running ?? "–")),
    el("div", {}, T.versionOnDisk + ": ", el("code", {}, v.onDisk ?? "–"), pending ? el("span", { class: "warn" }, " – " + T.restartPending) : null),
    el("div", { class: v.behind ? "warn" : "muted" }, v.behind === null ? T.behindUnknown : v.behind > 0 ? fmt("behind", { n: v.behind }) : T.upToDate),
    el("div", { class: v.imageCreated ? "muted" : "bad" }, v.imageCreated ? T.image + ": " + time(v.imageCreated) : T.imageMissing),
  );
}

function renderRepoOptions(s) {
  if (!repoOptionsFilled) {
    const sel = document.getElementById("log-repo");
    for (const r of s.repos) sel.append(el("option", { value: r }, r));
    repoOptionsFilled = true;
  }
}

function renderRuns(s) {
  const items = s.runs.map((r) => el("li", {},
    el("a", { href: r.url }, r.repo + "#" + r.issue), " · ", T["phase_" + r.phase] ?? r.phase, " · ", r.mode, " · ",
    el("span", { class: "muted" }, fmt("runningFor", { duration: duration(r.startedAt) })), " ",
    r.stopping ? el("span", { class: "warn" }, T.stopping)
      : el("button", { type: "button", disabled: !s.can.stop, onclick: async () => {
          if (!confirm(fmt("confirmStop", { issue: r.repo + "#" + r.issue }))) return;
          if (await post("/api/stop", { name: r.name })) load();
        } }, T.stop)));
  if (s.improve) items.push(el("li", {}, T.improveRun, s.improve.startedAt ? el("span", { class: "muted" }, " · " + fmt("runningFor", { duration: duration(s.improve.startedAt) })) : null));
  fill("runs",
    s.dockerError ? el("p", { class: "banner bad" }, fmt("dockerError", { error: s.dockerError })) : null,
    items.length ? el("ul", {}, items) : el("p", { class: "muted" }, T.noRuns));
}

// ---------- Board: eine Karte pro Repo ----------
const KIND_CLASS = { question: "warn", rejected: "bad", failed: "bad", paused: "warn", review: "ok", approval: "warn", incident: "bad", pr: "", todo: "warn", spec: "" };
const DEPLOY_CLASS = { ok: "ok", failed: "bad", running: "warn", waiting: "warn", unknown: "muted" };
/** Offene Review-Karten bleiben beim Neuladen offen */
const openReviews = new Set();
const since = (iso) => (iso ? duration(iso) : "–");
const kindText = (i) => (i.kind === "incident" && i.label === "deploy-failed" ? T.kind_deployFailed : T["kind_" + i.kind] ?? i.kind);
const checksText = (c) => (c && c.state ? T["checks_" + c.state] : null);
function mergeText(pr, long) {
  if (pr.mergeable === "CONFLICTING" || pr.mergeState === "DIRTY") return T.merge_conflict;
  if (pr.mergeState === "BEHIND") return T.merge_behind;
  if (pr.mergeState === "BLOCKED") return T.merge_blocked;
  if (pr.mergeable === "MERGEABLE") return long ? T.merge_yesUpToDate : T.merge_yes;
  return T.merge_unknown;
}
function itemWhat(i) {
  switch (i.kind) {
    case "todo":
      return i.secret ? [el("a", { href: i.url }, fmt("todoSecret", { name: i.secret.name, envs: i.secret.environments.join(", ") }))]
        : [el("a", { href: i.url }, i.spec), ": ", i.title];
    case "spec": return [el("a", { href: i.url }, i.title), " ", el("span", { class: "muted" }, "· " + T.specNotHandedOver)];
    case "approval": return [el("a", { href: i.url }, fmt("approvalFor", { env: i.environment })), " ", i.title];
    default: return [el("a", { href: i.url }, i.number ? "#" + i.number : "↗"), " ", i.title];
  }
}
function itemMore(i) {
  const parts = [];
  if (i.pr) {
    const c = checksText(i.pr.checks);
    if (c) parts.push(c);
    if (i.kind === "review") parts.push(mergeText(i.pr));
    if (i.pr.draft) parts.push(T.draft);
    if (i.kind === "pr" && i.pr.author) parts.push(fmt("byAuthor", { login: i.pr.author }));
  }
  if (i.summary && i.summary.assessment) parts.push(T["assessment_" + i.summary.assessment]);
  return parts.length ? parts.join(" · ") : null;
}
function questionNode(q) {
  return el("div", { class: "more" }, q.text ? el("div", {}, q.text) : null,
    q.options.map((o, n) => el("div", {}, String.fromCharCode(65 + n) + "  " + o + (q.recommend === n + 1 ? " " + T.recommended : ""))));
}
function itemRow(i, tag) {
  const more = itemMore(i);
  return el(tag || "div", { class: "item" },
    el("span", { class: "wait" }, since(i.since)),
    el("span", { class: "pill kind " + (KIND_CLASS[i.kind] ?? "") }, kindText(i)),
    el("span", { class: "what" }, itemWhat(i)),
    more ? el("span", { class: "more" }, more) : null,
    i.question ? questionNode(i.question) : null);
}
function summaryCard(i) {
  const s = i.summary, pr = i.pr;
  const lines = [];
  if (s.assessment) lines.push(el("div", {}, fmt("assessmentLine", { value: T["assessment_" + s.assessment] })));
  if (s.assessmentReason) lines.push(el("div", { class: "indent" }, s.assessmentReason));
  if (s.built) lines.push(el("div", {}, fmt("builtLine", { text: s.built })));
  const result = [s.criteria ? fmt("criteriaLine", s.criteria) : null,
    s.acceptance ? fmt(s.acceptance.passed ? "acceptancePassed" : "acceptanceFailed", s.acceptance) : null].filter(Boolean);
  if (result.length) lines.push(el("div", {}, result.join(" · ")));
  if (s.assumptions) {
    lines.push(el("div", {}, fmt("assumptionsLine", { n: s.assumptions.length })));
    for (const a of s.assumptions) lines.push(el("div", { class: "indent" }, "- " + a));
  }
  if (pr) lines.push(el("div", {}, [pr.checks.total ? fmt("checksLine", pr.checks) : checksText(pr.checks),
    fmt("mergeableLine", { value: mergeText(pr, true) })].filter(Boolean).join(" · ")));
  if (i.preview) lines.push(el("div", {}, T.preview + ": ", el("a", { href: i.preview }, i.preview)));
  if (pr) lines.push(el("div", { class: "row" }, el("a", { href: pr.url + "/files" }, T.openDiff), el("a", { href: pr.url }, T.openPr)));
  return el("div", { class: "summary-card" }, lines);
}
function reviewNode(repo, i) {
  const key = repo + "#" + i.number;
  return el("details", { class: "review", open: openReviews.has(key) || undefined,
    ontoggle: (ev) => { if (ev.target.open) openReviews.add(key); else openReviews.delete(key); } },
    itemRow(i, "summary"), summaryCard(i));
}
function deployNode(d) {
  const waitingOnly = d.state === "waiting" && !d.version && d.approval;
  return el("span", { class: "deploy" }, el("b", {}, d.environment), " ",
    waitingOnly ? null : el("span", { class: DEPLOY_CLASS[d.state] ?? "" }, T["deploy_" + d.state] ?? d.state),
    d.version ? [" ", el("code", {}, d.version)] : null,
    d.at ? " (" + fmt("ago", { duration: duration(d.at) }) + ")" : null,
    d.url ? [" ", el("a", { href: d.url }, T.runLink)] : null,
    d.approval ? [waitingOnly ? null : " · ", el("span", { class: "warn" }, fmt("approvalWaiting", { duration: since(d.approval.since) })),
      " ", el("a", { href: d.approval.url }, T.runLink)] : null);
}
function cardNode(c) {
  const empty = !c.items.length;
  return el("div", { class: "card" + (empty ? " empty" : "") },
    el("div", { class: "card-head" }, el("a", { href: c.url, class: "repo" }, c.repo), c.deploys.map(deployNode),
      empty && !c.error ? el("span", { class: "muted" }, T.nothingOpen) : null),
    c.error ? el("p", { class: "bad muted" }, fmt("repoError", { error: c.error })) : null,
    empty ? null : el("div", { class: "items" }, c.items.map((i) => (i.kind === "review" && i.summary ? reviewNode(c.repo, i) : itemRow(i)))));
}
function renderBoard(s) {
  const b = s.board;
  document.getElementById("needs").textContent = fmt("needsYou", { n: b.total });
  document.title = (b.total ? "(" + b.total + ") " : "") + T.title;
  fill("board", b.repos.length ? b.repos.map(cardNode) : el("p", { class: "muted" }, T.noRepos));
}

function renderState(s) {
  const hb = s.heartbeat;
  fill("state",
    el("div", { class: s.limitUntil ? "warn" : "muted" }, s.limitUntil ? fmt("limitPaused", { time: time(s.limitUntil) }) : T.limitNone),
    s.holdUntil ? el("div", { class: "warn" }, fmt("held", { time: time(s.holdUntil) })) : null,
    el("div", { class: !hb.configured ? "muted" : hb.ok === false ? "bad" : "" },
      !hb.configured ? T.heartbeatOff : !hb.at ? T.heartbeatNone : fmt(hb.ok ? "heartbeatOk" : "heartbeatFailed", { time: time(hb.at) })),
    el("div", { class: "muted" }, s.incidents ? T.incidentsOn : T.incidentsOff),
    el("h2", { class: "sub" }, T.previews),
    s.previews.length ? el("ul", {}, s.previews.map((p) => el("li", {}, el("a", { href: p.link }, p.repo + "#" + p.issue))))
      : el("p", { class: "muted" }, T.noPreviews));
}

let actionSource = null;
function renderActions(s) {
  const a = s.action;
  const busy = a && !a.result;
  const blocked = busy ? T.blockedBusy
    : s.dockerError ? T.blockedDocker
    : (s.runs.length || s.improve) ? fmt("blockedRuns", { n: s.runs.length + (s.improve ? 1 : 0),
        list: s.runs.map((r) => r.repo + "#" + r.issue + " " + (T["phase_" + r.phase] ?? r.phase)).concat(s.improve ? [T.improveRun] : []).join(", ") })
    : null;
  const action = (kind, label, confirmKey, primary) => el("button", { type: "button", class: primary ? "primary" : "", disabled: !s.can[kind],
    onclick: async () => { if (confirm(T[confirmKey]) && await post("/api/action/" + kind)) load(); } }, label);
  let status = null;
  if (a) {
    const vars = { action: T["action_" + a.kind] ?? a.kind, time: time(a.endedAt ?? a.startedAt), login: a.login, code: a.exitCode ?? "?" };
    status = el("details", { open: busy || undefined, ontoggle: (ev) => { if (ev.target.open) openActionLog(); } },
      el("summary", { class: busy ? "warn" : a.result === "success" ? "ok" : "bad" }, busy ? fmt("actionRunning", vars) : fmt("action_" + a.result, vars)),
      el("pre", { class: "output", id: "action-output" }));
  }
  fill("actions",
    el("div", { class: "row" }, action("rollout", T.rollout, "confirmRollout", true), action("restart", T.restart, "confirmRestart"),
      el("button", { type: "button", disabled: !s.can.improve, title: s.can.improve ? null : T.noFactoryRepo,
        onclick: async () => { if (await post("/api/action/improve")) alert(T.improveRequested); } }, T.improve)),
    el("div", { class: "muted" }, T.rolloutHint),
    blocked ? el("p", { class: "warn" }, blocked) : null,
    status);
  if (busy) openActionLog();
}

/** Ausgabe der laufenden bzw. letzten Aktion. Nach einem Rollout startet auch dieser Dienst neu: dann neu verbinden. */
let actionLogId = null;
function openActionLog() {
  const pre = document.getElementById("action-output");
  if (!pre || !last?.action) return;
  if (actionSource && actionLogId === last.action.id) { pre.textContent = actionText; return; }
  actionSource?.close();
  actionLogId = last.action.id;
  actionText = "";
  actionSource = new EventSource("/api/action/log");
  actionSource.onmessage = (ev) => { actionText += ev.data + "\\n"; const p = document.getElementById("action-output"); if (p) { p.textContent = actionText; p.scrollTop = p.scrollHeight; } };
  actionSource.addEventListener("end", () => { actionSource.close(); });
}
let actionText = "";

function render(s) {
  last = s;
  document.getElementById("error").hidden = true;
  document.getElementById("updated").textContent = fmt("updated", { time: new Date().toLocaleTimeString(LANG) });
  renderBoard(s); renderRunner(s); renderActions(s); renderRuns(s); renderVersion(s); renderState(s); renderRepoOptions(s);
}

async function load() {
  try {
    const res = await fetch("/api/status", { credentials: "same-origin", headers: { accept: "application/json" } });
    if (res.redirected || res.status === 401 || res.status === 403) { location.reload(); return; }
    if (!res.ok) throw new Error("HTTP " + res.status);
    render(await res.json());
  } catch (e) {
    const box = document.getElementById("error");
    box.textContent = fmt("loadError", { error: e.message ?? e });
    box.hidden = false;
  }
}

// ---------- Log ----------
const MAX_LINES = 2000;
let logSource = null;
let logPaused = false;
const logBuffer = [];
function lineNode(text) {
  let cls = "";
  try { const e = JSON.parse(text); if (String(e.event ?? "").endsWith(":error")) cls = "line-error"; } catch {}
  return el("div", { class: cls }, text);
}
function openLog() {
  logSource?.close();
  const pre = document.getElementById("log-lines");
  pre.replaceChildren();
  const params = new URLSearchParams();
  if (document.getElementById("log-errors").checked) params.set("errors", "1");
  const repo = document.getElementById("log-repo").value;
  if (repo) params.set("repo", repo);
  logSource = new EventSource("/api/log?" + params);
  const state = document.getElementById("log-state");
  // Jede (Neu-)Verbindung liefert die letzten 200 Zeilen erneut: vorher leeren, sonst stehen sie doppelt da
  logSource.onopen = () => { state.textContent = ""; pre.replaceChildren(); logBuffer.length = 0; };
  logSource.onerror = () => { state.textContent = T.reconnecting; };
  logSource.onmessage = (ev) => {
    if (logPaused) { logBuffer.push(ev.data); if (logBuffer.length > MAX_LINES) logBuffer.shift(); return; }
    append(ev.data);
  };
}
function append(text) {
  const pre = document.getElementById("log-lines");
  const atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40;
  pre.append(lineNode(text));
  while (pre.childNodes.length > MAX_LINES) pre.firstChild.remove();
  if (atBottom) pre.scrollTop = pre.scrollHeight;
}
document.getElementById("log-errors").addEventListener("change", openLog);
document.getElementById("log-repo").addEventListener("change", openLog);
document.getElementById("log-pause").addEventListener("click", (ev) => {
  logPaused = !logPaused;
  ev.target.textContent = logPaused ? T.resume : T.pause;
  if (!logPaused) { for (const l of logBuffer.splice(0)) append(l); }
});

load();
openLog();
setInterval(load, 5000);
`;
