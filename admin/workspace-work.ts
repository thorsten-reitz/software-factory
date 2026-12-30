// Scoped queue (#148). Only labels and empty controls are server-rendered.
// Rows, assignment filters and selection belong to the current tab.
import { ACTION_CSS, ACTION_JS } from "./workspace-action-view.ts";
import { DETAIL_CSS, DETAIL_JS } from "./workspace-detail.ts";
import { NAVIGATION_JS } from "./workspace-navigation.ts";
import type { ResolvedPreferences } from "./workspace-preferences.ts";

const copy = {
  en: {
    hint: "Select an item to view details and available actions.",
    choose: "Choose a project", back: "Back to My Work", missingId: "A stable source link is unavailable.",
    moved: "The selected item is no longer in these results.", gone: "This item is unavailable.",
    evidenceStale: "The pull request revision changed. Go back and refresh the assessment.",
    refresh: "Refresh", reset: "Reset", retry: "Try again", loading: "Loading your work…",
    search: "Search", placeholder: "Title, repository or ID", project: "Project", allProjects: "All projects",
    assignment: "Assignment", all: "All", mine: "Mine", others: "Others", unassigned: "Unassigned",
    team: "Team request", unknown: "Unknown", sort: "Sort by", priority: "Priority", oldest: "Oldest first", newest: "Newest first",
    decisions: "Decisions", waiting: "Waiting", delegated: "Delegated to the factory", drafts: "Recent drafts",
    myJobs: "Only jobs I delegated", myJob: "Delegated by me", disconnected: "Not connected", noDrafts: "No draft provider connected.",
    empty: "Nothing here right now.", noMatch: "No matches for these filters.",
    unavailable: "Your work could not be loaded.", incomplete: "Some data is missing. Results may be incomplete.",
    noData: "No confirmed results.", updated: "Updated", shown: "Items shown", ageUnknown: "Age unknown",
    next: "Next", stage: "Stage", blockedBy: "Blocked by", source: "Open in GitHub", resume: "Continue draft",
    answer: "Choose Continue to check the current factory question.", cannotAnswer: "You cannot answer this clarification.",
    assignees: "Issue assignment", reviewRequests: "Review request", since: "Since",
    actor: { you: "You", team: "Team", reviewer: "Reviewer", factory: "Factory", ci: "CI", operator: "Operator", other: "Someone else", unknown: "Unknown" },
    reason: {
      approval: "Approval request", incident: "Incident", critical: "Critical failure", question: "Clarification", failed: "Job failed",
      rejected: "Changes needed", paused: "Job paused", review: "Review", update: "Dependency update",
      dependency: "Dependency", ci: "CI checks", running: "Job running", queued: "Awaiting factory", hold: "On hold by operator", draft: "Draft",
    },
  },
  de: {
    hint: "Wähle eine Aufgabe aus, um Details und verfügbare Aktionen anzuzeigen.",
    choose: "Projekt auswählen", back: "Zurück zu „Meine Arbeit“", missingId: "Kein dauerhafter Link zur Quelle verfügbar.",
    moved: "Die ausgewählte Aufgabe ist nicht mehr in diesen Ergebnissen.", gone: "Diese Aufgabe ist nicht verfügbar.",
    evidenceStale: "Die Version des Pull Requests hat sich geändert. Gehe zurück und aktualisiere die Bewertung.",
    refresh: "Aktualisieren", reset: "Zurücksetzen", retry: "Erneut versuchen", loading: "Aufgaben werden geladen…",
    search: "Suche", placeholder: "Titel, Repository oder ID", project: "Projekt", allProjects: "Alle Projekte",
    assignment: "Zuweisung", all: "Alle", mine: "Mir zugewiesen", others: "Anderen zugewiesen", unassigned: "Nicht zugewiesen",
    team: "Teamanfrage", unknown: "Unbekannt", sort: "Sortieren nach", priority: "Priorität", oldest: "Älteste zuerst", newest: "Neueste zuerst",
    decisions: "Entscheidungen", waiting: "Wartend", delegated: "An die Factory delegiert", drafts: "Letzte Entwürfe",
    myJobs: "Nur von mir delegierte Aufträge", myJob: "Von mir delegiert", disconnected: "Nicht verbunden", noDrafts: "Keine Quelle für Entwürfe verbunden.",
    empty: "Hier gibt es derzeit keine Aufgaben.", noMatch: "Keine Treffer für diese Filter.",
    unavailable: "Aufgaben konnten nicht geladen werden.", incomplete: "Einige Daten fehlen. Die Ergebnisse können unvollständig sein.",
    noData: "Keine bestätigten Ergebnisse.", updated: "Stand", shown: "Angezeigte Aufgaben", ageUnknown: "Alter unbekannt",
    next: "Als Nächstes", stage: "Phase", blockedBy: "Blockiert durch", source: "Auf GitHub öffnen", resume: "Entwurf fortsetzen",
    answer: "Mit „Fortsetzen“ prüfst du die aktuelle Rückfrage der Factory.", cannotAnswer: "Du kannst diese Rückfrage nicht beantworten.",
    assignees: "Issue-Zuweisung", reviewRequests: "Review-Anfrage", since: "Seit",
    actor: { you: "Du", team: "Team", reviewer: "Reviewer", factory: "Factory", ci: "CI", operator: "Betreiber", other: "Jemand anderes", unknown: "Unbekannt" },
    reason: {
      approval: "Freigabeanfrage", incident: "Vorfall", critical: "Kritischer Fehler", question: "Rückfrage", failed: "Auftrag fehlgeschlagen",
      rejected: "Änderungen nötig", paused: "Auftrag pausiert", review: "Review", update: "Abhängigkeitsupdate",
      dependency: "Abhängigkeit", ci: "CI-Prüfungen", running: "Auftrag läuft", queued: "Wartet auf die Factory", hold: "Vom Betreiber angehalten", draft: "Entwurf",
    },
  },
};

