import { escapeHtml as h, TOKENS, vars } from "./page.ts";
import { ADMIN_TEXT } from "./strings.ts";
import { historyScope } from "./workspace-links.ts";
import { ADOPTION_CSS } from "./workspace-adoption-view.ts";
import { SECURITY_CSS } from "./workspace-security-view.ts";
import { DELIVERY_CSS } from "./workspace-delivery-view.ts";
import { WATCH_CSS } from "./workspace-watch-view.ts";
import { NOTEBOOK_CSS } from "./workspace-notebook-view.ts";
import { NOTEBOOK_ASK_CSS } from "./workspace-notebook-ask-view.ts";
import { FEATURE_CSS } from "./workspace-feature-view.ts";
import { REHEARSAL_CSS } from "./workspace-rehearsal-view.ts";
import { SETUP_CSS } from "./workspace-setup-view.ts";
import { USAGE_CSS, usageHtml } from "./workspace-usage-view.ts";
import { LOCAL_CSS, localHtml } from "./workspace-local-view.ts";
import { workHtml, WORK_CSS } from "./workspace-work.ts";
import { PREFERENCES_CSS, preferenceLabels } from "./workspace-preference-view.ts";
import type { preferenceState } from "./workspace-preference-api.ts";
import type { MembershipView } from "./workspace-map.ts";

