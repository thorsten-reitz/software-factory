// Private working copies have their own editor, save queue and review.
// No alternative text enters the document autosave or assistant controls.
const labels = {
  en: {
    title: "Private experiments", name: "Experiment name", fork: "Create private copy", open: "Open",
    privacy: "Only you can see these copies. The assistant works on the shared document. Nothing is published.",
    empty: "No experiments yet.", editor: "Private alternative", save: "Save alternative", reset: "Undo unsaved edits",
    compare: "Compare versions", discard: "Discard experiment", back: "All experiments", return: "Edit alternative",
    promote: "Review promotion", replace: "Use my alternative instead", confirm: "Promote to working document",
    discardConfirm: "Confirm discard", cancel: "Cancel", refresh: "Refresh", retry: "Try again",
    active: "Active", promoted: "Promoted to working version", discarded: "Discarded", version: "Version",
    original: "Original base", current: "Current working document", alternative: "Private alternative",
    firstChange: "First change from base on line", unchanged: "Unchanged from base",
    changed: "The working document changed after this copy was created. Edit your alternative to include those changes or explicitly choose to replace the current version.",
    replacing: "You chose to replace the current version.", replaceInfo: "The entire alternative will become a new shared version. Check the texts below before confirming.",
    discardInfo: "Discard this private copy? The working document stays unchanged. The decision stays in your history.",
    history: "Experiment history", events: {fork:"Created",edit:"Edited",promote:"Promoted",discard:"Discarded"},
    sources: "Pinned sources", clean: "Save the working document and context before creating or promoting a copy.",
    pending: "Save or undo your private edits before continuing.", large: "Shorten the alternative to 256 KiB before saving.",
    stale: "The sources or restrictions changed. This alternative cannot be promoted.",
    readonly: "Read only", saving: "Saving…", loading: "Checking experiments…", reviewing: "Checking the comparison…",
    review: "Review the promotion", saved: "Saved", dirty: "Unsaved private edits",
    uncertain: "Save unconfirmed. Try again to check the same request.", failed: "Could not check experiments.",
    invalid: "The change was rejected. Check the name, text and available space.",
    unavailable: "This experiment is no longer available.", conflict: "A version changed. Compare again before deciding.",
    latest: "Latest saved alternative", keep: "Keep my edits", use: "Use saved alternative",
    replayed: "Already recorded. Showing the latest version.",
  },
  de: {
    title: "Private Experimente", name: "Name des Experiments", fork: "Private Kopie erstellen", open: "Öffnen",
    privacy: "Nur du siehst diese Kopien. Der Assistent arbeitet am gemeinsamen Dokument. Es wird nichts veröffentlicht.",
    empty: "Noch keine Experimente.", editor: "Private Alternative", save: "Alternative speichern", reset: "Ungespeicherte Änderungen zurücknehmen",
    compare: "Versionen vergleichen", discard: "Experiment verwerfen", back: "Alle Experimente", return: "Alternative bearbeiten",
    promote: "Übernahme prüfen", replace: "Meine Alternative verwenden", confirm: "Ins Arbeitsdokument übernehmen",
    discardConfirm: "Verwerfen bestätigen", cancel: "Abbrechen", refresh: "Aktualisieren", retry: "Erneut versuchen",
    active: "Aktiv", promoted: "Übernommen in Arbeitsversion", discarded: "Verworfen", version: "Version",
    original: "Ausgangsversion", current: "Aktuelles Arbeitsdokument", alternative: "Private Alternative",
    firstChange: "Erste Änderung gegenüber der Ausgangsversion in Zeile", unchanged: "Unverändert gegenüber der Ausgangsversion",
    changed: "Das Arbeitsdokument hat sich seit dem Erstellen der Kopie geändert. Übertrage die Änderungen in deine Alternative oder entscheide ausdrücklich, die aktuelle Version zu ersetzen.",
    replacing: "Du hast dich entschieden, die aktuelle Version zu ersetzen.", replaceInfo: "Die gesamte Alternative wird zur neuen gemeinsamen Version. Prüfe die Texte vor der Bestätigung.",
    discardInfo: "Diese private Kopie verwerfen? Das Arbeitsdokument bleibt unverändert. Die Entscheidung bleibt in deinem Verlauf.",
    history: "Verlauf des Experiments", events: {fork:"Erstellt",edit:"Bearbeitet",promote:"Übernommen",discard:"Verworfen"},
    sources: "Gebundene Quellen", clean: "Speichere Arbeitsdokument und Kontext, bevor du eine Kopie erstellst oder übernimmst.",
    pending: "Speichere deine privaten Änderungen oder nimm sie zurück, bevor du fortfährst.", large: "Kürze die Alternative vor dem Speichern auf 256 KiB.",
    stale: "Quellen oder Einschränkungen haben sich geändert. Diese Alternative kann nicht übernommen werden.",
    readonly: "Schreibgeschützt", saving: "Wird gespeichert…", loading: "Experimente werden geprüft…", reviewing: "Vergleich wird geprüft…",
    review: "Übernahme prüfen", saved: "Gespeichert", dirty: "Ungespeicherte private Änderungen",
    uncertain: "Speichern unbestätigt. Prüfe dieselbe Anfrage erneut.", failed: "Experimente konnten nicht geprüft werden.",
    invalid: "Änderung abgelehnt. Prüfe Namen, Text und verfügbaren Speicherplatz.",
    unavailable: "Dieses Experiment ist nicht mehr verfügbar.", conflict: "Eine Version hat sich geändert. Vergleiche erneut, bevor du entscheidest.",
    latest: "Zuletzt gespeicherte Alternative", keep: "Meine Änderungen behalten", use: "Gespeicherte Alternative verwenden",
    replayed: "Bereits erfasst. Die aktuelle Version wird angezeigt.",
  },
};

