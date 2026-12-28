// A fresh projection on each disclosure. The editor retains unconfirmed notes
// in tab memory. Only the open states of the disclosures can travel with Back.
const labels = {
  en: {
    title: "Sources, decisions and question", refresh: "Refresh", loading: "Checking context.",
    saving: "Saving changes.", saved: "Context saved.", retry: "Try again", failed: "Could not check the context.",
    uncertain: "Save unconfirmed. Try again to check the same change.", missing: "This selection is unavailable.",
    stale: "The context changed. Review the current values before saving again.",
    invalid: "Could not confirm this change. Check the current values.",
    handling: "Host only. Unclassified sources require review before sharing. Restrictions still apply to derived work after you remove a source.",
    pins: "Pinned sources", empty: "No additional sources.", picker: "Add a source", repository: "Repository",
    number: "Issue or pull request number", inspect: "Check source", pin: "Pin source",
    issue: "GitHub issue", pr: "GitHub pull request", current: "Current revision", pinned: "Pinned revision",
    verified: "Pinned and current", changed: "Source changed", remove: "Remove", review: "Review change",
    accept: "Use current revision", cancel: "Cancel", question: "Open question", decisions: "Decisions",
    notes: "Decisions and question", save: "Save notes", discard: "Discard edits", readOnly: "Read only",
    compare: "Your edits are below. Compare them with the saved notes before continuing.",
    kept: "Your notes are not saved and cannot be saved right now. Copy them before leaving this page.",
    latest: "Saved notes", keep: "Keep my edits", dirty: "Unsaved notes.", pending: "Save or discard your notes before changing sources.",
    connections: "Connections", session: "Session", result: "Factory result", experiment: "Experiment",
    back: "Back to connections", replayed: "Already saved. Showing current context.",
    openExperiment: "Open experiment",
    attempt: "Attempt", check: "Check", build: "Build", acceptPhase: "Acceptance", completed: "Completed",
    interrupted: "Interrupted", active: "Active", paused: "Paused", failedSession: "Failed", stopped: "Stopped", running: "Running",
  },
  de: {
    title: "Quellen, Entscheidungen und Frage", refresh: "Aktualisieren", loading: "Kontext wird geprüft.",
    saving: "Änderungen werden gespeichert.", saved: "Kontext gespeichert.", retry: "Erneut versuchen",
    failed: "Der Kontext konnte nicht geprüft werden.", uncertain: "Speichern unbestätigt. Prüfe dieselbe Änderung erneut.",
    missing: "Diese Auswahl ist nicht verfügbar.", stale: "Der Kontext hat sich geändert. Prüfe die aktuellen Werte vor dem Speichern.",
    invalid: "Die Änderung konnte nicht bestätigt werden. Prüfe die aktuellen Werte.",
    handling: "Nur auf dem Host. Nicht klassifizierte Quellen müssen vor der Weitergabe geprüft werden. Einschränkungen gelten nach dem Entfernen einer Quelle für abgeleitete Inhalte weiter.",
    pins: "Gebundene Quellen", empty: "Keine weiteren Quellen.", picker: "Quelle hinzufügen", repository: "Repository",
    number: "Nummer des Issues oder Pull Requests", inspect: "Quelle prüfen", pin: "Quelle binden",
    issue: "GitHub-Issue", pr: "GitHub-Pull-Request", current: "Aktuelle Version", pinned: "Gebundene Version",
    verified: "Gebunden und aktuell", changed: "Quelle geändert", remove: "Entfernen", review: "Änderung prüfen",
    accept: "Aktuelle Version übernehmen", cancel: "Abbrechen", question: "Offene Frage", decisions: "Entscheidungen",
    notes: "Entscheidungen und Frage", save: "Notizen speichern", discard: "Änderungen verwerfen", readOnly: "Schreibgeschützt",
    compare: "Deine Änderungen stehen unten. Vergleiche sie zuerst mit den gespeicherten Notizen.",
    kept: "Deine Notizen sind nicht gespeichert und lassen sich zurzeit nicht speichern. Kopiere sie, bevor du die Seite verlässt.",
    latest: "Gespeicherte Notizen", keep: "Meine Änderungen behalten", dirty: "Ungespeicherte Notizen.",
    pending: "Speichere oder verwirf deine Notizen, bevor du die Quellen änderst.",
    connections: "Verbindungen", session: "Sitzung", result: "Factory-Ergebnis", experiment: "Experiment",
    back: "Zurück zu den Verbindungen", replayed: "Bereits gespeichert. Der aktuelle Kontext wird angezeigt.",
    openExperiment: "Experiment öffnen",
    attempt: "Versuch", check: "Prüfung", build: "Build", acceptPhase: "Abnahme", completed: "Abgeschlossen",
    interrupted: "Unterbrochen", active: "Aktiv", paused: "Pausiert", failedSession: "Fehlgeschlagen", stopped: "Gestoppt", running: "Läuft",
  },
};

