// The same disclosure works in the plan and the selected item. The fragment
// restores only the open state. Each direction fetches its own current scope.
const labels = {
  en: {
    work: "Contributing work", plans: "Linked deliveries", loading: "Checking links…",
    assessment: "Open assessment",
    empty: "No linked work items.", none: "No linked deliveries.", search: "Find work", repo: "Repository",
    all: "All permitted repositories", query: "Title, number or workspace item link",
    hint: "Search recent issues and pull requests by title. Use a number to find older or closed work.",
    specHint: "Search by title across up to 25 specification revisions, 25 issues and 25 pull requests per repository. Use a number for older or closed work.",
    spec: "Specification", specs: "Specifications", github: "Issues and pull requests",
    revision: "Revision", submitted: "Submitted revision", unconfirmed: "No confirmed handover",
    via: "Via specification", direct: "Linked directly", linkDirect: "Link directly", unlinkDirect: "Remove direct link",
    counting: "Each issue counts once. A specification counts separately until its handover is confirmed.",
    refreshed: "Links refreshed.",
    result: "Search results", missing: "No matching work found.", history: "Link history",
    link: "Link", unlink: "Unlink", linked: "Linked", unlinked: "Unlinked", saving: "Saving link change…",
    retry: "Try again", refresh: "Refresh", failure: "Could not check links.",
    stale: "The plan or source changed. Refresh before making another change.",
    incomplete: "Some sources could not be verified. Only verified results are shown.",
    uncertain: "Change unconfirmed. Try again to check the same request.",
    saved: "Link change saved.", replayed: "Already saved. Showing current links.",
    invalid: "Use a workspace item link from this factory.", unavailable: "This reference is unavailable.",
    invalidQuery: "Enter a title of up to 200 characters or a valid item number.",
    issue: "Issue", pr: "Pull request", closed: "Closed", completed: "Completed", merged: "Merged",
    release: "Release", outcome: "Outcome", planned: "Planned", version: "Link revision", source: "Source revision",
    readOnly: "Read only", noRepos: "No repositories available in this project.", plan: "Plan revision",
  },
  de: {
    work: "Zugeordnete Aufgaben", plans: "Verknüpfte Lieferungen", loading: "Verknüpfungen werden geprüft…",
    assessment: "Bewertung öffnen",
    empty: "Keine zugeordneten Aufgaben.", none: "Keine verknüpften Lieferungen.", search: "Aufgaben suchen", repo: "Repository",
    all: "Alle zugänglichen Repositorys", query: "Titel, Nummer oder Link zur Aufgabe im Arbeitsbereich",
    hint: "Suche aktuelle Issues und Pull Requests nach Titel. Mit der Nummer findest du auch ältere oder geschlossene Aufgaben.",
    specHint: "Die Titelsuche umfasst je Repository bis zu 25 Spezifikationsversionen, 25 Issues und 25 Pull Requests. Mit der Nummer findest du auch ältere oder geschlossene Aufgaben.",
    spec: "Spezifikation", specs: "Spezifikationen", github: "Issues und Pull Requests",
    revision: "Version", submitted: "Übergebene Version", unconfirmed: "Keine bestätigte Übergabe",
    via: "Über Spezifikation", direct: "Direkt verknüpft", linkDirect: "Direkt verknüpfen", unlinkDirect: "Direkte Verknüpfung lösen",
    counting: "Jedes Issue zählt einmal. Eine Spezifikation zählt separat, bis ihre Übergabe bestätigt ist.",
    refreshed: "Verknüpfungen aktualisiert.",
    result: "Suchergebnisse", missing: "Keine passenden Aufgaben gefunden.", history: "Verlauf der Verknüpfungen",
    link: "Verknüpfen", unlink: "Verknüpfung lösen", linked: "Verknüpft", unlinked: "Verknüpfung gelöst", saving: "Änderung wird gespeichert…",
    retry: "Erneut versuchen", refresh: "Aktualisieren", failure: "Verknüpfungen konnten nicht geprüft werden.",
    stale: "Der Plan oder die Quelle hat sich geändert. Aktualisiere die Ansicht vor einer weiteren Änderung.",
    incomplete: "Einige Quellen konnten nicht geprüft werden. Du siehst nur die bestätigten Ergebnisse.",
    uncertain: "Änderung nicht bestätigt. Versuche es erneut, um dieselbe Anfrage zu prüfen.",
    saved: "Änderung gespeichert.", replayed: "Bereits gespeichert. Du siehst die aktuellen Verknüpfungen.",
    invalid: "Verwende einen Link zu einer Aufgabe im Arbeitsbereich dieser Factory.", unavailable: "Dieser Verweis ist nicht verfügbar.",
    invalidQuery: "Gib einen Titel mit bis zu 200 Zeichen oder eine gültige Nummer ein.",
    issue: "Issue", pr: "Pull Request", closed: "Geschlossen", completed: "Abgeschlossen", merged: "Zusammengeführt",
    release: "Release", outcome: "Ergebnis", planned: "Geplant", version: "Verknüpfungsversion", source: "Quellversion",
    readOnly: "Nur Lesezugriff", noRepos: "Für dieses Projekt sind keine Repositorys verfügbar.", plan: "Planversion",
  },
};

