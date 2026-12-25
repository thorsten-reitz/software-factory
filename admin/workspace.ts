import { escapeHtml as h, TOKENS, vars } from "./page.ts";
import { ADMIN_TEXT } from "./strings.ts";

const copy = {
  en: {
    title: "Workspace", console: "Operator console", denied: "Access denied", skip: "Skip to content",
    unavailable: "Workspace temporarily unavailable", retry: "Try again", light: "Light", navy: "Navy",
    work: ["My Work", "The work queue is not connected yet.", "Once connected, decisions and open questions from your projects will appear here."],
    context: ["Common Context", "No shared context is available yet.", "This space will bring together the documents and decisions your projects share."],
    projects: ["Projects", "The project list is not connected yet.", "You’re signed in. Your projects and your role in each will appear here once the list is connected."],
  },
  de: {
    title: "Arbeitsbereich", console: "Betreiberkonsole", denied: "Zugriff verweigert", skip: "Zum Inhalt",
    unavailable: "Arbeitsbereich vorübergehend nicht verfügbar", retry: "Erneut versuchen", light: "Hell", navy: "Navy",
    work: ["Meine Arbeit", "Die Aufgabenliste ist noch nicht angebunden.", "Hier erscheinen künftig anstehende Entscheidungen und offene Fragen aus deinen Projekten."],
    context: ["Gemeinsamer Kontext", "Es gibt noch keinen gemeinsamen Kontext.", "Hier findest du künftig Dokumente und Entscheidungen, die mehrere Projekte betreffen."],
    projects: ["Projekte", "Die Projektliste ist noch nicht angebunden.", "Du bist angemeldet. Sobald die Liste verfügbar ist, siehst du hier deine Projekte und deine jeweilige Rolle."],
  },
};
type Language = keyof typeof copy;

export function deniedHtml(lang: Language, unavailable = false): string {
  const t = copy[lang];
  const title = unavailable ? t.unavailable : t.denied;
  return `<!doctype html><html lang="${lang}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${title}</title>
<main><h1>${title}</h1>${unavailable ? `<p><a href="/workspace">${t.retry}</a></p>` : ""}
<a href="/oauth2/sign_out">${ADMIN_TEXT[lang].logout}</a></main></html>`;
}

const sections = ["work", "context", "projects"] as const;
type Section = typeof sections[number];
const paths = {
  work: "M3 6h3m4 0h11M3 12h3m4 0h11M3 18h3m4 0h6",
  context: "M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14",
  projects: "M3 5h7l2 3h9v11H3z",
};
const icon = (section: Section) => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[section]}"/></svg>`;

export function workspaceHtml(lang: Language, login: string, operator: boolean, params: URLSearchParams): string {
  const t = copy[lang];
  const section = sections.find(s => params.get("view") === s) ?? "work";
  const theme = params.get("theme") === "navy" ? "navy" : "light";
  const otherTheme = theme === "light" ? "navy" : "light";
  const otherLang = lang === "de" ? "en" : "de";
  const link = (view: Section, language = lang, mode = theme) =>
    `/workspace?view=${view}&amp;lang=${language}&amp;theme=${mode}`;
  const [label, title, description] = t[section];
  return `<!doctype html>
<html lang="${lang}" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${label} · ${t.title} · Software Factory</title>
<link rel="stylesheet" href="/workspace/style.css">
<script src="/workspace/session.js" defer></script>
</head>
<body data-login="${h(login)}" data-session="/workspace/session" data-operator="${operator}">
<div id="app">
<a class="skip" href="#content">${t.skip}</a>
<header><div class="wrap">
  <div class="brand"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 20V5h4v8l7-5v5l7-5v12H3zM7 17h1m4 0h1m4 0h1"/></svg> Software Factory</div>
  <div class="tools">
    ${operator ? `<a href="/?lang=${lang}">${t.console}</a>` : ""}
    <a href="${link(section, otherLang)}" lang="${otherLang}" hreflang="${otherLang}">${otherLang === "en" ? "English" : "Deutsch"}</a>
    <a href="${link(section, lang, otherTheme)}" aria-label="${ADMIN_TEXT[lang].themeToggle}">${t[otherTheme]}</a>
    <strong>@${h(login)}</strong>
    <a href="/oauth2/sign_out">${ADMIN_TEXT[lang].logout}</a>
  </div>
</div></header>
<div class="wrap layout">
  <nav aria-label="${t.title}"><div class="caption">${t.title}</div>
    ${sections.map(s => `<a href="${link(s)}"${section === s ? ' aria-current="page"' : ""}>${icon(s)}${t[s][0]}</a>`).join("\n    ")}
  </nav>
  <main id="content" tabindex="-1">
    <h1>${label}</h1>
    <div class="empty">${icon(section)}<h2>${title}</h2><p>${description}</p></div>
  </main>
</div>
</div>
</body></html>`;
}

