export const preferenceLabels = {
  en: {
    title: "Preferences", close: "Done", account: "My account", item: "This item",
    manageKey: "Manage my Anthropic API key (new tab)",
    personal: "My account", temporary: "This tab", page: "This view", organisation: "Organisation", offering: "Primary offering",
    project: "Project", language: "Language", theme: "Theme", order: "Queue order", view: "Opening view",
    en: "English", de: "Deutsch", light: "Light", navy: "Navy", oldest: "Oldest first", newest: "Newest first",
    priority: "Priority", work: "My Work", context: "Common Context", projects: "Projects",
    accountHint: "Save a default for all your devices. Reset follows the current inherited value.",
    itemHint: "Try a different language or theme until you leave this item or reload the tab.",
    current: "In use", save: "Save", reset: "Reset", apply: "Apply here", reapply: "Reapply",
    loading: "Checking preferences…", saving: "Saving…", saved: "Saved for your account.",
    cleared: "Your account now follows the inherited value.", applied: "Updated for this item only.",
    unavailable: "Account preferences unavailable. Showing inherited defaults.", retry: "Check again",
    ignored: "A setting is invalid or no longer permitted. The nearest permitted default applies.",
    failed: "Save unconfirmed. Check the current value before trying again.",
    unsaved: "The server still has the previous value. You can reapply your change.",
    conflict: "This setting changed on another device. Review the confirmed value before reapplying.",
  },
  de: {
    title: "Einstellungen", close: "Fertig", account: "Mein Konto", item: "Diese Aufgabe",
    manageKey: "Meinen Anthropic-API-Schlüssel verwalten (neuer Tab)",
    personal: "Mein Konto", temporary: "Dieser Tab", page: "Diese Ansicht", organisation: "Organisation", offering: "Primäres Angebot",
    project: "Projekt", language: "Sprache", theme: "Design", order: "Reihenfolge", view: "Startansicht",
    en: "English", de: "Deutsch", light: "Hell", navy: "Navy", oldest: "Älteste zuerst", newest: "Neueste zuerst",
    priority: "Priorität", work: "Meine Arbeit", context: "Gemeinsamer Kontext", projects: "Projekte",
    accountHint: "Speichere einen Standard für alle deine Geräte. Zurücksetzen übernimmt die aktuelle Vorgabe.",
    itemHint: "Probiere Sprache oder Design aus, bis du die Aufgabe verlässt oder den Tab neu lädst.",
    current: "Aktiv", save: "Speichern", reset: "Zurücksetzen", apply: "Hier anwenden", reapply: "Erneut anwenden",
    loading: "Einstellungen werden geprüft…", saving: "Wird gespeichert…", saved: "Für dein Konto gespeichert.",
    cleared: "Dein Konto übernimmt jetzt die aktuelle Vorgabe.", applied: "Nur für diese Aufgabe geändert.",
    unavailable: "Kontoeinstellungen nicht verfügbar. Die vererbten Vorgaben gelten.", retry: "Erneut prüfen",
    ignored: "Eine Einstellung ist ungültig oder nicht mehr erlaubt. Die nächste zulässige Vorgabe gilt.",
    failed: "Speichern nicht bestätigt. Prüfe vor dem nächsten Versuch den aktuellen Wert.",
    unsaved: "Der Server hat noch den bisherigen Wert. Du kannst deine Änderung erneut anwenden.",
    conflict: "Auf einem anderen Gerät geändert. Prüfe vor dem erneuten Anwenden den bestätigten Wert.",
  },
};