export const EXPERIMENT_CSS = `
.experiment-panel { margin-top:1rem; padding:.85rem; border:1px solid var(--line); border-radius:.65rem;
  background:var(--soft); overflow-wrap:anywhere }
.experiment-panel summary { color:var(--accent); font-weight:650; cursor:pointer }
.experiment-panel :is(h2,h3,p,ol,ul,label,.experiment-status) { margin:.7rem 0 0; line-height:1.5 }
.experiment-panel h2,.experiment-panel label { display:block; font-size:1rem; font-weight:650 }
.experiment-panel :is(h3,p,li,small,.experiment-status) { font-size:.875rem }
.experiment-panel :is(small,p) { color:var(--muted) }
.experiment-panel :is(.experiment-warning,.experiment-status[data-state=conflict],.experiment-status[data-state=error],.experiment-status[data-state=dirty]) {
  font-weight:600; color:var(--warnText) }
.experiment-panel input { width:100%; padding:.65rem; font:inherit; border:1px solid var(--muted);
  border-radius:.5rem; color:var(--fg); background:var(--tile); margin-top:.3rem }
.experiment-actions,.experiment-row { display:flex; flex-wrap:wrap; gap:.55rem; align-items:center; margin-top:.65rem }
.experiment-panel :is(.experiment-fork,.experiment-save,.experiment-confirm):enabled { background:var(--accent); color:var(--accentFg) }
.experiment-panel :is(.experiment-fork,.experiment-save,.experiment-confirm):enabled:hover { text-decoration:underline }
.experiment-panel ul { padding:0; list-style:none }
.experiment-row { justify-content:space-between; border-top:1px solid var(--line); padding-top:.65rem }
.experiment-panel pre { max-height:15rem; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere;
  font:.875rem/1.5 ui-monospace,monospace; background:var(--tile); border:1px solid var(--line);
  border-radius:.5rem; padding:.75rem; margin:.2rem 0 .75rem }
.experiment-panel .experiment-editor { height:16rem }
.experiment-panel ol { padding-inline-start:1.5rem }
.experiment-panel summary:focus-visible,.experiment-panel pre:focus-visible { outline:2px solid var(--accent); outline-offset:2px }
`;