export function workHtml(lang: keyof typeof copy, title: string, order: ResolvedPreferences["order"]) {
  const t = copy[lang];
  const options = (keys: (keyof typeof t)[]) => keys.map(k => `<option value="${k}">${t[k]}</option>`).join("");
  return `<div id="work-list"><div class="work-head"><h1>${title}</h1>
    <button id="work-refresh" type="button" disabled>${t.refresh}</button>
  </div>
  <p class="work-hint">${t.hint}</p>
  <fieldset id="work-filters" disabled>
    <label>${t.search}<input id="work-search" type="search" autocomplete="off" spellcheck="false" placeholder="${t.placeholder}"></label>
    <label>${t.project}<select id="work-project" autocomplete="off"><option value="">${t.allProjects}</option></select></label>
    <label>${t.assignment}<select id="work-assignment" autocomplete="off">${options(["all","mine","others","unassigned","unknown"])}</select></label>
    <label>${t.sort}<select id="work-sort" autocomplete="off">${order.choices.map(k => `<option value="${k}"${k === order.value ? " selected" : ""}>${t[k as keyof typeof t]}</option>`).join("")}</select></label>
    <button id="work-reset" type="button">${t.reset}</button>
  </fieldset>
  <div id="work-status" role="status"><h2>${t.decisions}</h2><p>${t.loading}</p></div>
  <div id="work-results" hidden>
    <section class="work-group" id="work-decisions"><h2>${t.decisions} <span></span></h2><ul></ul></section>
    ${(["waiting","delegated","drafts"] as const).map(group => `
      <details class="work-group" id="work-${group}">
        <summary>${t[group]} <span></span></summary>
        ${group === "delegated" ? `<label><input type="checkbox" id="work-mine" autocomplete="off"> ${t.myJobs}</label>` : ""}
        <ul></ul>
      </details>`).join("")}
  </div></div>
  <dialog id="work-detail" aria-labelledby="item-title"></dialog>`;
}

