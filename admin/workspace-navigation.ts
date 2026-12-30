// Inserted into the scoped My Work script.
export const NAVIGATION_JS = `
  // Return state is scoped to this account and map revision on this tab.
  // The only part sent to a recipient is the server-issued item reference.
  const history = window.history, scope = document.body.dataset.history;
  const page = get("detail");
  const navigation = document.querySelectorAll("nav a");
  const sharedUrl = id => location.origin + "/workspace?item=" + encodeURIComponent(id);
  const inWorkbench = () => new URL(location.href).hash === "#workbench";
  const scenarioId = () => /^#review\\/scenario\\/([a-f0-9]{64})$/.exec(new URL(location.href).hash)?.[1];
  const measurementIds = () => /^#review[/]measurements[/]([a-f0-9]{64})(?:[/]([a-f0-9]{64}))?$/.exec(new URL(location.href).hash);
  function reviewPath() {
    const route = /^#review[/](specialists|changes)[/]([a-f0-9]{64})(?:[/](ui-ux|security-data-protection|architecture-engineering-operations|product-delivery-domain))?$/;
    const match = route.exec(new URL(location.href).hash);
    if (match) return {kind:match[1],finding:match[2],perspective:match[3]};
  }
  const inPerspectives = () => !!scenarioId() || !!measurementIds() || !!reviewPath() ||
    /^#review(?:\\/(?:checks|changes|[a-f0-9]{64}))?$/.test(new URL(location.href).hash);
  const rows = () => [...results.querySelectorAll("li[data-key]")];
  let itemRef, pending, focusHeading, selectedProject, activeProject;

  function updateLinks(id) {
    for (const link of navigation) {
      const url = new URL(link.href);
      if (id) url.searchParams.set("project", id);
      else url.searchParams.delete("project");
      link.href = url.href;
    }
  }
  function remember() {
    if (!queue || itemRef !== null || sessionGuard.closed) return;
    const current = queue.items.find(i => i.key === selected);
    const list = {
      search:search.value, project:project.value, assignment:assignment.value, sort:sort.value, mine:mine.checked,
      orderVersion:settings?.app.orderVersion, defaultsProject:settings?.app.project,
      open:groups.filter(group => get(group).open), scroll:window.scrollY,
      identity:current?.contexts.find(c => c.project === selectedProject)?.identity,
      index:rows().findIndex(li => li.dataset.key === selected)
    };
    history.replaceState({scope, list}, "");
  }
  function restore(saved) {
    search.value = saved.search;
    project.value = projects.has(saved.project) ? saved.project : "";
    assignment.value = saved.assignment;
    sort.value = saved.orderVersion === settings?.app.orderVersion &&
      saved.defaultsProject === settings?.app.project ? saved.sort : defaultOrder;
    mine.checked = saved.mine;
    for (const group of groups.slice(1)) get(group).open = saved.open.includes(group);
    const row = saved.identity && queue.items.find(i => i.contexts.some(c => c.identity === saved.identity));
    selected = row?.key;
    selectedProject = row?.contexts.find(c => c.identity === saved.identity)?.project;
  }
  function position(saved) {
    const visible = rows();
    const same = visible.find(li => li.dataset.key === selected);
    const target = same || visible[Math.min(saved.index, visible.length - 1)];
    if (saved.identity && !same) {
      status.textContent += " · " + t.moved;
      status.classList.add("warn");
    }
    if (target?.closest("details")) target.closest("details").open = true;
    const control = target?.querySelector("button") || (saved.identity ? search : null);
    window.scrollTo(0, saved.scroll);
    if (!control) return;
    // A return through another document can still be restoring browser
    // focus as the modal closes and the list is rebuilt. Wait for layout
    // before focusing the new row. Never steal focus from a later visit.
    const visit = generation, active = document.activeElement;
    const focus = () => {
      if (visit !== generation || page.open || itemRef !== null || sessionGuard.closed ||
          document.activeElement !== active && document.activeElement !== document.body) return;
      control.focus({preventScroll:true});
      control.scrollIntoView({block:"nearest"});
    };
    if (window.requestAnimationFrame) window.requestAnimationFrame(focus);
    else focus();
  }
  function leaveItem(ref) {
    clearReview();
    settings?.leave(ref);
    useLanguage(document.documentElement.lang);
    page.lang = lang;
    page.dataset.theme = document.documentElement.dataset.theme;
  }
  function closePanel() {
    suspendWorkbench();
    leaveItem();
    if (page.open) page.close();
    page.classList.remove("maximized");
    page.classList.remove("perspectives");
    page.classList.remove("workbench");
    page.replaceChildren();
  }
  function route() {
    if (!leaveScenario()) return;
    if (!leaveSpecialist()) return;
    const leavingItem = itemRef != null;
    const refs = new URL(location.href).searchParams.getAll("item");
    const next = refs.length > 1 ? "" : refs[0] ?? null;
    if ((next !== itemRef || !inWorkbench()) && !leaveWorkbench()) {
      history.pushState(workbench.state, "", workbench.url);
      return;
    }
    itemRef = next;
    if (history.state && history.state.scope !== scope) history.replaceState(null, "");
    pending = history.state?.list;
    activeProject = undefined;
    leaveItem(itemRef);
    if (itemRef === null) {
      const requested = new URL(location.href).searchParams.get("project");
      const filter = pending?.project ?? (projects.has(requested) ? requested : settings?.app.project);
      if (leavingItem && settings && (settings.changed || filter !== settings.app.project)) return settings.reload(filter);
      purge();
    } else {
      page.replaceChildren();
      focusHeading = true;
      if (!page.open) page.showModal();
    }
    updateLinks();
    load();
  }
  function navigate(ref, replace = false, editing = false) {
    const url = new URL(location.href);
    url.hash = editing ? "workbench" : "";
    url.search = new URLSearchParams({view:"work"});
    if (ref !== null) url.searchParams.set("item", ref);
    else {
      const filter = history.state?.list?.project ?? activeProject;
      if (filter) url.searchParams.set("project", filter);
    }
    remember();
    // The item details already own the list filters on the previous entry.
    // Never carry search terms or project names into a Workbench return.
    const state = editing ? {scope, editing} : {scope, list:history.state?.list, editing};
    if (replace) history.replaceState(state, "", url);
    else history.pushState(state, "", url);
    route();
  }
  function perspectives(id, replace = false, origin) {
    const url = new URL(location.href);
    url.hash = id ? "review/" + id : "review";
    if (replace) history.replaceState({scope}, "", url);
    else {
      // Return focus through the original entry. Never cache finding text
      // or settings in the URL or the history stack.
      const parts = id?.split("/");
      const returnTo = parts?.[0] === "measurements" ? (parts[2] ? "original-" + parts[2] : "measurements-" + parts[1]) :
        parts?.[0] === "specialists" ? (parts[2] ? "renew-" + parts[1] + "-" + parts[2] : "specialists-" + parts[1]) :
        id?.startsWith("scenario/") ? "scenario-" + id.slice(9) :
        id ? id === "checks" || id === "changes" ? id : "finding-" + id : "perspectives";
      history.replaceState({...history.state, scope, returnTo:origin || returnTo}, "");
      history.pushState({scope, fromItem:true}, "", url);
    }
    route();
  }
  function back() {
    if (itemRef === null) { closePanel(); updateLinks(project.value); return; }
    if (inPerspectives()) {
      if (history.state?.fromItem) return history.back();
      const ids = measurementIds();
      if (reviewPath()?.kind === "changes") return perspectives("changes",true);
      if (ids?.[2]) return perspectives("measurements/" + ids[1],true);
      if (new URL(location.href).hash !== "#review") return perspectives(null, true);
      return navigate(itemRef, true);
    }
    if (workbench && inWorkbench()) {
      if (!leaveWorkbench()) return;
      if (history.state?.editing) return history.back();
      return navigate(itemRef, true);
    }
    navigate(null, true);
  }
  const controls = {back, perspectives, open:id => navigate(id), switchProject:id => navigate(id, true), url:sharedUrl,
    workbench:id => navigate(id, false, true)};
  function detailMessage(message, retry) {
    if (!retry) scenarioDraft = undefined;
    if (!retry) specialistDraft = undefined;
    if (!retry && history.state?.position) history.replaceState(null, "");
    if (retry) suspendWorkbench();
    else clearWorkbench();
    page.classList.remove("perspectives");
    page.classList.remove("workbench");
    leaveItem();
    activeProject = undefined;
    const button = el("button", t.back);
    button.type = "button";
    button.addEventListener("click", back);
    const tools = el("div", null, "item-tools");
    tools.append(button);
    if (retry) {
      const again = el("button", t.retry);
      again.type = "button";
      again.addEventListener("click", () => { focusHeading = true; load(); });
      tools.append(again);
    }
    const heading = el("h1", message);
    heading.id = "item-title";
    heading.tabIndex = -1;
    page.replaceChildren(tools, heading);
    if (!page.open) page.showModal();
    updateLinks();
    heading.focus();
  }
  function openRow(item) {
    selected = item.key;
    selectedProject = undefined;
    for (const li of rows()) li.querySelector("button").setAttribute("aria-current", String(li.dataset.key === selected));
    const choose = c => { selectedProject = c.project; navigate(c.ref); };
    if (!item.contexts.length) {
      detailMessage(t.missingId, false);
      appendSource(page, item);
      return;
    }
    const current = item.contexts.find(c => c.project === project.value);
    if (current || item.contexts.length === 1) return choose(current || item.contexts[0]);
    detailMessage(t.choose, false);
    const choices = el("div", null, "item-choices");
    for (const c of item.contexts) {
      const button = el("button", projects.get(c.project));
      button.type = "button";
      button.addEventListener("click", () => choose(c));
      choices.append(button);
    }
    page.append(el("p", ref(item)), choices);
  }
  function showDetail(body) {
    const selection = body.selection;
    if (selection?.ref !== itemRef || !projects.has(selection.project) ||
        !selection.item.contexts.some(c => c.ref === itemRef && c.project === selection.project))
      return detailMessage(t.gone, false);
    const mode = settings?.item(body, () => showDetail(body));
    if (mode) {
      useLanguage(mode.language);
      page.lang = lang;
      page.dataset.theme = mode.theme;
    }
    const action = document.activeElement.dataset.action;
    const restoreActions = renderDetail(page, selection, controls, body.actions);
    activeProject = selection.project;
    updateLinks(activeProject);
    // The workspace header is inert while the modal is open.
    const links = el("div", null, "item-links");
    for (const link of navigation) if (!link.hasAttribute("aria-current")) {
      const copy = link.cloneNode(true);
      if (mode) copy.textContent = mode.labels[new URL(link.href).searchParams.get("view")];
      links.append(copy);
    }
    if (mode) {
      page.querySelector(".item-tools").append(mode.control);
      links.append(...mode.shortcuts);
      if (mode.warning) links.append(el("p", mode.warning, "settings-warning"));
    }
    page.append(links);
    if (body.incomplete) {
      const warning = el("p", t.incomplete);
      warning.setAttribute("role","status");
      const retry = el("button", t.retry);
      retry.type = "button";
      retry.addEventListener("click", () => { focusHeading = true; load(); });
      page.querySelector(".item-tools").append(warning, retry);
    }
    if (focusHeading) {
      page.scrollTop = 0;
      const wanted = history.state?.returnTo;
      const restore = wanted && [...page.querySelectorAll("[data-action]")].find(n => n.dataset.action === wanted);
      if (restore) {
        restore.focus();
        restore.scrollIntoView({block:"nearest"});
      } else page.querySelector("h1").focus({preventScroll:true});
    } else if (action) {
      const next = [...page.querySelectorAll("[data-action]")].find(n => n.dataset.action === action);
      (next || page.querySelector("h1")).focus({preventScroll:true});
    }
    focusHeading = false;
    restoreActions?.();
  }
  history.scrollRestoration = "manual";
  page.addEventListener("cancel", e => {
    e.preventDefault();
    if (history.state?.inspect) cancelInspection();
    else back();
  });
  window.addEventListener("popstate", route);
  window.addEventListener("pagehide", remember, {capture:true});
`;
