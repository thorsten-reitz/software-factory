// HTML, CSS und JavaScript der Admin-Seite. Kein Build-Schritt, keine externen Dateien (CSP: nur 'self').
// Alle Werte aus Status und Log kommen per textContent auf die Seite, nie als HTML.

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
</header>
<main>
  <p id="error" class="banner bad" hidden></p>
  <section id="runner"><h2>${escapeHtml(t.runner)}</h2><div class="body"></div></section>
  <section id="actions"><h2>${escapeHtml(t.actions)}</h2><div class="body"></div></section>
  <section id="runs"><h2>${escapeHtml(t.runs)}</h2><div class="body"></div></section>
  <section id="attention"><h2>${escapeHtml(t.attention)}</h2><div class="body"></div></section>
  <section id="version"><h2>${escapeHtml(t.version)}</h2><div class="body"></div></section>
  <section id="state"><h2>${escapeHtml(t.state)}</h2><div class="body"></div></section>
  <section id="repos"><h2>${escapeHtml(t.repos)}</h2><div class="body"></div></section>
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

function renderRepos(s) {
  fill("repos", el("ul", {}, s.repos.map((r) => el("li", {}, el("a", { href: "https://github.com/" + r }, r)))));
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

function renderAttention(s) {
  const items = s.attention.map((i) => el("li", {},
    el("span", { class: "pill " + (i.status === "failed" || i.status === "rejected" ? "bad" : i.status === "review" ? "ok" : "warn") }, T["status_" + i.status] ?? i.status), " ",
    el("a", { href: i.url }, i.repo + "#" + i.number), " ", i.title));
  fill("attention",
    items.length ? el("ul", {}, items) : el("p", { class: "muted" }, T.noAttention),
    s.attentionErrors.map((e) => el("p", { class: "bad muted" }, fmt("repoError", e))));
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
  renderRunner(s); renderActions(s); renderRuns(s); renderAttention(s); renderVersion(s); renderState(s); renderRepos(s);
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