export const PREFERENCES_CSS = `
#open-preferences,#preferences button,#preferences select {
  font:inherit; padding:.5rem .7rem; min-height:2.6rem; max-width:100%; border-radius:.5rem;
  background:var(--tile); color:var(--accent); border:1px solid var(--line); cursor:pointer; overflow-wrap:anywhere
}
#preferences button:enabled:hover,#open-preferences:hover { border-color:var(--accent) }
#preferences button:disabled { cursor:default; color:var(--muted) }
#preferences button[aria-pressed=true],#preferences button.save:enabled {
  color:var(--accentFg); background:var(--accent); border-color:var(--accent)
}
#preferences select { color:var(--fg); border-color:var(--muted); min-width:0; flex:1 1 11rem }
#preferences {
  width:min(36rem,100%); max-width:100%; box-sizing:border-box; padding:0 clamp(.9rem,4vw,1.5rem) .5rem;
  border-radius:1rem; border:1px solid var(--line); background:var(--tile); color:var(--fg);
  overflow:auto; overscroll-behavior:contain; scroll-padding-block:6rem 1rem
}
#preferences::backdrop { background:#06142b88 }
.item-links button {
  font:inherit; padding:.45rem .2rem; min-height:2.6rem; background:none; color:var(--accent);
  border:none; text-decoration:underline; text-underline-offset:.22em; cursor:pointer
}
.settings-head,.settings-row { display:flex; align-items:center; flex-wrap:wrap; gap:.5rem }
.settings-head { justify-content:space-between; padding:.85rem 0; background:var(--tile) }
@media (min-height:36rem) { .settings-head { position:sticky; top:0 } }
.settings-head h2 { margin:0 }
.settings-row { margin-block:.5rem }
.settings-row button { font-size:.94rem }
#preferences section { border-top:1px solid var(--line); padding:.9rem 0 .5rem; margin-top:.7rem }
#preferences label { font-weight:700 }
#preferences p { font-size:.92rem; margin:.3rem 0 }
.settings-source { font-size:.85rem; color:var(--muted); display:block }
.settings-warning,#preferences p.settings-warning {
  padding:.65rem; background:var(--urgent); color:var(--warnText); border-radius:.5rem; margin:.5rem 0
}
`;

