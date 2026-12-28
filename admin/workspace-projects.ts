import { DELIVERY_JS } from "./workspace-delivery-view.ts";
import { ROUTE_JS } from "./workspace-route-view.ts";

// Render only the server's projection for this principal and map revision.
// Search is local and ephemeral. No repository names or filters go into storage.
export const PROJECTS_JS = `
(() => {
  ${ROUTE_JS}
  const t = document.documentElement.lang === "de" ? {
    loading: "Repositorys und offene Aufgaben werden geladen…",
    unavailable: "Die Projektübersicht ist momentan nicht verfügbar.",
    empty: "Für dich sind in diesem Projekt keine Repositorys sichtbar.",
    noMatch: "Keine passenden Projekte gefunden.",
    count: "Sichtbare Projekte",
    heading: "Repositorys", open: "Offene Factory-Issues", questions: "Rückfragen",
    allowed: "Du darfst Rückfragen beantworten.",
    "read-only": "Nur Lesezugriff.",
    "runner-trust": "Für Antworten fehlt die Freigabe durch den Runner.",
    "no-clarification": "Keine offenen Rückfragen.",
    unreadable: "Momentan nicht verfügbar. Die offenen Aufgaben ließen sich nicht von GitHub lesen.",
    incomplete: "Unvollständig: Nicht verfügbare Repositorys sind nicht mitgezählt.",
  } : {
    loading: "Loading repositories and work counts…",
    unavailable: "The project overview is temporarily unavailable.",
    empty: "No repositories are visible to you in this project.",
    noMatch: "No matching projects.",
    count: "Visible projects",
    heading: "Repositories", open: "Open factory issues", questions: "Clarifications",
    allowed: "You are eligible to answer clarifications.",
    "read-only": "Read-only access.",
    "runner-trust": "Replies require runner trust for this account.",
    "no-clarification": "No open clarifications.",
    unreadable: "Temporarily unavailable. Its open work could not be read from GitHub.",
    incomplete: "Incomplete: unavailable repositories are not counted.",
  };
  const { login, revision, history:scope } = document.body.dataset;
  const cards = [...document.querySelectorAll("article[data-project]")];
  const search = document.getElementById("project-filter");
  const offering = document.getElementById("offering-filter");
  const retry = document.getElementById("project-retry");
  const status = document.getElementById("project-status");
  let generation = 0, nextRefresh = 0, notice = status.textContent;
  const announce = text => { status.textContent = notice = text; };
  function filter() {
    const query = search.value.trim().toLowerCase();
    for (const card of cards) {
      const linked = [...card.querySelectorAll("[data-offering]")];
      const matches = !offering?.value || (offering.value === "-" ? !linked.length :
        linked.some(node => node.dataset.offering === offering.value));
      const names = card.querySelectorAll("h2, .repositories li strong, .deliveries a, .offerings li");
      card.hidden = !matches || ![...names].some(node => node.textContent.toLowerCase().includes(query));
    }
    // Local deliveries also filter while GitHub is still loading or unavailable. Keep that message.
    const count = cards.filter(card => !card.hidden).length;
    status.textContent = !count ? t.noMatch : notice || t.count + " · " + count + "/" + cards.length;
  }
  function purge() {
    ++generation;
    search.value = "";
    if (offering) offering.value = "";
    search.disabled = true;
    for (const card of cards) {
      card.hidden = true;
      card.querySelector(".repositories").replaceChildren();
    }
  }
  function element(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }
  function counts(tag, { open, clarifications }) {
    if (!Number.isSafeInteger(open) || !Number.isSafeInteger(clarifications) ||
        clarifications < 0 || open < clarifications) throw new Error("Invalid counts");
    const line = element(tag, t.open + " " + open + " · ");
    line.append(element(clarifications ? "b" : "span", t.questions + " " + clarifications));
    return line;
  }
  function overview(project) {
    const summary = [];
    if (project.baseline) summary.push(window.workspaceSecurity.baseline(project.baseline, document.documentElement.lang));
    if (project.assistance) summary.push(element("p", routeText(document.documentElement.lang, "assistance", project.assistance)));
    summary.push(element("h3", t.heading));
    if (!Array.isArray(project.repositories)) throw new Error("Missing repositories");
    if (!project.repositories.length) return [...summary, element("p", t.empty)];
    const list = document.createElement("ul");
    for (const repo of project.repositories) {
      const unreadable = repo.reason === "unavailable";
      if (typeof repo.repo !== "string" || !unreadable && !["allowed", "read-only", "runner-trust", "no-clarification"].includes(repo.reason))
        throw new Error("Invalid repository");
      const row = document.createElement("li");
      row.append(element("strong", repo.repo));
      if (!unreadable) row.append(counts("span", repo.counts));
      row.append(element("small", unreadable ? t.unreadable : t[repo.reason]));
      if (repo.engineering) row.append(element("small", routeText(document.documentElement.lang, "engineering", repo.engineering)));
      window.workspaceSecurity?.mount(row, { project:project.id, repo:repo.repo }, document.documentElement.lang);
      list.append(row);
    }
    if (project.repositories.some(repo => repo.counts)) summary.push(counts("p", project.counts));
    if (project.incomplete) summary.push(element("p", t.incomplete));
    return [...summary, list];
  }
  async function load() {
    if (sessionGuard.closed) return;
    // Identity and map changes still purge immediately on every session check.
    // Avoid a new GitHub query per repository on every focus or 30-second tick.
    nextRefresh = Date.now() + 5 * 60_000;
    const current = ++generation;
    if (search.disabled) announce(t.loading);
    try {
      const res = await fetch("/workspace/projects?revision=" + encodeURIComponent(revision), {
        cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(20000)
      });
      if (current !== generation) return;
      if (res.type === "opaqueredirect" || [401, 403, 409].includes(res.status)) return sessionGuard.restart();
      if (!res.ok) throw new Error("Projects unavailable");
      const body = await res.json();
      if (current !== generation) return;
      if (body.login !== login || body.revision !== revision) return sessionGuard.restart();
      const projects = new Map(body.projects.map(p => [p.id, p]));
      if (projects.size !== cards.length || projects.size !== body.projects.length) throw new Error("Incomplete scope");
      const summaries = cards.map(card => overview(projects.get(card.dataset.project)));
      cards.forEach((card, i) => card.querySelector(".repositories").replaceChildren(...summaries[i]));
      search.disabled = false;
      const incomplete = body.projects.some(p => p.incomplete);
      if (document.activeElement === retry && !incomplete) search.focus();
      retry.hidden = !incomplete;
      announce("");
      filter();
    } catch {
      if (current !== generation) return;
      // Repository counts and local plans have independent availability.
      for (const card of cards) card.querySelector(".repositories").replaceChildren();
      search.disabled = false;
      announce(t.unavailable);
      filter();
      retry.hidden = false;
    }
  }
  search.addEventListener("input", filter);
  retry.addEventListener("click", load);
  window.addEventListener("session-ended", purge);
  window.addEventListener("session-unavailable", () => { purge(); nextRefresh = 0; });
  window.addEventListener("session-validated", () => { if (Date.now() >= nextRefresh) load(); });
  if (scope) {
    offering?.addEventListener("change", filter);
    ${DELIVERY_JS}
  }
  load();
})();
`;