export const CONTRIBUTION_JS = `
  function assessmentItemUrl(check) {
    return "/workspace?" + new URLSearchParams({item:check.ref}) + "#contributions";
  }

  // Recheck the grant after provider I/O. A valid result may already have
  // been in transit when the account or the map changed.
  async function currentWorkspaceScope(live) {
    const check = await fetch("/workspace/session", {cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(10000)});
    if (!live()) return false;
    if (check.type === "opaqueredirect" || [401,403,404,409].includes(check.status)) return sessionGuard.restart();
    if (!check.ok) throw new Error();
    const identity = await check.json();
    if (!live()) return false;
    if (identity.login !== login || identity.revision !== revision) return sessionGuard.restart();
    return true;
  }

  function contributionPanel(project, delivery, ref, refreshDetail, head) {
    const x = ${JSON.stringify(labels)}[lang];
    const panel = el("details", null, "contributions");
    if (delivery) panel.name = "delivery-work";
    const summary = el("summary", delivery ? x.work : x.plans);
    const count = el("span", null, "contribution-count");
    const status = el("div", null, "contribution-status"), body = el("div"), results = el("div");
    status.setAttribute("role", "status");
    status.tabIndex = -1;
    summary.append(count);
    panel.append(summary, status, body);
    const base = {revision, project, ...(delivery ? {delivery:delivery.id} : {ref})};
    let sequence = 0, repository = "", query = "", assessmentPin;

    function button(text, cls, click) {
      const control = el("button", text, "contribution-" + cls);
      control.type = "button";
      control.addEventListener("click", click);
      return control;
    }
    const specLabel = r => [r.title, r.repo, x.revision + " " + r.sourceRevision].join(" · ");
    const rowLabel = r => r.type === "spec" ? x.spec + " · " + specLabel(r)
      : delivery ? x[r.type] + " · " + r.repo + "#" + r.number : x[r.kind] + " · " + r.name;
    function routeLink(text, params, cls) {
      const link = el("a", text, cls);
      link.href = "/workspace?" + new URLSearchParams(params) + "#contributions";
      return link;
    }
    function rows(items, token, search, specs = false) {
      const list = el("ul", null, (specs ? "contribution-spec-" : "contribution-") + (search ? "results" : "links"));
      for (const r of items) {
        const li = el("li"), label = rowLabel(r);
        if (specs) li.append(el("strong", r.title));
        else if (delivery) li.append(routeLink(label + " · " + r.title, {item:r.ref}));
        else {
          const params = {view:"projects", project, delivery:r.id};
          const assessment = el("a", x.assessment, "contribution-assessment");
          assessment.href = "/workspace?" + new URLSearchParams(params) + "#assessment";
          assessment.setAttribute("aria-label", x.assessment + " · " + label);
          if (assessmentPin && assessmentPin !== ref) assessment.addEventListener("click", event => {
            if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            const url = new URL(location.href);
            if (url.hash !== "#contributions" || url.searchParams.get("item") !== ref) return;
            url.searchParams.set("item", assessmentPin);
            window.history.replaceState(window.history.state, "", url);
          });
          li.append(routeLink(label, params), assessment);
        }
        const info = [];
        if (delivery) {
          li.dataset.repo = r.repo;
          if (specs) {
            li.dataset.revision = r.sourceRevision;
            info.push(r.repo, (r.issue ? x.submitted : x.revision) + " " + r.sourceRevision);
          } else {
            li.dataset.number = r.number;
            info.push(r.terminal && x[r.terminal], x.source + " " + r.sourceRevision);
          }
          // Only the direct edge is editable here. Each specification has
          // its own control, including when several point to the same issue.
          const direct = r.direct ?? r.linked;
          if (search && direct) info.push(x.linked);
          else if (r.editable && token && (search || direct)) {
            const action = direct ? "unlink" : "link";
            const text = r.via?.length ? (direct ? x.unlinkDirect : x.linkDirect) : x[action];
            const control = button(text, action, () => {
              const change = {action, requestId:crypto.randomUUID(), planRevision:delivery.revision,
                ref:r.ref, sourceRevision:r.sourceRevision, base:r.version};
              run(null, change, token);
            });
            control.setAttribute("aria-label", text + " · " + label);
            li.append(control);
          } else if (!r.editable || !token) info.push(x.readOnly);
        } else info.push(x[r.state]);
        if (r.direct && r.via?.length && !search) info.push(x.direct);
        li.append(el("small", info.filter(Boolean).join(" · ")));
        if (specs) {
          if (r.issue) li.append(routeLink(x.issue + " " + r.issue.repo + "#" + r.issue.number,
            {item:r.issue.ref}, "contribution-issue"));
          else li.append(el("small", x.unconfirmed, "contribution-unconfirmed"));
        }
        for (const spec of r.via || []) li.append(el("small", x.via + " " + specLabel(spec), "contribution-via"));
        list.append(li);
      }
      return list;
    }

    function searchForm(repos, hasSpecs) {
      const form = el("form", null, "contribution-search");
      const field = (tag, id, text) => {
        const value = el(tag), label = el("label", text);
        value.id = label.htmlFor = "contribution-" + id;
        value.autocomplete = "off";
        form.append(label, value);
        return value;
      };
      const select = field("select", "repo", x.repo);
      select.add(new Option(x.all, ""));
      for (const name of repos) select.add(new Option(name, name));
      select.value = repos.includes(repository) ? repository : "";
      const input = field("input", "query", x.query);
      input.type = "search";
      input.value = query;
      const submit = el("button", x.search);
      submit.type = "submit";
      form.append(el("p", hasSpecs ? x.specHint : x.hint), submit);
      form.addEventListener("input", () => {
        repository = select.value;
        query = input.value;
        ++sequence;
        results.replaceChildren();
        status.textContent = "";
      });
      form.addEventListener("submit", event => {
        event.preventDefault();
        repository = select.value;
        query = input.value.trim();
        if (query.startsWith("/") || /^https?:/i.test(query)) {
          try {
            const url = new URL(query, location.origin), refs = url.searchParams.getAll("item");
            if (url.origin !== location.origin || url.pathname !== "/workspace" || refs.length !== 1 || !refs[0]) throw new Error();
            // An item bookmark already specifies its repository.
            repository = select.value = "";
            return run({ref:refs[0]});
          } catch {
            results.replaceChildren();
            status.textContent = x.invalid;
            input.focus();
            return;
          }
        }
        run({q:query, ...(repository && {repo:repository})});
      });
      return form;
    }

    function display(data, search) {
      const all = delivery ? data.items : data.deliveries;
      const specifications = data.specifications || [];
      const items = delivery && !search ? all.filter(r => r.linked) : all;
      const specs = search ? specifications : specifications.filter(r => r.linked);
      const incomplete = () => {
        const warning = el("div", null, "contribution-status");
        warning.setAttribute("role", "status");
        warning.append(el("span", x.incomplete), button(x.refresh, "refresh", () => run(search)));
        return warning;
      };
      function groups(container) {
        if (specs.length) {
          const heading = search ? "h4" : "h3";
          container.append(el(heading, x.specs), rows(specs, data.token, search, true));
          if (items.length) container.append(el(heading, x.github));
        }
        if (items.length || !specs.length) container.append(rows(items, data.token, search));
        if (!items.length && !specs.length && !data.incomplete)
          container.append(el("p", search ? x.missing : delivery ? x.empty : x.none));
      }
      if (search) {
        const title = el("h3", x.result);
        title.tabIndex = -1;
        results.replaceChildren(title);
        if (data.incomplete) results.append(incomplete());
        groups(results);
        title.focus();
        return;
      }
      count.textContent = data.count;
      if (data.incomplete) body.append(incomplete());
      if (specs.length) body.append(el("p", x.counting));
      groups(body);
      if (specs.length && !data.incomplete)
        body.append(button(x.refresh, "refresh", () => run(null, null, null, x.refreshed)));
      const events = el("ul");
      for (const r of [...all, ...specifications]) for (const event of r.history) {
        const line = el("li");
        line.append(el("strong", rowLabel(r)), el("small", [
          event.action === "link" ? x.linked : x.unlinked, "@" + event.actor, new Date(event.at).toLocaleString(lang),
          x.version + " " + event.version, x.plan + " " + event.planRevision, x.source + " " + event.sourceRevision,
        ].join(" · ")));
        events.append(line);
      }
      if (events.children.length) {
        const history = el("details", null, "contribution-history");
        history.append(el("summary", x.history), events);
        body.append(history);
      }
      if (delivery) {
        results.replaceChildren();
        if (data.repositories.length) body.append(searchForm(data.repositories, !!data.specifications), results);
        else body.append(el("p", x.noRepos));
      }
    }

    async function run(search, change, token, notice) {
      const seq = ++sequence;
      const live = () => !sessionGuard.closed && panel.isConnected && panel.open && seq === sequence;
      if (!live()) return;
      const reset = () => { count.textContent = ""; body.replaceChildren(); };
      const fail = (message, label, fn) => {
        status.replaceChildren(el("span", message), button(label, "retry", fn));
        status.focus();
      };
      if (search) results.replaceChildren();
      else reset();
      status.textContent = change ? x.saving : x.loading;
      if (change || notice === x.refreshed) status.focus();
      try {
        const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(30000)};
        if (change) Object.assign(options, {method:"POST", body:JSON.stringify(change),
          headers:{"content-type":"application/json","x-csrf-token":token}});
        const url = "/workspace/contributions?" + new URLSearchParams({...base, ...search});
        const response = await fetch(url, options);
        if (!live()) return;
        if (response.type === "opaqueredirect" || [401,403,409].includes(response.status)) return sessionGuard.restart();
        if (search && [400,404].includes(response.status)) {
          status.textContent = response.status === 400 ? x.invalidQuery : x.unavailable;
          return status.focus();
        }
        if ([400,404,412,422].includes(response.status)) {
          reset();
          return fail(response.status === 404 ? x.unavailable : x.stale, x.refresh, refreshDetail);
        }
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!live()) return;
        if (data.login !== login || data.revision !== revision || data.project !== project ||
            (delivery && data.delivery !== delivery.id)) return sessionGuard.restart();
        if (!await currentWorkspaceScope(live)) return;
        if ((delivery && data.planRevision !== delivery.revision) || (head && data.assessmentPin?.head !== head)) {
          reset();
          return fail(x.stale, x.refresh, refreshDetail);
        }
        if (change) return run(null, null, null, data.replayed ? x.replayed : x.saved);
        status.textContent = notice || "";
        assessmentPin = head && data.assessmentPin?.ref;
        display(data, search);
        if (notice) status.focus();
      } catch {
        if (!live()) return;
        if (!search) reset();
        fail(change ? x.uncertain : x.failure, x.retry, () => run(search, change, token, notice));
      }
    }
    panel.addEventListener("toggle", () => {
      if (!panel.isConnected || sessionGuard.closed) return;
      const url = new URL(location.href);
      if (url.hash !== "#workbench" && (panel.open || url.hash === "#contributions")) {
        url.hash = panel.open ? "contributions" : "";
        window.history.replaceState(window.history.state, "", url);
      }
      if (panel.open) run();
      else {
        ++sequence;
        status.textContent = count.textContent = "";
        body.replaceChildren();
      }
    });
    panel.open = new URL(location.href).hash === "#contributions";
    return panel;
  }
`;