const copy = {
  en: {
    review: "Review security policy",
    title: "Workspace", console: "Operator console", denied: "Access denied", skip: "Skip to content",
    unavailable: "Workspace temporarily unavailable", retry: "Try again", light: "Light", navy: "Navy",
    revision: "Access revision", noGrants: "No projects are assigned to this account.",
    search: "Find a project, repository or delivery", loading: "Loading repositories and work counts…",
    offering: "Offering", all: "All projects", deliveries: "Deliveries", plans: "Loading deliveries…",
    contributor: "Contributor", owner: "Project owner", auditor: "Auditor",
    readOnly: "Read-only access. Auditors cannot answer clarification questions.",
    eligible: "To answer clarifications, you need permission in every linked project and the runner must trust your account.",
    offerings: "Linked offerings", primary: "Primary for defaults", noOffering: "No linked offering",
    language: "Default language", theme: "Default theme", en: "English", de: "German",
    source: "Set by", thisProject: "this project", organisation: "the organisation",
    work: ["My Work"], usage: ["My usage"], local: ["Local handover"],
    context: ["Common Context", "No shared context is available yet.", "Contact a source maintainer to connect documents or check your access.", "Checking source access."],
    projects: ["Projects"], activeProject: "Selected project",
  },
  de: {
    review: "Sicherheitsrichtlinie prüfen",
    title: "Arbeitsbereich", console: "Betreiberkonsole", denied: "Zugriff verweigert", skip: "Zum Inhalt",
    unavailable: "Arbeitsbereich vorübergehend nicht verfügbar", retry: "Erneut versuchen", light: "Hell", navy: "Navy",
    revision: "Revision der Zugriffsrechte", noGrants: "Diesem Konto sind keine Projekte zugewiesen.",
    search: "Projekt, Repository oder Lieferung suchen", loading: "Repositorys und offene Aufgaben werden geladen…",
    offering: "Angebot", all: "Alle Projekte", deliveries: "Lieferungen", plans: "Lieferungen werden geladen…",
    contributor: "Mitwirkende", owner: "Projektleitung", auditor: "Auditor",
    readOnly: "Nur Lesezugriff. Auditoren können keine Rückfragen beantworten.",
    eligible: "Für Antworten brauchst du die Berechtigung in allen verknüpften Projekten und die Freigabe durch den Runner.",
    offerings: "Verknüpfte Angebote", primary: "Primär für Voreinstellungen", noOffering: "Kein Angebot verknüpft",
    language: "Standardsprache", theme: "Standarddesign", en: "Englisch", de: "Deutsch",
    source: "Vorgabe durch", thisProject: "dieses Projekt", organisation: "die Organisation",
    work: ["Meine Arbeit"], usage: ["Meine Nutzung"], local: ["Lokale Übergabe"],
    context: ["Gemeinsamer Kontext", "Es gibt noch keinen gemeinsamen Kontext.", "Wer die Quellen verwaltet, kann Dokumente verknüpfen oder deinen Zugriff prüfen.", "Zugriff auf Quellen wird geprüft."],
    projects: ["Projekte"], activeProject: "Ausgewähltes Projekt",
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

const sections = ["work", "context", "projects", "usage", "local"] as const;
type Section = typeof sections[number];
const paths = {
  work: "M3 6h3m4 0h11M3 12h3m4 0h11M3 18h3m4 0h6",
  context: "M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14",
  projects: "M3 5h7l2 3h9v11H3z",
  usage: "M3 3v18h18M8 16v-4m5 4V5m5 11V9",
  local: "M4 17V5h16v12H4zm-2 3h20M9 8l3 3-3 3m5 0h2",
};
const icon = (section: Section) => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[section]}"/></svg>`;

type Access = { revision: string; memberships: MembershipView[] };

// Only project grants already scoped to the signed-in account reach this view.
function membershipCard(lang: Language, project: MembershipView, active: boolean, review: boolean, features: boolean): string {
  const t = copy[lang];
  const { id, name, role, offerings, primary, defaults, sources } = project;
  const source = (key: string) => {
    if (key === id) return t.thisProject;
    const offering = offerings.find(o => o.id === key);
    return offering ? `${h(offering.name)} · <code>${h(offering.id)}</code>` : t.organisation;
  };
  return `<article class="project" data-project="${h(id)}"${active ? ' aria-current="true"' : ""}>
    ${active ? `<strong class="active-project">${t.activeProject}</strong>` : ""}
    <div class="project-head">
      <h2>${h(name)} <code>${h(id)}</code></h2>
      <strong class="role">${t[role]}</strong>
    </div>
    <p>${role === "auditor" ? t.readOnly : t.eligible}</p>
    <dl>
      <div class="offerings">
        <dt>${t.offerings}</dt>
        <dd>${offerings.length ? `<ul>${offerings.map(o => `<li data-offering="${h(o.id)}"><a class="offering-notebook" href="/workspace?view=context&amp;project=${encodeURIComponent(id)}#offering-${encodeURIComponent(o.id)}">${h(o.name)} <code>${h(o.id)}</code></a>${o.id === primary ? ` <strong>${t.primary}</strong>` : ""}</li>`).join("")}</ul>` : t.noOffering}</dd>
      </div>
      <div><dt>${t.language}</dt><dd>${t[defaults.language]} <span>${t.source} ${source(sources.language)}</span></dd></div>
      <div><dt>${t.theme}</dt><dd>${t[defaults.theme]} <span>${t.source} ${source(sources.theme)}</span></dd></div>
    </dl>
    ${review ? `<button class="adoption-open" type="button" aria-haspopup="dialog" aria-label="${t.review} · ${h(id)}">${t.review}</button>` : ""}
    ${features ? `<button type="button" aria-haspopup="dialog" data-feature-project="${h(id)}">${lang === "de" ? "Spezifikationen" : "Specifications"}</button>` : ""}
    <section class="deliveries">
      <h3>${t.deliveries}</h3>
      <div class="delivery-list"><p role="status">${t.plans}</p></div>
    </section>
    <div class="repositories"></div>
  </article>`;
}

function projectsHtml(lang: Language, access: Access, reviews: Set<string>, setup: boolean, features: string[], active?: MembershipView): string {
  const t = copy[lang];
  const ordered = active ? [active, ...access.memberships.filter(p => p !== active)] : access.memberships;
  const offerings = new Map(ordered.flatMap(p => p.offerings.map(o => [o.id, o.name] as const)));
  return `<p class="revision">${t.revision} <code>${h(access.revision)}</code></p>
    ${setup ? '<section id="setup-panel" class="setup"></section>' : ""}
    ${access.memberships.length ? `<div class="project-search">
      <label for="project-filter">${t.search}</label>
      <input id="project-filter" type="search" autocomplete="off" spellcheck="false">
      ${offerings.size ? `<label for="offering-filter">${t.offering}</label>
      <select id="offering-filter" autocomplete="off">
        <option value="">${t.all}</option>
        ${[...offerings].map(([id, name]) => `<option value="${h(id)}">${h(name)}</option>`).join("")}
        <option value="-">${t.noOffering}</option>
      </select>` : ""}
    </div>
    <p id="project-status" role="status">${t.loading}</p>
    <button id="project-retry" type="button" hidden>${t.retry}</button>
    ${ordered.map(p => membershipCard(lang, p, p === active, reviews.has(p.id), features.includes(p.id))).join("\n")}` : `<p>${t.noGrants}</p>`}`;
}

export function workspaceHtml(login: string, operator: boolean, params: URLSearchParams, access: Access,
                              settings: (project?: string) => ReturnType<typeof preferenceState>, managed: string[] = [],
                              setup = false, createProject = false, features: string[] = [], rehearsals = false,
                              local = false): string {
  const requested = params.getAll("project");
  const active = requested.length === 1 ? access.memberships.find(p => p.id === requested[0]) : undefined;
  const { preferences: prefs, preferencesUnavailable } = settings(active?.id);
  // Honour permitted legacy links on this page only. Never copy display
  // choices to the URL of another destination or an item bookmark.
  const asked = params.get("lang"), mode = params.get("theme");
  const lang = (asked === "de" || asked === "en") && prefs.language.choices.includes(asked) ? asked : prefs.language.value;
  const theme = (mode === "navy" || mode === "light") && prefs.theme.choices.includes(mode) ? mode : prefs.theme.value;
  const t = copy[lang], labels = preferenceLabels[lang];
  const ignored = Object.values(prefs).some(p => p.ignored) || !!(asked && lang !== asked || mode && theme !== mode);
  const contributor = access.memberships.some(p => p.role !== "auditor");
  const visible = sections.filter(s => s === "local" ? local && contributor : s !== "usage" || contributor);
  const section = visible.find(s => params.get("view") === s) ??
    (params.has("item") ? "work" : params.has("delivery") ? "projects" : access.memberships.length ? prefs.view.value : setup ? "projects" : "context");
  const otherTheme = theme === "light" ? "navy" : "light";
  const otherLang = lang === "de" ? "en" : "de";
  const projectParam = active ? "&amp;project=" + encodeURIComponent(active.id) : "";
  const link = (view: Section) => `/workspace?view=${view}${projectParam}`;
  const label = t[section][0];
  const reviews = new Set(access.memberships
    .filter(p => section === "projects" && p.role === "owner" && managed.includes(p.id)).map(p => p.id));
  const hasWork = section === "work" && access.memberships.length > 0;
  const content = section === "work" ? (hasWork ? workHtml(lang, label, prefs.order) : `<h1>${label}</h1><p>${t.noGrants}</p>`) :
    `<h1>${label}</h1>` + (section === "usage" ? usageHtml(lang) :
      section === "local" ? localHtml(lang) :
      section === "projects" ? projectsHtml(lang, access, reviews, setup, features, active) :
      (active ? `<p class="context-project"><strong class="active-project">${t.activeProject}</strong> ${h(active.name)} <code>${h(active.id)}</code></p>` : "") +
      `<div id="watches">
        <section id="notebook" hidden></section>
        <div id="sources">
        <a class="notebook-link" href="#notebook">${lang === "de" ? "Notizbuch durchsuchen" : "Explore notebook"}</a>
        <p id="watch-status" role="status" tabindex="-1">${t.context[3]}</p>
        <div id="watch-panel"></div>
        <div id="watch-empty" class="empty" hidden>${icon(section)}<h2>${t.context[1]}</h2><p>${t.context[2]}</p></div>
        </div>
      </div>`);
  return `<!doctype html>
<html lang="${lang}" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${label} · ${t.title} · Software Factory</title>
<link rel="stylesheet" href="/workspace/style.css">
<script src="/workspace/session.js" defer></script>
<script src="/workspace/preferences.js" defer></script>
${rehearsals && (hasWork || section === "projects") ? '<script src="/workspace/rehearsals.js" defer></script>' : ""}
${features.length && ["context","projects"].includes(section) ? `<script src="/workspace/features.js" data-projects="${h(JSON.stringify(features))}" defer></script>` : ""}
${setup && (section === "projects" || createProject) ? '<script src="/workspace/setup.js" defer></script>' : ""}
${hasWork || section === "projects" ? '<script src="/workspace/security.js" defer></script>' : ""}
${reviews.size ? '<script src="/workspace/adoption.js" defer></script>' : ""}
${hasWork ? '<script src="/workspace/work.js" defer></script>' : ""}
${section === "usage" ? '<script src="/workspace/usage.js" defer></script>' : ""}
${section === "local" ? '<script src="/workspace/local.js" defer></script>' : ""}
${section === "context" ? '<script src="/workspace/watches.js" defer></script>' : ""}
${section === "projects" && access.memberships.length ? '<script src="/workspace/projects.js" defer></script>' : ""}
</head>
<body data-login="${h(login)}" data-session="/workspace/session" data-operator="${operator}" data-revision="${h(access.revision)}" data-history="${historyScope(login, access.revision)}">
<div id="app" data-view="${section}" data-project="${h(active?.id ?? "")}" data-order="${prefs.order.value}" data-order-version="${h(prefs.order.version)}">
<a class="skip" href="#content">${t.skip}</a>
<header><div class="wrap">
  <div class="brand"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 20V5h4v8l7-5v5l7-5v12H3zM7 17h1m4 0h1m4 0h1"/></svg> Software Factory</div>
  <div class="tools">
    ${operator ? `<a href="/?lang=${lang}">${t.console}</a>` : ""}
    ${prefs.language.choices.includes(otherLang) ? `<a data-work-preference="language" href="${link(section)}&amp;lang=${otherLang}&amp;theme=${theme}" lang="${otherLang}" hreflang="${otherLang}">${otherLang === "en" ? "English" : "Deutsch"}</a>` : ""}
    ${prefs.theme.choices.includes(otherTheme) ? `<a data-work-preference="theme" href="${link(section)}&amp;lang=${lang}&amp;theme=${otherTheme}" aria-label="${ADMIN_TEXT[lang].themeToggle}">${t[otherTheme]}</a>` : ""}
    <button type="button" aria-haspopup="dialog" id="open-preferences">${labels.title}</button>
    <strong>@${h(login)}</strong>
    <a href="/oauth2/sign_out">${ADMIN_TEXT[lang].logout}</a>
  </div>
</div></header>
<div class="wrap layout">
  <nav aria-label="${t.title}"><div class="caption">${t.title}</div>
    ${visible.map(s => `<a href="${link(s)}"${section === s ? ' aria-current="page"' : ""}>${icon(s)}${t[s][0]}</a>`).join("\n    ")}
  </nav>
  <main id="content" tabindex="-1">
    ${preferencesUnavailable || ignored ? `<p class="settings-warning" role="status">${preferencesUnavailable ? labels.unavailable : labels.ignored}</p>` : ""}
    ${content}
  </main>
</div>
<dialog id="preferences" aria-labelledby="preferences-title"></dialog>
</div>
</body></html>`;
}

export const WORKSPACE_CSS = `
:root,dialog[data-theme=light] { color-scheme: light; ${vars(TOKENS.light)} }
:root[data-theme=navy],dialog[data-theme=navy] { color-scheme: dark; ${vars(TOKENS.navy)} }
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
p { color:var(--muted); margin:0 }
.empty p { max-width:45ch; margin:auto }
.revision { margin-top:-.9rem; font-size:.9rem }
code { font: .9em ui-monospace,monospace; color:var(--muted) }
.project { margin-top:1rem; padding:clamp(.875rem,2vw,1.5rem); background:var(--tile); border:1px solid var(--line); border-radius:1rem }
.project[aria-current] { border-color:var(--accent); box-shadow:inset .22rem 0 var(--accent) }
.active-project { display:block; color:var(--accent); font-size:.875rem; margin-bottom:.25rem }
.context-project { margin-bottom:1rem; color:var(--fg) }
.project-head { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:.5rem }
.project h2,.project dd,.project ul { margin:0 }
.project h2 code { font-size:.75em; margin-inline-start:.25rem }
.role { color:var(--fg); background:var(--sel); border-radius:.4rem; font-size:.875rem; padding:.2rem .6rem }
.project p { margin-top:.45rem; font-size:.9375rem }
.project dl { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr)); gap:1rem; border-top:1px solid var(--line); margin:1rem 0 0; padding-top:1rem }
.project dt,.project dd span { display:block; color:var(--muted); font-size:.875rem }
.project dt { margin-bottom:.25rem; font-weight:600 }
.offerings { grid-column:1 / -1 }
.offerings ul { display:flex; flex-wrap:wrap; list-style:none; padding:0; gap:.4rem 1.25rem }
.offerings strong { color:var(--accent); font-size:.875rem; margin-inline-start:.25rem }
.project-search { display:flex; align-items:center; gap:.5rem 1rem; flex-wrap:wrap; margin-top:1.25rem; font-weight:600; font-size:.9375rem }
.project-search input,.project-search select,#project-retry { padding:.55rem .75rem; border-radius:.45rem; font:inherit }
.project-search input,.project-search select { background:var(--tile); color:var(--fg); border:1px solid var(--muted); flex:1 1 11rem; min-width:0; max-width:100%; font-weight:400 }
#project-status:not(:empty),#project-retry { margin-top:.8rem }
#project-retry { background:var(--accent); color:var(--accentFg); border:0; cursor:pointer }
.repositories:not(:empty) { border-top:1px solid var(--line); padding-top:1rem }
.repositories h3 { margin:0; font-size:1rem }
.repositories b { background:var(--urgent); border:1px solid var(--urgentLine); color:var(--fg); padding:.05rem .35rem; border-radius:.35rem; box-decoration-break:clone }
.repositories ul { list-style:none; padding:0 }
.repositories li { display:flex; align-items:baseline; justify-content:space-between; flex-wrap:wrap; gap:.25rem 1rem; padding:.65rem .85rem; border-radius:.5rem; background:var(--soft); margin-top:.5rem }
.repositories li strong { font-family:ui-monospace,monospace; font-size:.95rem }
.repositories li span { color:var(--muted); font-size:.875rem }
.repositories li small { flex-basis:100%; font-size:.875rem }
${WORK_CSS}
${PREFERENCES_CSS}
${SECURITY_CSS}
${ADOPTION_CSS}
${DELIVERY_CSS}
${WATCH_CSS}
${NOTEBOOK_CSS}
${NOTEBOOK_ASK_CSS}
${FEATURE_CSS}
${REHEARSAL_CSS}
${SETUP_CSS}
${USAGE_CSS}
${LOCAL_CSS}
@media (max-width:48rem) {
  .layout { grid-template-columns:minmax(0,1fr) }
  nav { display:flex; flex-wrap:wrap; gap:.5rem }
  .caption { width:100%; margin:0 }
  nav a { margin:0; padding:.55rem }
}
`;
