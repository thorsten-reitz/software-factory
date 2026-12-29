// HTML, CSS und JavaScript der Admin-Seite. Kein Build-Schritt, keine externen Dateien (CSP: nur 'self').
// Alle Werte aus Status und Log kommen per textContent auf die Seite, nie als HTML. Kein Markdown, keine Bilder von außen;
// Links nur mit https (el()). Icons sind Zeichen oder inline SVG im HTML. Stile nur per CSSOM (style.setProperty), weil
// die CSP Stil-Attribute im Markup sperrt.
//
// Layout (#85): Statusleiste, "Wartet auf dich" mit Suche, eine Zeitleiste für alle Repos (eine Gruppe je Repo, eine
// Zeile je Issue bzw. nicht übergebener Spec, gefiltert nach Suche und Statusgruppe), das Detail der gewählten Zeile,
// darunter die Knöpfe der Drilldowns Statistik, System, Repos und Log; jeder öffnet ein Modal über der Seite. Alle 5 s an
// Ort und Stelle aktualisiert: Auswahl, Fokus, Suche, Filter, Entwürfe und das offene Modal bleiben.

import type { AdminText } from "./strings.ts";
import { SESSION_JS } from "./session-guard.ts";
import { DEPLOYMENT_CSS, DEPLOYMENT_JS } from "./model-deployments-view.ts";

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
/** JSON in einem <script type="application/json">: "<" maskieren, damit kein </script> den Block beendet */
const safeJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

/**
 * Design-Tokens (#85). Die Tabelle des Issues, dazu Textfarben, die auf den Flächen 4,5:1 erreichen (okText, warnText,
 * failText; die Phasenfarben selbst sind als Text zu hell) und die Schrift auf gefüllten Status-Icons (onStrong, onBright).
 * scrim: der Schleier hinter einem Drilldown-Modal (Feedback zu v0.2.0).
 */
export const TOKENS = {
  light: {
    ground: "#E9ECF0", tile: "#FFFFFF", soft: "#F5F6F8", line: "#D8DCE2", fg: "#1A1F2B", muted: "#566072",
    accent: "#2F5BD3", accentFg: "#FFFFFF", sel: "#EAF0FF", selLine: "#BFD0F5", urgent: "#FFF5DE", urgentLine: "#EBCB86", foot: "#DCE1E8",
    plan: "#C3CAD6", spec: "#A3B3D8", clar: "#7C99C9", build: "#2F5BD3", accept: "#6A45C4", review: "#D97A1E", human: "#F0B429",
    wait: "#9AA1AD", fail: "#C4352B", ship: "#1D8A5A",
    okText: "#16704A", warnText: "#8A5A00", failText: "#B3261E", onStrong: "#FFFFFF", onBright: "#1A1F2B",
    scrim: "#1A1F2B73",
  },
  navy: {
    ground: "#08101E", tile: "#0F1A2E", soft: "#0C1627", line: "#22314C", fg: "#E4E9F3", muted: "#98A6C0",
    accent: "#7FA2FF", accentFg: "#08101E", sel: "#17284A", selLine: "#2C4170", urgent: "#221F17", urgentLine: "#5A4A22", foot: "#050B16",
    plan: "#3B4B68", spec: "#4C6290", clar: "#5F7EB8", build: "#5B84F0", accept: "#9D7EEC", review: "#F0A04B", human: "#F5C451",
    wait: "#6B7790", fail: "#F06A5E", ship: "#3FB884",
    okText: "#3FB884", warnText: "#F5C451", failText: "#F06A5E", onStrong: "#08101E", onBright: "#08101E",
    scrim: "#000000A6",
  },
} as const;
/** Phasen mit gefülltem Icon (Schrift onStrong bzw. onBright); die anderen haben nur einen Rand in der Phasenfarbe */
export const FILLED_ICONS = { build: "onStrong", accept: "onStrong", fail: "onStrong", human: "onBright", review: "onBright" } as const;

export const vars = (t: Record<string, string>) => Object.entries(t).map(([k, v]) => `--${k}: ${v};`).join(" ");

const SEARCH_ICON = `<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-4-4"></path></svg>`;

/** Drilldowns (#85), seit dem Feedback zu v0.2.0 je ein Modal über der Seite: id, Name, Untertitel */
const DRILLS = [["stats", "stats", "drill_stats"], ["system", "drill_system", "drill_systemSub"],
  ["models", "modelDeployments", "modelDeploymentsSub"], ["watched", "repos", "drill_reposSub"],
  ["log", "log", "drill_logSub"]] as const;

export function pageHtml(t: AdminText, login: string, csrf: string, lang: string, workspace = false, rehearsals = false): string {
  const h = escapeHtml;
  const other = lang === "en" ? "de" : "en";
  return `<!doctype html>
<html lang="${h(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="csrf" content="${h(csrf)}">
<meta name="robots" content="noindex, nofollow">
<title>${h(t.title)}</title>
<link rel="stylesheet" href="/app.css">
<script type="application/json" id="texts">${safeJson(t)}</script>
<script src="/app.js" defer></script>
</head>
<body data-login="${h(login)}" data-session="/api/identity" data-operator="true">
<div id="app">
<header class="bar" aria-label="${h(t.runner)}">
  <div class="cell" id="bar-brand"><h1>${h(t.title)}</h1><div class="s muted" id="bar-version"></div></div>
  <div class="cells" id="bar-live"></div>
  <div class="cell prefs">
    <button type="button" id="theme" aria-label="${h(t.themeToggle)}" data-k="theme"></button>
    <button type="button" id="lang" data-lang="${h(other)}" aria-label="${h(t.langToggle)}" data-k="lang"><span${lang === "de" ? ' class="on"' : ""}>DE</span> · <span${lang === "en" ? ' class="on"' : ""}>EN</span></button>
    ${workspace ? `<a href="/workspace">${lang === "de" ? "Arbeitsbereich" : "Workspace"}</a>` : ""}
    ${rehearsals ? `<a href="/workspace?view=work&amp;lang=${lang}#rehearsals">${lang === "de" ? "Release-Proben" : "Release rehearsals"}</a>` : ""}
    <span class="s muted who">${h(login)} · <a href="/oauth2/sign_out">${h(t.logout)}</a></span>
  </div>
</header>
<p id="error" class="banner bad" hidden></p>
<div id="strips"></div>
<section id="needs" class="area" aria-labelledby="needs-h">
  <div class="sec-head">
    <h2 id="needs-h">${h(t.board)}</h2><span id="needs-count" class="muted"></span>
    <fieldset class="groups" aria-describedby="grp-hidden"><legend class="vh">${h(t.grp_label)}</legend>${(["closed", "planned", "active"] as const).map((g) =>
      `<label><input type="checkbox" data-group="${g}" data-k="grp:${g}"> ${h(t[`grp_${g}`])}</label>`).join("")}</fieldset>
    <label class="order">${h(t.orderLabel)} <select id="order" data-k="order"><option value="name">${h(t.order_name)}</option><option value="activity">${h(t.order_activity)}</option></select></label>
    <label class="search">${SEARCH_ICON}<span class="vh">${h(t.searchLabel)}</span><input id="search" type="search" autocomplete="off" spellcheck="false" placeholder="${h(t.searchPlaceholder)}" data-k="search"><kbd>/</kbd></label>
  </div>
  <div id="queue" class="queue" role="list"></div>
</section>
<section id="board" class="area" aria-labelledby="tl-h">
  <div class="sec-head">
    <h2 id="tl-h">${h(t.tl_title)}</h2>
    <div id="windows" class="windows" role="group" aria-label="${h(t.windowLabel)}"></div>
    <div id="legend" class="legend s muted" aria-label="${h(t.legendLabel)}"></div>
    <button id="fold-all" type="button" class="fold-all" data-k="fold-all"></button>
  </div>
  <div class="grid2 axis-row"><div></div><div id="axis" class="trk axis s muted"></div></div>
  <div id="groups"></div>
  <div id="grp-hidden" class="grp-hidden s muted"></div>
  <div id="detail" hidden></div>
  <p id="nomatch" class="muted pad" hidden></p>
</section>
<footer id="drills">
  <nav class="drill-heads" aria-label="Drilldowns">
    ${DRILLS.map(([id, name, sub]) => `<button type="button" data-drill="${id}" aria-haspopup="dialog" aria-controls="drill" data-k="drill:${id}"><b>${h(t[name])}</b> <span class="s muted">${h(t[sub])}</span></button>`).join("\n    ")}
  </nav>
</footer>
<dialog id="drill" aria-labelledby="drill-title">
  <div class="dlg-head">
    <h2 id="drill-title" class="vh"></h2>
    <nav class="dlg-tabs" aria-label="Drilldowns">${DRILLS.map(([id, name]) => `<button type="button" data-tab="${id}" data-k="tab:${id}">${h(t[name])}</button>`).join("")}</nav>
    <button type="button" id="drill-close" class="dlg-close" aria-label="${h(t.drill_closeAria)}" data-k="drill-close">✕ ${h(t.drill_close)}</button>
  </div>
  <div class="dlg-body" id="drill-body">
  <section id="session-export" hidden></section>
  <section id="stats" class="drill" hidden>
    <div class="controls">
      <select id="stats-repo" aria-label="${h(t.repos)}"><option value="">${h(t.allRepos)}</option></select>
      <select id="stats-days"></select>
      <select id="stats-mode"><option value="previous">${h(t.statsVsPrevious)}</option><option value="date">${h(t.statsVsDate)}</option></select>
      <input type="date" id="stats-date" hidden>
    </div>
    <div class="body"></div>
  </section>
  <section id="system" class="drill" hidden>
    <div class="tiles">
      <section id="runner" class="tile"><h3>${h(t.runner)}</h3><div class="body"></div></section>
      <section id="workbench-assistant" class="tile" hidden><h3>${h(t.assistantTitle)}</h3><div class="body"></div></section>
      <section id="capacity" class="tile"><h3>${h(t.capacity)}</h3><div class="body"></div></section>
      <section id="version" class="tile"><h3>${h(t.version)}</h3><div class="body"></div></section>
      <section id="runs" class="tile"><h3>${h(t.runs)}</h3><div class="body"></div></section>
      <section id="state" class="tile"><h3>${h(t.state)}</h3><div class="body"></div></section>
      <section id="unassigned" class="tile" hidden><h3>${h(t.checksUnassignedTitle)}</h3><div class="body"></div></section>
    </div>
  </section>
  <section id="models" class="drill" hidden></section>
  <section id="watched" class="drill" hidden>
    <div class="tiles repo-tiles">
      <section id="repolist" class="tile"><h3>${h(t.reposList)}</h3><div class="body"></div></section>
      <section id="attach" class="tile"><h3>${h(t.reposAttachNew)}</h3><div class="body"></div></section>
    </div>
  </section>
  <section id="log" class="drill" hidden>
    <div class="controls">
      <label><input type="checkbox" id="log-errors"> ${h(t.errorsOnly)}</label>
      <select id="log-repo" aria-label="${h(t.repos)}"><option value="">${h(t.allRepos)}</option></select>
      <button type="button" id="log-pause">${h(t.pause)}</button>
      <span id="log-state" class="muted"></span>
    </div>
    <pre id="log-lines" class="log"></pre>
  </section>
  </div>
</dialog>
</div>
</body>
</html>
`;
}

