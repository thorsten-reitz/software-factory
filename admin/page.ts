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
  <section id="stats" class="wide">
    <h2>${escapeHtml(t.stats)}</h2>
    <div class="controls">
      <select id="stats-repo"><option value="">${escapeHtml(t.allRepos)}</option></select>
      <select id="stats-days"></select>
      <select id="stats-mode"><option value="previous">${escapeHtml(t.statsVsPrevious)}</option><option value="date">${escapeHtml(t.statsVsDate)}</option></select>
      <input type="date" id="stats-date" hidden>
    </div>
    <div class="body"></div>
  </section>
  <section id="capacity"><h2>${escapeHtml(t.capacity)}</h2><div class="body"></div></section>
  <section id="runner"><h2>${escapeHtml(t.runner)}</h2><div class="body"></div></section>
  <section id="actions"><h2>${escapeHtml(t.actions)}</h2><div class="body"></div></section>
  <section id="attach"><h2>${escapeHtml(t.repos)}</h2><div class="body"></div></section>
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
.notes { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; margin: 4px 0; }
details.release { margin: 4px 0; }
#actions .banner, #version .banner { margin-top: 6px; }
h2.sub { margin-top: 10px; }
.needs { font-weight: 700; margin-top: 4px; }
.card { border-top: 1px solid var(--line); padding: 8px 0; }
.card:first-child { border-top: 0; padding-top: 0; }
.card-head { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: baseline; }
.card-head .repo { font-weight: 700; }
.setup ul { margin: 4px 0; padding-left: 18px; }
.setup summary, .repo-actions { font-size: 13px; }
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
.item .tl-toggle, .issue-row .tl-toggle { font-size: 12px; padding: 0 6px; margin-left: 6px; }
.act { margin: 2px 0 6px calc(14em + 20px); font-size: 13px; }
.act-form { display: grid; gap: 4px; max-width: 46em; padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); }
.act-form label.opt { display: block; overflow-wrap: anywhere; }
.act-form textarea { width: 100%; min-height: 3.2em; font: inherit; box-sizing: border-box; }
.act-form .row { display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; }
.act-state { overflow-wrap: anywhere; }
.act-notes { font-size: 13px; margin: 4px 0 0 14px; }
details.list { margin: 6px 0 0; }
.health { font-size: 13px; margin: 2px 0; overflow-wrap: anywhere; }
.health .check { margin-right: 10px; white-space: nowrap; }
table.cap { border-collapse: collapse; font-size: 14px; }
table.cap td { padding: 1px 12px 1px 0; vertical-align: baseline; }
table.cap td.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
table.cap tr.sum td { border-top: 1px solid var(--line); font-weight: 600; }
details.list > summary { color: var(--muted); font-size: 13px; }
.issue-row { display: flex; flex-wrap: wrap; gap: 2px 10px; align-items: baseline; padding: 2px 0 2px 14px; font-size: 14px; }
.issue-row .state { color: var(--muted); font-size: 13px; }
details.deps .issue-row { color: var(--muted); font-size: 13px; }
details.deps .triage-row { padding-left: 28px; color: var(--fg); }
details.deps .triage .reason { overflow-wrap: anywhere; }
details.deps .triage.outdated { opacity: 0.75; }
.timeline { margin: 4px 0 8px 14px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); font-size: 13px; }
.timeline .tl-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; font-weight: 600; }
.tl-line { display: grid; grid-template-columns: 7.5em 12em 6em 1fr; gap: 2px 10px; align-items: baseline; padding: 1px 0; }
.tl-line .when, .tl-line .len { color: var(--muted); white-space: nowrap; }
.tl-line .len { text-align: right; }
.tl-line .rest { min-width: 0; overflow-wrap: anywhere; }
.tl-line .full { grid-column: 2 / -1; overflow-wrap: anywhere; }
.tl-you { color: var(--warn); font-weight: 600; }
.tl-totals { margin-top: 6px; border-top: 1px solid var(--line); padding-top: 4px; }
table.stats { border-collapse: collapse; margin-top: 8px; font-size: 14px; }
table.stats th, table.stats td { text-align: left; padding: 2px 14px 2px 0; vertical-align: baseline; }
table.stats td.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
table.stats td.prev { color: var(--muted); }
table.stats td.indent { padding-left: 16px; }
@media (max-width: 640px) {
  .tl-line { grid-template-columns: 6em 1fr; }
  .tl-line .len { text-align: left; }
  .tl-line .rest, .tl-line .full { grid-column: 1 / -1; }
  .item { grid-template-columns: 5em 1fr; }
  .item .kind { grid-column: 2; justify-self: start; }
  .item .what, .item .more { grid-column: 1 / -1; }
  .summary-card { margin-left: 0; }
  .act { margin-left: 0; }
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
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}
const body = (id) => document.querySelector("#" + id + " .body");
const fill = (id, ...nodes) => body(id).replaceChildren(...nodes.flat(Infinity).filter(Boolean));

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
  if (res.status === 403 && data.error !== "not-trusted") { alert(T.csrf); return null; }
  if (!res.ok) { alert(fmt("actionError", { error: T["error_" + data.error] ?? data.error ?? res.status })); return null; }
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