export const CONTEXT_CSS = `
.context-panel { margin-top:1rem; border-top:1px solid var(--line); padding-top:1rem; overflow-wrap:anywhere }
.context-panel summary { cursor:pointer; font-weight:600 }
.context-panel summary::marker { color:var(--muted) }
.context-panel :is(h2,h3,p,dl,ul) { margin:.65rem 0 0 }
.context-panel h2,.context-panel h3 { font-size:1rem; line-height:1.4 }
.context-panel ul { list-style:none; padding:0 }
.context-panel :is(li, .context-candidate, .context-detail, .context-latest) {
  background:var(--tile); padding:.75rem; margin-block:.55rem; border:1px solid var(--line); border-radius:.6rem
}
.context-panel a { display:block; padding-inline:0; font-weight:600 }
.context-panel :is(p,small,dt,label), .context-status { font-size:.875rem; color:var(--muted) }
.context-panel dt { margin-top:.45rem }
.context-panel dd { font: .8125rem/1.5 ui-monospace, monospace }
.context-panel :is(.context-prompt, .context-alert, .context-latest, .context-summary) { white-space:pre-wrap; color:var(--fg) }
.context-panel :is(.context-prompt, .context-alert) { border-inline-start:.2rem solid var(--accent); padding-inline-start:.65rem }
.context-panel .context-alert,.context-status:is([data-state=error],[data-state=conflict]) { color:var(--warnText); border-color:var(--warnText) }
.context-panel .context-actions,.context-status:not(:empty) { display:flex; flex-wrap:wrap; align-items:center; gap:.5rem; margin-top:.6rem }
.context-panel .workbench-button { font-size:.875rem; padding:.5rem .65rem }
.context-panel :is(.context-save,.context-pin,.context-accept):enabled { color:var(--accentFg); background:var(--accent) }
.context-panel details { padding:.65rem 0; border-top:1px solid var(--line); margin-top:.65rem; font-size:.9375rem }
.context-panel label { display:block; margin-top:.55rem; font-weight:600 }
.context-panel :is(input, select) {
  display:block; width:100%; min-width:0; margin-top:.2rem; padding:.5rem; min-height:2.75rem; font:inherit;
  background:var(--tile); color:var(--fg); border:1px solid var(--muted); border-radius:.5rem
}
.context-panel textarea { height:7.5rem; font:inherit; padding:.55rem; margin-bottom:.35rem }
.context-panel .context-question { height:5rem }
.context-panel .context-connections li { margin:.35rem 0; padding:0; border:0 }
.context-panel .context-connections button { display:block; width:100%; text-align:left }
.context-panel .context-connections small { display:block; margin-bottom:.25rem }
`;

