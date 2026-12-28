// The workspace displays only the host's current projection. All previews,
// confirmations, branch reads and permission checks stay on the host.
export const WATCH_CSS = `
#watches { --gap:clamp(.9rem,2vw,1.4rem) }
#watch-status:not(:empty) { margin-bottom:1rem; color:var(--fg) }
#watches :is(button,select,input) {
  font:inherit; padding:.55rem .8rem; min-height:2.6rem; min-width:0; max-width:100%;
  border:1px solid var(--line); border-radius:.5rem; background:var(--tile); color:var(--accent);
  cursor:pointer; overflow-wrap:anywhere
}
#watches :is(button,select,input):hover { border-color:var(--accent) }
#watches :is(select,input) { margin-top:.35rem; width:100%; color:var(--fg); border-color:var(--muted) }
#watches input { cursor:text }
#watches label { display:block; font-weight:600 }
#watches label :is(input,select) { font-weight:400 }
#watches .primary { background:var(--accent); color:var(--accentFg); font-weight:600 }
#watches :is(h2,h3) { margin:0; line-height:1.3 }
#watches h3 { font-size:1.05rem }
#watches :is(button,h2,h3,p,pre) { scroll-margin-block:1rem }
#watches .watch-row { display:flex; flex-wrap:wrap; align-items:center; gap:.5rem }
#watches .watch-scope { margin:1.6rem 0 .65rem }
#watches .watch-caption { font-size:.9rem; font-weight:600 }
#watches .watch-card {
  min-width:0; padding:var(--gap); background:var(--tile); border:1px solid var(--line); border-radius:1rem;
  display:grid; grid-template-columns:minmax(0,1fr); gap:.9rem; margin-bottom:.75rem
}
#watches .watch-state { padding:.18rem .55rem; border-radius:.5rem; background:var(--sel); font-size:.9rem; font-weight:600 }
#watches .watch-facts { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr)); gap:.75rem; margin:0 }
#watches .watch-facts dt { font-weight:600; color:var(--muted); font-size:.875rem }
#watches .watch-facts dd { margin:0 }
#watches .watch-wide { grid-column:1 / -1 }
#watches .watch-passage {
  padding:.8rem; border-radius:.55rem; background:var(--soft); color:var(--fg); font-size:.95rem;
  margin:0; white-space:pre-wrap; overflow-wrap:anywhere; font-family:ui-monospace,monospace
}
`;