// ---------- Version (#69) ----------
// Notizen der Veröffentlichungen kommen von GitHub und erscheinen nur als Text (textContent), nie als HTML.
const openReleases = new Set();
function notReversibleNode(tag, text) {
  return el("div", { class: "banner warn notes" }, el("strong", {}, fmt("notReversibleIn", { version: tag })), text ? el("div", {}, text) : null);
}
function releaseNode(r) {
  return el("details", { class: "release", open: openReleases.has(r.tag) || undefined,
      ontoggle: (ev) => { if (ev.target.open) openReleases.add(r.tag); else openReleases.delete(r.tag); } },
    el("summary", {}, el("code", {}, r.tag), r.publishedAt ? " · " + time(r.publishedAt) : "",
      r.notReversible !== null ? el("span", { class: "bad" }, " · " + T.notReversible) : null),
    r.url ? el("div", {}, el("a", { href: r.url }, T.releaseOnGithub)) : null,
    el("div", { class: "notes" }, r.body || T.noNotes));
}
/** Warnung vor dem Weg zurück: Versionen, deren Änderungen er nicht zurücknimmt */
function backWarnings(back) {
  return back && back.notReversible.length ? back.notReversible.map((n) => notReversibleNode(n.tag, n.text)) : null;
}
function renderVersion(s) {
  const v = s.version;
  const pending = v.running && v.onDisk && v.running !== v.onDisk;
  const current = v.current ?? (v.mode === "main" ? "main" : null);
  const latest = v.latest;
  fill("version",
    el("div", {}, T.versionRunning + ": ", el("code", {}, current ?? v.running ?? "–"),
      current && v.running ? el("span", { class: "muted" }, " · " + fmt("versionCommit", { commit: v.running })) : null),
    pending ? el("div", {}, T.versionOnDisk + ": ", el("code", {}, v.onDisk), el("span", { class: "warn" }, " – " + T.restartPending)) : null,
    el("div", {}, T.versionLatest + ": ", latest ? (latest.url ? el("a", { href: latest.url }, latest.tag) : el("code", {}, latest.tag)) : T.versionNoRelease),
    v.releasesError ? el("div", { class: "warn" }, fmt("releasesError", { error: v.releasesError })) : null,
    v.mode === "main" ? el("div", { class: "muted" }, T.versionMainHint) : null,
    v.mode === "main" || (!v.current && !latest)
      ? el("div", { class: v.behind ? "warn" : "muted" }, v.behind === null ? T.behindUnknown : v.behind > 0 ? fmt("behind", { n: v.behind }) : T.upToDate)
      : null,
    v.between.length ? [el("div", { class: "warn" }, fmt("versionNewer", { n: v.between.length })), v.between.slice().reverse().map(releaseNode)]
      : v.current && latest && v.current === latest.tag ? el("div", { class: "ok" }, T.versionIsLatest) : null,
    v.back ? el("div", {}, T.versionPrevious + ": ", el("code", {}, v.back.target)) : null,
    backWarnings(v.back),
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
  for (const t of s.triage ?? []) items.push(el("li", {}, fmt("triageRun", { repo: t.repo }), " · ", t.prs.map((n) => "#" + n).join(", "), " · ",
    el("span", { class: "muted" }, fmt("runningFor", { duration: duration(t.startedAt) }))));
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
    i.question && !canAnswer(i) ? questionNode(i.question) : null);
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
// ---------- Verlauf eines Issues (#50) ----------
/** Offene Verläufe: "repo#nr" → { data, error, at }. Bleiben beim Neuladen offen; Daten höchstens eine Minute alt. */
const openTimelines = new Map();
const FACTORY_KINDS = new Set(["question", "rejected", "failed", "paused", "review"]);
function span(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m >= 2880) return Math.floor(m / 1440) + " d " + Math.floor((m % 1440) / 60) + " h";
  return m >= 60 ? Math.floor(m / 60) + " h " + String(m % 60).padStart(2, "0") + " min" : m + " min";
}
const clock = (iso) => new Date(iso).toLocaleString(LANG, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
async function fetchTimeline(repo, number) {
  const key = repo + "#" + number;
  const t = openTimelines.get(key);
  if (!t || t.loading) return;
  t.loading = true;
  try {
    const res = await fetch("/api/timeline?" + new URLSearchParams({ repo, issue: String(number) }), { credentials: "same-origin" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    t.data = await res.json(); t.error = null;
  } catch (e) { t.error = String(e.message ?? e); }
  t.at = Date.now(); t.loading = false;
  if (last && openTimelines.has(key)) renderBoard(last);
}
function toggleTimeline(ev, repo, number) {
  ev.preventDefault(); ev.stopPropagation();
  const key = repo + "#" + number;
  if (openTimelines.has(key)) openTimelines.delete(key);
  else { openTimelines.set(key, { data: null, error: null, at: 0 }); fetchTimeline(repo, number); }
  if (last) renderBoard(last);
}
function timelineButton(repo, number) {
  const open = openTimelines.has(repo + "#" + number);
  return el("button", { type: "button", class: "tl-toggle", "aria-expanded": open ? "true" : "false",
    onclick: (ev) => toggleTimeline(ev, repo, number) }, T.timeline + (open ? " ▾" : " ▸"));
}
function gapText(e) {
  if (e.category === "you") return T["kind_" + e.status] ?? (e.status === "waiting" ? T.prog_waitingNone : e.status ?? "");
  if (e.category === "queued") return T.gapNoSlot;
  if (e.category === "dependencies") return (e.needs ?? []).map((n) => "#" + n).join(", ");
  return e.status ?? "";
}
function entryNode(e) {
  const when = el("span", { class: "when" }, clock(e.at));
  switch (e.kind) {
    case "start": return el("div", { class: "tl-line" }, when, el("span", {}, T.tl_start));
    case "end": return el("div", { class: "tl-line" }, when, el("span", { class: "ok" }, T.tl_end));
    case "comment": return el("div", { class: "tl-line" }, when, el("span", { class: "muted full" }, e.url ? el("a", { href: e.url }, fmt("tl_comment", { login: e.login })) : fmt("tl_comment", { login: e.login })));
    case "ci": return el("div", { class: "tl-line" }, when, el("span", { class: e.result === "red" || e.result === "timeout" ? "bad" : "muted full" },
      fmt("tl_ci", { result: T["ci_" + e.result] ?? e.result, sha: e.sha }) + (e.rebase ? " · " + T.tl_rebase : "")));
    case "gap": return el("div", { class: "tl-line" }, when, el("span", { class: e.category === "you" ? "tl-you" : "" }, T["gap_" + e.category] ?? e.category),
      el("span", { class: "len" }, span(e.ms)), el("span", { class: "rest muted" }, gapText(e)));
    case "run": {
      const failed = e.result === "failed";
      const head = el("div", { class: "tl-line" }, when,
        el("span", {}, (T["phase_" + e.phase] ?? e.phase) + " · " + (T["mode_" + e.mode] ?? e.mode)),
        el("span", { class: "len" }, span(e.ms)),
        el("span", { class: "rest" }, el("span", { class: failed ? "bad" : "" }, T["result_" + e.result] ?? e.result),
          e.turns ? el("span", { class: "muted" }, " · " + fmt("tl_steps", { n: e.turns })) : null));
      const reason = e.problem || e.detail ? el("div", { class: "tl-line" }, el("span", {}), el("span", { class: "full bad" },
        fmt("tl_reason", { text: [e.problem, e.detail].filter(Boolean).join(" – ") }))) : null;
      const more = e.summary || e.question ? el("details", {}, el("summary", { class: "muted" }, T.tl_details),
        el("div", { class: "tl-line" }, el("span", {}), el("span", { class: "full" }, [e.question, e.summary].filter(Boolean).join(" – ")))) : null;
      return [head, reason, more];
    }
  }
  return null;
}
function timelineNode(repo, number) {
  const t = openTimelines.get(repo + "#" + number);
  if (!t) return null;
  if (t.at && Date.now() - t.at > 60000) fetchTimeline(repo, number);
  if (!t.data) return el("div", { class: "timeline" + (t.error ? " bad" : " muted") }, t.error ? fmt("timelineError", { error: t.error }) : T.timelineLoading);
  const d = t.data, s = d.totals;
  return el("div", { class: "timeline" },
    el("div", { class: "tl-head" }, el("span", {}, "#" + d.issue + " " + d.title),
      el("span", {}, d.start ? fmt(d.open ? "tl_soFar" : "tl_total", { duration: span(s.total) }) : "")),
    d.source === "github" ? el("div", { class: "muted" }, T.timelineGithub) : null,
    d.error ? el("div", { class: "warn" }, fmt("timelinePartial", { error: d.error })) : null,
    d.entries.map(entryNode),
    d.start ? el("div", { class: "tl-totals" }, fmt("tl_totals", { agent: span(s.agent), you: span(s.you), queued: span(s.queued), ci: span(s.ci ?? 0), other: span(s.other) })) : null,
    el("div", { class: "row" }, el("a", { href: d.url }, T.link_issue), d.links.pr ? el("a", { href: d.links.pr }, T.link_pr) : null,
      d.links.checks ? el("a", { href: d.links.checks }, T.link_checks) : null, d.links.preview ? el("a", { href: d.links.preview }, T.link_preview) : null));
}

// ---------- In Arbeit und fertig (#50) ----------
const openLists = new Set();
function progressText(p) {
  const parts = [];
  if (p.status === "waiting") parts.push(p.needs && p.needs.length ? fmt("prog_waiting", { needs: p.needs.map((n) => "#" + n).join(", ") }) : T.prog_waitingNone);
  else parts.push(T["prog_" + p.status] ?? p.status);
  if (p.step) parts.push(fmt("stepLine", { step: p.step }));
  if (!p.run && p.ci) parts.push(T.waitingCi);
  else if (!p.run && ["checking", "working", "accepting"].includes(p.status)) parts.push(T.queuedSlot);
  return parts.join(", ");
}
function issueRow(repo, p, done) {
  return [el("div", { class: "issue-row" },
    el("a", { href: p.url }, "#" + p.number), el("span", {}, p.title),
    el("span", { class: "state" }, done ? fmt("doneAgo", { duration: since(p.since) })
      : progressText(p) + (p.run ? " · " + fmt("runLine", { n: p.run.n, duration: duration(p.run.startedAt) }) : " · " + since(p.since))),
    timelineButton(repo, p.number)), timelineNode(repo, p.number)];
}
function listNode(c, kind) {
  const list = kind === "progress" ? c.progress : c.done;
  if (!list || !list.length) return null;
  const key = c.repo + ":" + kind;
  return el("details", { class: "list", open: openLists.has(key) || undefined,
    ontoggle: (ev) => { if (ev.target.open) openLists.add(key); else openLists.delete(key); } },
    el("summary", {}, fmt(kind === "progress" ? "progressList" : "doneList", { n: list.length })),
    list.map((p) => issueRow(c.repo, p, kind === "done")));
}
// ---------- Abhängigkeits-Updates von Bots (#79): eine eingeklappte, gedämpfte Zeile pro Karte ----------
const VERDICT_CLASS = { merge: "ok", reject: "bad", delay: "warn" };
const pending = (d) => d.triage && (d.triage.status === "queued" || d.triage.status === "running");
/** Triage anfordern (#79): ein Update oder alle eines Repos. Die Seite schreibt nur die Anfrage. */
async function requestTriage(repo, payload) {
  const r = await post("/api/triage", { repo, ...payload });
  if (!r) return;
  alert(r.requested && r.requested.length ? fmt("triageRequested", { prs: r.requested.map((n) => "#" + n).join(", ") }) : T.triageAlready);
  load();
}
/** Urteil, Risiko und Grund; veraltet bei einem neueren Commit; fehlgeschlagen mit Grund aus der Lauf-Zusammenfassung */
function triageNode(t) {
  if (!t) return null;
  if (t.status === "queued" || t.status === "running") return el("span", { class: "muted" }, T["triage_" + t.status]);
  if (t.status === "failed") return el("div", { class: "triage" }, el("span", { class: "bad" }, T.triage_failed), ": ",
    T["triageReason_" + t.reason.code] ?? t.reason.code, t.reason.detail ? " (" + t.reason.detail + ")" : "",
    t.outdated ? el("span", { class: "muted" }, " · " + T.triageOutdated) : null);
  return el("div", { class: "triage" + (t.outdated ? " outdated" : "") },
    el("b", { class: t.outdated ? "muted" : VERDICT_CLASS[t.verdict] ?? "" }, T["verdict_" + t.verdict] ?? t.verdict),
    " · ", T["risk_" + t.risk] ?? t.risk,
    t.ignore ? " · " + (T["ignore_" + t.ignore] ?? t.ignore) : "", t.until ? " · " + fmt("delayUntil", { until: t.until }) : "",
    t.outdated ? el("span", { class: "warn" }, " · " + T.triageOutdated) : null,
    el("div", { class: "reason" }, t.reason, " ", t.comment ? el("a", { href: t.comment }, T.triageComment) : null));
}
function depRow(c, d) {
  const what = d.level === "unknown" || !d.to ? d.title : d.dependency + " " + (d.from ? d.from + " → " : "→ ") + d.to;
  return [el("div", { class: "issue-row" },
    el("a", { href: d.url }, "#" + d.number), el("span", {}, what),
    el("span", { class: "state" }, [T["level_" + d.level] ?? d.level, fmt("ago", { duration: since(d.since) }),
      checksText(d.checks) ?? T.depNoChecks, d.draft ? T.draft : null].filter(Boolean).join(" · ")),
    last && last.can.triage && !pending(d)
      ? el("button", { type: "button", class: "tl-toggle", onclick: () => requestTriage(c.repo, { pr: d.number }) }, T.triage) : null,
    d.triage && pending(d) ? triageNode(d.triage) : null),
    d.triage && !pending(d) ? el("div", { class: "issue-row triage-row" }, triageNode(d.triage)) : null];
}
function depsNode(c) {
  const list = c.deps;
  if (!list || !list.length) return null;
  const key = c.repo + ":deps";
  const open = list.filter((d) => !pending(d));
  return el("details", { class: "list deps", open: openLists.has(key) || undefined,
    ontoggle: (ev) => { if (ev.target.open) openLists.add(key); else openLists.delete(key); } },
    el("summary", {}, fmt("depsList", { n: list.length })),
    last && last.can.triage && open.length > 1 ? el("div", { class: "issue-row" }, el("button", { type: "button", onclick: () => {
      if (confirm(fmt("confirmTriageAll", { n: open.length, repo: c.repo }))) requestTriage(c.repo, { all: true });
    } }, T.triageAll)) : null,
    list.map((d) => depRow(c, d)));
}
// ---------- Aktionen auf dem Board (#48) ----------
// Die Seite schreibt nur eine Anfrage (POST /api/board); der Runner führt sie aus und schreibt mit seinem Login nach
// GitHub. Mergen, Deploys freigeben, Issues schließen und Specs ändern gibt es hier nicht: dafür die Links nach GitHub.
/** Entwürfe und offene Formulare überstehen das Neuladen alle 5 s */
const drafts = new Map();
const draftOf = (key) => { if (!drafts.has(key)) drafts.set(key, { open: false, option: "", text: "" }); return drafts.get(key); };
const canAct = () => !!(last && last.can && last.can.act);
/** Das Antwort-Formular zeigt die Optionen selbst; solange eine Antwort gesendet ist, zeigt die Zeile sie als Text */
const canAnswer = (i) => canAct() && i.kind === "question" && !!i.comment && !(i.act && i.act.status === "queued");
async function sendAction(key, payload) {
  const r = await post("/api/board", payload);
  if (!r) { load(); return; }
  drafts.delete(key);
  if (r.already) alert(r.already === "done" ? T.actAlreadyDone : T.actAlreadyQueued);
  load();
}
function actStateNode(a) {
  if (!a) return null;
  if (a.status === "queued") return el("div", { class: "act-state muted" }, T.act_queued);
  if (a.status === "done") return el("div", { class: "act-state ok" }, fmt("actDone_" + a.action, { login: a.login }), " · " + time(a.at) + " ",
    a.url ? el("a", { href: a.url }, T.actLink) : null);
  const code = a.reason ? a.reason.code : "";
  return el("div", { class: "act-state bad" }, T["act_" + a.status] ?? a.status, ": ", T["actReason_" + code] ?? code,
    a.reason && a.reason.detail ? " (" + a.reason.detail + ")" : "");
}
function textArea(d, placeholder) {
  return el("textarea", { maxlength: "2000", placeholder, oninput: (ev) => { d.text = ev.target.value; } }, d.text);
}
/** Antwort auf eine Rückfrage: Option wählen (falls es welche gibt), Notiz, oder freier Text */
function answerForm(repo, i) {
  const key = repo + "#" + i.number + ":answer";
  const d = draftOf(key);
  const q = i.question;
  const opts = q ? q.options : [];
  const send = () => {
    if (!d.option && !d.text.trim()) { alert(T.actEmpty); return; }
    sendAction(key, { action: "answer", repo, issue: i.number, status: "question", comment: i.comment, option: d.option || undefined, text: d.text.trim() || undefined });
  };
  return el("div", { class: "act-form" },
    q && q.text ? el("div", {}, q.text) : null,
    opts.map((o, n) => {
      const letter = "ABCD".charAt(n);
      return el("label", { class: "opt" }, el("input", { type: "radio", name: key, value: letter, checked: d.option === letter || undefined,
        onchange: () => { d.option = letter; } }), " ", el("b", {}, letter), " " + o + (q.recommend === n + 1 ? " " + T.recommended : ""));
    }),
    textArea(d, opts.length ? T.act_noteOrOther : T.act_answerText),
    el("div", { class: "row" }, el("button", { type: "button", class: "primary", onclick: send }, T.act_sendAnswer),
      opts.length && d.option ? el("button", { type: "button", onclick: () => { d.option = ""; load(); } }, T.act_clearOption) : null));
}
/** Änderungswunsch (Review) und neuer Versuch (Fehlschlag): Knopf, dann Text */
function textForm(repo, i, action, status, required) {
  const key = repo + "#" + i.number + ":" + action;
  const d = draftOf(key);
  if (!d.open) return el("button", { type: "button", onclick: () => { d.open = true; load(); } }, T["act_" + action]);
  const send = () => {
    if (required && !d.text.trim()) { alert(T.actEmptyText); return; }
    sendAction(key, { action, repo, issue: i.number, status, comment: i.comment, text: d.text.trim() || undefined });
  };
  return el("div", { class: "act-form" }, textArea(d, T["act_" + action + "Text"]),
    el("div", { class: "row" }, el("button", { type: "button", class: "primary", onclick: send }, T.act_send),
      el("button", { type: "button", onclick: () => { drafts.delete(key); load(); } }, T.act_cancel)));
}
const confirmButton = (label, question, payload) => el("button", { type: "button", onclick: () => {
  if (confirm(question)) sendAction(payload.repo + ":" + payload.action + ":" + (payload.issue ?? payload.spec), payload);
} }, label);
/** Steuerelemente und Stand einer Aktion an einem Eintrag. Ohne Recht (can.act) nur der Stand, keine Knöpfe. */
function actNode(repo, i) {
  let control = null;
  const pending = i.act && i.act.status === "queued";
  if (canAct() && !pending) {
    if (i.kind === "question" && i.comment) control = answerForm(repo, i);
    else if (i.kind === "review" && i.comment && i.pr) control = textForm(repo, i, "change", "review", true);
    else if (i.kind === "failed" && i.comment) control = textForm(repo, i, "retry", "failed", false);
    else if (i.kind === "incident" && i.number && !i.handed) control = confirmButton(T.act_incident, fmt("confirmIncident", { n: i.number }), { action: "incident", repo, issue: i.number });
    else if (i.kind === "todo" && i.issue && !i.secret) control = confirmButton(T.act_confirm, fmt("confirmTodo", { item: i.title, n: i.issue.number }),
      { action: "confirm", repo, issue: i.issue.number, status: "question", comment: i.issue.comment, spec: i.spec, item: i.title });
    else if (i.kind === "spec" && i.spec) control = confirmButton(T.act_handover, fmt("confirmHandover", { spec: i.spec }), { action: "handover", repo, spec: i.spec });
  }
  const state = actStateNode(i.act);
  return control || state ? el("div", { class: "act" }, state, control) : null;
}
/** Ergebnisse von Aktionen, deren Eintrag das Board nicht mehr zeigt */
function actNotesNode(c) {
  if (!c.actions || !c.actions.length) return null;
  return el("div", { class: "act-notes" }, c.actions.map((n) => el("div", {}, fmt("actNote", { action: T["actName_" + n.action] ?? n.action, target: n.target }), " ", actStateNode(n.view))));
}
function itemNode(repo, i) {
  const node = i.kind === "review" && i.summary ? reviewNode(repo, i) : itemRow(i);
  const act = actNode(repo, i);
  if (!FACTORY_KINDS.has(i.kind) || !i.number) return act ? [node, act] : node;
  const what = node.querySelector(".what");
  if (what) what.append(timelineButton(repo, i.number));
  return [node, act, timelineNode(repo, i.number)];
}
// ---------- Gesundheit (#51) ----------
const CHECK_CLASS = { up: "ok", late: "warn", down: "bad", paused: "muted", never: "muted", unknown: "warn" };
const BAD_CHECK = new Set(["late", "down", "unknown", "never"]);
function checkNode(c) {
  return el("span", { class: "check" }, el("span", { class: CHECK_CLASS[c.state] ?? "" }, "● "), c.name, " ",
    el("span", { class: CHECK_CLASS[c.state] ?? "" }, T["check_" + c.state] ?? c.state),
    c.lastPing ? el("span", { class: "muted" }, " (" + fmt("lastPing", { duration: duration(c.lastPing) }) + ")") : null);
}
function pipelinesNode(p) {
  const latest = p.latest ? (p.outdated ? fmt("pipelinesLatest", { latest: p.latest }) : T.pipelinesCurrent) : T.pipelinesLatestUnknown;
  return el("div", { class: "health" + (p.outdated ? " warn" : "") }, fmt("pipelines", { versions: p.versions.join(", ") || "–" }), " · ", latest,
    p.unknown ? el("span", { class: "muted" }, " · " + fmt("pipelinesRefs", { refs: p.unknown.join(", ") })) : null,
    p.renovate ? [" · ", el("a", { href: p.renovate.url }, fmt("renovatePr", { n: p.renovate.number }))] : null);
}
/** Checks und Pipelines-Version. Eingeklappte Karten (nichts offen) zeigen sie nur, wenn etwas nicht stimmt. */
function healthNodes(c, empty) {
  const checks = c.checks ?? [];
  const showChecks = checks.length && (!empty || checks.some((x) => BAD_CHECK.has(x.state)));
  const showPipes = c.pipelines && (!empty || c.pipelines.outdated);
  return [showChecks ? el("div", { class: "health" }, T.checks + ": ", checks.map(checkNode)) : null, showPipes ? pipelinesNode(c.pipelines) : null];
}
function unassignedNode(h) {
  const ch = h && h.checks;
  if (!ch) return null;
  const stale = ch.at && Date.now() - Date.parse(ch.at) > 10 * 60000;
  return el("div", { class: "card" },
    ch.error ? el("p", { class: "warn" }, fmt("checksError", { error: ch.error, time: time(ch.at) })) : stale ? el("p", { class: "warn" }, fmt("checksStale", { time: time(ch.at) })) : null,
    ch.unassigned.length ? el("div", { class: "health" }, el("b", {}, T.checksUnassigned + ": "),
      ch.unassigned.map((x) => [checkNode(x), x.project ? el("span", { class: "muted" }, "(" + x.project + (x.repo ? " → " + x.repo : "") + ") ") : null])) : null);
}
const gb = (b, min = 1) => (b / 1073741824).toLocaleString(LANG, { minimumFractionDigits: min, maximumFractionDigits: 1 });
/** Platte dezimal wie du und docker system df */
const gbDisk = (b) => Math.round(b / 1e9).toLocaleString(LANG);
function renderCapacity(s) {
  const c = s.health && s.health.capacity;
  if (!c) { fill("capacity", el("p", { class: "muted" }, T.capUnavailable)); return; }
  const line = (label, bytes, cls, detail) => el("tr", { class: cls || "" }, el("td", {}, label), el("td", { class: "num" }, gb(bytes) + " GB"),
    el("td", { class: "muted" }, detail || ""));
  const rows = c.lines.map((l) => line(fmt("cap_" + l.key, { n: l.n, per: l.per ? gb(l.per, 0) : "" }), l.bytes, "",
    l.detail ? l.detail.map((e) => e.name + " " + gb(e.bytes)).join(" · ") : ""));
  rows.push(line(T.cap_reserve, c.reserveBytes, "sum " + (c.warnings.includes("reserve") ? "bad" : "ok")));
  const unlimited = c.lines.find((l) => l.key === "environments")?.detail?.filter((e) => e.unlimited > 0) ?? [];
  const d = c.disk;
  fill("capacity",
    el("div", { class: "row" }, el("b", {}, fmt("capRam", { gb: gb(c.totalBytes) })), s.health.grafana ? el("a", { href: s.health.grafana }, T.grafana) : null),
    el("table", { class: "cap" }, el("tbody", {}, rows)),
    el("div", { class: d && c.warnings.includes("disk") ? "bad" : "" }, d ? fmt("capDisk", { pct: d.usedPct }) : T.capDiskUnknown,
      d && (d.dataBytes !== null || d.dockerBytes !== null) ? el("span", { class: "muted" }, " (" + fmt("capDiskParts", {
        data: d.dataBytes === null ? "?" : gbDisk(d.dataBytes), docker: d.dockerBytes === null ? "?" : gbDisk(d.dockerBytes) }) + ")") : null),
    c.warnings.includes("reserve") ? el("p", { class: "banner bad" }, T.capWarnReserve) : null,
    c.warnings.includes("disk") ? el("p", { class: "banner bad" }, T.capWarnDisk) : null,
    unlimited.length ? el("p", { class: "warn" }, fmt("capWarnUnlimited", { names: unlimited.map((e) => e.name).join(", ") })) : null,
    c.environmentsUnknown ? el("p", { class: "warn" }, T.capEnvUnknown) : null);
}

function cardNode(c) {
  const empty = !c.items.length;
  return el("div", { class: "card" + (empty ? " empty" : "") },
    el("div", { class: "card-head" }, el("a", { href: c.url, class: "repo" }, c.repo), c.deploys.map(deployNode),
      empty && !c.error ? el("span", { class: "muted" }, T.nothingOpen) : null,
      c.grafana ? el("a", { href: c.grafana, class: "deploy" }, T.grafana) : null),
    healthNodes(c, empty),
    c.paused ? el("p", { class: "banner warn" }, fmt("repoPaused", { login: c.paused.by ?? "?", time: time(c.paused.at) })) : null,
    c.error ? el("p", { class: "bad muted" }, fmt("repoError", { error: c.error })) : null,
    empty ? null : el("div", { class: "items" }, c.items.map((i) => itemNode(c.repo, i))),
    actNotesNode(c), listNode(c, "progress"), listNode(c, "done"), depsNode(c), setupNode(c), repoActionsNode(c));
}

// ---------- Repos: Einrichtung, anbinden, pausieren, abhängen (#49) ----------
// Die Seite schreibt nichts selbst: POST /api/repos startet add-repo.sh bzw. repo-control.sh als eigene Unit; die
// Ausgabe steht wie beim Rollout unter "Aktionen".
const openSetups = new Set();
const SETUP_CLASS = { ok: "ok", open: "warn", na: "muted", unknown: "bad" };
function setupNode(c) {
  const s = c.setup;
  if (!s) return null;
  const open = s.items.filter((i) => i.state === "open" || i.state === "unknown").length;
  return el("details", { class: "setup", open: openSetups.has(c.repo) || undefined,
      ontoggle: (ev) => { if (ev.target.open) openSetups.add(c.repo); else openSetups.delete(c.repo); } },
    el("summary", { class: s.complete ? "ok" : "warn" }, s.complete ? T.setupComplete : fmt("setupOpen", { n: open })),
    el("ul", {}, s.items.map((i) => el("li", { class: SETUP_CLASS[i.state] ?? "" },
      (T["setup_" + i.key] ?? i.key) + ": " + (T["setupState_" + i.state] ?? i.state),
      i.detail ? " · " + (T["setupDetail_" + i.detail] ?? i.detail) : "",
      i.state !== "ok" && i.state !== "na" && i.fix ? " · " + T["setupFix_" + i.fix] : "",
      i.state !== "ok" && i.state !== "na" && i.command ? [" ", el("code", {}, i.command)] : null))),
    el("div", { class: "muted" }, fmt("setupMode", { mode: T["mode_" + s.mode] ?? s.mode })));
}
async function repoPost(action, repo) {
  const data = await post("/api/repos", { action, repo });
  if (!data) return;
  if (data.result) alert(T["repoResult_" + data.result] ?? data.result);
  load();
}
function repoActionsNode(c) {
  const can = !!(last && last.can && last.can.repos);
  const btn = (action, label, question) => el("button", { type: "button", disabled: !can,
    onclick: () => { if (confirm(question)) repoPost(action, c.repo); } }, label);
  const mapped = c.incidentProjects && c.incidentProjects.length ? "\\n\\n" + fmt("detachIncidents", { projects: c.incidentProjects.join(", ") }) : "";
  return el("div", { class: "row repo-actions" },
    btn("repair", T.repoRepair, fmt("confirmRepair", { repo: c.repo })),
    c.paused ? btn("resume", T.repoResume, fmt("confirmResume", { repo: c.repo })) : btn("pause", T.repoPause, fmt("confirmPause", { repo: c.repo })),
    btn("detach", T.repoDetach, fmt("confirmDetach", { repo: c.repo }) + mapped),
    c.incidentProjects && c.incidentProjects.length ? el("span", { class: "muted" }, fmt("incidentMapped", { projects: c.incidentProjects.join(", ") })) : null);
}
/** Anbinden: Liste erst auf Knopfdruck laden (Aufrufe an GitHub), Auswahl übersteht das Neuladen des Status */
let attachList = null;
let attachChoice = "";
let attachLoading = false;
async function loadAttachable() {
  attachLoading = true;
  if (last) renderRepos(last);
  try {
    const res = await fetch("/api/repos/attachable", { credentials: "same-origin", headers: { accept: "application/json" } });
    attachList = res.ok ? await res.json() : { owners: [], repos: [], errors: [{ owner: "?", error: "HTTP " + res.status }] };
  } catch (e) { attachList = { owners: [], repos: [], errors: [{ owner: "?", error: String(e.message ?? e) }] }; }
  attachLoading = false;
  if (last) renderRepos(last);
}
function renderRepos(s) {
  const f = document.activeElement;
  if (f && f.closest && f.closest("#attach") && f.tagName === "SELECT") return;
  const can = !!s.can.repos;
  let form = null;
  if (attachList) {
    const options = attachList.repos.map((r) => el("option", { value: r.repo, selected: r.repo === attachChoice || undefined },
      r.repo + (r.private ? " · " + T.privateRepo : "") + (r.description ? " · " + r.description : "")));
    if (!attachList.repos.some((r) => r.repo === attachChoice)) attachChoice = attachList.repos[0] ? attachList.repos[0].repo : "";
    form = el("div", {},
      attachList.repos.length ? el("div", { class: "row" },
        el("select", { id: "attach-repo", onchange: (ev) => { attachChoice = ev.target.value; } }, options),
        el("button", { type: "button", class: "primary", disabled: !can || !attachChoice,
          onclick: () => { if (attachChoice && confirm(fmt("confirmAttach", { repo: attachChoice }))) repoPost("attach", attachChoice); } }, T.repoAttach))
        : el("p", { class: "muted" }, T.noAttachable),
      el("div", { class: "muted" }, fmt("attachOwners", { owners: attachList.owners.join(", ") || "–" })),
      attachList.errors.map((e) => el("div", { class: "bad muted" }, e.owner + ": " + e.error)));
  }
  fill("attach",
    el("div", { class: "muted" }, fmt("reposWatched", { n: s.repos.length })),
    el("div", { class: "row" }, el("button", { type: "button", disabled: attachLoading, onclick: loadAttachable },
      attachLoading ? T.attachLoading : attachList ? T.attachReload : T.attachShow)),
    form,
    el("div", { class: "muted" }, T.reposHint));
}
function renderBoard(s) {
  const b = s.board;
  document.getElementById("needs").textContent = fmt("needsYou", { n: b.total });
  document.title = (b.total ? "(" + b.total + ") " : "") + T.title;
  // Während jemand in einem Formular des Boards schreibt, nicht neu aufbauen (Fokus und Cursor blieben sonst nicht)
  const f = document.activeElement;
  if (f && f.closest && f.closest("#board .act-form") && (f.tagName === "TEXTAREA" || f.tagName === "INPUT")) return;
  fill("board", b.repos.length ? b.repos.map(cardNode) : el("p", { class: "muted" }, T.noRepos), unassignedNode(s.health));
}

/** GitHub-Projects-Board (#77): optional; nicht erreichbar heißt, die Factory arbeitet ohne es weiter */
function projectBoardNode(b) {
  if (!b) return null;
  if (b.state === "off") return el("div", { class: "muted" }, T.projectBoardOff);
  if (b.state === "ready") return el("div", { class: "muted" }, fmt("projectBoardReady", { project: b.project }));
  if (b.state === "pending") return el("div", { class: "muted" }, fmt("projectBoardPending", { project: b.project }));
  return el("div", { class: "banner warn" }, el("div", {}, fmt("projectBoardUnreachable", { project: b.project, time: time(b.at) })),
    b.error ? el("div", { class: "muted" }, b.error) : null);
}
function renderState(s) {
  const hb = s.heartbeat;
  fill("state",
    el("div", { class: s.limitUntil ? "warn" : "muted" }, s.limitUntil ? fmt("limitPaused", { time: time(s.limitUntil) }) : T.limitNone),
    s.holdUntil ? el("div", { class: "warn" }, fmt("held", { time: time(s.holdUntil) })) : null,
    el("div", { class: !hb.configured ? "muted" : hb.ok === false ? "bad" : "" },
      !hb.configured ? T.heartbeatOff : !hb.at ? T.heartbeatNone : fmt(hb.ok ? "heartbeatOk" : "heartbeatFailed", { time: time(hb.at) })),
    el("div", { class: "muted" }, s.incidents ? T.incidentsOn : T.incidentsOff),
    projectBoardNode(s.projectBoard),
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
  const action = (kind, label, question, primary) => el("button", { type: "button", class: primary ? "primary" : "", disabled: !s.can[kind],
    onclick: async () => { if (confirm(question()) && await post("/api/action/" + kind)) load(); } }, label);
  const v = s.version;
  // Weg zurück: Was nicht umkehrbar ist, steht unter dem Knopf und noch einmal in der Rückfrage
  const backQuestion = () => {
    const b = last?.version?.back ?? v.back;
    if (!b) return T.noPrevious;
    const warn = b.notReversible.map((n) => fmt("notReversibleIn", { version: n.tag }) + (n.text ? "\\n" + n.text : "")).join("\\n\\n");
    return (warn ? T.backWarning + "\\n\\n" + warn + "\\n\\n" : "") + fmt("confirmBack", { from: v.current ?? v.running ?? "?", to: b.target });
  };
  let status = null;
  if (a) {
    const vars = { action: (T["action_" + a.kind] ?? a.kind) + (a.repo ? " " + a.repo : ""), time: time(a.endedAt ?? a.startedAt), login: a.login, code: a.exitCode ?? "?" };
    const versions = (a.kind === "rollout" || a.kind === "back") && (a.from || a.to || a.installed)
      ? " · " + fmt("actionVersions", { from: a.from ?? "?", to: a.installed ?? a.to ?? "?" }) : "";
    status = el("details", { open: busy || undefined, ontoggle: (ev) => { if (ev.target.open) openActionLog(); } },
      el("summary", { class: busy ? "warn" : a.result === "success" ? "ok" : "bad" }, (busy ? fmt("actionRunning", vars) : fmt("action_" + a.result, vars)) + versions),
      el("pre", { class: "output", id: "action-output" }));
  }
  fill("actions",
    el("div", { class: "row" },
      action("rollout", v.latest ? fmt("rolloutTo", { version: v.latest.tag }) : T.rollout,
        () => v.latest ? fmt("confirmRolloutTo", { version: v.latest.tag }) : T.confirmRollout, true),
      v.back ? action("back", fmt("backTo", { version: v.back.target }), backQuestion) : null,
      action("restart", T.restart, () => T.confirmRestart),
      el("button", { type: "button", disabled: !s.can.improve, title: s.can.improve ? null : T.noFactoryRepo,
        onclick: async () => { if (await post("/api/action/improve")) alert(T.improveRequested); } }, T.improve)),
    el("div", { class: "muted" }, T.rolloutHint),
    v.back ? el("div", { class: "muted" }, T.backHint) : null,
    backWarnings(v.back),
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

// ---------- Statistik (#50) ----------
const statsCtl = { repo: document.getElementById("stats-repo"), days: document.getElementById("stats-days"),
  mode: document.getElementById("stats-mode"), date: document.getElementById("stats-date") };
let statsFilled = false;
let statsAt = 0;
function fillStatsControls(s) {
  if (statsFilled) return;
  for (const r of s.repos) statsCtl.repo.append(el("option", { value: r }, r));
  for (const n of s.statDays ?? [7, 14, 30, 90]) statsCtl.days.append(el("option", { value: String(n) }, fmt("statsDays", { n })));
  statsCtl.days.value = "14";
  statsFilled = true;
  loadStats();
}
async function loadStats() {
  statsCtl.date.hidden = statsCtl.mode.value !== "date";
  const params = new URLSearchParams({ days: statsCtl.days.value || "14" });
  if (statsCtl.repo.value) params.set("repo", statsCtl.repo.value);
  if (statsCtl.mode.value === "date") { if (!statsCtl.date.value) return; params.set("split", statsCtl.date.value); }
  statsAt = Date.now();
  try {
    const res = await fetch("/api/stats?" + params, { credentials: "same-origin" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    renderStats(await res.json());
  } catch (e) { fill("stats", el("p", { class: "bad" }, fmt("statsError", { error: e.message ?? e }))); }
}
function renderStats(d) {
  const date = d.split ? new Date(d.split).toLocaleDateString(LANG) : null;
  const head = el("tr", {}, el("th", {}, ""), el("th", {}, date ? fmt("statsFrom", { date }) : T.statsNow),
    el("th", {}, date ? fmt("statsBefore", { date }) : T.statsPrevious));
  const rows = d.current.rows.map((r, n) => el("tr", {},
    el("td", { class: r.indent ? "indent" : "" }, T["stat_" + r.key] ?? r.key),
    el("td", { class: "num" }, r.text), el("td", { class: "num prev" }, "(" + d.previous.rows[n].text + ")")));
  const noEvents = d.current.summary.ereignisse === null || d.previous.summary.ereignisse === null;
  fill("stats",
    el("table", { class: "stats" }, el("thead", {}, head), el("tbody", {}, rows)),
    noEvents ? el("p", { class: "muted" }, d.eventsSince ? fmt("statsNoEvents", { date: time(d.eventsSince) }) : T.statsNoEventsYet) : null,
    el("p", { class: "muted" }, T.statsCommand, el("br"), el("code", {}, d.current.command), el("br"), el("code", {}, d.previous.command)));
}
for (const c of [statsCtl.repo, statsCtl.days, statsCtl.mode, statsCtl.date]) c.addEventListener("change", loadStats);

function render(s) {
  last = s;
  document.getElementById("error").hidden = true;
  document.getElementById("updated").textContent = fmt("updated", { time: new Date().toLocaleTimeString(LANG) });
  renderBoard(s); renderCapacity(s); renderRunner(s); renderActions(s); renderRepos(s); renderRuns(s); renderVersion(s); renderState(s); renderRepoOptions(s);
  fillStatsControls(s);
  if (Date.now() - statsAt > 60000) loadStats();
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