export const CONTEXT_JS = `
  function contextPanel({selection, live, draft}) {
    const x = ${JSON.stringify(labels)}[lang];
    const {project, ref} = selection;
    const base = {revision, ref, scope};
    const panel = el("details", null, "context-panel");
    const status = el("div", null, "context-status"), content = el("div");
    status.setAttribute("role", "status");
    status.tabIndex = -1;
    panel.append(el("summary", x.title), status, content);

    const local = draft.contextEditor ??= {};
    panel.unsaved = draft.dirtyContext = () => !!(local.edits || local.pending);
    let sequence = 0, picker, notes, beforeDetail;
    let flags = {};
    panel.capture = () => ({open:panel.open, picker:picker?.open ?? !!flags.picker, notes:notes?.open ?? !!flags.notes});
    panel.restore = state => {
      flags = state ?? {};
      panel.open = !!flags.open;
    };
    const layout = () => panel.dispatchEvent(new Event("workbench-layout"));
    function clear() {
      flags = panel.capture();
      picker = notes = undefined;
      content.replaceChildren();
      status.replaceChildren();
    }
    function button(label, name, action) {
      const control = el("button", label, "workbench-button context-" + name);
      control.type = "button";
      control.addEventListener("click", action);
      return control;
    }
    function row(...controls) {
      const group = el("div", null, "context-actions");
      group.append(...controls);
      return group;
    }
    function state(mode, message) {
      status.dataset.state = mode;
      status.textContent = message || "";
    }
    function field(parent, tag, name, labelText) {
      const label = el("label", labelText), control = el(tag, null, "context-" + name);
      label.htmlFor = control.id = "context-" + name;
      control.autocomplete = "off";
      control.spellcheck = false;
      parent.append(label, control);
      return control;
    }
    function disclosure(name) {
      const section = el("details", null, "context-" + name);
      section.append(el("summary", x[name]));
      section.open = !!flags[name];
      return section;
    }
    const time = at => new Date(at).toLocaleString(lang);
    const outcome = value => value === "failed" ? x.failedSession : x[value];
    const connectionLabel = item => item.kind === "experiment" ? item.label :
      [item.phase === "accept" ? x.acceptPhase : x[item.phase], outcome(item.status), time(item.createdAt)].join(" · ");
    const notesEditable = data => data.editable && data.token && data.notesAvailable !== false && data.notesEditable !== false;

    function display(data, restored) {
      content.className = "context-ready";
      const {editable, token, version} = data;
      const actions = [];
      function save(change) {
        if (!editable || !token || local.pending) return;
        local.pending = {token, body:{...change, base:version, requestId:crypto.randomUUID()}};
        request({}, local.pending);
      }
      function source(s, candidate = false) {
        const entry = el(candidate ? "div" : "li", null, candidate ? "context-candidate" : "");
        const origin = s.repo + "#" + s.number, link = el("a", s.title, "context-source");
        link.href = "/workspace?" + new URLSearchParams({item:s.ref}) + "#workbench";
        entry.append(el("small", x[s.type] + " · " + origin), link);
        const pin = el("dl");
        const changed = s.pinned && s.pinned !== s.sourceRevision;
        if (changed) {
          entry.append(el("p", x.changed, "context-alert"));
          pin.append(el("dt", x.pinned), el("dd", s.pinned, "context-pinned"));
        }
        pin.append(el("dt", s.pinned && !changed ? x.verified : x.current),
          el("dd", s.sourceRevision, "context-current" + (s.pinned && !changed ? " context-pinned" : "")));
        entry.append(pin);
        if (!s.editable || !editable || !token) return entry;
        const controls = row();
        function action(name, click) {
          const control = button(x[name], name, click);
          control.setAttribute("aria-label", x[name] + " · " + origin);
          control.disabled = !!local.edits;
          actions.push(control);
          return control;
        }
        const apply = action => save({action, source:s.ref, sourceRevision:s.sourceRevision});
        if (candidate) {
          if (s.pinned) return entry;
          controls.append(action("pin", () => apply("pin")));
        } else {
          if (changed) {
            const review = action("review", () => {
              const accept = action("accept", () => apply("repin"));
              const cancel = button(x.cancel, "cancel", () => {
                controls.replaceChildren(review, remove);
                review.focus();
              });
              controls.replaceChildren(accept, cancel);
              accept.focus();
            });
            controls.append(review);
          }
          const remove = action("remove", () => apply("remove"));
          controls.append(remove);
        }
        entry.append(controls);
        return entry;
      }

      if (data.notesAvailable !== false && data.question) {
        content.append(el("h2", x.question), el("p", data.question, "context-prompt"));
      }
      const pins = el("ul", null, "context-pins");
      content.append(el("h2", x.pins), pins);
      for (const s of data.sources) pins.append(source(s));
      if (!data.sources.length) content.append(el("p", x.empty));
      content.append(el("p", x.handling, "context-handling"));
      const blocked = el("p", x.pending, "context-alert");
      blocked.hidden = !local.edits || !notesEditable(data);
      content.append(blocked);
      let focus;
      if (editable && token && data.repositories.length) {
        picker = disclosure("picker");
        const form = el("form");
        const repo = field(form, "select", "repo", x.repository);
        for (const r of data.repositories) repo.add(new Option(r, r));
        if (data.repositories.includes(local.repo)) repo.value = local.repo;
        const number = field(form, "input", "number", x.number);
        number.inputMode = "numeric";
        number.required = true;
        number.maxLength = 10;
        number.pattern = "[1-9][0-9]{0,9}";
        number.value = local.repo === repo.value ? local.number || "" : "";
        const inspect = el("button", x.inspect, "workbench-button context-inspect");
        inspect.type = "submit";
        form.append(row(inspect));
        picker.append(form);
        content.append(picker);
        const candidate = el("div");
        if (data.candidate) {
          picker.open = true;
          candidate.append(source(data.candidate, true));
          focus = candidate.querySelector(".context-source");
        }
        picker.append(candidate);
        form.addEventListener("input", () => candidate.replaceChildren());
        form.addEventListener("submit", event => {
          event.preventDefault();
          local.repo = repo.value;
          local.number = number.value;
          request({repo:repo.value, number:number.value});
        });
      }

      if (data.notesAvailable !== false) {
        notes = disclosure("notes");
        if (local.edits) notes.open = true;
        content.append(notes);
        const comparison = el("div", null, "context-latest");
        comparison.hidden = true;
        notes.append(comparison);
        const decisions = field(notes, "textarea", "decisions", x.decisions);
        const question = field(notes, "textarea", "question", x.question);
        decisions.maxLength = question.maxLength = 4000;
        decisions.value = (local.edits || data).decisions;
        question.value = (local.edits || data).question;
        decisions.readOnly = question.readOnly = !notesEditable(data);
        if (decisions.readOnly) {
          notes.append(el("p", x.readOnly));
          if (local.edits) notes.append(el("p", x.kept, "context-alert"), row(button(x.discard, "discard", () => {
            local.edits = null;
            request();
          })));
        } else {
          const commit = button(x.save, "save", () => save({
            action:"notes", decisions:decisions.value, question:question.value,
          }));
          const discard = button(x.discard, "discard", () => {
            decisions.value = data.decisions;
            question.value = data.question;
            edit();
            decisions.focus();
          });
          notes.append(row(commit, discard));
          function edit(initial = false) {
            const dirty = decisions.value !== data.decisions || question.value !== data.question;
            local.edits = dirty ? {base:local.edits?.base ?? version, decisions:decisions.value, question:question.value} : null;
            blocked.hidden = !dirty;
            for (const action of actions) action.disabled = dirty;
            const conflict = dirty && local.edits.base !== version;
            if (!initial) {
              if (conflict) state("conflict", x.stale);
              else state(dirty ? "dirty" : "ready", dirty ? x.dirty : "");
            }
            commit.disabled = !dirty || conflict;
            discard.disabled = !dirty;
            comparison.hidden = !conflict;
            if (conflict && !comparison.children.length) {
              const keep = button(x.keep, "keep", () => {
                local.edits.base = version;
                edit();
                decisions.focus();
              });
              comparison.append(el("strong", x.latest), el("p", data.decisions), el("p", data.question),
                el("p", x.compare), row(keep));
            }
          }
          edit(true);
          decisions.addEventListener("input", () => edit());
          question.addEventListener("input", () => edit());
        }
      }

      if (data.connections.length) {
        const list = el("ul", null, "context-connections");
        content.append(el("h2", x.connections), list);
        for (const item of data.connections) {
          const li = el("li");
          const inspect = button(null, item.kind, () => {
            beforeDetail = page.scrollTop;
            request({connection:item.id});
          });
          inspect.append(el("small", x[item.kind]), el("span", connectionLabel(item), "context-caption"));
          li.append(inspect);
          list.append(li);
          if (item.id === restored) focus = inspect;
        }
      }
      content.append(row(button(x.refresh, "refresh", () => request({}, null, "refreshed"))));
      return focus;
    }

    function detail(item) {
      const section = el("div", null, "context-detail");
      const back = button(x.back, "back", () => request({}, null, "back", item.id));
      const summary = item.attempts?.length ? item.attempts.map(a =>
        x.attempt + " " + a.sequence + " · " + outcome(a.outcome) + "\\n" +
        [a.startedAt, a.endedAt].filter(Boolean).map(time).join(" – ")).join("\\n\\n") : item.summary;
      section.append(back, el("p", x[item.kind]), el("h2", connectionLabel(item)), el("p", summary, "context-summary"));
      if (item.kind === "experiment" && item.locator)
        section.append(button(x.openExperiment, "open-experiment", () =>
          panel.dispatchEvent(new CustomEvent("open-experiment", {detail:item.locator}))));
      content.append(section);
      return back;
    }

    async function request(query = {}, change, notice, restored) {
      const seq = ++sequence;
      const active = () => seq === sequence && panel.open && live();
      if (!active()) return;
      clear();
      content.className = "";
      state(change ? "saving" : "loading", change ? x.saving : x.loading);
      const interacted = !!(change || notice || query.connection || query.repo);
      if (interacted) status.focus();
      const retry = () => {
        state("error", local.pending ? x.uncertain : x.failed);
        status.append(button(x.retry, "retry", () => request(query, local.pending, notice, restored)));
        layout();
      };
      try {
        const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(30000)};
        if (change) Object.assign(options, {method:"POST", body:JSON.stringify(change.body),
          headers:{"content-type":"application/json","x-csrf-token":change.token}});
        const response = await fetch("/workspace/context?" + new URLSearchParams({...base, ...query}), options);
        if (!active()) return;
        if (response.type === "opaqueredirect" || [401,403,409].includes(response.status)) return sessionGuard.restart();
        if ([400,404,412,422].includes(response.status)) {
          if (!change && !query.repo && !query.connection) {
            if (response.status === 404) return detailMessage(t.gone, false);
            throw new Error();
          }
          local.pending = null;
          if (response.status === 404) local.repo = local.number = "";
          return request({}, null, response.status === 412 ? "stale" : response.status === 404 ? "missing" : "invalid");
        }
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!active()) return;
        if (data.login !== login || data.revision !== revision || data.ref !== ref || data.project !== project)
          return sessionGuard.restart();
        if (!await currentWorkspaceScope(active)) return;
        // Drop typed notes only with the access to them. A closed item or a
        // source that cannot be checked right now leaves them for copying.
        if (data.notesAvailable === false) local.edits = null;
        if (change) {
          local.pending = null;
          // A successful replay can return another editor's more recent
          // notes. Leave both versions available for explicit comparison.
          if (change.body.action === "notes" && local.edits &&
              data.decisions === change.body.decisions && data.question === change.body.question) local.edits = null;
          if (change.body.action === "pin") {
            flags.picker = false;
            local.repo = local.number = "";
          }
        } else if (local.pending) {
          // The tab may have been repainted during a write. Only a deliberate
          // retry reuses that request. Never infer acceptance from a refresh.
          if (local.pending.body.action === "notes" ? notesEditable(data) : data.editable) return retry();
          local.pending = null;
        }
        if (local.repo && !data.repositories.includes(local.repo)) local.repo = local.number = "";
        const focus = query.connection && data.detail?.id === query.connection ? detail(data.detail) : display(data, restored);
        if (local.edits && !notesEditable(data)) state("conflict", x.kept);
        else if (local.edits && local.edits.base !== data.version) state("conflict", x.stale);
        else if (change) state("saved", data.replayed ? x.replayed : x.saved);
        else if (notice === "stale" || notice === "invalid") state("conflict", x[notice]);
        else if (notice === "missing" || (query.connection && !focus)) state("error", x.missing);
        else state("ready");
        // A slow read must not take the cursor back from the document.
        if (focus && document.activeElement === status) {
          focus.focus({preventScroll:!!restored});
          if (restored) page.scrollTop = beforeDetail;
        }
        layout();
      } catch {
        if (active()) retry();
      }
    }

    panel.addEventListener("toggle", () => {
      if (!live()) return;
      if (panel.open) request();
      else {
        ++sequence;
        clear();
        status.dataset.state = "closed";
      }
    });
    return panel;
  }
`;