// Zwei Schriftgrößen (14 und 12 px), Hierarchie über Gewicht und Farbe. Abstände 4 · 8 · 14 · 20 px. Kacheln stoßen auf
// 1-px-Fugen (der Grund scheint durch), kein Außenrand, keine Schatten außer Auswahl-Kanten. Radius 4 px nur an Controls.
export const PAGE_CSS = `
:root { ${vars(TOKENS.light)} color-scheme: light; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${vars(TOKENS.navy)} color-scheme: dark; } }
:root[data-theme="navy"] { ${vars(TOKENS.navy)} color-scheme: dark; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { background: var(--ground); }
body { margin: 0; color: var(--fg); font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; min-width: 1100px; }
#app { display: flex; flex-direction: column; gap: 1px; min-height: 100vh; }
h1, h2, h3 { font-size: 14px; font-weight: 650; margin: 0; }
h3 { margin-bottom: 8px; }
.s, small, .muted.s { font-size: 12px; }
.muted { color: var(--muted); }
.ok { color: var(--okText); } .warn { color: var(--warnText); } .bad { color: var(--failText); }
a { color: var(--accent); text-underline-offset: 2px; }
code, kbd, pre, .mono { font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.vh { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
button, select, input, textarea { font: inherit; color: var(--fg); }
button { padding: 4px 8px; border: 1px solid var(--line); border-radius: 4px; background: var(--soft); cursor: pointer; }
button.primary { background: var(--accent); border-color: var(--accent); color: var(--accentFg); }
button:disabled { opacity: .5; cursor: not-allowed; }
select, input[type="date"], textarea { background: var(--soft); border: 1px solid var(--line); border-radius: 4px; padding: 4px 8px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
ul { margin: 0; padding-left: 20px; } li { margin: 4px 0; overflow-wrap: anywhere; }
.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 4px 0; }
.controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 8px; }
.banner { margin: 0; padding: 8px 14px; background: var(--tile); }
.pad { margin: 0; padding: 14px; background: var(--tile); }
/* Statusleiste */
.bar { display: grid; grid-template-columns: auto auto auto auto auto minmax(0, 1fr) auto; gap: 1px; }
.bar .cells { display: contents; }
.cell { background: var(--tile); padding: 8px 14px; min-width: 0; }
.cell .lbl { font-size: 12px; color: var(--muted); white-space: nowrap; }
.cell .val { font-weight: 650; white-space: nowrap; }
.cell.ops, .cell.prefs { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.cell.needs .val { color: var(--warnText); }
.dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 4px; background: var(--muted); }
.dot.ok { background: var(--ship); } .dot.warn { background: var(--human); } .dot.bad { background: var(--fail); }
.slots { display: inline-flex; gap: 4px; margin-left: 8px; vertical-align: middle; }
.slots span { width: 14px; height: 8px; border: 1px solid var(--muted); }
.slots span.on { background: var(--build); border-color: var(--build); }
#lang .on { font-weight: 650; text-decoration: underline; }
#strips > * { margin: 0; }
#strips details { background: var(--tile); padding: 8px 14px; }
/* Bereiche */
.area { background: var(--tile); }
.sec-head { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; padding: 8px 14px; border-bottom: 1px solid var(--line); }
.search { margin-left: auto; display: flex; align-items: center; gap: 8px; width: 360px; padding: 0 8px; background: var(--soft); border: 1px solid var(--line); border-radius: 4px; color: var(--muted); }
.search input { flex: 1; min-width: 0; border: 0; background: transparent; padding: 4px 0; outline: none; }
.search input::-webkit-search-cancel-button { display: none; }
.groups { margin: 0 0 0 auto; padding: 0; border: 0; display: flex; gap: 14px; align-items: center; }
.groups label { display: inline-flex; gap: 4px; align-items: center; white-space: nowrap; cursor: pointer; }
.groups + .search, .order + .search { margin-left: 0; }
.order { display: inline-flex; gap: 4px; align-items: center; white-space: nowrap; }
.order select { font-size: 12px; }
.fold-all { margin-left: auto; font-size: 12px; padding: 0 8px; }
.ghead .fold { border: 0; background: transparent; padding: 0 4px 0 0; color: var(--muted); }
.ghead .fold:hover { color: var(--fg); }
.ghead .fcount { color: var(--muted); font-weight: 400; }
.grp-hidden:empty { display: none; }
.grp-hidden { display: flex; flex-direction: column; gap: 4px; padding: 8px 14px; border-bottom: 1px solid var(--line); }
.grp-hidden p { margin: 0; display: flex; gap: 8px; align-items: center; }
.grp-hidden button { font-size: 12px; padding: 0 8px; }
kbd { color: var(--muted); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; }
/* Wartet auf dich: Karten in einer Reihe, höchstens fünf im Blick, die nächste rückt von rechts nach */
.queue { display: flex; overflow-x: auto; background: var(--urgent); border-bottom: 1px solid var(--urgentLine); min-height: 64px; }
.qcard { flex: 0 0 20%; min-width: 0; overflow: hidden; display: flex; flex-direction: column; gap: 4px; padding: 8px 14px;
  border-right: 1px solid var(--urgentLine); transition: flex-basis .45s ease, opacity .45s ease, padding .45s ease, transform .45s ease; }
.qcard.picked { box-shadow: inset 0 0 0 2px var(--accent); }
/* Beim Zusammenklappen behält der Inhalt seine Breite (kein Umbruch in eine schmale Spalte, die Karte wird nicht höher) */
.qcard.leaving { flex-basis: 0; opacity: 0; padding-left: 0; padding-right: 0; border-right-width: 0; }
.qcard.leaving > * { flex: none; width: var(--w); }
.qcard.entering { opacity: 0; }
/* Während einer Bewegung: die Reihe wird nicht niedriger, und ohne Scrollleiste davor kommt keine hinzu */
.queue.moving.noscroll { overflow-x: hidden; }
.qcard .top { display: flex; align-items: center; gap: 4px; font-size: 12px; white-space: nowrap; }
.qcard .what { text-align: left; border: 0; border-radius: 0; background: transparent; padding: 0; overflow-wrap: anywhere; }
.qcard .why { font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
.qcard .go { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: auto; font-size: 12px; }
.qcard .go button { background: var(--tile); border-color: var(--urgentLine); }
.queue .empty { padding: 14px; color: var(--muted); }
/* Zeitleiste */
.windows { display: flex; }
.windows button { border-radius: 0; margin-left: -1px; font-size: 12px; }
.windows button:first-child { border-radius: 4px 0 0 4px; margin-left: 0; }
.windows button:last-child { border-radius: 0 4px 4px 0; }
.windows button[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--accentFg); }
.legend { display: flex; flex-wrap: wrap; gap: 4px 14px; }
.legend span { display: inline-flex; align-items: center; gap: 4px; }
.sw { display: inline-block; width: 18px; height: 10px; }
.sw.p-unknown { height: 0; border-top: 1px dashed var(--muted); }
.grid2 { display: grid; grid-template-columns: 400px minmax(0, 1fr); }
.axis-row { border-bottom: 1px solid var(--line); }
.trk { position: relative; height: 26px; margin-right: 20px; }
.axis { height: 22px; }
.tick { position: absolute; top: 4px; transform: translateX(-50%); white-space: nowrap; }
.tick.now { transform: translateX(-100%); color: var(--fg); }
.ghead { background: var(--soft); border-bottom: 1px solid var(--line); }
.ghead > div { padding: 4px 14px; min-width: 0; }
.ghead .facts { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: baseline; font-size: 12px; color: var(--muted); padding-left: 0; padding-right: 20px; }
.ghead .facts > details[open] { flex-basis: 100%; }
.ghead .facts b, .ghead .facts .fg { color: var(--fg); }
.ghead .banner { flex-basis: 100%; padding: 4px 0; background: transparent; }
.lane { background: var(--tile); border-bottom: 1px solid var(--line); }
.lane.sel { background: var(--sel); box-shadow: inset 3px 0 0 var(--accent); }
.lane-btn { display: grid; grid-template-columns: 22px 72px minmax(0, 1fr); gap: 8px; align-items: center; text-align: left;
  border: 0; border-radius: 0; background: transparent; padding: 4px 14px; min-width: 0; }
.lane-btn .ttl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lane.sel .ttl { font-weight: 650; }
.lane-btn .mono { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sg { position: absolute; top: 8px; height: 10px; }
.sg.p-unknown { top: 12px; height: 0; border-top: 1px dashed var(--muted); }
.p-plan { background: var(--plan); } .p-spec { background: var(--spec); } .p-clar { background: var(--clar); }
.p-build { background: var(--build); } .p-accept { background: var(--accept); } .p-ship { background: var(--ship); }
.p-review { background: repeating-linear-gradient(135deg, var(--review) 0 5px, transparent 5px 8px); }
.p-human { background: repeating-linear-gradient(135deg, var(--human) 0 5px, transparent 5px 8px); }
.p-wait { background: radial-gradient(circle, var(--wait) 1.5px, transparent 1.8px) 0 0 / 5px 5px; }
.p-fail { background: repeating-linear-gradient(45deg, var(--fail) 0 5px, transparent 5px 7px); }
.mk { position: absolute; top: 50%; transform: translate(-50%, -50%); border-radius: 50%; }
.mk-start, .mk-end { width: 14px; height: 14px; background: var(--c); border: 3px solid var(--tile); }
.mk-head { width: 14px; height: 14px; background: var(--tile); border: 3px solid var(--c); }
.mk-gate { width: 9px; height: 9px; background: var(--c); border: 2px solid var(--tile); }
.mk-open { width: 9px; height: 9px; background: var(--tile); border: 2px solid var(--c); }
.mk-tri { width: 13px; height: 16px; border-radius: 0; background: var(--tile); clip-path: polygon(0 0, 100% 50%, 0 100%); }
.mk-tri::after { content: ""; position: absolute; left: 2px; top: 3px; width: 8px; height: 10px; background: var(--c); clip-path: polygon(0 0, 100% 50%, 0 100%); }
.lane.sel .mk-tri { background: var(--sel); }
.clip { position: absolute; left: 0; top: 4px; padding-right: 4px; font-size: 12px; color: var(--muted); background: var(--tile); }
.lane.sel .clip { background: var(--sel); }
/* Status-Icon: Zeichen plus Farbe; gefüllt nur, wo die Schrift darauf 4,5:1 erreicht */
.ic { width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center; flex: none; font-size: 12px; font-weight: 700;
  border: 2px solid var(--c, var(--line)); border-radius: 4px; color: var(--fg); }
.ic.f { background: var(--c); }
.ic.f-onStrong { color: var(--onStrong); } .ic.f-onBright { color: var(--onBright); }
/* Detail: dieselbe Tönung und Kante wie die gewählte Zeile */
#detail { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 1px; background: var(--selLine); box-shadow: inset 3px 0 0 var(--accent); border-bottom: 1px solid var(--line); }
#detail > div { background: var(--sel); padding: 14px 14px 14px 20px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.d-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; }
dl.facts { display: grid; grid-template-columns: 120px minmax(0, 1fr); gap: 4px 8px; margin: 0; }
dl.facts dt { color: var(--muted); } dl.facts dd { margin: 0; overflow-wrap: anywhere; }
.links { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; align-items: center; }
.links button { font-size: 12px; }
.hist { display: grid; grid-template-columns: 96px 14px 120px minmax(0, 1fr) 96px; gap: 4px 8px; align-items: center; }
.hist .when, .hist .q { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.hist .ph { font-size: 12px; }
.hist .txt { overflow-wrap: anywhere; }
.sessions { min-width: 0; overflow-wrap: anywhere; }
.session { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; padding: 10px; border: 1px solid var(--selLine); background: var(--tile); font-size: 12px; }
.session + .session { margin-top: 8px; }
.session label, .session select { max-width: 100%; }
.session details { border-top: 1px solid var(--line); padding-top: 6px; }
.session summary { color: var(--accent); }
.session pre { margin: 8px 0 0; padding: 8px; background: var(--soft); white-space: pre-wrap; overflow-wrap: anywhere; }
.hdot { width: 10px; height: 10px; border-radius: 50%; border: 2px solid var(--c, var(--muted)); background: var(--c, var(--muted)); }
.hdot.hollow { background: transparent; }
.act-form { display: grid; gap: 4px; padding: 8px; border: 1px solid var(--selLine); background: var(--tile); }
.act-form label.opt { display: block; overflow-wrap: anywhere; }
.act-form textarea { width: 100%; min-height: 3.2em; }
.act-state { overflow-wrap: anywhere; font-size: 12px; }
.act { display: flex; flex-direction: column; gap: 4px; }
.summary-card { display: flex; flex-direction: column; gap: 4px; padding: 8px; border: 1px solid var(--selLine); background: var(--tile); font-size: 12px; }
.summary-card .indent { padding-left: 14px; }
.more div { overflow-wrap: anywhere; }
.timeline { padding: 8px; border: 1px solid var(--selLine); background: var(--tile); font-size: 12px; }
.timeline .tl-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 14px; font-weight: 650; }
.tl-line { display: grid; grid-template-columns: 96px 12em 6em 1fr; gap: 4px 8px; align-items: baseline; }
.tl-line .when, .tl-line .len { color: var(--muted); white-space: nowrap; }
.tl-line .len { text-align: right; }
.tl-line .rest { min-width: 0; overflow-wrap: anywhere; }
.tl-line .full { grid-column: 2 / -1; overflow-wrap: anywhere; }
.tl-you { color: var(--warnText); font-weight: 650; }
.tl-totals { margin-top: 4px; border-top: 1px solid var(--line); padding-top: 4px; }
/* Gruppenkopf: Abhängigkeits-Updates, Einrichtung */
.issue-row { display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: baseline; padding: 4px 0 4px 14px; }
.issue-row .state { color: var(--muted); }
.triage-row { padding-left: 28px; color: var(--fg); }
.triage .reason { overflow-wrap: anywhere; }
.triage.outdated { opacity: .75; }
details > summary { cursor: pointer; }
.setup ul { margin: 4px 0; }
.check { margin-right: 8px; white-space: nowrap; }
.notes { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; margin: 4px 0; }
/* Drilldowns: eigener, dunklerer Grund */
footer { background: var(--foot); display: flex; flex-direction: column; gap: 1px; margin-top: auto; }
.drill-heads { display: flex; gap: 1px; background: var(--ground); }
.drill-heads button { flex: 1; text-align: left; padding: 8px 14px; border: 0; border-radius: 0; background: var(--foot); }
.drill-heads button:hover { background: var(--tile); }
html.modal-open { overflow: hidden; }
dialog#drill { padding: 0; border: 1px solid var(--line); background: var(--foot); color: var(--fg); width: min(1200px, calc(100vw - 40px));
  max-width: none; max-height: calc(100vh - 40px); }
dialog#drill[open] { display: flex; flex-direction: column; }
dialog#drill::backdrop { background: var(--scrim, #1A1F2B73); }
.dlg-head { display: flex; gap: 1px; background: var(--ground); flex: none; }
.dlg-tabs { display: flex; gap: 1px; flex: 1; min-width: 0; overflow-x: auto; }
.dlg-head button { border: 0; border-radius: 0; background: var(--foot); padding: 8px 14px; white-space: nowrap; }
.dlg-tabs button[aria-current="true"] { background: var(--tile); font-weight: 650; box-shadow: inset 0 -2px 0 var(--accent); }
.dlg-head .export-title { flex: 1; padding: 8px 14px; background: var(--tile); }
.export-title + .dlg-tabs { display: none; }
#session-export { overflow-wrap: anywhere; background: var(--tile); padding: 14px; }
#session-export .export-step { border: 0; padding: 0; margin: 8px 0 0; min-inline-size: 0; display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr); }
#session-export input[type="text"], #session-export select { display: block; margin-top: 4px; width: 100%; }
#session-export input[type="text"] { background: var(--soft); border: 1px solid var(--line); border-radius: 4px; padding: 4px 8px; }
#session-export .export-public { padding: 8px 14px; background: var(--urgent); color: var(--warnText); }
#session-export .export-files { display: grid; grid-template-columns: minmax(200px, 26%) minmax(0, 1fr); gap: 14px; }
#session-export .export-files pre { margin: 0; }
#session-export .export-files select { font-size: 12px; padding: 4px; }
@media (max-width: 760px) { #session-export .export-files { grid-template-columns: minmax(0, 1fr); } }
.dlg-body { overflow: auto; padding: 14px 20px; min-height: 0; }
.drill { background: var(--foot); }
.drill > .controls, .drill > .body { background: var(--tile); padding: 8px 14px; margin: 0; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 1px; }
.tile { background: var(--tile); padding: 14px; min-width: 0; }
.tile .banner { padding: 4px 0; }
#workbench-assistant { overflow-wrap: anywhere; }
#workbench-assistant .body > section { margin-top: 8px; }
${DEPLOYMENT_CSS}
.repo-tiles { grid-template-columns: minmax(0, 2fr) minmax(320px, 1fr); }
@media (max-width: 760px) { .repo-tiles { grid-template-columns: minmax(0, 1fr); } }
.repo-item { padding: 8px 0; }
.repo-item + .repo-item { border-top: 1px solid var(--line); }
.repo-item .row { margin: 0; }
.repo-item .setup { margin-top: 4px; }
.setup-btn { font-size: 12px; padding: 0 8px; }
pre.log, pre.output { margin: 8px 0 0; padding: 8px; background: var(--soft); border: 1px solid var(--line); max-height: 420px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
#log pre.log { background: var(--tile); margin: 1px 0 0; }
.line-error { color: var(--failText); }
details.release { margin: 4px 0; }
table.cap, table.stats { border-collapse: collapse; }
table.cap td { padding: 0 14px 0 0; vertical-align: baseline; }
table.cap td.num, table.stats td.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
table.cap tr.sum td { border-top: 1px solid var(--line); font-weight: 650; }
table.stats th, table.stats td { text-align: left; padding: 4px 14px 4px 0; vertical-align: baseline; }
table.stats td.prev { color: var(--muted); }
table.stats td.indent { padding-left: 20px; }
@media (prefers-reduced-motion: reduce) { .qcard { transition: none; } }
`;