export const WORK_CSS = `
${DETAIL_CSS}
${ACTION_CSS}
.work-head { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:.75rem; margin-bottom:1rem }
.work-head h1 { margin:0 }
#work-filters { display:flex; flex-wrap:wrap; align-items:end; gap:.75rem; margin:0; padding:0; border:0; min-width:0 }
#work-filters label { flex:1 1 8rem; min-width:0; color:var(--muted); font-size:.83rem; font-weight:600 }
#work-filters label:first-child { flex:1.7 1 13rem }
:lang(de) #work-filters label:nth-child(3) { flex-basis:11.5rem }
#work-filters input,#work-filters select,.work-head button,#work-reset {
  display:block; background:var(--tile); color:var(--fg); font:400 .925rem/1.3 system-ui,sans-serif;
  height:2.6rem; margin-top:.3rem; padding:.45rem .6rem; border:1px solid var(--muted); border-radius:.5rem; width:100%
}
.work-head button,#work-reset { width:auto; font-weight:600; color:var(--accent); cursor:pointer }
.work-head button { margin:0; border-color:var(--accent) }
.work-head button:enabled:hover,#work-reset:enabled:hover { background:var(--sel) }
#work-status { font-size:.88rem; color:var(--muted); margin:1rem 0 }
#work-status.warn { padding:.75rem 1rem; border-radius:.6rem; background:var(--urgent); color:var(--warnText) }
.work-group { background:var(--tile); border:1px solid var(--line); border-radius:.85rem; margin-top:1rem }
.work-group h2,.work-group summary { margin:0; padding:.85rem 1.1rem; font-weight:650; line-height:1.4 }
.work-group summary { cursor:pointer; border-radius:inherit }
.work-group h2 span,.work-group summary span { display:inline-block; font-size:.85rem; padding:.05rem .5rem; margin-left:.35rem; border-radius:1rem; background:var(--soft); color:var(--muted); vertical-align:middle }
.work-group h2 span { background:var(--sel); color:var(--accent) }
.work-group ul { list-style:none; padding:0; margin:0 }
.work-group li { border-top:1px solid var(--line) }
.work-group label,.work-empty { display:block; padding:.75rem 1.1rem; font-size:.9rem; color:var(--muted) }
#work-mine { accent-color:var(--accent) }
.work-row { font:inherit; color:inherit; text-align:left; display:grid; grid-template-columns:minmax(0,1fr) auto; gap:.35rem .6rem;
  cursor:pointer; width:100%; padding:.9rem 1.1rem; background:transparent; border:0; overflow-wrap:anywhere }
.work-row:hover { background:var(--soft) }
.work-row[aria-current=true] { background:var(--sel); box-shadow:inset .2rem 0 var(--accent) }
.work-row:focus-visible { outline-offset:-.2rem }
.work-row::after { content:""; width:.45rem; height:.45rem; border-right:2px solid var(--muted); border-bottom:2px solid var(--muted);
  transform:rotate(-45deg); grid-column:2; grid-row:1/4; align-self:center }
.work-meta { display:flex; flex-wrap:wrap; gap:.35rem 1rem; align-items:baseline; font-size:.875rem; color:var(--muted) }
.work-meta b { color:var(--accent) }
.work-meta b.urgent { color:var(--failText) }
.work-meta b.question { color:var(--warnText) }
.work-meta time,.work-meta .age { margin-left:auto; font-variant-numeric:tabular-nums }
.work-meta code { font-size:.94em }
`;