// The only lifetime for a temporary choice is this document's current item.
// No web storage, copied link, or history entry can carry it to another tab.
export const PREFERENCES_JS = `
window.workspacePreferences = (() => {
  const labels = ${JSON.stringify(preferenceLabels)};
  const { login, revision } = document.body.dataset;
  const app = document.getElementById("app").dataset;
  const dialog = document.getElementById("preferences");
  let item, temporary = {}, generation = 0, refreshPage = false;
  const create = (tag, text, className) => {
    const n = document.createElement(tag);
    if (text) n.textContent = text;
    if (className) n.className = className;
    return n;
  };
  const button = (text, click, cls) => {
    const n = create("button", text, cls);
    n.type = "button";
    n.addEventListener("click", click);
    return n;
  };
  function display() {
    const { preferences } = item.body;
    return {
      language: temporary.language ?? preferences.language.value,
      theme: temporary.theme ?? preferences.theme.value,
    };
  }
  function applyTemporary(field, value) {
    if (value === null) delete temporary[field];
    else if (item.body.preferences[field].choices.includes(value)) temporary[field] = value;
    item.repaint();
  }
  function leave(ref) {
    if (item && ref && (ref === item.body.selection.ref || ref === item.alternate)) return;
    if (dialog.open) dialog.close();
    item = undefined;
    temporary = {};
  }
  function reload(project = app.project) {
    const url = new URL(location.href);
    url.search = new URLSearchParams({view:app.view});
    if (project) url.searchParams.set("project", project);
    window.history.replaceState(window.history.state, "", url);
    location.reload();
  }
  function open() {
    const project = item?.body.selection.project ?? app.project;
    const query = new URLSearchParams({revision});
    if (project) query.set("project", project);
    const mode = item ? display() : {language:document.documentElement.lang, theme:document.documentElement.dataset.theme};
    let t = labels[mode.language], local = !!item, snapshot, uncertain;
    const conflicts = new Map();
    const accountEdits = {}, itemEdits = {};
    const heading = create("h2", t.title);
    heading.id = "preferences-title";
    heading.tabIndex = -1;
    const head = create("div", null, "settings-head");
    const done = button(t.close, () => dialog.close());
    // Keep the editor open until the bounded write either returns or offers
    // reconciliation. Session invalidation can still close it immediately.
    const preventCancel = event => { if (done.disabled) event.preventDefault(); };
    dialog.addEventListener("cancel", preventCancel);
    dialog.addEventListener("close", () => dialog.removeEventListener("cancel", preventCancel), {once:true});
    head.append(heading, done);
    const status = create("p"), content = create("div");
    status.setAttribute("role", "status");
    dialog.lang = mode.language;
    dialog.dataset.theme = mode.theme;
    dialog.replaceChildren(head, status, content);
    dialog.showModal();
    heading.focus();

    function paint(message, focus) {
      const { preferences, preferencesUnavailable } = snapshot;
      status.textContent = message || "";
      content.replaceChildren();
      if (preferencesUnavailable) {
        content.append(create("p", t.unavailable, "settings-warning"), button(t.retry, () => request()));
      }
      if (item) {
        const tabs = create("div", null, "settings-row");
        for (const here of [true, false]) {
          const b = button(here ? t.item : t.account, () => {
            local = here;
            paint();
            content.querySelector('[aria-pressed="true"]').focus();
          });
          b.setAttribute("aria-pressed", String(local === here));
          tabs.append(b);
        }
        content.append(tabs);
      }
      content.append(create("p", local ? t.itemHint : t.accountHint));
      for (const field of local ? ["language","theme"] : ["language","theme","order","view"]) {
        const p = preferences[field], group = create("section");
        const label = create("label", t[field]), select = create("select");
        select.autocomplete = "off";
        select.id = label.htmlFor = "preference-" + field;
        const sources = p.sources.slice();
        if (local && temporary[field]) sources.push({level:"temporary", value:temporary[field]});
        if (!item && !refreshPage && mode[field] && mode[field] !== p.value) {
          sources.push({level:"page", value:mode[field]});
        }
        const current = sources.at(-1);
        group.append(label, create("p", t.current + " · " + t[current.value] + " · " + t[current.level]));
        for (const source of sources) {
          const name = source.name ? " · " + source.name + " (" + source.id + ")" : "";
          group.append(create("span", t[source.level] + name + " · " + t[source.value], "settings-source"));
        }
        if (p.ignored) group.append(create("p", t.ignored, "settings-warning"));
        for (const value of p.choices) select.add(new Option(t[value], value));
        const edits = local ? itemEdits : accountEdits;
        select.value = edits[field]?.value ?? (local ? current.value : p.value);
        select.addEventListener("change", () => { edits[field] = {value:select.value, version:p.version}; });
        const row = create("div", null, "settings-row");
        function apply(value) {
          // Preserve unsaved edits to other fields and the versions the
          // user actually saw, even when this save refreshes the snapshot.
          const version = edits[field]?.version ?? p.version;
          delete edits[field];
          if (!local) return request({field, value, version});
          applyTemporary(field, value);
          const updated = display();
          t = labels[updated.language];
          dialog.lang = updated.language;
          dialog.dataset.theme = updated.theme;
          heading.textContent = t.title;
          done.textContent = t.close;
          paint(t.applied, field);
        }
        const applyButton = button(local ? t.apply : t.save, () => apply(select.value), "save");
        const reset = button(t.reset, () => apply(null));
        reset.disabled = local ? !temporary[field] : !p.saved || preferencesUnavailable;
        applyButton.disabled = !local && !!preferencesUnavailable;
        row.append(select, applyButton, reset);
        group.append(row);
        if (!local && conflicts.has(field) && !preferencesUnavailable) {
          const { value:retry, version } = conflicts.get(field);
          group.append(create("p", version === p.version ? t.unsaved : t.conflict, "settings-warning"));
          group.append(button(t.reapply + " · " + (retry === null ? t.reset : t[retry]), () => apply(retry)));
        }
        content.append(group);
      }
      if (!local && snapshot.inferenceCredentials) {
        const link = create("a", t.manageKey);
        link.href = "/credentials/?" + new URLSearchParams({lang:dialog.lang, theme:dialog.dataset.theme});
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        content.append(link);
      }
      if (focus) document.getElementById("preference-" + focus)?.focus();
    }

    async function request(change) {
      const id = ++generation;
      const live = () => generation === id && dialog.open && !sessionGuard.closed;
      status.textContent = change ? t.saving : t.loading;
      content.inert = true;
      done.disabled = !!change;
      try {
        const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(10000)};
        if (change) Object.assign(options, {
          method:"POST", body:JSON.stringify(change),
          headers:{"content-type":"application/json","x-csrf-token":snapshot.token}
        });
        const res = await fetch("/workspace/preferences?" + query, options);
        if (!live()) return;
        if (res.type === "opaqueredirect" || [401,403,404].includes(res.status)) return sessionGuard.restart();
        if (res.status === 409) return location.reload();
        if (!res.ok && res.status !== 412) throw new Error();
        const data = await res.json();
        if (!live()) return;
        if (data.login !== login || data.revision !== revision) return sessionGuard.restart();
        snapshot = data;
        content.inert = false;
        if (item && !data.preferencesUnavailable) {
          const before = display();
          item.body.preferences = data.preferences;
          item.body.preferencesUnavailable = false;
          const after = display();
          if (before.language !== after.language || before.theme !== after.theme) item.repaint();
        }
        // A lost POST response can mean either success or failure. Read
        // first and offer a retry only if the account still differs.
        let msg = "";
        const attempt = change ?? uncertain;
        if (attempt && !data.preferencesUnavailable) {
          const { field, value, version } = attempt;
          const current = data.preferences[field];
          const matches = value === null ? !current.saved :
            current.sources.at(-1).level === "personal" && current.value === value;
          const confirmed = change ? res.status !== 412 : current.version !== version && matches;
          if (confirmed) {
            conflicts.delete(field);
            msg = value === null ? t.cleared : t.saved;
          } else {
            // Saving another field must not dismiss this field's retry.
            conflicts.set(field, attempt);
            msg = current.version === version ? t.unsaved : t.conflict;
          }
          uncertain = undefined;
          refreshPage = true;
        }
        paint(msg, attempt?.field);
      } catch {
        if (!live()) return;
        content.inert = false;
        if (change) uncertain = change;
        status.textContent = uncertain ? t.failed : t.unavailable;
        content.replaceChildren(button(t.retry, () => request()));
      } finally {
        if (live()) done.disabled = false;
      }
    }
    request();
  }
  dialog.addEventListener("close", () => {
    generation++;
    dialog.replaceChildren();
    if (refreshPage && !item && !sessionGuard.closed) reload();
    if (item) document.querySelector('[data-action="preferences"]')?.focus();
  });
  window.addEventListener("session-ended", () => { refreshPage = false; leave(); });
  window.addEventListener("session-unavailable", () => leave());
  document.getElementById("open-preferences").addEventListener("click", () => open());
  for (const link of document.querySelectorAll("[data-work-preference]")) {
    link.addEventListener("click", e => {
      if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      window.history.replaceState(window.history.state, "", link.href);
      location.reload();
    });
  }
  return {
    app, leave, reload,
    get changed() { return refreshPage; },
    item(body, repaint) {
      // Entering the Workbench can upgrade this item's link. Keep its
      // original reference for Back, only until we leave the same item.
      leave(body.requestedRef ?? body.selection.ref);
      const previous = item?.body.selection.ref;
      const alternate = previous === body.selection.ref ? item?.alternate : previous;
      item = {body, repaint, alternate};
      const mode = display(), t = labels[mode.language];
      const control = button(t.title, () => open());
      control.dataset.action = "preferences";
      control.setAttribute("aria-haspopup", "dialog");
      const warning = body.preferencesUnavailable ? t.unavailable :
        Object.values(body.preferences).some(p => p.ignored) ? t.ignored : "";
      const shortcuts = [];
      for (const field of ["language", "theme"]) {
        const next = body.preferences[field].choices.find(v => v !== mode[field]);
        if (!next) continue;
        const shortcut = button(t[next], () => applyTemporary(field, next));
        shortcut.dataset.action = "temporary-" + field;
        shortcut.title = t.itemHint;
        if (field === "language") shortcut.lang = next;
        shortcuts.push(shortcut);
      }
      return {...mode, control, warning, labels:t, shortcuts};
    },
  };
})();
`;