export const PAGE_JS = `
"use strict";
${SESSION_JS}
const T = JSON.parse(document.getElementById("texts").textContent);
const CSRF = document.querySelector('meta[name="csrf"]').content;
const LANG = document.documentElement.lang;
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch {} },
};
// Sprache: Die gespeicherte Wahl gilt, solange die Adresse keine nennt
(function () {
  const asked = new URLSearchParams(location.search).get("lang");
  const saved = store.get("sf-lang");
  if (!asked && (saved === "de" || saved === "en") && saved !== LANG) location.replace("/?lang=" + saved);
})();
const fmt = (key, vars = {}) => String(T[key] ?? key).replace(/\\{(\\w+)\\}/g, (_, n) => (vars[n] ?? ""));
const time = (iso) => (iso ? new Date(iso).toLocaleString(LANG) : "–");
function duration(iso) {
  const m = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000));
  if (m >= 2880) return Math.floor(m / 1440) + " d " + Math.floor((m % 1440) / 60) + " h";
  return m >= 60 ? Math.floor(m / 60) + " h " + (m % 60) + " min" : m + " min";
}
/** Element bauen. Texte immer als Textknoten, Links nur https, Stile nur per CSSOM. */
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "style") { for (const [p, x] of Object.entries(v)) e.style.setProperty(p, x); }
    else if (k === "href") { if (/^https:\\/\\//.test(v)) { e.href = v; e.rel = "noreferrer"; e.target = "_blank"; } }
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}
const body = (id) => document.querySelector("#" + id + " .body");
const fill = (id, ...nodes) => body(id).replaceChildren(...nodes.flat(Infinity).filter(Boolean));
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/** Fokus über das Neuzeichnen retten: Elemente mit data-k finden ihren Nachfolger */
function keepFocus(fn) {
  const a = document.activeElement;
  const k = a && a.getAttribute ? a.getAttribute("data-k") : null;
  fn();
  if (k && (!a.isConnected || document.activeElement !== a)) {
    const n = document.querySelector('[data-k="' + CSS.escape(k) + '"]');
    if (n && n !== document.activeElement) n.focus({ preventScroll: true });
  }
}

let last = null;
let repoOptionsFilled = false;

async function post(path, payload, report = alert) {
  const res = await fetch(path, {
    method: "POST", credentials: "same-origin",
    headers: { "content-type": "application/json", "x-csrf-token": CSRF },
    body: JSON.stringify(payload ?? {}),
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (res.status === 403 && data.error !== "not-trusted") { report(T.csrf); return null; }
  if (!res.ok) { report(fmt("actionError", { error: T["error_" + data.error] ?? data.error ?? res.status })); return null; }
  return data;
}

// ---------- Theme und Sprache ----------
const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");
const currentTheme = () => store.get("sf-theme") || (prefersDark.matches ? "navy" : "light");
function applyTheme() {
  const t = store.get("sf-theme");
  if (t === "light" || t === "navy") document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  document.getElementById("theme").textContent = currentTheme() === "navy" ? T.themeLight : T.themeNavy;
}
applyTheme();
prefersDark.addEventListener("change", applyTheme);
document.getElementById("theme").addEventListener("click", () => { store.set("sf-theme", currentTheme() === "navy" ? "light" : "navy"); applyTheme(); });
document.getElementById("lang").addEventListener("click", (ev) => {
  const to = ev.currentTarget.getAttribute("data-lang");
  store.set("sf-lang", to);
  location.assign("/?lang=" + to);
});

// ---------- Runner und Version (System) ----------
function renderRunner(s) {
  const r = s.runner;
  const cls = r.health === "running" ? "ok" : r.health === "restarting" ? "warn" : "bad";
  fill("runner",
    el("div", { class: "row" }, el("b", { class: cls }, T["health_" + r.health] ?? r.health),
      el("span", { class: "muted" }, r.since ? fmt("since", { time: time(r.since) }) : "")),
    r.restarts ? el("div", { class: "muted" }, fmt("restarts", { n: r.restarts })) : null,
    r.health === "running" ? el("div", {}, r.tickAt ? fmt("lastTick", { time: time(r.tickAt) }) : T.noTick) : null,
    staleTick(r) ? el("p", { class: "banner warn" }, T.staleTick) : null,
    r.configError ? el("div", { class: "banner bad" }, el("div", {}, r.configError.error),
      r.configError.fix ? el("div", {}, T.fix + ": ", el("code", {}, r.configError.fix)) : null) : null,
  );
}
const staleTick = (r) => r.health === "running" && r.tickAt && Date.now() - Date.parse(r.tickAt) > Math.max(10 * 60000, 5 * r.pollSeconds * 1000);

// Show only the service's aggregate counters, labels and known reason codes.
function renderAssistant(a) {
  const id = "workbench-assistant";
  document.getElementById(id).hidden = !a;
  if (!a) return fill(id);
  const reason = code => T["assistantReason_" + code] ?? T.level_unknown;
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n.toLocaleString(LANG) : T.level_unknown;
  fill(id,
    el("div", {}, el("b", { class: a.enabled ? "ok" : "muted" }, a.enabled ? T.assistantOn : T.assistantOff),
      !a.enabled && a.reason !== "off" ? " · " + reason(a.reason) : null),
    a.held != null ? el("div", {}, T.assistantHeld + " · " + count(a.held)) : null,
    a.rejected ? el("div", { class: "warn" }, T.assistantRejected + " · " + count(a.rejected)) : null,
    a.lastError ? el("div", { class: "warn" }, T.assistantLast + " · " + reason(a.lastError)) : null,
    a.models?.length ? el("section", {}, el("b", {}, T.assistantModels),
      a.models.map(m => el("div", {}, el("code", {}, m.model), " · ", m.accountLabel,
        m.deploymentId && el("details", {}, el("summary", {}, m.deploymentId), el("code", {}, m.revision))))) : null,
    a.usage?.length ? el("section", {}, el("b", {}, T.assistantUsage),
      a.usage.map(u => el("div", {}, el("code", {}, u.model),
        u.unknown && !u.input && !u.output ? null :
          " · " + T.assistantInput + " " + count(u.input) + " · " + T.assistantOutput + " " + count(u.output),
        u.unknown ? el("div", { class: "warn" }, T.assistantUnknown + " · " + count(u.unknown)) : null))) : null,
  );
}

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
    el("div", { class: "notes" }, r.body || (r.notesMissing ? T.notesMissing : T.noNotes)));
}
/** Warnung vor dem Weg zurück: Versionen, deren Änderungen er nicht zurücknimmt */
function backWarnings(back) {
  if (!back) return null;
  return [back.notReversible.map((n) => notReversibleNode(n.tag, n.text)),
    back.unknown.length ? el("div", { class: "banner warn" }, fmt("backUnknown", { versions: back.unknown.join(", ") })) : null];
}
/** Warum die Liste von GitHub fehlt. Fehlt nur der App der Zugriff, steht da, was zu tun ist. */
function releasesProblem(v) {
  if (!v.releasesError) return null;
  const a = v.releasesAccess;
  return el("div", { class: "warn" }, a ? [fmt("releasesNoAccess", a), " ",
    el("a", { href: "https://github.com/apps/" + encodeURIComponent(a.app) + "/installations/new" }, T.releasesGrant)]
    : fmt("releasesError", { error: v.releasesError }),
    v.latest?.notesMissing ? el("div", { class: "muted" }, T.releasesFromTags) : null);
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
    el("div", {}, T.versionLatest + ": ", latest ? (latest.url ? el("a", { href: latest.url }, latest.tag) : el("code", {}, latest.tag)) : v.releasesError ? T.versionUnknown : T.versionNoRelease),
    releasesProblem(v),
    v.mode === "main" ? el("div", { class: "muted" }, T.versionMainHint) : null,
    v.mode === "main" || (!v.current && !latest)
      ? el("div", { class: v.behind ? "warn" : "muted" }, v.behind === null ? T.behindUnknown : v.behind > 0 ? fmt("behind", { n: v.behind }) : T.upToDate)
      : null,
    v.between.length ? [el("div", { class: "warn" }, fmt("versionNewer", { n: v.between.length })), v.between.slice().reverse().map(releaseNode)]
      : v.current && latest && v.current === latest.tag ? el("div", { class: "ok" }, T.versionIsLatest) : null,
    v.back ? el("div", {}, T.versionPrevious + ": ", el("code", {}, v.back.target)) : null,
    backWarnings(v.back),
    el("div", { class: v.imageCreated ? "muted" : "bad" }, v.imageCreated ? T.image + ": " + time(v.imageCreated) : T.imageMissing),
    el("p", { class: "muted s" }, T.rolloutHint), v.back ? el("p", { class: "muted s" }, T.backHint) : null,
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
      : el("button", { type: "button", disabled: !s.can.stop, "data-k": "stop:" + r.name, onclick: async () => {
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

// ---------- Einträge des Boards ----------
const KIND_GLYPH = { question: ["?", "human"], rejected: ["✕", "human"], failed: ["!", "fail"], paused: ["⏸", "wait"], review: ["R", "review"], hold: ["H", "human"],
  approval: ["D", "ship"], incident: ["⚠", "fail"], pr: ["P", "review"], todo: ["T", "human"], spec: ["S", "spec"] };
const STATUS_GLYPH = { question: "?", rejected: "✕", failed: "!", paused: "⏸", review: "R", hold: "H", new: "N", checking: "C", approved: "…",
  working: "B", accepting: "A", waiting: "⧗", done: "✓", spec: "S" };
const FILLED = { build: "onStrong", accept: "onStrong", fail: "onStrong", human: "onBright", review: "onBright" };
const ATTN = new Set(["question", "rejected", "failed", "paused", "review", "hold"]);
function icon(glyph, phase, title) {
  const f = FILLED[phase];
  return el("span", { class: "ic" + (f ? " f f-" + f : ""), title, style: { "--c": "var(--" + phase + ")" } }, glyph);
}
const DEPLOY_CLASS = { ok: "ok", failed: "bad", running: "warn", waiting: "warn", unknown: "muted" };
const DEPLOY_GLYPH = { ok: "✓", failed: "✕", running: "⧗", waiting: "⏸", unknown: "?" };
/** Offene Review-Karten bleiben beim Neuladen offen */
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
/** Grund eines Eintrags in einer Zeile: was ihn auf "Wartet auf dich" bringt */
function itemReason(i) {
  switch (i.kind) {
    case "question": return (i.question && i.question.text) || T.reason_question;
    case "review": return itemMore(i) || T.reason_review;
    case "pr": return itemMore(i) || i.title;
    case "approval": return fmt("approvalFor", { env: i.environment }).replace(/:$/, "");
    case "incident": return T.reason_incident;
    case "hold": return T["hold_" + i.hold] ?? fmt("hold_other", { code: i.hold });
    case "todo": return i.secret ? fmt("todoSecret", { name: i.secret.name, envs: i.secret.environments.join(", ") }) : fmt("reason_todo", { spec: i.spec });
    case "spec": return T.specNotHandedOver;
    default: return T["reason_" + i.kind] ?? kindText(i);
  }
}
function questionNode(q) {
  return el("div", { class: "more" }, q.text ? el("div", {}, q.text) : null,
    q.options.map((o, n) => el("div", {}, String.fromCharCode(65 + n) + "  " + o + (q.recommend === n + 1 ? " " + T.recommended : ""))));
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
function deployNode(d) {
  const waitingOnly = d.state === "waiting" && !d.version && d.approval;
  const state = T["deploy_" + d.state] ?? d.state;
  return el("span", { class: "deploy" }, el("span", { class: "fg" }, d.environment), " ",
    el("b", { class: DEPLOY_CLASS[d.state] ?? "", title: state, "aria-label": state }, DEPLOY_GLYPH[d.state] ?? "?"),
    d.version ? [" ", el("code", {}, d.version)] : null,
    d.at ? " · " + fmt("ago", { duration: duration(d.at) }) : null,
    d.url ? [" ", el("a", { href: d.url }, T.runLink)] : null,
    d.approval ? [waitingOnly ? " " : " · ", el("span", { class: "warn" }, fmt("approvalWaiting", { duration: since(d.approval.since) })),
      " ", el("a", { href: d.approval.url }, T.runLink)] : null);
}

// ---------- Verlauf eines Issues (#50): nur für die gewählte Zeile, einmal je Aktualisierung ----------
const openTimelines = new Map();
let statusAt = 0;
function span(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m >= 2880) return Math.floor(m / 1440) + " d " + Math.floor((m % 1440) / 60) + " h";
  return m >= 60 ? Math.floor(m / 60) + " h " + String(m % 60).padStart(2, "0") + " min" : m + " min";
}
const clock = (iso) => new Date(iso).toLocaleString(LANG, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
async function fetchTimeline(repo, number) {
  const key = repo + "#" + number;
  let t = openTimelines.get(key);
  if (!t) openTimelines.set(key, (t = { data: null, error: null, at: 0, loading: false }));
  if (t.loading) return;
  t.loading = true;
  try {
    const res = await fetch("/api/timeline?" + new URLSearchParams({ repo, issue: String(number) }), { credentials: "same-origin" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    t.data = await res.json(); t.error = null;
  } catch (e) { t.error = String(e.message ?? e); }
  t.at = Date.now(); t.loading = false;
  if (last && sel === key) renderDetail(last);
}
/** Daten des Verlaufs; lädt neu, wenn sie älter als die letzte Aktualisierung des Status sind */
function timelineOf(repo, number) {
  const t = openTimelines.get(repo + "#" + number);
  if (!t || (t.at < statusAt && !t.loading)) fetchTimeline(repo, number);
  return openTimelines.get(repo + "#" + number);
}
// ---------- Sessions (#110). Private summaries live only with the selected issue. ----------
let sessionPanel = null;
// Checking eligibility asks GitHub, so read it once a minute like the board, not with every 5 s status poll.
// A queued request is read from the server's own files: follow it closely.
const SESSION_REFRESH_MS = 60000;
const sessionsDue = (panel) => panel.at + (panel.sessions.some((s) => s.eligibility === "queued") ? 0 : SESSION_REFRESH_MS) < statusAt;
const recovering = new Set();
async function fetchSessions(panel) {
  const request = ++panel.request;
  panel.loading = true;
  const query = new URLSearchParams({ repo: panel.repo, issue: String(panel.issue), lang: LANG });
  try {
    const res = await fetch("/api/sessions?" + query, { credentials: "same-origin", cache: "no-store" });
    if (!res.ok && res.status !== 403) throw new Error();
    const sessions = res.status === 403 ? [] : (await res.json()).sessions;
    if (panel !== sessionPanel || request !== panel.request) return;
    panel.sessions = sessions;
    if (!sessions.some(s => panel.submitted === s.token)) panel.submitted = null;
    panel.error = false;
  } catch {
    if (panel !== sessionPanel || request !== panel.request) return;
    panel.sessions = [];
    panel.error = true;
  }
  // Only an answer can end the export. A failed refresh says nothing about access, and the server checks every step.
  if (currentExport && !panel.error && !panel.sessions.some(s => s.sessionId === currentExport && s.canExport)) closeDrill();
  panel.at = Date.now();
  panel.loading = false;
  if (last && sel === panel.key) renderDetail(last);
}
async function requestRecovery(panel, s, action, model) {
  if (panel !== sessionPanel || recovering.has(panel.key) || panel.submitted === s.token) return;
  const retry = action === "retry";
  if (retry ? !s.canRetry || !s.models.includes(model) : !s.canResume) return;
  const impact = fmt(retry ? "sessionRetryImpact" : "sessionResumeImpact", { model: retry ? model : s.model }) +
    (!retry && s.cause === "credentials" ? "\\n\\n" + T.sessionConfirmAccount : "");
  if (!confirm(fmt(retry ? "sessionConfirmRetry" : "sessionConfirmResume", { issue: panel.key }) + "\\n\\n" + impact)) return;
  recovering.add(panel.key);
  panel.request++; // Ignore any read started before the operator acted.
  renderDetail(last);
  try {
    const result = await post("/api/recovery", { repo: panel.repo, issue: panel.issue, sessionId: s.sessionId,
      token: s.token, action, ...(retry ? { model } : {}) });
    if (result && sessionPanel?.key === panel.key) sessionPanel.submitted = s.token;
  } catch { alert(T.sessionSubmitError); }
  finally {
    if (sessionPanel?.key === panel.key) await fetchSessions(sessionPanel);
    recovering.delete(panel.key);
    if (sel === panel.key && last) renderDetail(last);
    load();
  }
}
async function cancelRequest(panel, s) {
  if (panel !== sessionPanel || recovering.has(panel.key)) return;
  recovering.add(panel.key);
  panel.request++;
  renderDetail(last);
  try { await post("/api/recovery", { repo: panel.repo, issue: panel.issue, sessionId: s.sessionId, action: "cancel" }); }
  catch { alert(T.sessionSubmitError); }
  finally {
    if (sessionPanel?.key === panel.key) await fetchSessions(sessionPanel);
    recovering.delete(panel.key);
    if (sel === panel.key && last) renderDetail(last);
  }
}
function sessionActions(panel, s) {
  if (s.queued) return el("div", { class: "row", role: "status" },
    el("span", {}, fmt("sessionQueuedAs", { action: s.queued.action === "retry" ? T.sessionRetry : T.sessionResume,
      model: s.queued.model ?? s.model, age: since(s.queued.at) })),
    el("button", { type: "button", "data-k": "session:" + s.sessionId + ":cancel", disabled: recovering.has(panel.key),
      onclick: () => cancelRequest(panel, s) }, T.sessionCancel));
  if (panel.submitted === s.token) return el("div", { role: "status" }, T.session_queued);
  const busy = recovering.has(panel.key);
  const key = "session:" + s.sessionId;
  const model = panel.choices.get(s.sessionId) ?? s.models[0];
  const available = s.models.includes(model);
  return [
    s.canResume ? el("div", { class: "row" },
      el("button", { type: "button", class: "primary", "data-k": key + ":resume", disabled: busy,
        onclick: () => requestRecovery(panel, s, "resume") }, T.sessionResume),
      el("span", {}, fmt("sessionResumeImpact", { model: s.model }))) : null,
    s.canRetry ? el("div", {},
      el("div", { class: "row" },
        el("label", {}, T.sessionRetryModel, " ",
          el("select", { "data-k": key + ":model", disabled: busy || !s.models.length, onchange: ev => {
            panel.choices.set(s.sessionId, ev.target.value);
            renderDetail(last, true);
          } }, available ? null : el("option", { selected: true, disabled: true }, T.session_model_unavailable),
            s.models.map((m) => el("option", { value: m, selected: m === model }, m === s.defaultModel ? fmt("sessionDefault", { model: m }) : m)))),
        el("button", { type: "button", "data-k": key + ":retry", disabled: busy || !available,
          onclick: () => requestRecovery(panel, s, "retry", model) }, T.sessionRetry)),
      available ? fmt("sessionRetryImpact", { model }) : null) : null,
  ];
}
function sessionNode(panel, s) {
  const id = s.sessionId, cp = s.checkpoint;
  const outcome = value => T["session_" + value] ?? value;
  const state = s.status === s.eligibility ? outcome(s.status) : outcome(s.status) + " · " + outcome(s.eligibility);
  return el("article", { class: "session" },
    el("div", { class: "d-head" },
      el("b", {}, (T["phase_" + s.phase] ?? s.phase) + " · " + (T["mode_" + s.originalMode] ?? s.originalMode)),
      el("span", { class: s.eligibility === "resumable" ? "ok" : s.eligibility === "blocked" ? "warn" : "" }, state),
      el("span", { class: "muted" }, time(s.updatedAt))),
    el("div", {}, fmt("sessionConfig", s)),
    s.cause || s.status === "paused" ? el("div", {}, fmt("sessionCause", { reason: T["session_" + s.cause] ?? T.session_unknown })) : null,
    el("div", { class: "muted" }, cp ? fmt("sessionCheckpoint", { age: since(cp.at), freshness: outcome(cp.freshness) }) : T.sessionNoCheckpoint),
    el("div", {}, s.explanation),
    s.refused ? el("div", { class: "warn" }, fmt("sessionRefused", { reason: s.refused.reason, age: since(s.refused.at),
      action: s.refused.action === "retry" ? T.sessionRetry : T.sessionResume })) : null,
    sessionActions(panel, s),
    s.canExport ? el("div", {}, el("button", { type: "button", "data-k": "export:" + id,
      "aria-haspopup": "dialog", "aria-controls": "drill", onclick: ev => exportSession(panel, s, ev.currentTarget) }, T.exportSession)) : null,
    (s.exports ?? []).map(r => el("div", { class: "row" },
      el("a", { href: r.url }, fmt("exportPublished", r)), el("span", { class: "muted" }, r.operator, " · ", time(r.at)))),
    el("details", { open: panel.inspect.has(id), ontoggle: ev => {
      if (ev.target.open) panel.inspect.add(id); else panel.inspect.delete(id);
    } }, el("summary", { "data-k": "inspect:" + id }, T.sessionInspect + " · " + fmt("sessionAttempts", { n: s.attempts.length })),
      el("div", { class: "mono" }, id),
      s.parentSessionId ? el("div", {}, fmt("sessionParent", { id: s.parentSessionId })) : null,
      el("ul", {}, s.attempts.map(a => el("li", {},
        el("code", {}, a.attempt), a.continues ? " " + fmt("sessionContinues", { id: a.continues }) : "",
        el("div", {}, time(a.startedAt), a.endedAt ? " – " + time(a.endedAt) : "", " · ", outcome(a.outcome))))),
      el("pre", { tabindex: "0", "data-k": "summary:" + id }, s.summary)));
}
// #112. The dialog owns the selection and preview. Closing it discards both, even if a request is pending.
let currentExport = null;
async function exportSession(panel, s, opener) {
  if (panel !== sessionPanel || !s.canExport || currentExport) return;
  currentExport = s.sessionId;
  const source = { repo: panel.repo, issue: panel.issue, sessionId: s.sessionId };
  const status = el("div", { role: "status" });
  const step = el("fieldset", { class: "export-step", "aria-label": T.exportSession });
  const heading = el("div", { class: "row", tabindex: "-1" }, el("b", {}, panel.key, " · ", T["phase_" + s.phase] ?? s.phase),
    el("code", { class: "muted" }, s.sessionId));
  document.getElementById("session-export").replaceChildren(heading, status, step);
  openDrill("session-export", opener);
  function show(...nodes) {
    step.replaceChildren(...nodes.filter(Boolean));
    dlgBody.scrollTop = 0;
    heading.focus();
  }
  async function request(action, label, fields = {}) {
    step.disabled = true;
    status.className = "muted";
    status.textContent = label;
    let error = "";
    try {
      const data = await post("/api/session-export", { ...source, action, ...fields }, message => { error = message; });
      if (data && (action === "options" ? Array.isArray(data.destinations) : action === "preview" ? data.token : data.url)) {
        status.textContent = "";
        return data;
      }
    } catch { /* The result of a write may be unknown. Never retry automatically. */ }
    finally { step.disabled = false; }
    status.className = "bad";
    status.textContent = error || T.exportError;
  }
  const target = d => d.repo + " · " + d.branch + (d.revision ? " @ " + d.revision : "") +
    " · " + (T["export_" + d.visibility] ?? d.visibility);
  const warning = d => d.visibility === "public" ? el("div", { class: "export-public" }, T.exportPublic) : null;
  const checks = el("div");
  const prompts = el("input", { type: "checkbox" }), evidence = el("input", { type: "checkbox" });
  const description = el("input", { type: "text", maxlength: "500", autocomplete: "off", spellcheck: "false" });
  let options = [], selected;
  function choose(d) {
    selected = d;
    prompts.checked = evidence.checked = false;
    checks.replaceChildren(...[warning(d),
      d.prompts && el("label", { class: "row" }, prompts, T.exportPrompts),
      d.evidence && el("label", { class: "row" }, evidence, T.exportEvidence)].filter(Boolean));
  }
  const destinations = el("select", { onchange: e => choose(options[e.target.selectedIndex]) });
  // Every return to the form after a refusal asks GitHub again. Only the same destination keeps the choices.
  async function load() {
    if (step.disabled) return;
    const data = await request("options", T.exportLoading);
    if (!data || !step.isConnected) return;
    options = data.destinations;
    if (!options.length) { show(); status.textContent = T.exportNone; return; }
    const same = options.find(d => d.name === selected?.name), kept = [prompts.checked, evidence.checked];
    if (selected && !same) { status.className = "warn"; status.textContent = T.exportLost; }
    choose(same ?? options[0]);
    if (same) { prompts.checked = kept[0] && !!same.prompts; evidence.checked = kept[1] && !!same.evidence; }
    destinations.replaceChildren(...options.map(d => el("option", { value: d.name, selected: d === selected }, d.name + " · " + target(d))));
    edit();
  }
  // The operator may have lost access to this destination, so nothing about it stays on screen.
  function refused() { show(el("div", {}, el("button", { type: "button", onclick: load }, T.exportEdit))); }
  function edit() {
    show(el("label", {}, T.exportDest, destinations), checks, el("label", {}, T.exportDescription, description),
      el("div", {}, el("button", { type: "button", class: "primary", onclick: preview }, T.exportPreview)));
  }
  async function preview() {
    if (step.disabled || !step.isConnected) return;
    const choices = { destination: selected.name, prompts: prompts.checked, evidence: evidence.checked, description: description.value };
    const result = await request("preview", T.exportPreparing, choices);
    if (!step.isConnected) return;
    if (!result) return refused();
    const { preview: p, files, target: dest } = result;
    // Never parse the Markdown here. Only the selected file needs a text node, even for long histories.
    const content = el("pre", { class: "output", tabindex: "0" }, p.overview);
    const picker = el("select", { size: Math.min(12, p.files.length), onchange: ev => {
      content.textContent = files[ev.target.selectedIndex].content;
      content.scrollTop = 0;
    } }, p.files.map(f => el("option", { selected: f.path === p.path + "/README.md" },
      f.path.slice(p.path.length + 1), " · ", f.bytes, " B")));
    async function publish() {
      if (step.disabled || !step.isConnected) return;
      const published = await request("publish", T.exportSending, { ...choices, token: result.token });
      if (panel === sessionPanel) fetchSessions(panel);
      if (!step.isConnected) return;
      if (!published) return refused();
      show(el("a", { href: published.url }, fmt("exportPublished", dest)));
    }
    show(el("div", {}, el("b", {}, T.exportDest, " · ", target(dest)), el("div", { class: "mono" }, p.path),
        result.description && el("pre", { class: "output" }, result.description)),
      el("div", {}, el("b", {}, T.exportOmissions), el("ul", {}, p.omissions.map(x => el("li", {}, x)))),
      p.diagnostics.length && el("div", { class: "warn" }, el("b", {}, T.exportFindings), el("ul", {}, p.diagnostics.map(x => el("li", {}, x)))),
      el("div", { class: "export-files" }, el("label", {}, fmt("exportFiles", { n: p.files.length }), picker), content),
      el("code", { class: "muted" }, p.digest), el("div", {}, T.exportReview), warning(dest),
      el("div", { class: "row" }, el("button", { type: "button", onclick: edit }, T.exportEdit),
        el("button", { type: "button", class: "primary", onclick: publish }, T.exportPublish)));
  }
  await load();
}

function sessionsNode(repo, issue) {
  const key = repo + "#" + issue;
  if (sessionPanel?.key !== key) sessionPanel = { key, repo, issue, request: 0, at: 0,
    sessions: [], inspect: new Set(), choices: new Map() };
  const panel = sessionPanel;
  if (!panel.loading && sessionsDue(panel) && !recovering.has(key)) fetchSessions(panel);
  if (panel.error) return el("div", { class: "warn", role: "status" }, T.sessionLoadError);
  if (!panel.sessions.length) return null;
  return el("section", { class: "sessions" }, el("h3", {}, T.sessions), panel.sessions.map(s => sessionNode(panel, s)));
}

function gapText(e) {
  if (e.category === "you") return T["kind_" + e.status] ?? (e.status === "waiting" ? T.prog_waitingNone : e.status ?? "");
  if (e.category === "queued") return e.reason === "slot" ? T.gapNoSlot : "";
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
/** Der ganze Verlauf wie bisher: jede Zeile, Summen, Links */
function fullHistoryNode(d) {
  const s = d.totals;
  return el("div", { class: "timeline" },
    el("div", { class: "tl-head" }, el("span", {}, "#" + d.issue + " " + d.title),
      el("span", {}, d.start ? fmt(d.open ? "tl_soFar" : "tl_total", { duration: span(s.total) }) : "")),
    d.source === "github" ? el("div", { class: "muted" }, T.timelineGithub) : null,
    d.error ? el("div", { class: "warn" }, fmt("timelinePartial", { error: d.error })) : null,
    d.entries.map(entryNode),
    d.start ? el("div", { class: "tl-totals" }, fmt("tl_totals", { agent: span(s.agent), you: span(s.you), queued: span(s.queued), ci: span(s.ci ?? 0), other: span(s.other) })) : null);
}
/** Stufen-Verlauf: eine Zeile je Ereignis mit Zeit, Phase, Text und Güte des Belegs */
const RUN_PHASE = { check: "clar", build: "build", accept: "accept" };
const GAP_PHASE = { you: "human", queued: "wait", ci: "wait", dependencies: "wait", paused: "wait", other: "wait" };
function stageLine(e) {
  let phase = "wait", text = "", q = "source";
  switch (e.kind) {
    case "start": phase = "clar"; text = T.tl_start; break;
    case "end": phase = "ship"; text = T.tl_end; break;
    case "run": phase = RUN_PHASE[e.phase] ?? "build";
      text = (T["mode_" + e.mode] ?? e.mode) + " · " + (T["result_" + e.result] ?? e.result) + " · " + span(e.ms) + (e.problem ? " – " + e.problem : ""); break;
    case "gap": phase = e.category === "you" && e.status === "review" ? "review" : e.category === "you" && e.status === "failed" ? "fail" : GAP_PHASE[e.category] ?? "wait";
      text = (T["gap_" + e.category] ?? e.category) + " · " + span(e.ms) + (gapText(e) ? " · " + gapText(e) : "")
        + " · " + (e.until ? fmt("gapUntil", { time: clock(e.until) }) : T.gapOngoing); q = "observed"; break;
    case "ci": phase = "accept"; text = fmt("tl_ci", { result: T["ci_" + e.result] ?? e.result, sha: e.sha }); q = "observed"; break;
    case "comment": phase = "human"; text = fmt("tl_comment", { login: e.login }); break;
    default: return [];
  }
  return [el("span", { class: "when" }, clock(e.at)),
    el("span", { class: "hdot" + (q === "source" ? "" : " hollow"), "aria-hidden": "true", style: { "--c": "var(--" + phase + ")" } }),
    el("span", { class: "ph" }, T["ph_" + phase] ?? phase), el("span", { class: "txt" }, text), el("span", { class: "q" }, T["q_" + q])];
}

/** Belege aus git und GitHub (#87): Gates mit Zeit, Güte, Quelle und Link. Ohne Zeit: "–" und kein Punkt. */
function evLine(at, phase, text, q, url, rank) {
  return { at, rank, nodes: [el("span", { class: "when" }, at ? clock(at) : "–"),
    q === "unknown" ? el("span", { "aria-hidden": "true" })
      : el("span", { class: "hdot" + (q === "source" ? "" : " hollow"), "aria-hidden": "true", style: { "--c": "var(--" + phase + ")" } }),
    el("span", { class: "ph" }, T["ph_" + phase] ?? phase), el("span", { class: "txt" }, url ? el("a", { href: url }, text) : text),
    el("span", { class: "q" }, T["q_" + q] ?? q)] };
}
function gateSource(g) {
  if (g.firstObserved) return T.ev_firstObserved;
  if (g.source === "pr-merge") return T.src_prMerge;
  return g.commit ? fmt("src_commit", { sha: g.commit.slice(0, 7) }) : "";
}
function evidenceLines(ev, c) {
  if (!ev) return [];
  const gate = (g, phase, label) => !ev.spec ? evLine(null, phase, label + " · " + T.ev_noSpec, "unknown", null, -1)
    : !g.at ? evLine(null, phase, label + " · " + T.ev_timeUnknown, "unknown", null, -1)
    : evLine(g.at, phase, label + " · " + gateSource(g), g.quality, g.url, 0);
  const out = [gate(ev.planned, "plan", T.ev_planned), gate(ev.specified, "spec", T.ev_specified)];
  for (const r of ev.reviews) {
    const text = r.counts ? fmt("ev_approved", { login: r.login, id: r.id ?? "?" })
      : r.state === "changes" ? fmt("ev_changes", { login: r.login }) : fmt("ev_review_" + r.why, { login: r.login });
    out.push(evLine(r.at, r.state === "changes" ? "human" : "review", text, r.at ? "source" : "unknown", r.url, 1));
  }
  if (ev.merged) out.push(evLine(ev.merged.at, "ship", fmt(ev.approved ? "ev_merged" : "ev_mergedUnproven", { pr: ev.merged.pr }), "source", ev.merged.url, 1));
  else if (ev.closedUnmerged) out.push(evLine(null, "ship", T.ev_closedUnmerged, "unknown", null, 1));
  // Auslieferung (#88): nur Releases und Deploys mit Beleg; nicht lesbar: unbekannt
  const dl = ev.merged && ev.delivery;
  if (dl && dl.state === "unknown") out.push(evLine(null, "ship", T.ev_deliveryUnknown, "unknown", null, 1));
  for (const r of (dl && dl.releases) || []) {
    out.push(evLine(r.at, "ship", fmt("ev_release", { tag: r.tag }) + " · " + T["ev_link_" + r.link], r.at ? "source" : "unknown", r.url, 1));
  }
  for (const x of (dl && dl.deploys) || []) {
    const result = x.result === "success" && x.successAt ? fmt("ev_deployOk", { time: clock(x.successAt) })
      : (T["dres_" + x.result] ?? x.result) + (x.successAt ? " · " + fmt("ev_deployWasOk", { time: clock(x.successAt) }) : "");
    const text = fmt("ev_deploy", { env: x.environment, result }) + " · " + T["ev_link_" + x.link];
    out.push(evLine(x.startedAt, "ship", text, x.startedAt ? "source" : "unknown", x.url, 1));
  }
  // Wartende Deploy-Freigabe für den Merge-Commit: aus dem Board, ohne eigene Abfrage
  for (const i of (c && ev.merged && ev.merged.commit ? c.items : [])) {
    if (i.kind !== "approval" || i.sha !== ev.merged.commit) continue;
    out.push(evLine(i.since, "human", fmt("ev_deployApproval", { env: i.environment, duration: i.since ? since(i.since) : "–" }), i.since ? "source" : "unknown", i.url, 1));
  }
  return out;
}
/** Stufen-Verlauf und Belege nach Zeit; ohne Zeit: Gates vor dem Beginn oben, alles andere unten */
function histRows(d, c) {
  const rows = [...evidenceLines(d.evidence, c), ...d.entries.map((e) => ({ at: e.at, rank: 0, nodes: stageLine(e) }))];
  const k = (r) => (r.at ? Date.parse(r.at) : r.rank < 0 ? -Infinity : Infinity);
  return rows.map((r, i) => [r, i]).sort((a, b) => k(a[0]) - k(b[0]) || a[1] - b[1]).map((x) => x[0].nodes);
}
function incompleteNode(d) {
  const inc = (d.evidence && d.evidence.incomplete) || [];
  return inc.length ? el("p", { class: "warn s" }, fmt("ev_incomplete", { what: inc.map((c) => T["inc_" + c] ?? c).join(", ") })) : null;
}

// ---------- Abhängigkeits-Updates von Bots (#79): eingeklappt im Kopf der Gruppe ----------
const openLists = new Set();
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
    el("a", { href: d.url }, "#" + d.number), el("span", { class: "fg" }, what),
    el("span", { class: "state" }, [T["level_" + d.level] ?? d.level, fmt("ago", { duration: since(d.since) }),
      checksText(d.checks) ?? T.depNoChecks, d.draft ? T.draft : null].filter(Boolean).join(" · ")),
    last && last.can.triage && !pending(d)
      ? el("button", { type: "button", "data-k": "triage:" + c.repo + "#" + d.number, onclick: () => requestTriage(c.repo, { pr: d.number }) }, T.triage) : null,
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
function textArea(d, placeholder, key) {
  return el("textarea", { maxlength: "2000", placeholder, "data-k": key + ":text", oninput: (ev) => { d.text = ev.target.value; } }, d.text);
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
      return el("label", { class: "opt" }, el("input", { type: "radio", name: key, value: letter, checked: d.option === letter || undefined, "data-k": key + ":" + letter,
        onchange: () => { d.option = letter; } }), " ", el("b", {}, letter), " " + o + (q.recommend === n + 1 ? " " + T.recommended : ""));
    }),
    textArea(d, opts.length ? T.act_noteOrOther : T.act_answerText, key),
    el("div", { class: "row" }, el("button", { type: "button", class: "primary", "data-k": key + ":send", onclick: send }, T.act_sendAnswer),
      opts.length && d.option ? el("button", { type: "button", onclick: () => { d.option = ""; load(); } }, T.act_clearOption) : null));
}
/** Änderungswunsch (Review) und neuer Versuch (Fehlschlag): Knopf, dann Text */
function textForm(repo, i, action, status, required) {
  const key = repo + "#" + i.number + ":" + action;
  const d = draftOf(key);
  if (!d.open) return el("button", { type: "button", "data-k": key, onclick: () => { d.open = true; if (last) renderDetail(last); } }, T["act_" + action]);
  const send = () => {
    if (required && !d.text.trim()) { alert(T.actEmptyText); return; }
    sendAction(key, { action, repo, issue: i.number, status, comment: i.comment, text: d.text.trim() || undefined });
  };
  return el("div", { class: "act-form" }, textArea(d, T["act_" + action + "Text"], key),
    el("div", { class: "row" }, el("button", { type: "button", class: "primary", "data-k": key + ":send", onclick: send }, T.act_send),
      el("button", { type: "button", onclick: () => { drafts.delete(key); load(); } }, T.act_cancel)));
}
const confirmButton = (label, question, payload, cls) => el("button", { type: "button", class: cls || null,
  "data-k": "confirm:" + payload.repo + ":" + payload.action + ":" + (payload.issue ?? payload.spec), onclick: () => {
  if (confirm(question)) sendAction(payload.repo + ":" + payload.action + ":" + (payload.issue ?? payload.spec), payload);
} }, label);
const releaseText = (i) => T["release_" + i.stage] ?? "";
/** Steuerelement einer Aktion ohne Formular (angehaltenes Issue, Incident, Voraussetzung, Spec übergeben) oder null */
function directControl(repo, i, cls) {
  if (i.kind === "hold") return confirmButton(T.act_release, fmt("confirmRelease", { n: i.number, reason: itemReason(i), next: releaseText(i) }),
    { action: "release", repo, issue: i.number, status: i.stage, hold: i.hold }, cls);
  if (i.kind === "incident" && i.number && !i.handed) return confirmButton(T.act_incident, fmt("confirmIncident", { n: i.number }), { action: "incident", repo, issue: i.number }, cls);
  if (i.kind === "todo" && i.issue && !i.secret) return confirmButton(T.act_confirm, fmt("confirmTodo", { item: i.title, n: i.issue.number }),
    { action: "confirm", repo, issue: i.issue.number, status: "question", comment: i.issue.comment, spec: i.spec, item: i.title }, cls);
  if (i.kind === "spec" && i.spec) return confirmButton(T.act_handover, fmt("confirmHandover", { spec: i.spec }), { action: "handover", repo, spec: i.spec }, cls);
  return null;
}
/** Steuerelemente und Stand einer Aktion an einem Eintrag. Ohne Recht (can.act) nur der Stand, keine Knöpfe. */
function actNode(repo, i) {
  let control = null;
  const pending = i.act && i.act.status === "queued";
  if (canAct() && !pending) {
    if (i.kind === "question" && i.comment) control = answerForm(repo, i);
    else if (i.kind === "review" && i.comment && i.pr) control = textForm(repo, i, "change", "review", true);
    else if (i.kind === "failed" && i.comment) control = textForm(repo, i, "retry", "failed", false);
    // Incident übergeben (i.kind === "incident" && i.number && !i.handed), Voraussetzung bestätigen, Spec übergeben
    else control = directControl(repo, i, "primary");
  }
  const state = actStateNode(i.act);
  return control || state ? el("div", { class: "act" }, state, control) : null;
}
/** Ergebnisse von Aktionen, deren Eintrag das Board nicht mehr zeigt */
function actNotesNode(c) {
  if (!c.actions || !c.actions.length) return null;
  return el("div", { class: "banner" }, c.actions.map((n) => el("div", {}, fmt("actNote", { action: T["actName_" + n.action] ?? n.action, target: n.target }), " ", actStateNode(n.view))));
}

// ---------- Gesundheit (#51) ----------
const CHECK_CLASS = { up: "ok", late: "warn", down: "bad", paused: "muted", never: "muted", unknown: "warn" };
function checkNode(c) {
  return el("span", { class: "check" }, el("span", { class: CHECK_CLASS[c.state] ?? "" }, "● "), el("span", { class: "fg" }, c.name), " ",
    el("span", { class: CHECK_CLASS[c.state] ?? "" }, T["check_" + c.state] ?? c.state),
    c.lastPing ? el("span", { class: "muted" }, " (" + fmt("lastPing", { duration: duration(c.lastPing) }) + ")") : null);
}
function pipelinesNode(p) {
  const latest = p.latest ? (p.outdated ? fmt("pipelinesLatest", { latest: p.latest }) : T.pipelinesCurrent) : T.pipelinesLatestUnknown;
  return el("span", { class: p.outdated ? "warn" : "" }, fmt("pipelines", { versions: p.versions.join(", ") || "–" }), " · ", latest,
    p.unknown ? el("span", { class: "muted" }, " · " + fmt("pipelinesRefs", { refs: p.unknown.join(", ") })) : null,
    p.bump ? [" · ", el("a", { href: p.bump.url }, fmt("bumpPr", { n: p.bump.number }))] : null);
}
function renderUnassigned(h) {
  const ch = h && h.checks;
  const tile = document.getElementById("unassigned");
  const stale = ch && ch.at && Date.now() - Date.parse(ch.at) > 10 * 60000;
  tile.hidden = !ch || (!ch.error && !stale && !ch.unassigned.length);
  if (tile.hidden) return;
  fill("unassigned",
    ch.error ? el("p", { class: "warn" }, fmt("checksError", { error: ch.error, time: time(ch.at) })) : stale ? el("p", { class: "warn" }, fmt("checksStale", { time: time(ch.at) })) : null,
    ch.unassigned.length ? el("div", {}, el("b", {}, T.checksUnassigned + ": "),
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

// ---------- Repos: Einrichtung, anbinden, pausieren, abhängen (#49) ----------
// Die Seite schreibt nichts selbst: POST /api/repos startet add-repo.sh bzw. repo-control.sh als eigene Unit; die
// Ausgabe steht wie beim Rollout unter der Statusleiste.
const openSetups = new Set();
const SETUP_CLASS = { ok: "ok", open: "warn", na: "muted", unknown: "bad" };
/** Checkliste der Einrichtung, eingeklappt; offen bleibt sie über das Neuladen */
function setupNode(c) {
  const s = c.setup;
  if (!s) return null;
  const open = s.items.filter((i) => i.state === "open" || i.state === "unknown").length;
  return el("details", { class: "setup", open: openSetups.has(c.repo) || undefined,
      ontoggle: (ev) => { if (ev.target.open) openSetups.add(c.repo); else openSetups.delete(c.repo); } },
    el("summary", { class: s.complete ? "ok" : "warn" }, setupText(c)),
    el("ul", {}, s.items.map((i) => el("li", { class: SETUP_CLASS[i.state] ?? "" },
      (T["setup_" + i.key] ?? i.key) + ": " + (T["setupState_" + i.state] ?? i.state),
      i.detail ? " · " + (T["setupDetail_" + i.detail] ?? i.detail) : "",
      i.state !== "ok" && i.state !== "na" && i.fix ? " · " + T["setupFix_" + i.fix] : "",
      i.state !== "ok" && i.state !== "na" && i.command ? [" ", el("code", {}, i.command)] : null))),
    el("div", { class: "muted" }, fmt("setupMode", { mode: T["mode_" + s.mode] ?? s.mode })));
}
const setupText = (c) => !c.setup ? T.repos : c.setup.complete ? T.setupComplete
  : fmt("setupOpen", { n: c.setup.items.filter((i) => i.state === "open" || i.state === "unknown").length });
/** Im Kopf der Gruppe: Stand der Einrichtung als Knopf, der die Repo-Verwaltung öffnet */
function setupButton(c) {
  return el("button", { type: "button", class: "setup-btn " + (!c.setup ? "" : c.setup.complete ? "ok" : "warn"), "data-k": "setup:" + c.repo,
    "aria-haspopup": "dialog", onclick: (ev) => openDrill("watched", ev.currentTarget) }, setupText(c));
}
/** Eine Zeile je beobachtetem Repo: Name, Zustand, Aktionen, Checkliste */
function executionNotice(c) {
  return c.execution ? el("span", { class: c.execution === "held" ? "warn" : "muted" },
    c.execution === "held" ? T.executionHeld : c.execution === "observed" ? T.executionObserved : T.executionLegacy) : null;
}
function repoItem(s, c) {
  const state = c.error ? ["bad", T.repoState_error] : c.paused ? ["warn", T.repoState_paused] : ["ok", T.repoState_active];
  return el("div", { class: "repo-item" },
    el("div", { class: "row" }, el("b", {}, c.url ? el("a", { href: c.url }, c.repo) : c.repo), el("span", { class: state[0] }, "● " + state[1]),
      c.paused ? el("span", { class: "muted" }, fmt("repoPaused", { login: c.paused.by ?? "?", time: time(c.paused.at) })) : null),
    c.error ? el("div", { class: "bad s" }, fmt("repoError", { error: c.error })) : null,
    executionNotice(c), repoActionsNode(c),
    setupNode(c));
}
function renderRepoList(s) {
  const cards = new Map(s.board.repos.map((c) => [c.repo, c]));
  const list = s.repos.map((r) => cards.get(r) ?? { repo: r, url: "https://github.com/" + r, setup: null, paused: null, incidentProjects: [] });
  fill("repolist", el("div", { class: "muted" }, fmt("reposWatched", { n: s.repos.length })),
    list.length ? list.map((c) => repoItem(s, c)) : el("p", { class: "muted" }, T.noRepos));
}
async function repoPost(action, repo) {
  const data = await post("/api/repos", { action, repo });
  if (!data) return;
  if (data.result) alert(T["repoResult_" + data.result] ?? data.result);
  load();
}
function repoActionsNode(c) {
  const can = !!(last && last.can && last.can.repos);
  const btn = (action, label, question) => el("button", { type: "button", disabled: !can, "data-k": "repo:" + action + ":" + c.repo,
    onclick: () => { if (confirm(question)) repoPost(action, c.repo); } }, label);
  const mapped = c.incidentProjects && c.incidentProjects.length ? "\\n\\n" + fmt("detachIncidents", { projects: c.incidentProjects.join(", ") }) : "";
  return el("div", { class: "row" },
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
        el("button", { type: "button", class: "primary", disabled: !can || !attachChoice, "data-k": "attach",
          onclick: () => { if (attachChoice && confirm(fmt("confirmAttach", { repo: attachChoice }))) repoPost("attach", attachChoice); } }, T.repoAttach))
        : el("p", { class: "muted" }, T.noAttachable),
      el("div", { class: "muted" }, fmt("attachOwners", { owners: attachList.owners.join(", ") || "–" })),
      attachList.errors.map((e) => el("div", { class: "bad" }, e.owner + ": " + e.error)));
  }
  fill("attach",
    el("div", { class: "row" }, el("button", { type: "button", disabled: attachLoading, "data-k": "attach-show", onclick: loadAttachable },
      attachLoading ? T.attachLoading : attachList ? T.attachReload : T.attachShow)),
    form,
    el("div", { class: "muted s" }, T.reposHint));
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
/** Backups (#113): last verified copy, open work, alerts; a running build that waits is not an alert */
function backupNode(b) {
  if (!b || !b.enabled) return el("div", { class: "muted" }, T.backupOff);
  if (b.unreadable) return el("div", { class: "bad" }, T.backupUnreadable);
  return el("div", { class: b.alerts.length ? "bad" : "" },
    el("div", {}, b.latestVerified ? fmt("backupVerified", { time: time(b.latestVerified), n: b.pending }) : fmt("backupNone", { n: b.pending })),
    b.alerts.length ? el("ul", {}, b.alerts.map((a) => el("li", {}, a))) : null,
    b.deferred ? el("div", { class: "muted" }, fmt("backupDeferred", { n: b.deferred })) : null,
    b.heartbeat ? null : el("div", { class: "muted" }, T.backupNoHeartbeat));
}
function renderState(s) {
  const hb = s.heartbeat;
  fill("state",
    el("div", { class: s.limitUntil ? "warn" : "muted" }, s.limitUntil ? fmt("limitPaused", { time: time(s.limitUntil) }) : T.limitNone),
    s.holdUntil ? el("div", { class: "warn" }, fmt("held", { time: time(s.holdUntil) })) : null,
    el("div", { class: !hb.configured ? "muted" : hb.ok === false ? "bad" : "" },
      !hb.configured ? T.heartbeatOff : !hb.at ? T.heartbeatNone : fmt(hb.ok ? "heartbeatOk" : "heartbeatFailed", { time: time(hb.at) })),
    backupNode(s.backup),
    el("div", { class: "muted" }, s.incidents ? T.incidentsOn : T.incidentsOff),
    projectBoardNode(s.projectBoard),
    el("h3", {}, T.previews),
    s.previews.length ? el("ul", {}, s.previews.map((p) => el("li", {}, el("a", { href: p.link }, p.repo + "#" + p.issue))))
      : el("p", { class: "muted" }, T.noPreviews));
}

// ---------- Statusleiste: Runner, Plätze, Zähler, Version, Aktionen ----------
let actionSource = null;
function blockedText(s) {
  const a = s.action;
  if (a && !a.result) return T.blockedBusy;
  if (s.dockerError) return T.blockedDocker;
  if (s.runs.length || s.improve || (s.triage ?? []).length) {
    const n = s.runs.length + (s.improve ? 1 : 0) + (s.triage ?? []).length;
    return fmt("blockedRuns", { n, list: s.runs.map((r) => r.repo + "#" + r.issue + " " + (T["phase_" + r.phase] ?? r.phase))
      .concat(s.improve ? [T.improveRun] : []).concat((s.triage ?? []).map((t) => fmt("triageRun", { repo: t.repo }))).join(", ") });
  }
  return null;
}
function cell(cls, label, value, title) {
  return el("div", { class: "cell " + cls, title: title || null }, el("div", { class: "lbl" }, label), el("div", { class: "val" }, value));
}
function renderBar(s, counts) {
  const r = s.runner, v = s.version;
  document.getElementById("bar-version").textContent = v.current ?? v.running ?? T.unknown;
  document.getElementById("bar-brand").title = fmt("updated", { time: new Date().toLocaleTimeString(LANG) });
  const rc = r.health === "running" ? (staleTick(r) ? "warn" : "ok") : r.health === "restarting" ? "warn" : "bad";
  const tick = r.tickAt ? fmt("sb_tick", { duration: duration(r.tickAt) }) : T.noTick;
  const runner = el("div", { class: "cell", title: [tick, r.since ? fmt("since", { time: time(r.since) }) : null, staleTick(r) ? T.staleTick : null].filter(Boolean).join(" · ") },
    el("div", { class: "lbl" }, T.runner), el("div", { class: "val" }, el("span", { class: "dot " + rc, "aria-hidden": "true" }), T["health_" + r.health] ?? r.health));
  // Läufe für Issues, Verbesserungs- und Triage-Läufe belegen Plätze; Warten auf CI und Vorschauen nicht
  const used = s.dockerError ? null : s.runs.length + (s.improve ? 1 : 0) + (s.triage ?? []).length;
  const total = s.slots ?? null;
  const slots = el("div", { class: "cell" }, el("div", { class: "lbl" }, T.sb_slots),
    el("div", { class: "val" }, used === null || total === null ? T.unknown : used + " / " + total,
      used !== null && total ? el("span", { class: "slots", role: "img", "aria-label": fmt("sb_slotsAria", { used, total }) },
        Array.from({ length: Math.max(total, used) }, (_, n) => el("span", { class: n < used ? "on" : "" }))) : null));
  const partial = counts.unreachable.length ? fmt("sb_partial", { repos: counts.unreachable.join(", ") }) : null;
  const shown = (n) => (counts.unreachable.length && (n === 0 || counts.unreachable.length === s.board.repos.length) ? T.unknown : String(n) + (counts.unreachable.length ? "+" : ""));
  const needs = cell("needs", T.sb_needs, shown(counts.needs), partial);
  const prereq = cell("prereq", T.sb_prereq, shown(counts.prereq), partial);
  const blocked = blockedText(s);
  const action = (kind, label, question, primary) => el("span", { title: !s.can[kind] && blocked ? blocked : null },
    el("button", { type: "button", class: primary ? "primary" : "", disabled: !s.can[kind], "data-k": "op:" + kind,
      onclick: async () => { if (confirm(question()) && await post("/api/action/" + kind)) load(); } }, label));
  // Weg zurück: Was nicht umkehrbar ist, steht in der Rückfrage und unter System → Version
  const backQuestion = () => {
    const b = last?.version?.back ?? v.back;
    if (!b) return T.noPrevious;
    const warn = b.notReversible.map((n) => fmt("notReversibleIn", { version: n.tag }) + (n.text ? "\\n" + n.text : "")).join("\\n\\n");
    const unknown = b.unknown.length ? fmt("backUnknown", { versions: b.unknown.join(", ") }) + "\\n\\n" : "";
    return (warn ? T.backWarning + "\\n\\n" + warn + "\\n\\n" : "") + unknown + fmt("confirmBack", { from: v.current ?? v.running ?? "?", to: b.target });
  };
  const ops = el("div", { class: "cell ops", role: "group", "aria-label": T.sb_actions },
    action("rollout", v.latest ? fmt("rolloutTo", { version: v.latest.tag }) : T.rollout,
      () => v.latest ? fmt("confirmRolloutTo", { version: v.latest.tag }) : T.confirmRollout, true),
    v.back ? action("back", fmt("backTo", { version: v.back.target }), backQuestion) : null,
    action("restart", T.restart, () => T.confirmRestart),
    el("button", { type: "button", disabled: !s.can.improve, title: s.can.improve ? null : s.improvementHeld ? T.executionHeld : T.noFactoryRepo, "data-k": "op:improve",
      onclick: async () => { if (await post("/api/action/improve")) alert(T.improveRequested); } }, T.improve));
  if (s.scheduleHeld) ops.append(el("span", { class: "warn s" }, T.scheduleHeld));
  document.getElementById("bar-live").replaceChildren(runner, slots, needs, prereq, ops);
}
/** Streifen unter der Leiste: Konfigurationsfehler, Docker, laufende bzw. letzte Aktion mit Ausgabe */
let actionOpen = null;
function renderStrips(s) {
  const r = s.runner, a = s.action;
  const busy = a && !a.result;
  let status = null;
  if (a) {
    const vars = { action: (T["action_" + a.kind] ?? a.kind) + (a.repo ? " " + a.repo : ""), time: time(a.endedAt ?? a.startedAt), login: a.login, code: a.exitCode ?? "?" };
    const versions = (a.kind === "rollout" || a.kind === "back") && (a.from || a.to || a.installed)
      ? " · " + fmt("actionVersions", { from: a.from ?? "?", to: a.installed ?? a.to ?? "?" }) : "";
    const open = busy || actionOpen === a.id;
    status = el("details", { open: open || undefined, ontoggle: (ev) => { actionOpen = ev.target.open ? a.id : null; if (ev.target.open) openActionLog(); } },
      el("summary", { class: busy ? "warn" : a.result === "success" ? "ok" : "bad" }, T.lastAction + ": " + (busy ? fmt("actionRunning", vars) : fmt("action_" + a.result, vars)) + versions),
      el("pre", { class: "output", id: "action-output" }));
  }
  const f = document.activeElement;
  if (f && f.closest && f.closest("#strips summary")) { if (busy) openActionLog(); return; }
  document.getElementById("strips").replaceChildren(...[
    r.configError ? el("div", { class: "banner bad" }, el("div", {}, r.configError.error),
      r.configError.fix ? el("div", {}, T.fix + ": ", el("code", {}, r.configError.fix)) : null) : null,
    staleTick(r) ? el("p", { class: "banner warn" }, T.staleTick) : null,
    status].filter(Boolean));
  if (busy || actionOpen === (a && a.id)) openActionLog();
}
/** Ausgabe der laufenden bzw. letzten Aktion. Nach einem Rollout startet auch dieser Dienst neu: dann neu verbinden. */
let actionLogId = null;
let actionText = "";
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

// ---------- Suche ----------
const search = document.getElementById("search");
const words = () => search.value.trim().toLowerCase().split(/\\s+/).filter(Boolean);
const matches = (q, hay) => q.every((w) => hay.includes(w));
search.addEventListener("input", () => { if (last) render(last); });
search.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { search.value = ""; if (last) render(last); } });
document.addEventListener("keydown", (ev) => {
  if (ev.key !== "/" || ev.ctrlKey || ev.metaKey || ev.altKey || dlg.open) return;
  const t = ev.target;
  if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
  ev.preventDefault(); search.focus(); search.select();
});

// ---------- Filter nach Statusgruppe (Feedback zu v0.2.0): geschlossen aus, geplant und aktiv an; bleibt in localStorage ----------
const GROUPS = ["closed", "planned", "active"];
let groupsOn = new Set(["planned", "active"]);
try { const g = JSON.parse(store.get("sf-groups") || "null"); if (Array.isArray(g)) groupsOn = new Set(g.filter((x) => GROUPS.includes(x))); } catch {}
/** Zeilen nach Suche (keep) und Gruppen (on); die gewählte Zeile bleibt sichtbar. hidden: Treffer der Suche je ausgeblendeter Gruppe. */
function filterLanes(lanes, keep, on, selKey) {
  const shown = [], hidden = { closed: 0, planned: 0, active: 0 };
  for (const l of lanes) {
    if (!keep(l)) continue;
    const g = GROUPS.includes(l.group) ? l.group : "active";
    if (on.has(g) || l.key === selKey) shown.push(l); else hidden[g]++;
  }
  return { shown, hidden };
}
function setGroup(g, on) {
  if (on) groupsOn.add(g); else groupsOn.delete(g);
  store.set("sf-groups", JSON.stringify(GROUPS.filter((x) => groupsOn.has(x))));
  for (const b of document.querySelectorAll("[data-group]")) b.checked = groupsOn.has(b.getAttribute("data-group"));
  if (last) render(last);
}
for (const b of document.querySelectorAll("[data-group]")) {
  b.checked = groupsOn.has(b.getAttribute("data-group"));
  b.addEventListener("change", () => setGroup(b.getAttribute("data-group"), b.checked));
}
function renderHidden(hidden) {
  keepFocus(() => document.getElementById("grp-hidden").replaceChildren(...GROUPS.filter((g) => !groupsOn.has(g)).map((g) =>
    el("p", {}, fmt("grpHidden_" + g, { n: hidden[g] }),
      el("button", { type: "button", "data-k": "grp-show:" + g, onclick: () => setGroup(g, true) }, T.grpShow + ": " + T["grp_" + g])))));
}

// ---------- Zeilen der Zeitleiste ----------
const WINDOWS = [6, 12, 24, 72, 144];
let windowH = WINDOWS.includes(Number(store.get("sf-window"))) ? Number(store.get("sf-window")) : 6;
let sel = null;
const laneId = (l) => (l.kind === "spec" ? l.spec : "#" + l.number);
const laneTitle = (l) => (l.kind === "spec" && l.title.startsWith(l.spec + " ") ? l.title.slice(l.spec.length + 1) : l.title);
function progressText(p) {
  const parts = [];
  if (p.status === "waiting") parts.push(p.needs && p.needs.length ? fmt("prog_waiting", { needs: p.needs.map((n) => "#" + n).join(", ") }) : T.prog_waitingNone);
  else parts.push(T["prog_" + p.status] ?? p.status);
  if (p.step) parts.push(fmt("stepLine", { step: p.step }));
  if (!p.run && p.ci) parts.push(T.waitingCi);
  else if (!p.run && ["checking", "working", "accepting"].includes(p.status)) parts.push(T.queuedSlot);
  if (p.run) parts.push(fmt("runLine", { n: p.run.n, duration: duration(p.run.startedAt) }));
  return parts.join(", ");
}
function laneStatus(l) {
  if (l.kind === "spec") return T.status_spec;
  if (l.status === "done") return T.status_done;
  if (ATTN.has(l.status)) return T["kind_" + l.status] ?? l.status;
  return progressText(l);
}
function lanePhase(l) {
  if (l.kind === "spec") return "spec";
  if (l.status === "done") return "ship";
  const head = l.marks.find((m) => m.type === "head");
  return head ? head.phase : "wait";
}
const laneHay = (repo, l) => [repo, laneId(l), l.title, laneStatus(l), (l.needs ?? []).map((n) => "#" + n).join(" ")].join(" ").toLowerCase();
function itemOf(c, l) {
  return c.items.find((i) => (l.kind === "spec" ? i.kind === "spec" && i.spec === l.spec : ATTN.has(i.kind) && i.number === l.number)) ?? null;
}
function select(key) {
  sel = sel === key ? null : key;
  if (last) render(last);
  if (sel) { const d = document.getElementById("detail"); if (!d.hidden) d.scrollIntoView({ block: "nearest" }); }
}
function trackNodes(l, now, width) {
  const W = windowH * 3600000, start = now - W;
  const pos = (t) => Math.max(0, Math.min(100, ((t - start) / W) * 100));
  const out = [];
  let clipped = null;
  for (const s of l.segs) {
    if (s.to <= start) continue;
    if (s.from < start && !clipped) clipped = s;
    const a = pos(s.from), b = pos(s.to);
    if (b <= a) continue;
    out.push(el("span", { class: "sg p-" + s.phase, style: { left: a + "%", width: b - a + "%" } }));
  }
  for (const p of visibleMarks(l.marks.filter((m) => m.at >= start).map((m) => ({ m, x: pos(m.at) })), width ? (TRI_NEAR_PX / width) * 100 : 1.5))
    out.push(el("span", { class: "mk mk-" + p.m.type, style: { left: p.x + "%", "--c": "var(--" + p.m.phase + ")" } }));
  // Eine Wartezeit, die vor dem Fenster begann, nennt ihre ganze Länge
  if (clipped) out.push(el("span", { class: "clip" }, "‹ " + span(Math.min(clipped.to, now) - clipped.from)));
  return out;
}
/** Wo ein Dreieck steht, kein Kreis an derselben Stelle: keiner, der es berühren würde (näher als TRI_NEAR_PX Pixel) */
const TRI_NEAR_PX = 16;
function visibleMarks(ps, near) {
  const tris = ps.filter((p) => p.m.type === "tri").map((p) => p.x);
  return ps.filter((p) => p.m.type === "tri" || !tris.some((x) => Math.abs(x - p.x) < near));
}
const rowNodes = new Map();
function rowNode(l, now) {
  let r = rowNodes.get(l.key);
  if (!r) {
    const btn = el("button", { type: "button", class: "lane-btn", "data-k": "row:" + l.key, onclick: () => select(l.key) });
    const track = el("div", { class: "trk", "aria-hidden": "true" });
    r = { wrap: el("div", { class: "lane grid2" }, btn, track), btn, track };
    rowNodes.set(l.key, r);
  }
  const st = laneStatus(l), id = laneId(l), title = laneTitle(l), on = sel === l.key;
  r.wrap.classList.toggle("sel", on);
  r.btn.setAttribute("aria-pressed", on ? "true" : "false");
  r.btn.setAttribute("aria-label", fmt("rowAria", { id, title, status: st, duration: since(l.since) }));
  r.btn.replaceChildren(icon(l.kind === "spec" ? "S" : STATUS_GLYPH[l.status] ?? "·", lanePhase(l), st), el("span", { class: "mono" }, id), el("span", { class: "ttl" }, title));
  r.track.replaceChildren(...trackNodes(l, now, r.track.clientWidth));
  return r.wrap;
}
function sync(parent, nodes) {
  const cur = parent.children;
  if (cur.length === nodes.length && nodes.every((n, i) => cur[i] === n)) return;
  parent.replaceChildren(...nodes);
}
const groupNodes = new Map();
function groupHead(c, open, n) {
  const checks = c.checks ?? [];
  const forced = open && folded.has(c.repo);
  const fold = el("button", { type: "button", class: "fold", "data-k": "fold:" + c.repo, "aria-expanded": open ? "true" : "false",
    "aria-label": fmt(open ? "foldRepo" : "unfoldRepo", { repo: c.repo }), title: forced ? T.foldForced : fmt(open ? "foldRepo" : "unfoldRepo", { repo: c.repo }),
    onclick: () => setFolded([c.repo], !folded.has(c.repo)) }, open ? "▾" : "▸");
  return [el("div", {}, fold, el("b", {}, el("a", { href: c.url }, c.repo)), open ? null : el("span", { class: "fcount" }, " · " + fmt("foldCount", { n }))),
    el("div", { class: "facts" },
      c.deploys.map(deployNode),
      c.grafana ? el("a", { href: c.grafana }, T.grafana) : null,
      checks.length ? el("span", {}, T.checks + ": ", checks.map(checkNode)) : null,
      executionNotice(c), c.pipelines ? pipelinesNode(c.pipelines) : null,
      depsNode(c), setupButton(c),
      !c.lanes || !c.lanes.length ? el("span", {}, T.nothingOpen) : null,
      c.paused ? el("p", { class: "banner warn" }, fmt("repoPaused", { login: c.paused.by ?? "?", time: time(c.paused.at) })) : null,
      c.error ? el("p", { class: "banner bad" }, fmt("repoError", { error: c.error })) : null,
      actNotesNode(c))];
}
// ---------- Reihenfolge der Repos (Name oder letzte Aktivität) und eingeklappte Repos (nur im aktuellen Dokument) ----------
let repoOrder = store.get("sf-order") === "activity" ? "activity" : "name";
const folded = new Set();
/**
 * Letzte Aktivität eines Repos aus dem, was der Status schon enthält (keine Abfrage): jüngster Statuswechsel, Lauf oder
 * Gate seiner Zeilen (Beginn einer Spanne, Marken außer "jetzt", Label-Wechsel, Start des laufenden Laufs), sonst der
 * jüngste Eintrag seiner Karte. Nichts bekannt: 0.
 */
function repoActivity(c, now) {
  let t = 0;
  const see = (x) => { const v = typeof x === "number" ? x : Date.parse(x ?? ""); if (Number.isFinite(v) && v <= now && v > t) t = v; };
  for (const l of c.lanes ?? []) {
    for (const s of l.segs ?? []) see(s.from);
    for (const m of l.marks ?? []) if (m.type !== "head") see(m.at);
    see(l.since); if (l.run) see(l.run.startedAt);
  }
  if (!t) for (const i of c.items ?? []) see(i.since);
  return t;
}
/** Repos nach Name, oder nach letzter Aktivität (jüngste oben, bei Gleichstand nach Name). Hängt nur an den Daten: stabil. */
function orderRepos(repos, mode, now) {
  const name = (a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0);
  if (mode !== "activity") return [...repos].sort(name);
  const act = new Map(repos.map((c) => [c.repo, repoActivity(c, now)]));
  return [...repos].sort((a, b) => act.get(b.repo) - act.get(a.repo) || name(a, b));
}
/** Offen, wenn nicht eingeklappt, oder solange es die gewählte Zeile oder einen Treffer der Suche enthält */
function groupOpen(repo, foldedSet, hasSel, searching, matches) {
  return !foldedSet.has(repo) || hasSel || (searching && matches > 0);
}
function setOrder(v) { repoOrder = v === "activity" ? "activity" : "name"; store.set("sf-order", repoOrder); if (last) render(last); }
function setFolded(repos, on) {
  for (const r of repos) if (on) folded.add(r); else folded.delete(r);
  if (last) render(last);
}
const orderSel = document.getElementById("order");
orderSel.value = repoOrder;
orderSel.addEventListener("change", () => setOrder(orderSel.value));
function renderFoldAll(s) {
  const repos = s.board.repos.map((c) => c.repo);
  const all = repos.length > 0 && repos.every((r) => folded.has(r));
  const b = document.getElementById("fold-all");
  b.hidden = !repos.length;
  b.textContent = all ? T.unfoldAll : T.foldAll;
  b.setAttribute("aria-pressed", all ? "true" : "false");
  b.onclick = () => setFolded(repos, !all);
}

let visibleLanes = new Set();
function renderGroups(s, q) {
  const now = Date.parse(s.now) || Date.now();
  const used = new Set();
  visibleLanes = new Set();
  const hidden = { closed: 0, planned: 0, active: 0 };
  renderFoldAll(s);
  const groups = orderRepos(s.board.repos, repoOrder, now).map((c) => {
    let g = groupNodes.get(c.repo);
    if (!g) {
      const head = el("div", { class: "ghead grid2" }), rows = el("div", {});
      g = { wrap: el("div", { class: "group" }, head, rows), head, rows };
      groupNodes.set(c.repo, g);
    }
    const f = filterLanes(c.lanes ?? [], (l) => !q.length || matches(q, laneHay(c.repo, l)), groupsOn, sel);
    for (const g of GROUPS) hidden[g] += f.hidden[g];
    const open = groupOpen(c.repo, folded, f.shown.some((l) => l.key === sel), q.length > 0, f.shown.length);
    const lanes = open ? f.shown : [];
    g.head.replaceChildren(...groupHead(c, open, f.shown.length));
    g.rows.hidden = !open;
    sync(g.rows, lanes.map((l) => { used.add(l.key); visibleLanes.add(l.key); return rowNode(l, now); }));
    for (const l of open ? [] : f.shown) used.add(l.key);
    g.wrap.hidden = q.length > 0 && !lanes.length;
    return g.wrap;
  });
  sync(document.getElementById("groups"), groups);
  for (const k of [...rowNodes.keys()]) if (!used.has(k)) rowNodes.delete(k);
  renderHidden(hidden);
  return visibleLanes.size;
}
function renderAxis(s) {
  const now = Date.parse(s.now) || Date.now();
  const W = windowH * 3600000, start = now - W, step = { 6: 1, 12: 2, 24: 4, 72: 12, 144: 24 }[windowH];
  const ticks = [];
  const d = new Date(start); d.setMinutes(0, 0, 0); d.setHours(d.getHours() + 1);
  for (; d.getTime() < now - W * 0.08; d.setHours(d.getHours() + 1)) {
    if (d.getHours() % step) continue;
    const label = windowH > 24 ? d.toLocaleString(LANG, { weekday: "short", hour: "2-digit", minute: "2-digit" }) : d.toLocaleTimeString(LANG, { hour: "2-digit", minute: "2-digit" });
    ticks.push(el("span", { class: "tick", style: { left: ((d.getTime() - start) / W) * 100 + "%" } }, label));
  }
  // Die Zeitzone steht nur einmal: am rechten Rand beim "jetzt"
  const zone = new Intl.DateTimeFormat(LANG, { hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(new Date(now));
  ticks.push(el("span", { class: "tick now", style: { left: "100%" } }, fmt("nowAt", { time: zone })));
  document.getElementById("axis").replaceChildren(...ticks);
}
function renderWindows() {
  keepFocus(() => document.getElementById("windows").replaceChildren(...WINDOWS.map((n) => el("button", { type: "button", "aria-pressed": n === windowH ? "true" : "false",
    "data-k": "win:" + n, onclick: () => { windowH = n; store.set("sf-window", String(n)); renderWindows(); if (last) render(last); } }, fmt("windowHours", { n })))));
}
function renderLegend() {
  document.getElementById("legend").replaceChildren(...["plan", "spec", "clar", "build", "accept", "review", "human", "wait", "fail", "ship", "unknown"]
    .map((p) => el("span", {}, el("span", { class: "sw p-" + p, "aria-hidden": "true" }), T["ph_" + p])));
}

// ---------- Wartet auf dich: Karten, die nächste rückt nach ----------
/** Einträge, die eine Handlung von dir brauchen; was der Runner als erledigt bestätigt hat, verlässt die Reihe */
function queueItems(s) {
  const out = [];
  for (const c of s.board.repos) for (const i of c.items) {
    if (i.act && i.act.status === "done") continue;
    const lane = (c.lanes ?? []).find((l) => (i.kind === "spec" ? l.kind === "spec" && l.spec === i.spec : ATTN.has(i.kind) && l.number === i.number && l.kind === "issue"));
    const key = lane ? lane.key : c.repo + ":" + i.kind + ":" + (i.number ?? i.environment ?? i.spec ?? "") + ":" + i.title;
    out.push({ c, i, lane, key });
  }
  return out.sort((a, b) => (a.i.since && b.i.since ? Date.parse(a.i.since) - Date.parse(b.i.since) : a.i.since ? -1 : b.i.since ? 1 : 0));
}
const itemRef = (x) => x.c.repo + (x.i.kind === "spec" ? " " + x.i.spec : x.i.kind === "approval" ? " " + x.i.environment : x.i.number ? "#" + x.i.number : "");
const itemTitle = (x) => (x.lane ? laneTitle(x.lane) : x.i.kind === "todo" && !x.i.secret ? x.i.title : x.i.title);
const itemHay = (x) => [itemRef(x), x.i.spec ?? "", itemTitle(x), kindText(x.i), itemReason(x.i), x.lane ? laneStatus(x.lane) : ""].join(" ").toLowerCase();
function cardContent(x) {
  const i = x.i;
  const [g, ph] = KIND_GLYPH[i.kind] ?? ["·", "wait"];
  const pick = () => select(x.lane.key);
  let go;
  if (x.lane) go = el("button", { type: "button", "data-k": "go:" + x.key, onclick: () => { if (sel !== x.lane.key) pick(); else document.getElementById("detail").scrollIntoView({ block: "nearest" }); } }, T["cta_" + i.kind] ?? T.cta_open);
  else go = (canAct() && !(i.act && i.act.status === "queued") ? directControl(x.c.repo, i) : null)
    ?? el("a", { href: i.url }, i.kind === "approval" ? T.cta_approval : i.kind === "pr" ? T.cta_pr : T.cta_open);
  const queued = i.act && i.act.status === "queued";
  const failed = i.act && i.act.status !== "queued" && i.act.status !== "done";
  return [el("div", { class: "top" }, icon(g, ph, kindText(i)), el("b", {}, kindText(i)), el("span", { class: "muted" }, "· " + since(i.since))),
    x.lane ? el("button", { type: "button", class: "what", "data-k": "card:" + x.key, onclick: pick }, el("span", { class: "mono muted" }, itemRef(x)), " ", itemTitle(x))
      : el("div", { class: "what" }, el("span", { class: "mono muted" }, itemRef(x)), " ", itemTitle(x)),
    el("div", { class: "why" }, itemReason(i)),
    el("div", { class: "go" }, go, queued ? el("span", { class: "muted" }, T.requested) : failed ? actStateNode(i.act) : null)];
}
const cardNodes = new Map();
let queueDrawn = false;
/** Während Karten kommen oder gehen: Höhe der Reihe festhalten (nur nach oben offen), keine Scrollleiste, die es davor nicht gab */
let queueSettle = null;
function holdQueue(box) {
  if (!box.classList.contains("moving")) {
    box.style.minHeight = box.offsetHeight + "px";
    box.classList.toggle("noscroll", box.scrollWidth <= box.clientWidth);
    box.classList.add("moving");
  }
  clearTimeout(queueSettle);
  queueSettle = setTimeout(() => { box.classList.remove("moving", "noscroll"); box.style.minHeight = ""; }, 500);
}
function renderQueue(items, q) {
  const box = document.getElementById("queue");
  const present = new Set(items.map((x) => x.key));
  const shown = items.filter((x) => !q.length || matches(q, itemHay(x)));
  const nodes = [];
  for (const x of shown) {
    let n = cardNodes.get(x.key);
    if (!n) { n = el("div", { class: "qcard" + (queueDrawn && !reducedMotion.matches ? " entering" : ""), role: "listitem" }); cardNodes.set(x.key, n); }
    n.replaceChildren(...cardContent(x));
    n.classList.toggle("picked", !!x.lane && sel === x.lane.key);
    nodes.push(n);
  }
  // Erledigt (oder vom Runner bestätigt): Karte blendet aus, klappt zusammen, die anderen rücken nach
  for (const [k, n] of [...cardNodes]) {
    if (present.has(k)) { if (!shown.some((x) => x.key === k)) n.remove(); continue; }
    cardNodes.delete(k);
    if (n.isConnected && !reducedMotion.matches) {
      holdQueue(box);
      n.style.setProperty("--w", (n.firstChild ? n.firstChild.getBoundingClientRect().width : 0) + "px");
      n.classList.add("leaving"); setTimeout(() => n.remove(), 450);
    } else n.remove();
  }
  if (nodes.some((n) => n.classList.contains("entering"))) holdQueue(box);
  for (const e of [...box.children]) if (!e.classList.contains("qcard")) e.remove();
  let ref = box.firstChild;
  for (const n of nodes) {
    while (ref && ref.classList.contains("leaving")) ref = ref.nextSibling;
    if (ref === n) { ref = ref.nextSibling; continue; }
    box.insertBefore(n, ref);
  }
  if (!items.length) box.append(el("div", { class: "empty" }, T.queueEmpty));
  for (const n of nodes) if (n.classList.contains("entering")) requestAnimationFrame(() => requestAnimationFrame(() => n.classList.remove("entering")));
  queueDrawn = true;
  return shown.length;
}

// ---------- Detail der gewählten Zeile ----------
function nextText(l, i) {
  if (l.kind === "spec") return T.next_spec;
  if (i && i.kind === "hold") return fmt("next_hold", { next: releaseText(i) });
  if (!i && !l.run && l.ci) return T.waitingCi;
  if (l.status === "waiting") return fmt("next_waiting", { needs: (l.needs ?? []).map((n) => "#" + n).join(", ") || "–" });
  return T["next_" + l.status] ?? "–";
}
function detailNodes(c, l) {
  const i = itemOf(c, l);
  const tl = l.kind === "issue" ? timelineOf(c.repo, l.number) : null;
  const d = tl && tl.data;
  const full = openFull.has(l.key);
  const links = el("div", { class: "links" },
    el("a", { href: l.url }, l.kind === "spec" ? T.link_spec : T.link_issue),
    (i && i.pr && i.pr.url) || (d && d.links.pr) ? el("a", { href: (i && i.pr && i.pr.url) || d.links.pr }, T.link_pr) : null,
    d && d.links.checks ? el("a", { href: d.links.checks }, T.link_checks) : null,
    i && i.comment ? el("a", { href: i.comment }, T.link_summary) : null,
    (i && i.preview) || (d && d.links.preview) ? el("a", { href: (i && i.preview) || d.links.preview }, T.link_preview) : null,
    l.kind === "issue" ? el("button", { type: "button", "aria-expanded": full ? "true" : "false", "data-k": "full:" + l.key,
      onclick: () => { if (full) openFull.delete(l.key); else openFull.add(l.key); renderDetail(last); } }, T.link_full + (full ? " ▾" : " ▸")) : null);
  const left = el("div", {},
    el("div", { class: "d-head" }, el("span", { class: "mono muted" }, c.repo + " " + laneId(l)), el("b", {}, laneTitle(l))),
    el("dl", { class: "facts" },
      el("dt", {}, T.d_handoff), el("dd", {}, i ? el("b", {}, kindText(i)) : T.nothingForYou),
      el("dt", {}, T.d_reason), el("dd", {}, i ? itemReason(i) : l.status === "done" ? fmt("doneAgo", { duration: since(l.since) }) : laneStatus(l)),
      el("dt", {}, T.d_actor), el("dd", {}, i ? T.actor_you : l.status === "done" ? "–" : T.actor_factory),
      el("dt", {}, T.d_since), el("dd", {}, l.since ? time(l.since) + " · " + since(l.since) : "–"),
      el("dt", {}, T.d_next), el("dd", {}, nextText(l, i))),
    i && i.question && !canAnswer(i) ? questionNode(i.question) : null,
    i && i.kind === "review" && i.summary ? summaryCard(i) : null,
    i ? actNode(c.repo, i) : null,
    links);
  const history = l.kind === "spec" ? el("p", { class: "muted" }, T.hist_none)
    : !tl || !tl.data ? el("p", { class: tl && tl.error ? "bad" : "muted" }, tl && tl.error ? fmt("timelineError", { error: tl.error }) : T.timelineLoading)
    : el("div", { class: "hist", role: "list", "aria-label": T.hist_title }, histRows(d, c));
  const right = el("div", {}, el("h3", {}, T.hist_title),
    d && d.source === "github" ? el("p", { class: "muted s" }, T.timelineGithub) : null,
    d && d.error ? el("p", { class: "warn s" }, fmt("timelinePartial", { error: d.error })) : null,
    d ? incompleteNode(d) : null,
    history, full && d ? fullHistoryNode(d) : null,
    l.kind === "issue" ? sessionsNode(c.repo, l.number) : null);
  return [left, right];
}
const openFull = new Set();
function findLane(s, key) {
  for (const c of s.board.repos) for (const l of c.lanes ?? []) if (l.key === key) return { c, l };
  return null;
}
function renderDetail(s, chosen = false) {
  const box = document.getElementById("detail");
  // Während jemand im Formular schreibt, nicht neu aufbauen (Fokus und Cursor blieben sonst nicht)
  const f = document.activeElement;
  if (f && f.closest && f.closest("#board .act-form") && (f.tagName === "TEXTAREA" || f.tagName === "INPUT")) return;
  // Ebenso, solange die Modellauswahl einer Sitzung offen sein kann: ein Neuaufbau schlösse sie (nach der Wahl: chosen)
  if (!chosen && f && f.tagName === "SELECT" && f.closest(".session")) return;
  const found = sel ? findLane(s, sel) : null;
  if (!found || !visibleLanes.has(sel) || found.l.kind !== "issue") sessionPanel = null;
  if (!found || !visibleLanes.has(sel)) { box.hidden = true; box.replaceChildren(); return; }
  box.hidden = false;
  keepFocus(() => box.replaceChildren(...detailNodes(found.c, found.l)));
}
function renderBoard(s) {
  const q = words();
  const items = queueItems(s);
  const unreachable = s.board.repos.filter((c) => c.error).map((c) => c.repo);
  const prereq = s.board.repos.reduce((n, c) => n + c.progress.filter((p) => p.status === "waiting").length, 0);
  renderBar(s, { needs: items.length, prereq, unreachable });
  document.getElementById("needs-count").textContent = String(items.length);
  document.title = (items.length ? "(" + items.length + ") " : "") + T.title;
  const cards = renderQueue(items, q);
  renderAxis(s);
  const rows = s.board.repos.length ? renderGroups(s, q) : 0;
  if (!s.board.repos.length) { document.getElementById("groups").replaceChildren(el("p", { class: "pad muted" }, T.noRepos)); renderHidden({ closed: 0, planned: 0, active: 0 }); }
  renderDetail(s);
  const none = q.length > 0 && !rows && !cards;
  const nm = document.getElementById("nomatch");
  nm.hidden = !none;
  nm.textContent = none ? fmt("noMatch", { q: search.value.trim() }) : "";
}

// ---------- Drilldowns: je ein Modal über der Seite, immer nur eines (Feedback zu v0.2.0) ----------
// Esc, der Knopf Schließen und ein Klick neben das Fenster schließen es; der Fokus kehrt zum Knopf zurück, der es
// geöffnet hat. Die Seite dahinter rollt nicht. Der Inhalt bleibt im DOM und wird alle 5 s wie bisher an Ort und Stelle
// aktualisiert: Rollposition, Entwürfe und die Pause des Logs bleiben.
const dlg = document.getElementById("drill");
const dlgBody = document.getElementById("drill-body");
const DRILL_IDS = ["stats", "system", "models", "watched", "log", "session-export"];
${DEPLOYMENT_JS}
let drillOpen = null;
let drillOpener = null;
function applyDrill() {
  for (const id of DRILL_IDS) document.getElementById(id).hidden = drillOpen !== id;
  for (const b of document.querySelectorAll("[data-tab]")) b.setAttribute("aria-current", b.getAttribute("data-tab") === drillOpen ? "true" : "false");
  const tab = drillOpen && document.querySelector('[data-tab="' + drillOpen + '"]');
  const title = document.getElementById("drill-title");
  title.className = drillOpen === "session-export" ? "export-title" : "vh";
  title.textContent = drillOpen === "session-export" ? T.exportSession : tab ? tab.textContent : "";
}
/**
 * Auf dem Telefon ist die Seite breiter als der Bildschirm (min-width 1100 px) und der Browser weitet den Viewport: dann
 * steht das Modal im sichtbaren Ausschnitt statt in der Mitte der ganzen Seite.
 */
function placeDrill() {
  const v = window.visualViewport;
  const props = ["margin", "left", "top", "width", "max-height"];
  if (!v || !dlg.open || (innerWidth - v.width < 2 && innerHeight - v.height < 2)) { for (const p of props) dlg.style.removeProperty(p); return; }
  const pad = Math.min(20, v.width * 0.03);
  const set = { margin: "0", left: v.offsetLeft + pad + "px", top: v.offsetTop + pad + "px", width: v.width - 2 * pad + "px", "max-height": v.height - 2 * pad + "px" };
  for (const p of props) dlg.style.setProperty(p, set[p]);
}
if (window.visualViewport) for (const e of ["resize", "scroll"]) window.visualViewport.addEventListener(e, placeDrill);
function openDrill(id, opener) {
  if (!DRILL_IDS.includes(id)) return;
  const switching = dlg.open && drillOpen !== id;
  drillOpen = id;
  applyDrill();
  if (!dlg.open) {
    drillOpener = opener || document.activeElement;
    document.documentElement.classList.add("modal-open");
    dlg.showModal();
    placeDrill();
    dlgBody.scrollTop = 0;
  } else if (switching) dlgBody.scrollTop = 0;
  const tab = document.querySelector('[data-tab="' + id + '"]');
  if (tab) tab.focus({ preventScroll: true });
  if (id === "stats" && statsFilled) loadStats();
  if (id === "models") modelDeployments.refresh();
  if (id === "watched" && last) { renderRepoList(last); renderRepos(last); }
}
/** Aufräumen nach dem Schließen, gleich auf welchem Weg (Esc, Knopf, daneben); einmal je Öffnen */
function drillClosed() {
  if (dlg.open || drillOpen === null) return;
  if (drillOpen === "session-export") {
    document.getElementById("session-export").replaceChildren();
    currentExport = null;
  }
  drillOpen = null;
  applyDrill();
  document.documentElement.classList.remove("modal-open");
  placeDrill();
  // The board can replace the opening button while the dialog is visible.
  const key = drillOpener?.getAttribute("data-k");
  const o = !drillOpener?.isConnected && key ? document.querySelector('[data-k="' + CSS.escape(key) + '"]') : drillOpener;
  drillOpener = null;
  if (o && o.isConnected) o.focus({ preventScroll: true });
}
function closeDrill() { if (dlg.open) dlg.close(); drillClosed(); }
// Esc schließt das Modal selbst; "close" kommt nicht in jedem Chromium zuverlässig, "toggle" schon: beides räumt auf
dlg.addEventListener("close", drillClosed);
dlg.addEventListener("toggle", (ev) => { if (ev.newState === "closed") drillClosed(); });
// Klick neben das Fenster: nur, wenn er auch dort begann (Text markieren und daneben loslassen schließt nicht)
let downOutside = false;
dlg.addEventListener("pointerdown", (ev) => { downOutside = ev.target === dlg; });
dlg.addEventListener("click", (ev) => { if (ev.target === dlg && downOutside) closeDrill(); downOutside = false; });
document.getElementById("drill-close").addEventListener("click", closeDrill);
for (const b of document.querySelectorAll("[data-drill]")) b.addEventListener("click", () => openDrill(b.getAttribute("data-drill"), b));
for (const b of document.querySelectorAll("[data-tab]")) b.addEventListener("click", () => openDrill(b.getAttribute("data-tab")));
applyDrill();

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
  const params = new URLSearchParams({ days: statsCtl.days.value || "14", lang: LANG });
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
    el("p", { class: "muted s" }, T.statsCommand, el("br"), el("code", {}, d.current.command), el("br"), el("code", {}, d.previous.command)));
}
for (const c of [statsCtl.repo, statsCtl.days, statsCtl.mode, statsCtl.date]) c.addEventListener("change", loadStats);

function render(s) {
  last = s;
  keepFocus(() => {
    document.getElementById("error").hidden = true;
    renderBoard(s); renderStrips(s);
    renderAssistant(s.assistant);
    renderCapacity(s); renderRunner(s); renderRepos(s); renderRepoList(s); renderRuns(s); renderVersion(s); renderState(s); renderUnassigned(s.health); renderRepoOptions(s);
    fillStatsControls(s);
  });
  if (drillOpen === "stats" && Date.now() - statsAt > 60000) loadStats();
}

async function load() {
  if (document.hidden || sessionGuard.closed) return;
  try {
    const res = await fetch("/api/status", { credentials: "same-origin", redirect: "manual", headers: { accept: "application/json" } });
    if (res.type === "opaqueredirect" || res.status === 401 || res.status === 403) return sessionGuard.restart();
    if (!res.ok) throw new Error("HTTP " + res.status);
    const s = await res.json();
    if (sessionGuard.closed || s.login !== document.body.dataset.login) return sessionGuard.restart();
    statusAt = Date.now();
    render(s);
  } catch (e) {
    if (sessionGuard.closed) return;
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

renderWindows(); renderLegend();
load();
openLog();
const statusTimer = setInterval(load, 5000);
window.addEventListener("session-ended", () => {
  clearInterval(statusTimer);
  logSource?.close();
  actionSource?.close();
});
`;