export const WORKSPACE_CSS = `
:root { color-scheme: light; ${vars(TOKENS.light)} }
:root[data-theme=navy] { color-scheme: dark; ${vars(TOKENS.navy)} }
* { box-sizing:border-box }
body { margin:0; font:1rem/1.55 system-ui,sans-serif; background:var(--ground); color:var(--fg); overflow-wrap:anywhere }
a { color:var(--accent); text-underline-offset:.22em; padding:.45rem .2rem }
:focus-visible { outline:.18rem solid var(--accent); outline-offset:.18rem }
.skip { position:absolute; top:-10rem; background:var(--tile); padding:.75rem }
.skip:focus { top:.25rem; left:.25rem }
.wrap { max-width:76rem; margin:auto; padding-inline:clamp(1rem,4vw,3rem) }
header { background:var(--tile); border-bottom:1px solid var(--line) }
header .wrap,.brand,.tools,nav a { display:flex; align-items:center; gap:.5rem }
header .wrap,.tools { flex-wrap:wrap; column-gap:1rem }
header .wrap { padding-block:.85rem; justify-content:space-between }
.brand { font-weight:750; font-size:1.1rem }
.tools { font-size:.92rem; min-width:0 }
.tools strong { font-weight:600 }
svg { stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; fill:none; width:1.25rem; flex:none }
.brand svg,.empty svg { color:var(--accent); width:1.6rem }
.layout { display:grid; grid-template-columns:minmax(13.75rem,1fr) minmax(0,3fr); gap:clamp(1rem,4vw,3rem); padding-block:clamp(1.5rem,5vw,4rem) }
.caption { font-size:.8rem; font-weight:700; color:var(--muted); letter-spacing:.08em; text-transform:uppercase; margin:.6rem .85rem 1rem }
nav a { color:var(--fg); text-decoration:none; padding:.75rem .85rem; border-radius:.6rem; margin-block:.35rem; gap:.7rem }
nav a:hover { text-decoration:underline }
nav a[aria-current] { background:var(--tile); color:var(--accent); font-weight:700; box-shadow:inset .22rem 0 var(--accent) }
h1 { font-size:1.65rem; margin:0 0 1.2rem; letter-spacing:-.025em }
.empty { background:var(--tile); border:1px solid var(--line); border-radius:1rem; text-align:center; padding:clamp(2rem,7vw,5rem) 1rem }
.empty svg { background:var(--sel); padding:.85rem; border-radius:1rem; width:3.5rem }
h2 { font-size:1.2rem; line-height:1.35; margin:1rem 0 .5rem }
p { color:var(--muted); max-width:45ch; margin:auto }
@media (max-width:48rem) {
  .layout { grid-template-columns:minmax(0,1fr) }
  nav { display:flex; flex-wrap:wrap; gap:.5rem }
  .caption { width:100%; margin:0 }
  nav a { margin:0; padding:.55rem }
}
`;