export const CONTRIBUTION_CSS = `
.contributions { margin-top:1rem; border-top:1px solid var(--line); padding-top:1rem; overflow-wrap:anywhere }
.contributions summary { cursor:pointer; font-weight:600 }
.contribution-count:not(:empty) { margin-inline-start:.5rem; background:var(--sel); color:var(--accent); border-radius:1rem; padding:.1rem .55rem }
.contributions ul { list-style:none; padding:0; margin:.6rem 0 }
.contributions li { display:flex; flex-wrap:wrap; gap:.25rem .65rem; align-items:center; padding:.5rem .75rem; margin-top:.4rem; border-radius:.55rem; background:var(--soft) }
.contributions li :is(a,strong) { flex:1 1 12rem; min-width:0 }
.contributions li a { font-weight:600; padding-inline:0 }
.contributions small { flex:0 0 100%; color:var(--muted); font-size:.875rem }
.contribution-status:not(:empty) { display:flex; align-items:center; flex-wrap:wrap; gap:.6rem; margin-top:.7rem; color:var(--muted) }
.contribution-search { border-top:1px solid var(--line); margin-top:1rem }
.contribution-search button { margin-top:.6rem }
#work-detail .contributions button { font:inherit; color:var(--accent); cursor:pointer; background:var(--tile); border:1px solid var(--line); border-radius:.5rem; padding:.5rem .75rem }
`;