export const WORK_JS = `
(() => {
  const workLabels = ${JSON.stringify(copy)};
  const settings = window.workspacePreferences;
  let lang = document.documentElement.lang;
  let t = workLabels[lang];
  const {login, revision} = document.body.dataset;
  const get = id => document.getElementById("work-" + id);
  const filters = get("filters"), search = get("search"), project = get("project");
  const assignment = get("assignment"), sort = get("sort"), mine = get("mine");
  const results = get("results"), status = get("status"), refresh = get("refresh");
  const groups = ["decisions", "waiting", "delegated", "drafts"];
  let relative = new Intl.RelativeTimeFormat(lang, { style:"short", numeric:"auto" });
  const defaultOrder = settings?.app.order || "priority";
  const projectNames = new Intl.Collator(lang, { numeric:true, sensitivity:"base" });
  function useLanguage(language) {
    if (lang === language) return;
    lang = language;
    t = workLabels[lang];
    actionText = actionLabels[lang];
    relative = new Intl.RelativeTimeFormat(lang, { style:"short", numeric:"auto" });
  }
  const projects = new Map();
  let queue, selected, generation = 0, nextRefresh = 0, updated;
  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function age(since) {
    const elapsed = (Date.now() - Date.parse(since)) / 60000;
    if (!(elapsed >= 0)) return el("span", t.ageUnknown, "age");
    const [size, unit] = elapsed >= 1440 ? [1440, "day"] : elapsed >= 60 ? [60, "hour"] : [1, "minute"];
    const time = el("time", relative.format(-Math.floor(elapsed / size), unit));
    time.dateTime = since;
    time.title = t.since + " " + new Date(since).toLocaleString(lang);
    return time;
  }
  const ref = item => item.repo + (item.number ? "#" + item.number : "");
  ${ACTION_JS}
  ${DETAIL_JS}
  ${NAVIGATION_JS}
  function row(item) {
    const li = el("li"), button = el("button", null, "work-row");
    li.dataset.key = item.key;
    const meta = el("span", null, "work-meta"), context = el("span", null, "work-meta");
    const proof = prProof(item);
    const tone = ["incident","critical","failed"].includes(item.reason) ? "urgent" : item.reason === "question" ? "question" : "";
    const reason = item.specialist ? (lang === "de" ? "Fachprüfung" : "Specialist review") : t.reason[item.reason];
    meta.append(el("b",reason,tone), el("span", t.next + " · " + (item.specialist ? t.actor.you : proof?.next ?? t.actor[item.actor])),
      el("span", item.specialist ? t.mine : t[item.assignment]), age(item.since));
    context.append(el("code", ref(item)), el("span", item.projects.map(id => projects.get(id)).join(" · ")));
    if (proof) context.append(proof.badge, el("code", proof.e.head.slice(0, 10)));
    button.type = "button";
    button.append(meta, el("strong", itemTitle(item)), context);
    if (item.approval) button.dataset.approval = item.approval;
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-current", String(item.key === selected));
    button.addEventListener("click", () => openRow(item));
    li.append(button);
    return li;
  }
  function matches(item, query) {
    if (project.value && !item.projects.includes(project.value)) return false;
    const assigned = item.specialist ? "mine" : item.assignment;
    if (assignment.value !== "all" && assignment.value !== assigned &&
        !(assignment.value === "others" && assigned === "team")) return false;
    if (mine.checked && item.group === "delegated" && !item.delegatedByMe) return false;
    return !query || [ref(item), itemTitle(item), ...item.projects.map(id => projects.get(id))]
      .some(text => text.toLowerCase().includes(query));
  }
  function render(preserve = false) {
    if (!queue) return;
    const query = search.value.trim().toLowerCase();
    const visible = queue.items.filter(item => matches(item, query));
    // Server order is priority, then oldest. Unknown dates stay last in either direction.
    if (sort.value === "project") {
      // A shared item remains a single row. The earliest project name breaks
      // the ambiguity in All projects. Equal keys retain server priority.
      const first = i => project.value || i.projects.map(id => projects.get(id)).sort(projectNames.compare)[0];
      visible.sort((a,b) => projectNames.compare(first(a), first(b)));
    } else if (sort.value !== "priority") visible.sort((a, b) => {
      const x = Date.parse(a.since), y = Date.parse(b.since);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return Number.isFinite(y) - Number.isFinite(x);
      return sort.value === "oldest" ? x - y : y - x;
    });
    if (!visible.some(item => item.key === selected)) selected = selectedProject = undefined;
    updateLinks(project.value || (selected && selectedProject));
    const active = document.activeElement, focused = active.closest("li[data-key]")?.dataset.key;
    const scroll = window.scrollY;
    for (const group of groups) {
      const section = get(group), items = visible.filter(item => item.group === group);
      const inactive = group === "drafts" && !queue.draftsAvailable;
      section.querySelector("span").textContent = inactive ? t.disconnected : String(items.length);
      const nodes = items.map(row);
      if (!nodes.length) {
        const filtered = query || project.value || assignment.value !== "all" || (mine.checked && group === "delegated");
        const text = inactive ? t.noDrafts : queue.incomplete ? t.noData : filtered ? t.noMatch : t.empty;
        nodes.push(el("li", text, "work-empty"));
      }
      section.querySelector("ul").replaceChildren(...nodes);
    }
    status.classList.toggle("warn", queue.incomplete);
    status.textContent = [queue.incomplete ? t.incomplete : "", t.shown + " " + visible.length, t.updated + " " + updated].filter(Boolean).join(" · ");
    if (preserve) {
      if (focused) {
        const li = [...results.querySelectorAll("li[data-key]")].find(node => node.dataset.key === focused);
        if (li?.closest("details")) li.closest("details").open = true;
        (li?.querySelector("button") || search).focus({preventScroll:true});
      }
      window.scrollTo(0, scroll);
    }
  }
  function reset() {
    selected = selectedProject = undefined;
    project.value = search.value = "";
    assignment.value = "all";
    sort.value = defaultOrder;
    mine.checked = false;
    render();
  }
  function purge() {
    ++generation;
    queue = selected = selectedProject = activeProject = undefined;
    closePanel();
    updateLinks();
    nextRefresh = 0;
    projects.clear();
    results.hidden = filters.disabled = true;
    project.replaceChildren(new Option(t.allProjects, ""));
    for (const group of groups) {
      get(group).querySelector("ul").replaceChildren();
      get(group).querySelector("span").textContent = "";
    }
    status.textContent = "";
    reset();
  }
  async function load() {
    if (sessionGuard.closed) return;
    const current = ++generation;
    const showingDetail = itemRef !== null;
    if (showingDetail) {
      if (!page.open) page.showModal();
      if (!/^[A-Za-z0-9_-]{40,2048}$/.test(itemRef)) return detailMessage(t.gone, false);
      if (!page.children.length) page.append(el("p", t.loading));
    }
    nextRefresh = Date.now() + 5 * 60_000;
    // Keep focus on the refresh control while loading, including on retry.
    refresh.setAttribute("aria-disabled", "true");
    if (!showingDetail) {
      status.classList.toggle("warn", false);
      status.textContent = t.loading;
    }
    try {
      const params = new URLSearchParams({revision});
      if (showingDetail) params.set("ref", itemRef);
      if (showingDetail && inWorkbench()) params.set("workbench", "1");
      const finding = showingDetail && scenarioId();
      if (finding) params.set("finding",finding);
      const path = showingDetail && reviewPath();
      const specialist = path?.kind === "specialists" && path.finding;
      if (specialist) params.set("finding",specialist);
      const measurement = showingDetail && measurementIds();
      if (measurement) {
        params.set("finding",measurement[1]);
        if (measurement[2]) params.set("original",measurement[2]);
      }
      const changes = showingDetail && (path?.kind === "changes" || new URL(location.href).hash === "#review/changes");
      const endpoint = changes ? "/workspace/changes" : specialist ? "/workspace/specialists" : measurement ? "/workspace/measurements" : finding ? "/workspace/scenario" :
        showingDetail && inPerspectives() ? "/workspace/perspectives" : "/workspace/work";
      const res = await fetch(endpoint + "?" + params, {
        cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(30000)
      });
      if (current !== generation) return;
      if (res.status === 409) { clearWorkbench(); purge(); return location.reload(); }
      if (res.type === "opaqueredirect" || [401,403].includes(res.status)) return sessionGuard.restart();
      if ((measurement || specialist || changes) && res.status === 404) return detailMessage(lang === "de" ?
        "Dieser Nachweis ist nicht mehr verfügbar. Öffne die aktuelle Prüfung." :
        "This evidence is no longer available. Return to the current review.",false);
      if (showingDetail && res.status === 404) return detailMessage(finding ?
        lang === "de" ? "Prüfbeispiel nicht mehr verfügbar. Öffne die aktuelle Prüfung." :
          "This scenario is no longer available. Return to the current review." : t.gone, false);
      if (showingDetail && res.status === 412) return detailMessage(t.evidenceStale, false);
      if (!res.ok) throw new Error("Queue unavailable");
      const body = await res.json();
      if (current !== generation) return;
      if (body.login !== login || body.revision !== revision) return sessionGuard.restart();
      if (showingDetail && body.selection?.source === "github" &&
          !await currentWorkspaceScope(() => current === generation && !sessionGuard.closed)) return;
      const previous = project.value;
      projects.clear();
      if (!showingDetail) project.replaceChildren(new Option(t.allProjects, ""));
      for (const {id,name} of body.projects) {
        const label = name + " (" + id + ")";
        projects.set(id, label);
        if (!showingDetail) project.add(new Option(label, id));
      }
      if (showingDetail && inWorkbench() && body.requestedRef === itemRef && body.selection?.source === "github") {
        itemRef = body.selection.ref;
        const url = new URL(location.href);
        url.searchParams.set("item", itemRef);
        history.replaceState(history.state, "", url);
      }
      if (showingDetail) return showDetail(body);
      const initial = new URL(location.href).searchParams.getAll("project");
      const filter = !queue && initial.length === 1 ? initial[0] : previous;
      if (projects.has(filter)) project.value = filter;
      if (!Array.isArray(body.items) || body.items.some(item => !groups.includes(item.group) ||
          !item.projects.length || !item.projects.every(id => projects.has(id)))) throw new Error("Incomplete queue");
      const prior = queue?.items.find(i => i.key === selected)?.contexts.find(c => c.project === selectedProject);
      queue = body;
      if (prior && !queue.items.some(i => i.contexts.some(c => c.identity === prior.identity))) selected = undefined;
      if (pending) restore(pending);
      updated = new Date().toLocaleTimeString(lang, {hour:"2-digit", minute:"2-digit"});
      results.hidden = filters.disabled = false;
      refresh.textContent = queue.incomplete ? t.retry : t.refresh;
      render(!pending);
      if (pending) position(pending);
      pending = undefined;
    } catch {
      if (current !== generation) return;
      if (showingDetail) return detailMessage(t.unavailable, true);
      if (queue) {
        remember();
        pending = history.state?.list;
      }
      purge();
      nextRefresh = Date.now() + 5 * 60_000;
      status.classList.add("warn");
      status.textContent = t.unavailable;
      refresh.textContent = t.retry;
    }
    refresh.disabled = false;
    refresh.setAttribute("aria-disabled", "false");
  }
  refresh.addEventListener("click", () => { if (refresh.getAttribute("aria-disabled") !== "true") load(); });
  function changeProject() {
    selected = selectedProject = undefined;
    if (settings && project.value !== settings.app.project) {
      remember();
      return settings.reload(project.value);
    }
    render();
  }
  get("reset").addEventListener("click", () => { reset(); changeProject(); });
  search.addEventListener("input", () => render());
  project.addEventListener("change", changeProject);
  for (const input of [assignment, sort, mine]) input.addEventListener("change", () => render());
  window.addEventListener("session-ended", purge);
  window.addEventListener("session-unavailable", purge);
  // A returning tab must not restore report text from before a source
  // revocation. The session guard will check the login before refreshing.
  window.addEventListener("visibilitychange", () => {
    if (document.hidden && itemRef && inPerspectives()) {
      ++generation;
      nextRefresh = 0;
      page.replaceChildren();
      focusHeading = true;
    }
  },true);
  // The Workbench checks its own sources on every request. Rebuilding it here would interrupt typing and a save.
  window.addEventListener("session-validated", () => {
    if (Date.now() >= nextRefresh && !page.classList.contains("workbench")) load();
  });
  route();
})();
`;