const labels = {
  en: {
    scope: "Context", organisation: "Organisation", offering: "Offering", repository: "Repository",
    branch: "Branch", root: "Directory", top: "Repository root", current: "Watched commit", previous: "Previous commit",
    checked: "Last successful check", audience: "Reviewed audience", affected: "Affected links", none: "None",
    add: "Add context source", change: "Change source", pause: "Pause updates", resume: "Resume updates",
    remove: "Remove watch", refresh: "Check for updates", reload: "Reload status",
    preview: "Preview change", confirm: "Confirm", cancel: "Cancel", paused: "Updates paused",
    safety: "This watch reads Markdown only. It cannot start jobs, change files or grant assistant access.",
    pin: "Existing work keeps its exact revisions. Reading them still requires permission.",
    detach: "Removing this watch stops new retrieval through its links.",
    before: "Current watch", after: "Proposed watch", unpause: "Confirming this change starts updates on the replacement watch.",
    submitted: "Request submitted. Check the host status below.",
    directory: "Enter a repository-relative directory or keep the approved default.",
    file: "Markdown file in this directory", read: "Read document", compare: "Compare versions", close: "Close document",
    author: "May propose changes for review", reader: "Read only", empty: "No sources available here.",
    loading: "Checking source access.", saving: "Submitting request.", pending: "Waiting for the host to verify the request.",
    lost: "The reply was lost. Check the recorded status before trying again.",
    failed: "Could not verify access. Reload the status to try again.",
    stale: "The source or access changed. Review the current status before continuing.",
    invalid: "Check the branch, directory or file and try again.",
    rejected: "The host rejected the request. Check the source and access before trying again.",
    health: { current: "Up to date", updated: "New revision available", failed: "Refresh failed",
      missing: "Directory removed", revoked: "Access revoked", unconfigured: "Not connected" },
  },
  de: {
    scope: "Kontext", organisation: "Organisation", offering: "Angebot", repository: "Repository",
    branch: "Branch", root: "Verzeichnis", top: "Stammverzeichnis", current: "Beobachteter Commit", previous: "Vorheriger Commit",
    checked: "Letzte erfolgreiche Prüfung", audience: "Geprüfter Personenkreis", affected: "Betroffene Verweise", none: "Keine",
    add: "Kontextquelle hinzufügen", change: "Quelle ändern", pause: "Aktualisierung pausieren", resume: "Aktualisierung fortsetzen",
    remove: "Beobachtung beenden", refresh: "Auf Änderungen prüfen", reload: "Status neu laden",
    preview: "Änderung prüfen", confirm: "Bestätigen", cancel: "Abbrechen", paused: "Aktualisierung pausiert",
    safety: "Die Beobachtung liest nur Markdown. Sie startet keine Jobs, ändert keine Dateien und erteilt der Assistenz keinen Zugriff.",
    pin: "Bisherige Arbeiten behalten ihre Versionen. Zum Lesen ist weiterhin eine Berechtigung erforderlich.",
    detach: "Nach dem Entfernen lassen sich über diese Verweise keine Inhalte mehr abrufen.",
    before: "Bisherige Quelle", after: "Vorgeschlagene Quelle", unpause: "Mit der Bestätigung wird die neue Quelle wieder regelmäßig geprüft.",
    submitted: "Anfrage übermittelt. Prüfe unten den Status des Hosts.",
    directory: "Gib ein Verzeichnis relativ zum Repository an oder behalte die freigegebene Vorgabe.",
    file: "Markdown-Datei in diesem Verzeichnis", read: "Dokument lesen", compare: "Versionen vergleichen", close: "Dokument schließen",
    author: "Darf Änderungen zur Prüfung vorschlagen", reader: "Nur lesen", empty: "Hier sind keine Quellen verfügbar.",
    loading: "Zugriff auf Quellen wird geprüft.", saving: "Anfrage wird übermittelt.", pending: "Der Host prüft die Anfrage.",
    lost: "Die Antwort ist ausgeblieben. Prüfe vor einem erneuten Versuch den gespeicherten Status.",
    failed: "Zugriff konnte nicht geprüft werden. Lade den Status erneut.",
    stale: "Quelle oder Berechtigung hat sich geändert. Prüfe den aktuellen Status, bevor du fortfährst.",
    invalid: "Prüfe Branch, Verzeichnis oder Datei und versuche es erneut.",
    rejected: "Der Host hat die Anfrage abgelehnt. Prüfe vor einem erneuten Versuch Quelle und Zugriff.",
    health: { current: "Aktuell", updated: "Neue Version verfügbar", failed: "Aktualisierung fehlgeschlagen",
      missing: "Verzeichnis entfernt", revoked: "Zugriff entzogen", unconfigured: "Nicht verknüpft" },
  },
};