export const EXPERIMENT_JS = `
  function experimentPanel({selection, live, draft, documentState, clean, reconcile, connections}) {
    const x = ${JSON.stringify(labels)}[lang], {ref,project} = selection;
    const local = draft.experiment ??= {};
    draft.dirtyExperiment = () => !!(local.pending || local.edits);
    const panel = el("details", null, "experiment-panel");
    panel.hidden = true;
    const status = el("div", null, "experiment-status"), body = el("div");
    status.setAttribute("role", "status");
    status.tabIndex = -1;
    panel.append(el("summary", x.title), status, body);
    const visible = () => live() && panel.open && !!documentState()?.experiments;
    let seq = 0, busy = false, version, data, editor, update, cancel;
    const warning = text => el("p", text, "experiment-warning");
    function state(value, message = x[value]) {
      status.dataset.state = value;
      status.textContent = message || "";
    }
    function button(key, click, label = x[key]) {
      const b = el("button", label, "workbench-button experiment-" + key);
      b.type = "button";
      b.addEventListener("click", () => {
        if (!busy && visible() && b.isConnected && !b.disabled) click();
      });
      return b;
    }
    function actions(...buttons) {
      const row = el("div", null, "experiment-actions");
      row.append(...buttons);
      body.append(row);
    }
    function capture() {
      if (editor && data?.selected) local.position = {
        locator:data.selected.locator, version:data.selected.version,
        selection:[editor.selectionStart, editor.selectionEnd, editor.selectionDirection], scroll:editor.scrollTop
      };
    }
    panel.capture = () => {
      capture();
      local.open = panel.open;
      return panel.open && local.position;
    };
    function clear() {
      capture();
      editor = update = cancel = data = undefined;
      body.replaceChildren();
    }
    function write(command) {
      if (!data?.token || local.pending) return;
      const change = {token:data.token, body:command.action === "review" ? command :
        {...command, requestId:crypto.randomUUID()}};
      if (command.action !== "review") local.pending = change;
      request(null, change);
    }
    const ready = () => clean() && documentState().editable &&
      data?.version === documentState().document.version;
    const title = item => [x[item.status], item.promotedVersion, x.original + " " + item.base,
      x.version + " " + item.version].filter(Boolean).join(" · ");
    function listing() {
      local.id = local.position = undefined;
      body.append(el("p", x.privacy));
      let name;
      if (data.canFork && data.token) {
        const label = el("label", x.name);
        name = el("input", null, "experiment-name");
        name.id = label.htmlFor = "experiment-name";
        name.maxLength = 80;
        name.autocomplete = "off";
        name.value = local.label || "";
        const fork = button("fork", () => write({action:"fork", base:data.base, label:name.value.trim()}));
        const hint = warning(x.clean);
        update = () => {
          local.label = name.value;
          hint.hidden = ready();
          fork.disabled = !ready() || !name.value.trim() || name.value.length > 80;
        };
        name.addEventListener("input", update);
        body.append(label, name, hint);
        actions(fork);
        update();
      } else if (data.stale) body.append(warning(x.stale));
      const list = el("ul");
      for (const item of data.items) {
        const row = el("li", null, "experiment-row");
        row.dataset.state = item.status;
        row.append(button("open", () => request(item.id, null, "open"), item.label), el("small", title(item)));
        list.append(row);
      }
      body.append(data.items.length ? list : el("p", x.empty));
      actions(button("refresh", () => request()));
      return name || status;
    }
    function history(item) {
      const list = el("ol");
      for (const event of item.history) {
        list.append(el("li", [x.events[event.action], x.version + " " + event.version,
          "@" + event.actor, new Date(event.at).toLocaleString(lang)].join(" · ")));
      }
      body.append(el("h3", x.history), list);
    }
    function preview(key, text, label) {
      const block = el("pre", text, "experiment-" + key);
      block.tabIndex = 0;
      block.setAttribute("aria-label", label);
      body.append(el("h3", label), block);
    }
    function comparison(item, confirm) {
      const {id,version,diverged} = item;
      const review = {id,version,base:data.base,resolve:diverged};
      const back = button("return", () => show(data, "edit"));
      const undo = () => show(data, "compare");
      const promote = button("promote", () => write({action:"review", ...review}));
      let resolved = !diverged || confirm;
      const replace = button("replace", () => {
        resolved = true;
        update();
        promote.focus();
      });
      const complete = button("confirm", () => write({action:"promote", ...review, review:data.review}));
      const hint = warning(x.clean);
      const changed = warning(x.changed);
      function difference(text) {
        if (text === item.original) return x.unchanged;
        let line = 1;
        for (let i = 0; text[i] === item.original[i]; i++) if (text[i] === "\\n") line++;
        return x.firstChange + " " + line;
      }
      preview("base", item.original, x.original + " · " + item.base);
      preview("current", item.current, x.current + " · " + data.version + " · " + difference(item.current));
      preview("alternative", item.text, x.alternative + " · " + version + " · " + difference(item.text));
      if (!item.canPromote || !data.token) {
        actions(back);
        return;
      }
      if (diverged) body.append(changed);
      body.append(hint);
      if (confirm) {
        body.append(warning(x.replaceInfo));
        actions(complete, button("cancel", undo));
        cancel = undo;
      } else actions(back, ...(diverged ? [replace] : []), promote);
      update = () => {
        hint.hidden = ready();
        if (diverged) changed.textContent = resolved ? x.replacing : x.changed;
        replace.disabled = !ready() || resolved;
        promote.disabled = !ready() || !resolved;
        complete.disabled = !ready() || !data.review;
      };
      update();
    }
    function edit(item, back) {
      const { id, version, text } = item;
      const label = el("label", x.editor);
      const field = editor = el("textarea", null, "experiment-editor");
      field.id = label.htmlFor = "experiment-editor";
      field.autocomplete = "off";
      field.readOnly = !item.editable || !data.token;
      field.value = local.edits?.text ?? text;
      const conflict = local.edits && local.edits.version !== version;
      const hint = warning(x.pending);
      const save = button("save", () => write({action:"edit", id,version,text:field.value}));
      const use = () => {
        local.edits = undefined;
        show(data, "edit");
      };
      const reset = button("reset", use);
      const compare = button("compare", () => request(id, null, "compare"));
      const discard = button("discard", () => request(id, null, "discard"));
      if (conflict) {
        preview("latest", text, x.latest);
        const keep = button("keep", () => {
          local.edits.version = version;
          show(data, "edit");
        });
        actions(...(field.readOnly ? [] : [keep]), button("use", use));
      }
      if (field.readOnly) body.append(el("p", x.readonly));
      body.append(label, field, hint);
      actions(...(field.readOnly ? [] : [save]), reset, compare, ...(item.canDiscard ? [discard] : []), back);
      update = () => {
        const dirty = !!local.edits;
        const large = dirty && new TextEncoder().encode(field.value).length > 256 * 1024;
        save.disabled = !!conflict || !dirty || large;
        back.disabled = discard.disabled = compare.disabled = dirty;
        reset.hidden = !dirty || !!conflict;
        hint.textContent = large ? x.large : x.pending;
        hint.hidden = !dirty || !!conflict;
      };
      field.addEventListener("input", () => {
        if (field !== editor || field.readOnly) return;
        local.edits = field.value === text && !conflict ? undefined :
          {text:field.value, version:local.edits?.version ?? version};
        state(conflict ? "conflict" : local.edits ? "dirty" : "saved");
        update();
      });
      field.addEventListener("keydown", e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          save.click();
        }
      });
      const pos = local.position;
      if (pos && pos.locator === item.locator && (pos.version === version || local.edits))
        field.setSelectionRange(...pos.selection);
      update();
      if (conflict) state("conflict");
      else if (local.edits) state("dirty");
      return field;
    }
    function detail(item, mode) {
      local.id = item.id;
      const back = button("back", () => request(null, null, "back"));
      const decision = el("p", title(item), "experiment-decision");
      decision.dataset.state = item.status;
      body.append(el("h2", item.label), decision);
      if (item.stale) body.append(warning(x.stale));
      if (item.pins.length) {
        const pins = el("ul");
        for (const pin of item.pins) pins.append(el("li", pin.repo + "#" + pin.number + " · " + pin.revision));
        body.append(el("h3", x.sources), pins);
      }
      let focus = status;
      if (item.status !== "active") {
        local.position = undefined;
        if (local.edits) {
          // Another tab may have made a final decision during this edit.
          // The owner can copy the local text, never reopen the decision.
          preview("local", local.edits.text, x.dirty);
          actions(button("reset", () => { local.edits = undefined; show(data, "edit"); }));
        } else actions(back);
      } else if (mode === "discard" && item.canDiscard && !local.edits) {
        cancel = () => show(data, "edit");
        body.append(warning(x.discardInfo));
        actions(button("confirm", () => write({action:"discard", id:item.id,version:item.version}), x.discardConfirm),
          button("cancel", cancel));
      } else if (typeof item.text !== "string") {
        actions(...(item.canDiscard ? [button("discard", () => request(item.id, null, "discard"))] : []), back);
      } else if ((mode === "compare" || mode === "review") && !local.edits) {
        comparison(item, mode === "review" && !!data.review);
      } else {
        body.append(el("p", x.privacy));
        focus = edit(item, back);
      }
      history(item);
      return focus;
    }
    function show(row, mode, focus = true) {
      clear();
      data = row;
      state(mode === "review" ? "review" : row.selected ? "saved" : "ready");
      const target = row.selected ? detail(row.selected, mode) : listing();
      if (row.conflict) state("conflict");
      else if (row.replayed) state("saved", x.replayed);
      if (focus) target.focus();
      if (editor && local.position) editor.scrollTop = local.position.scroll;
    }
    panel.addEventListener("keydown", event => {
      if (!cancel || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    });

    function error() {
      busy = false;
      clear();
      state("error", local.pending ? x.uncertain : x.failed);
      actions(button("retry", () => request(local.id, local.pending)));
    }
    async function request(id, change, mode, locator, saved = false) {
      if (!visible() || busy) return;
      const serial = ++seq;
      const active = () => serial === seq && visible();
      const typing = () => editor && document.activeElement === editor;
      // An autosave of the shared document must not take the private editor
      // away in mid-sentence. Replace it once the reply is here. Changed
      // sources or access still clear the panel at once.
      const background = saved && !!data;
      let restoreFocus = typing();
      busy = true;
      if (!background) clear();
      const action = change?.body.action;
      state(action === "review" ? "reviewing" : change ? "saving" : "loading");
      const interacted = mode !== "sync";
      if (interacted) status.focus();
      try {
        const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(30000)};
        if (change) Object.assign(options, {method:"POST", body:JSON.stringify(change.body),
          headers:{"content-type":"application/json", "x-csrf-token":change.token}});
        const query = new URLSearchParams({revision,ref,scope});
        if (id && !change) query.set("id",id);
        const response = await fetch("/workspace/experiment?" + query, options);
        if (!active()) return;
        if (response.type === "opaqueredirect" || [401,403,409].includes(response.status)) return sessionGuard.restart();
        if (response.status === 404) {
          busy = false;
          clear();
          local.id = local.position = local.edits = local.label = local.pending = undefined;
          state("error", x.unavailable);
          actions(button("back", () => request()));
          return;
        }
        if (change && [400,422].includes(response.status)) {
          busy = false;
          local.pending = undefined;
          return request(local.id, null, "invalid");
        }
        if (!response.ok && response.status !== 412) throw new Error();
        const next = await response.json();
        if (!active()) return;
        // An error body names no account. Only a complete reply can belong to someone else.
        if (!Array.isArray(next.items) || (response.status === 412 && !next.conflict)) throw new Error();
        if (next.login !== login || next.revision !== revision || next.project !== project || next.ref !== ref)
          return sessionGuard.restart();
        const expected = change ? change.body.id : id;
        if (expected && next.selected?.id !== expected) throw new Error();
        if (!await currentWorkspaceScope(active)) return;
        if (next.version !== documentState().document.version) {
          await reconcile(active);
          if (!active()) return;
        }
        busy = false;
        version = documentState().document.version;
        if (!change && local.pending) return error();
        if (locator) {
          const match = next.items.find(row => row.locator === locator);
          if (match) return request(match.id, null, "open");
          local.position = undefined;
          mode = "missing";
        }
        if (change) {
          if (!next.conflict) {
            if (action === "fork") local.label = "";
            if (action === "edit" && next.selected.text === change.body.text) {
              local.edits = undefined;
              if (local.position) local.position.version = next.selected.version;
            }
          }
          local.pending = undefined;
          mode = action === "review" && !next.conflict ? "review" :
            ["review","promote"].includes(action) && next.conflict ? "compare" : "edit";
        }
        if (background) restoreFocus = typing();
        show(next, mode, interacted && document.activeElement === status ||
          restoreFocus && (background || document.activeElement === document.body));
        if (mode === "invalid" || mode === "missing") state("error", mode === "missing" ? x.unavailable : x.invalid);
      } catch {
        if (active()) error();
      }
    }
    panel.sync = () => {
      panel.hidden = !documentState()?.experiments;
      if (!visible()) {
        ++seq;
        busy = false;
        version = undefined;
        clear();
        return;
      }
      if (!busy && version !== documentState().document.version) {
        const locator = local.restore;
        local.restore = undefined;
        return request(locator ? null : local.id, null, "sync", locator, true);
      }
      update?.();
    };
    panel.restore = position => {
      local.restore = position?.locator;
      if (position) local.position = position;
      panel.open = !!(position || local.open);
    };
    panel.addEventListener("toggle", panel.sync);
    connections.addEventListener("input", () => update?.());
    connections.addEventListener("click", () => update?.());
    connections.addEventListener("workbench-layout", () => {
      if (visible() && data && !busy && !local.pending) request(local.id, null, "sync");
    });
    connections.addEventListener("open-experiment", event => {
      if (!live() || panel.hidden || busy) return;
      panel.open = true;
      if (draft.dirtyExperiment()) {
        state("dirty", x.pending);
        status.focus();
      } else request(null, null, "open", event.detail);
    });
    return panel;
  }
`;