export const WATCH_JS = `
(() => {
  const lang = document.documentElement.lang, t = ${JSON.stringify(labels)}[lang];
  const { login, revision } = document.body.dataset;
  const status = document.getElementById("watch-status"), panel = document.getElementById("watch-panel");
  const empty = document.getElementById("watch-empty");
  let current, poll, call, checked = 0;
  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function button(key, click, primary = false) {
    const b = el("button", t[key], primary ? "primary" : "");
    b.type = "button";
    b.dataset.action = key;
    b.addEventListener("click", click);
    return b;
  }
  function field(parent, key, choices, value) {
    const label = el("label", t[key]), input = el(choices ? "select" : "input");
    input.id = "watch-" + key;
    input.autocomplete = "off";
    input.spellcheck = false;
    if (choices) for (const item of choices) input.add(new Option(item.label, item.value));
    else input.maxLength = 240;
    if (value !== undefined) input.value = value;
    label.append(input);
    parent.append(label);
    return input;
  }
  function facts(rows) {
    const list = el("dl", null, "watch-facts");
    for (const [key, text] of rows) {
      if (text == null) continue;
      const item = el("div", null, ["current","previous"].includes(key) ? "watch-wide" : "");
      const value = el("dd");
      value.append(el(key === "checked" ? "span" : "code", text));
      item.append(el("dt", t[key]), value);
      list.append(item);
    }
    return list;
  }
  function name(scope) { return t[scope.kind] + " · " + scope.name; }
  function open(card, focus) {
    clearTimeout(poll);
    empty.hidden = true;
    status.textContent = "";
    panel.replaceChildren(card);
    focus.tabIndex = -1;
    focus.focus();
  }
  function end() {
    clearTimeout(poll);
    call?.abort();
    call = current = undefined;
    panel.replaceChildren();
    empty.hidden = true;
    status.textContent = "";
  }
  function list(message = "", attempts = 0, recheck = false) {
    return request(null, data => {
      // Keep the selection and local form input during routine session
      // checks, only while the entire permitted projection still matches.
      const same = recheck && JSON.stringify(current?.scopes) === JSON.stringify(data.scopes);
      current = data;
      checked = Date.now();
      if (same) return;
      panel.replaceChildren();
      const toolbar = el("div", null, "watch-row");
      const available = data.scopes.filter(s => s.sources.some(canAdd));
      if (available.length) toolbar.append(button("add", () => edit(available), true));
      toolbar.append(button("reload", () => list()));
      panel.append(toolbar);
      let pending = false;
      empty.hidden = !!data.scopes.length;
      for (const scope of data.scopes) {
        const group = el("section"), heading = el("div", null, "watch-scope");
        if (scope.kind === "offering") group.id = "offering-" + scope.id;
        heading.append(el("p", t[scope.kind], "watch-caption"), el("h2", scope.name));
        group.append(heading);
        for (const source of scope.sources) {
          if (source.pending) pending = true;
          if (source.branch || source.pending || !source.repo || source.rejected) group.append(card(scope, source));
        }
        if (group.children.length === 1) group.append(el("p", t.empty));
        panel.append(group);
      }
      status.textContent = recheck ? t.stale : message;
      if (location.hash.startsWith("#offering-") && !recheck && !attempts)
        document.getElementById(location.hash.slice(1))?.scrollIntoView();
      if (pending && attempts < 8) poll = setTimeout(() => list(message, attempts + 1), 1200);
    }, false, recheck);
  }
  function canAdd(s) { return s.admin && s.repo && !s.branch && !s.pending; }
  function card(scope, s) {
    const box = el("article", null, "watch-card");
    box.dataset.health = s.health;
    const title = el("div", null, "watch-row");
    if (s.repo) title.append(el("h3", s.repo));
    title.append(el("strong", t.health[s.health], "watch-state"));
    if (s.paused) title.append(el("strong", t.paused, "watch-state"));
    box.append(title);
    if (s.rejected) box.append(el("p", t.rejected));
    if (s.pending) box.append(el("p", t.pending, "watch-pending"));
    if (!s.repo || !s.branch) return box;
    box.append(facts([["branch", s.branch], ["root", s.root || t.top], ["current", s.commit], ["previous", s.previous],
      ["checked", s.checkedAt && new Date(s.checkedAt).toLocaleString(lang, {dateStyle:"medium",timeStyle:"medium"})]]));
    if (s.pending) return box;
    const actions = el("div", null, "watch-row");
    if (s.read && s.commit && ["current","updated"].includes(s.health)) {
      box.append(el("p", s.propose ? t.author : t.reader));
      actions.append(button("read", () => file(scope, s), true));
    }
    if (s.admin) {
      if (!s.paused && s.health !== "revoked")
        actions.append(button("refresh", () => submit({action:"refresh", id:s.id, version:s.version})));
      actions.append(button("change", () => edit([scope], s)));
      for (const action of s.health === "revoked" ? ["remove"] : [s.paused ? "resume" : "pause", "remove"])
        actions.append(button(action, () => preview(scope, s, {id:s.id, action})));
    }
    if (actions.children.length) box.append(actions);
    return box;
  }

  function edit(scopes, existing) {
    const box = el("div", null, "watch-card");
    const heading = el("h2", existing ? t.change : t.add);
    box.append(heading, el("p", t.safety));
    const group = field(box, "scope", scopes.map(s => ({label:name(s), value:s.id})));
    const repository = field(box, "repository", []);
    const branch = field(box, "branch", []);
    const root = field(box, "root", null, "");
    let scope, source;
    const configure = () => {
      source = scope.sources.find(s => s.id === repository.value);
      branch.replaceChildren(...source.branches.map(b => new Option(b, b)));
      if (existing && source.branches.includes(existing.branch)) branch.value = existing.branch;
      root.value = source.root ?? source.prefix;
      root.placeholder = source.prefix || t.top;
    };
    function populate() {
      scope = scopes.find(s => s.id === group.value);
      const choices = existing ? [existing] : scope.sources.filter(canAdd);
      repository.replaceChildren(...choices.map(s => new Option(s.repo + " · " + s.id, s.id)));
      configure();
    }
    populate();
    group.addEventListener("change", populate);
    repository.addEventListener("change", configure);
    const controls = el("div", null, "watch-row");
    controls.append(button("preview", () => preview(scope, source, {
      action:existing ? "change" : "add", id:source.id, branch:branch.value, root:root.value.trim() || source.prefix
    }), true), button("cancel", () => list()));
    box.append(el("p", t.directory), controls);
    open(box, heading);
  }
  function preview(scope, s, fields) {
    const change = {...fields, version:s.version};
    request(change, data => {
      const box = el("div", null, "watch-card");
      const heading = el("h2", t.preview + " · " + t[change.action]);
      box.classList.add("watch-preview");
      box.append(heading, el("p", name(scope)), el("h3", s.repo));
      if (change.action === "change" && s.commit)
        box.append(el("h3", t.before), facts([["branch",s.branch],["root",s.root || t.top],["current",s.commit]]));
      if (change.action === "change") {
        box.append(el("h3", t.after));
        if (s.paused) box.append(el("p", t.unpause));
      }
      box.append(facts([["branch", change.branch ?? s.branch], ["root", (change.root ?? s.root) || t.top],
        ["current", data.commit ?? s.commit]]));
      for (const key of ["audience","impacted"]) {
        const section = el("div"), links = el("ul");
        section.append(el("h3", key === "audience" ? t.audience : t.affected));
        for (const value of data[key]) links.append(el("li", value));
        section.append(links.children.length ? links : el("p", t.none));
        box.append(section);
      }
      const controls = el("div", null, "watch-row");
      const { confirmation } = data;
      if (!confirmation) throw new Error();
      controls.append(button("cancel", () => list()),
        button("confirm", () => submit({...change, confirmation}), true));
      box.append(el("p", t.safety), el("p", change.action === "remove" ? t.detach : t.pin), controls);
      open(box, heading);
    });
  }
  function submit(body) { return request(body, () => list(t.submitted), true); }

  function file(scope, s) {
    const box = el("div", null, "watch-card"), heading = el("h2", t.read);
    box.append(heading, el("p", name(scope)), el("h3", s.repo), facts([
      ["branch", s.branch], ["root", s.root || t.top], ["current", s.commit], ["previous", s.previous]
    ]));
    const path = field(box, "file", null, "README.md");
    const controls = el("div", null, "watch-row");
    controls.append(button("read", () => read(false), true));
    if (s.previous) controls.append(button("compare", () => read(true)));
    controls.append(button("cancel", () => list()));
    box.append(controls);
    open(box, heading);
    function read(compare) {
      const target = {action:"read", id:s.id, binding:s.binding, path:path.value.trim()};
      const commits = compare ? [s.previous, s.commit] : [s.commit];
      const article = el("article", null, "watch-card");
      const title = el("h2", s.repo + " · " + [s.root, target.path].filter(Boolean).join("/"));
      article.append(title);
      function next(commit) {
        request({...target, commit}, data => {
          if (data.commit !== commit || data.path !== target.path || typeof data.text !== "string") throw new Error();
          article.append(facts([[commit === s.previous ? "previous" : "current", commit]]),
            el("pre", data.text, "watch-passage"));
          if (commits.length) return next(commits.shift());
          const project = window.workspaceSetup?.start(() => ({reference:data.reference}), scope.kind === "offering" ? scope.id : undefined);
          if (project && data.reference) article.append(project);
          article.append(button("close", () => list()));
          open(article, title);
        });
      }
      next(commits.shift());
    }
  }

  // A session change, denied check or interrupted read clears the whole
  // projection. Reconcile an uncertain submission with GET, never a retry POST.
  async function request(body, paint, mutation = false, recheck = false) {
    if (sessionGuard.closed || document.hidden) return;
    clearTimeout(poll);
    call?.abort();
    const controller = call = new AbortController();
    const active = () => call === controller && !sessionGuard.closed;
    if (!recheck) {
      const focus = panel.contains(document.activeElement);
      panel.replaceChildren();
      empty.hidden = true;
      status.textContent = mutation ? t.saving : t.loading;
      if (focus) status.focus();
    }
    try {
      const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])};
      if (body) Object.assign(options, {method:"POST", body:JSON.stringify({revision, ...body}),
        headers:{"content-type":"application/json", "x-csrf-token":current.token}});
      let response = await fetch("/workspace/watches", options);
      // A host tick can settle a queued operation during the status read.
      if (!body && response.status === 412 && active()) response = await fetch("/workspace/watches", options);
      if (!active()) return;
      if (response.type === "opaqueredirect" || [401,403].includes(response.status)) return sessionGuard.restart();
      if (response.status === 409) return location.reload();
      if (body && [400,404,412].includes(response.status))
        return list(response.status === 412 ? t.stale : t.invalid);
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!active()) return;
      if (data.login !== login || data.revision !== revision) return sessionGuard.restart();
      paint(data);
    } catch {
      if (!active()) return;
      if (mutation) return list(t.lost);
      end();
      status.textContent = t.failed;
      panel.append(button("reload", () => list()));
    } finally {
      if (active()) call = undefined;
    }
  }
  for (const event of ["session-ended","session-unavailable"]) window.addEventListener(event, end);
  document.addEventListener("visibilitychange", () => { if (document.hidden) end(); });
  window.addEventListener("session-validated", () => {
    if (!call && (!current || Date.now() - checked > 120000)) list("", 0, !!current);
  });
  list();
})();
`;
