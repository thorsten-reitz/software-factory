import { CONTEXT_JS, CONTEXT_CSS } from "./workspace-context-view.ts";
import { ASSISTANT_JS, ASSISTANT_CSS } from "./workspace-assistant-view.ts";
import { EXPERIMENT_JS, EXPERIMENT_CSS } from "./workspace-experiment-view.ts";

// Mounted inside My Work. The URL contains only the item reference and
// view name. Reuse the scoped source, delivery and security disclosures.
const labels = {
  en: {
    context: "Context", assistant: "Assistant",
    prompt: "Send or discard your message, or confirm the last assistant action before following the link.",
    document: "Document", markdown: "Markdown", placeholder: "Write a plan, notes or a draft in Markdown…",
    local: "Changes save automatically in the factory. Nothing is published to GitHub.",
    open: "Review the open item", closed: "Inspect the completed work",
    locked: "Editing is no longer available. Your unsaved text is still below. Copy it before leaving.",
    revision: "Version", source: "Source revision", pin: "Pinned revision", author: "Saved by",
    history: "Version history", previous: "Saved text", latest: "Latest saved text",
    loading: "Loading document…", empty: "New document", none: "No saved document.", readonly: "Read only", saved: "Saved",
    dirty: "Unsaved changes", saving: "Saving…", save: "Save", manual: "Review your changes, then choose Save.",
    conflict: "Review changes", newer: "Someone saved a newer version. Compare both texts before continuing.",
    changed: "The source changed. Check the current issue or pull request before updating the pinned revision.",
    stale: "The item details have changed.", reload: "Refresh item",
    keep: "Keep my text", use: "Use saved text", repin: "Use new source and keep my text",
    failed: "Could not load the document.", uncertain: "Save unconfirmed. Retry to check the same change.",
    rejected: "The save was rejected. Review your text before saving again.",
    oversized: "The document exceeds 256 KiB. Shorten it before saving.",
    stay: "Your draft is still here. Confirm the save before following the link.",
    unavailable: "Could not check access. Try the link again.",
    notes: "Save or discard your changes in Context before following the link.",
    privateEdit: "Save or undo your private edits and confirm any pending request before following the link.",
    leave: "Leave the Workbench? Unsaved changes will be lost.",
  },
  de: {
    context: "Kontext", assistant: "Assistent",
    prompt: "Sende oder verwirf deine Nachricht oder prüfe die letzte Aktion des Assistenten, bevor du dem Link folgst.",
    document: "Dokument", markdown: "Markdown", placeholder: "Schreibe einen Plan, Notizen oder einen Entwurf in Markdown…",
    local: "Änderungen werden automatisch in der Factory gespeichert. Auf GitHub wird nichts veröffentlicht.",
    open: "Offene Aufgabe prüfen", closed: "Abgeschlossene Arbeit einsehen",
    locked: "Die Bearbeitung ist nicht mehr möglich. Kopiere deinen ungespeicherten Text unten, bevor du die Ansicht verlässt.",
    revision: "Version", source: "Quellversion", pin: "Gebundene Quellversion", author: "Gespeichert von",
    history: "Versionsverlauf", previous: "Gespeicherter Text", latest: "Zuletzt gespeicherter Text",
    loading: "Dokument wird geladen…", empty: "Neues Dokument", none: "Kein gespeichertes Dokument.", readonly: "Schreibgeschützt", saved: "Gespeichert",
    dirty: "Ungespeicherte Änderungen", saving: "Wird gespeichert…", save: "Speichern", manual: "Prüfe deine Änderungen und wähle „Speichern“.",
    conflict: "Änderungen prüfen", newer: "Es gibt eine neuere Version. Vergleiche beide Texte, bevor du fortfährst.",
    changed: "Die Quelle hat sich geändert. Prüfe das aktuelle Issue oder den Pull Request, bevor du die Quellversion aktualisierst.",
    stale: "Die Aufgabendetails haben sich geändert.", reload: "Aufgabe aktualisieren",
    keep: "Meinen Text behalten", use: "Gespeicherten Text verwenden", repin: "Neue Quelle übernehmen und meinen Text behalten",
    failed: "Dokument konnte nicht geladen werden.", uncertain: "Speichern unbestätigt. Versuche es erneut, um dieselbe Änderung zu prüfen.",
    rejected: "Speichern abgelehnt. Prüfe den Text und speichere erneut.",
    oversized: "Das Dokument ist größer als 256 KiB. Kürze den Text vor dem Speichern.",
    stay: "Dein Entwurf ist noch da. Prüfe, ob er gespeichert wurde, bevor du dem Link folgst.",
    unavailable: "Zugriff konnte nicht geprüft werden. Versuche den Link erneut.",
    notes: "Speichere oder verwirf deine Änderungen im Kontext, bevor du dem Link folgst.",
    privateEdit: "Speichere deine privaten Änderungen oder nimm sie zurück und prüfe offene Anfragen, bevor du dem Link folgst.",
    leave: "Workbench verlassen? Ungespeicherte Änderungen gehen verloren.",
  },
};

export const WORKBENCH_CSS = `
${CONTEXT_CSS}
${ASSISTANT_CSS}
${EXPERIMENT_CSS}
#work-detail.workbench { width:100%; border:0; container:workbench / inline-size; scroll-padding-top:1rem }
.workbench .item-tools { position:static }
.workbench .item-tools,.workbench .item-copy,.workbench .item-links,.workbench-body { max-width:100rem; margin-inline:auto }
.item-tools .workbench-open,.workbench-body .workbench-save:enabled { color:var(--accentFg); background:var(--accent) }
.item-tools .workbench-open:hover,.workbench-body .workbench-save:enabled:hover { background:var(--accent); text-decoration:underline }
.workbench-body h1 { margin:.25rem 0 1rem; line-height:1.3 }
.workbench-project { display:flex; align-items:center; gap:.4rem .8rem; flex-wrap:wrap; color:var(--muted); font-size:.875rem; margin-top:1rem }
.workbench-project strong { color:var(--accent) }
.workbench-grid { display:grid; align-items:start; gap:1rem; grid-template-columns:minmax(0,1fr) }
.workbench-grid > * { min-width:0 }
.workbench-grid > details { background:var(--soft); border:1px solid var(--line); border-radius:.8rem; padding:.9rem }
.workbench-grid > details > summary,.workbench-history > summary { font-weight:650; color:var(--accent); cursor:pointer; padding:.25rem 0 }
.workbench-grid > details > summary::marker,.workbench-history > summary::marker { color:var(--muted) }
.workbench-grid dl { margin:0; font-size:.9rem }
.workbench-grid dt,.workbench-grid .item-source,.workbench-assistant p { margin-top:.75rem; color:var(--muted); font-size:.875rem }
.workbench-grid dd { margin:0 }
.workbench-grid .item-source { display:grid; grid-template-columns:minmax(0,1fr); gap:.15rem }
.workbench-grid .item-source a { padding-inline:0 }
.workbench-assistant strong { display:inline-block; background:var(--tile); border:1px solid var(--line); border-radius:2rem;
  padding:.15rem .7rem; margin-top:.75rem; font-size:.85rem }
.workbench-bar { display:flex; align-items:center; flex-wrap:wrap; gap:.5rem .75rem; margin-bottom:.6rem }
.workbench-bar label { font-size:1.05rem; font-weight:700; margin-right:auto }
.workbench-bar label span { color:var(--muted); font-size:.85rem; font-weight:400; margin-inline-start:.5rem }
.workbench-body .workbench-button { border-radius:.5rem; min-height:2.75rem; padding:.5rem .8rem; cursor:pointer;
  max-width:100%; overflow-wrap:anywhere; font:600 .9rem/1.4 system-ui,sans-serif; color:var(--accent); background:var(--tile); border:1px solid var(--accent) }
.workbench-body .workbench-button:hover { background:var(--sel) }
.workbench-body .workbench-button:disabled { color:var(--muted); border-color:var(--line); cursor:default; background:var(--soft) }
.workbench-state,.workbench-meta,.workbench-hint,.workbench-history { font-size:.875rem; color:var(--muted) }
.workbench-state[data-state=dirty],.workbench-state[data-state=conflict],.workbench-state[data-state=error] { color:var(--warnText); font-weight:600 }
.workbench-grid textarea { display:block; width:100%; min-width:0; height:11rem; margin:.4rem 0 .7rem; padding:.9rem;
  resize:vertical; border-radius:.65rem; border:1px solid var(--muted); font:1rem/1.6 ui-monospace,monospace;
  color:var(--fg); background:var(--tile); overflow-wrap:anywhere; tab-size:2 }
#workbench-editor { height:clamp(17rem,53vh,52rem); padding:clamp(.75rem,2vw,1.4rem) }
.workbench-meta { display:flex; flex-wrap:wrap; gap:.35rem 1rem; margin-bottom:.35rem }
.workbench-conflict,.workbench-stale { border-inline-start:.25rem solid var(--warnText); background:var(--soft); padding:1rem; margin-block:.6rem }
.workbench-conflict p,.workbench-stale p { margin-bottom:.75rem; color:var(--fg) }
.workbench-conflict button { margin:.3rem .3rem 0 0 }
.workbench-stay { color:var(--warnText); padding:.75rem; margin-block:.5rem; border-inline-start:.25rem solid }
.workbench-history { margin-top:.85rem; padding-top:.6rem; border-top:1px solid var(--line) }
.workbench-history ol { list-style:none; padding:0; display:grid; gap:.5rem }
.workbench-history li { min-width:0 }
.workbench-history li small { display:block; margin-top:.25rem }
@container workbench (min-width:65rem) {
  .workbench-grid { --context:minmax(15rem,22%); --assistant:minmax(17rem,26%);
    grid-template-columns:var(--context) minmax(0,1fr) var(--assistant) }
  .workbench-grid:has(> .workbench-context:not([open])) { --context:3.5rem }
  .workbench-grid:has(> .workbench-assistant:not([open])) { --assistant:3.5rem }
  .workbench-grid > details:not([open]) > summary { writing-mode:vertical-rl; padding:.25rem 0 }
}
`;

export const WORKBENCH_JS = `
  ${CONTEXT_JS}
  ${ASSISTANT_JS}
  ${EXPERIMENT_JS}
  const workbenchLabels = ${JSON.stringify(labels)};
  // Keep the draft and any unconfirmed write in this tab's memory only.
  // Repainting preferences or revalidating a session must not discard them.
  let workbench;
  function unsavedDocument() {
    return !!(workbench?.pending || workbench?.manual ||
      (workbench?.saved && workbench.text !== workbench.saved.text));
  }
  function unsaved() {
    return unsavedDocument() || !!workbench?.dirtyContext?.() || !!workbench?.dirtyAssistant?.() || !!workbench?.dirtyExperiment?.();
  }
  function suspendWorkbench() {
    workbench?.capture?.();
    workbench?.dispose?.();
    if (workbench) {
      clearTimeout(workbench.timer);
      workbench.capture = undefined;
      workbench.dispose = workbench.remember = undefined;
    }
  }
  function clearWorkbench() {
    suspendWorkbench();
    workbench = undefined;
  }
  function leaveWorkbench() {
    if (unsaved() && !window.confirm(workbenchLabels[lang].leave)) return false;
    clearWorkbench();
    return true;
  }
  window.addEventListener("session-ended", clearWorkbench);
  // Capture before the session guard scrubs the page, including on BFCache.
  window.addEventListener("pagehide", () => workbench?.remember?.(), {capture:true});
  window.addEventListener("beforeunload", event => {
    if (!unsaved() || sessionGuard.closed) return;
    event.preventDefault();
    event.returnValue = true;
  });

  function renderWorkbench(root, selection, tools, result, stamp) {
    suspendWorkbench();
    const {item, project, ref:id} = selection;
    const x = workbenchLabels[lang];
    const draft = workbench ??= {state:history.state, url:location.href, source:item.sourceRevision,
      position:history.state?.scope === scope ? history.state.position : undefined};
    // Consume the previous entry once, even if this version no longer matches.
    if (history.state?.position) history.replaceState({scope, editing:history.state.editing === true}, "");
    const body = el("article", null, "workbench-body");
    const live = () => workbench === draft && body.isConnected && !sessionGuard.closed;
    const grid = el("div", null, "workbench-grid");
    const heading = el("div", null, "workbench-project");
    heading.append(el("strong", "Workbench"), el("span", projects.get(project)), el("code", ref(item)));
    const title = el("h1", itemTitle(item));
    title.id = "item-title";
    title.tabIndex = -1;
    function button(text, name, click) {
      const control = el("button", text, "workbench-button workbench-" + name);
      control.type = "button";
      control.addEventListener("click", click);
      return control;
    }
    function side(name) {
      const pane = el("details", null, "workbench-" + name);
      pane.open = draft[name] ?? true;
      pane.append(el("summary", x[name]));
      return pane;
    }
    function textField(name, label) {
      const field = el("textarea", null, "workbench-" + name);
      field.readOnly = true;
      field.autocomplete = "off";
      field.spellcheck = false;
      field.setAttribute("aria-label", label);
      return field;
    }

    const context = side("context"), assistant = side("assistant");
    const facts = el("dl");
    const next = item.group === "history" ? item.reason === "open" ? x.open : x.closed :
      [t.reason[item.reason], t.actor[item.actor]].filter(Boolean).join(" · ");
    facts.append(el("dt", t.next), el("dd", next));
    if (item.stage) facts.append(el("dt", t.stage), el("dd", "factory:" + item.stage));
    facts.append(el("dt", x.source), el("dd", item.sourceRevision));
    context.append(facts);
    appendSource(context, item);
    const connections = contextPanel({selection,load,live,draft});
    const deliveries = contributionPanel(project, null, id, load);
    context.append(connections, deliveries);
    if (stamp) window.workspaceSecurity?.mount(context, {project, repo:item.repo, ref:id, stamp}, lang, load);

    const center = el("section"), bar = el("div", null, "workbench-bar");
    const editor = textField("editor", x.document);
    editor.disabled = true;
    editor.id = "workbench-editor";
    const label = el("label", x.document);
    label.htmlFor = editor.id;
    label.append(el("span", x.markdown));
    const hint = el("p", x.local, "workbench-hint");
    hint.id = "workbench-hint";
    editor.setAttribute("aria-describedby", hint.id);
    const state = el("span", x.loading, "workbench-state");
    state.setAttribute("role", "status");
    const save = button(x.save, "save", () => write());
    save.disabled = true;
    save.setAttribute("aria-keyshortcuts", "Control+s Meta+s");
    const retry = button(t.retry, "retry", () => data && draft.pending ? write() : read());
    retry.hidden = true;
    bar.append(label, state, retry, save);
    const meta = el("div", null, "workbench-meta");
    const stale = el("div", null, "workbench-stale");
    stale.hidden = true;
    stale.append(el("p", x.stale), button(x.reload, "reload", () => load()));
    const conflict = el("div", null, "workbench-conflict");
    conflict.setAttribute("role", "alert");
    conflict.hidden = true;
    const latest = textField("latest", x.latest);
    const versions = el("details", null, "workbench-history");
    versions.hidden = true;
    const stay = el("p", null, "workbench-stay");
    stay.tabIndex = -1;
    stay.setAttribute("role", "alert");
    stay.hidden = true;
    const clean = () => !busy && !error && !draft.review && !unsavedDocument() && !draft.dirtyContext?.();
    const experiments = experimentPanel({selection,live,draft,connections,clean,reconcile,documentState:() => data});
    const projectSetup = window.workspaceSetup?.start(() => ({document:id, version:data.document.version}));
    if (projectSetup) {
      projectSetup.className = "workbench-button";
      projectSetup.disabled = true;
      context.append(projectSetup);
    }
    center.append(bar, stale, conflict, editor, meta, hint, experiments, versions);
    grid.append(context, center, assistant);
    body.append(heading, title, stay, grid);
    root.replaceChildren(tools, result, body);
    draft.capture = () => {
      draft.context = context.open;
      draft.assistant = assistant.open;
      draft.connections = connections.capture();
      draft.deliveries = deliveries.open;
      draft.versions = versions.open;
      draft.privatePosition = experiments.capture();
      draft.top = root.scrollTop;
      if (editor.disabled) return;
      draft.selection = [editor.selectionStart, editor.selectionEnd, editor.selectionDirection];
      draft.scroll = editor.scrollTop;
      draft.focus = document.activeElement === editor;
    };

    // The URL already selects the item. Keep only anonymous offsets and
    // fixed pane choices. A new document or a different scope cannot reuse
    // them. Never serialise an editor, a connection or a disclosure result.
    let followed;
    draft.remember = () => {
      if (!live() || !data?.anchor || unsaved() || location.href !== draft.url) return;
      draft.capture();
      const {open, picker, notes} = draft.connections;
      const active = followed ?? document.activeElement;
      const position = {
        anchor:data.anchor, selection:draft.selection, scroll:draft.scroll, top:draft.top,
        experiment:draft.privatePosition,
        context:context.open, assistant:assistant.open, versions:versions.open, deliveries:deliveries.open,
        open:!!open, picker:!!picker, notes:!!notes,
        task:connections.contains(active) ? 1 : deliveries.contains(active) ? 2 : 0
      };
      try { history.replaceState({scope, editing:history.state?.editing === true, position}, ""); }
      catch { /* A protected browser may disable restoration. Never block its session cleanup. */ }
    };

    function restorePosition() {
      const saved = draft.position;
      draft.position = undefined;
      let focus;
      if (saved && data.anchor && saved.anchor === data.anchor) {
        draft.selection = saved.selection;
        draft.scroll = saved.scroll;
        draft.top = saved.top;
        context.open = saved.context;
        assistant.open = saved.assistant;
        draft.connections = {open:saved.open, picker:saved.picker, notes:saved.notes};
        draft.deliveries = saved.deliveries;
        draft.versions = saved.versions;
        focus = saved.task === 1 ? connections.querySelector("summary") :
          saved.task === 2 ? deliveries.querySelector("summary") : editor;
      }
      if (draft.connections) connections.restore(draft.connections);
      experiments.restore(saved?.experiment);
      deliveries.open = !!draft.deliveries;
      versions.open = !!draft.versions && !versions.hidden;
      if (draft.selection) {
        editor.setSelectionRange(...draft.selection);
        editor.scrollTop = draft.scroll;
        (focus || (draft.focus ? editor : null))?.focus({preventScroll:true});
      }
      if (draft.top == null) return;
      const place = () => { if (live()) root.scrollTop = draft.top; };
      place();
      // A reopened panel can increase the page height after the document
      // arrives. Stop correcting scroll as soon as the user takes over.
      if (typeof ResizeObserver === "function" && (connections.open || deliveries.open)) {
        const observer = new ResizeObserver(place);
        observer.observe(context);
        const stop = () => observer.disconnect();
        draft.dispose = stop;
        for (const name of ["pointerdown", "wheel", "keydown", "touchstart"])
          body.addEventListener(name, stop, {once:true, capture:true, passive:true});
      }
    }

    async function request(change, version, active = live) {
      const query = new URLSearchParams({revision, ref:id, scope});
      if (version) query.set("version", version);
      const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(30000)};
      if (change) Object.assign(options, {method:"POST", body:JSON.stringify(change),
        headers:{"content-type":"application/json", "x-csrf-token":data.token}});
      const response = await fetch("/workspace/document?" + query, options);
      if (!active()) return;
      if (response.type === "opaqueredirect" || [401,403,409].includes(response.status)) return sessionGuard.restart();
      if (response.status === 404) return detailMessage(t.gone, false);
      if (change && [400,422].includes(response.status)) {
        draft.pending = undefined;
        draft.manual = true;
        throw new Error();
      }
      if (!response.ok && response.status !== 412) throw new Error();
      const next = await response.json();
      if (!active()) return;
      if (next.login !== login || next.revision !== revision || next.ref !== id || next.project !== project)
        return sessionGuard.restart();
      if ((version && next.document.version !== version) || (response.status === 412 && !next.conflict)) throw new Error();
      if (!await currentWorkspaceScope(active)) return;
      return next;
    }

    const attribution = doc => "@" + doc.author + " · " + new Date(doc.at).toLocaleString(lang);
    function metadata() {
      const doc = data.document;
      meta.replaceChildren(el("span", x.revision + " " + doc.version, "workbench-revision"),
        el("span", x.pin + " · " + doc.sourceRevision, "workbench-pin"));
      if (doc.author) meta.append(el("span", x.author + " " + attribution(doc), "workbench-author"));
      stale.hidden = item.sourceRevision === data.sourceRevision;
      versions.hidden = !data.history.length;
      const list = el("ol");
      for (const row of [...data.history].reverse()) {
        const li = el("li"), preview = el("div");
        const name = x.revision + " " + row.version + " · " + attribution(row);
        const show = button(name, "version", async () => {
          const opened = !preview.hidden;
          preview.hidden = opened;
          show.setAttribute("aria-expanded", String(!opened));
          preview.replaceChildren();
          if (opened) return;
          const pending = el("p", x.loading);
          preview.append(pending);
          const active = () => live() && pending.isConnected;
          try {
            const previous = await request(null, row.version, active);
            if (!previous) return;
            const field = textField("previous", x.previous + " · " + name);
            field.value = previous.document.text;
            preview.replaceChildren(field);
          } catch {
            if (active()) pending.textContent = x.failed;
          }
        });
        preview.hidden = true;
        show.setAttribute("aria-expanded", "false");
        li.append(show, el("small", x.pin + " · " + row.sourceRevision), preview);
        list.append(li);
      }
      versions.replaceChildren(el("summary", x.history), list);
    }

    // A source change requires explicit acknowledgement even for the first
    // version. A conflicting document never replaces text in the editor.
    function compare() {
      conflict.hidden = !draft.review;
      if (!draft.review) return;
      const previous = draft.source !== data.sourceRevision ? draft.source : data.document.sourceRevision;
      const changed = previous !== data.sourceRevision;
      latest.value = data.document.text;
      const keep = button(changed ? x.repin : x.keep, "keep", () => {
        draft.repin = changed;
        draft.source = data.sourceRevision;
        draft.review = false;
        draft.manual = changed || draft.text !== draft.saved.text;
        conflict.hidden = true;
        update();
        editor.focus();
      });
      const use = button(x.use, "use", () => {
        editor.value = draft.text = draft.saved.text;
        draft.manual = draft.repin = false;
        draft.review = data.editable && changed;
        compare();
        update();
        editor.focus();
      });
      const reason = !data.editable ? x.locked : changed ? x.changed : x.newer;
      conflict.replaceChildren(el("p", reason));
      if (changed) conflict.append(el("p", x.source + " · " + previous + " → " + data.sourceRevision));
      conflict.append(el("strong", x.latest + " · " + x.revision + " " + data.document.version), latest);
      if (data.editable) conflict.append(keep);
      conflict.append(use);
    }

    let data, busy = false, error;
    function update() {
      const limit = 256 * 1024;
      const large = editor.value.length > limit || (editor.value.length > limit / 3 && new TextEncoder().encode(editor.value).length > limit);
      const mode = busy ? "saving" : error ? "error" : !data ? "loading" : !data.editable ? "readonly" :
        draft.review ? "conflict" : large ? "error" : unsavedDocument() ? "dirty" : data.document.version ? "saved" : "empty";
      state.dataset.state = mode;
      const message = error || (mode === "error" ? x.oversized : mode === "dirty" && draft.manual ? x.manual : x[mode]);
      if (state.textContent !== message) state.textContent = message;
      retry.hidden = busy || !error || (data && !draft.pending);
      save.hidden = data && !data.editable;
      save.disabled = large || (mode !== "dirty" && error !== x.rejected);
      if (projectSetup) projectSetup.disabled = !data?.document.version || !clean() || item.sourceRevision !== data.sourceRevision;
      syncAssistant();
      experiments.sync();
    }
    function schedule() {
      clearTimeout(draft.timer);
      if (!save.disabled && !draft.manual && !draft.pending) draft.timer = setTimeout(write, 1000);
    }
    function receive(next, sent) {
      const local = unsavedDocument();
      const doc = next.document;
      // A lost response can be replayed after someone else has saved again.
      const newer = sent ? doc.version !== sent.base + 1 || doc.text !== sent.text :
        local && draft.saved?.version !== doc.version;
      if (!sent && !local) draft.text = doc.text;
      if (sent || !next.editable) {
        draft.pending = undefined;
        draft.manual = draft.repin = false;
      }
      // A terminal item can still be read in this grant. Keep the local
      // text for copying. Revoked access never enters receive().
      draft.review = !next.editable ? draft.text !== doc.text :
        !draft.pending && !!(next.conflict || newer || draft.review || draft.source !== next.sourceRevision ||
          (!draft.repin && doc.sourceRevision !== next.sourceRevision));
      draft.saved = doc;
      data = next;
      busy = false;
      error = draft.pending ? x.uncertain : undefined;
      editor.disabled = false;
      editor.readOnly = !next.editable;
      editor.placeholder = next.editable ? x.placeholder : x.none;
      hint.hidden = !next.editable;
      if (editor.value !== draft.text) editor.value = draft.text;
      metadata();
      compare();
      update();
      schedule();
    }
    async function read() {
      error = undefined;
      update();
      try {
        const next = await request();
        if (!next) return;
        receive(next);
        restorePosition();
      } catch {
        if (!live()) return;
        error = x.failed;
        update();
      }
    }
    let sending;
    function write() {
      if (!live() || !data?.editable || draft.review || (save.disabled && !draft.pending)) return;
      return sending ??= send().finally(() => { sending = undefined; });
    }
    async function send() {
      clearTimeout(draft.timer);
      stay.hidden = true;
      // The draft may continue to change while this exact request is in flight.
      const sent = draft.pending ??= {base:data.document.version, requestId:crypto.randomUUID(), text:draft.text,
        sourceRevision:data.sourceRevision, repin:!!draft.repin};
      busy = true;
      error = undefined;
      update();
      try {
        const next = await request(sent);
        if (next) receive(next, sent);
      } catch {
        if (!live()) return;
        busy = false;
        error = draft.pending ? x.uncertain : x.rejected;
        update();
      }
    }

    // Same-tab links leave this page entirely. Flush an ordinary dirty
    // edit, but never accept a new source or a conflict on the user's behalf.
    let following = false;
    body.addEventListener("click", async event => {
      const link = event.target.closest("a");
      if (!link || link.target || event.defaultPrevented || event.button || event.metaKey ||
          event.ctrlKey || event.shiftKey || event.altKey) return;
      const destination = new URL(link.href, location.href);
      if (destination.origin !== location.origin || destination.pathname !== "/workspace") return;
      event.preventDefault();
      if (following || !live()) return;
      following = true;
      stay.hidden = true;
      const stop = (message = draft.dirtyContext?.() ? x.notes : draft.dirtyAssistant?.() ? x.prompt : x.stay) => {
        if (!live()) return;
        stay.textContent = message;
        stay.hidden = false;
        stay.focus();
      };
      try {
        if (draft.dirtyContext?.()) return stop();
        if (draft.dirtyAssistant?.()) return stop();
        if (draft.dirtyExperiment?.()) return stop(x.privateEdit);
        if (sending) await sending;
        if (unsavedDocument() && !draft.manual && !error && !draft.review && !save.disabled) await write();
        if (!live() || unsaved()) return stop();
        if (!await currentWorkspaceScope(live)) return;
        if (unsaved()) return stop();
        if (!link.isConnected) return stop(x.unavailable);
        followed = link;
        draft.remember();
        location.assign(destination.href);
      } catch { followed = undefined; stop(x.unavailable); }
      finally { following = false; }
    });
    editor.addEventListener("input", event => {
      stay.hidden = true;
      draft.text = editor.value;
      if (!draft.pending) error = undefined;
      update();
      clearTimeout(draft.timer);
      if (!event.isComposing) schedule();
    });
    editor.addEventListener("compositionend", schedule);
    editor.addEventListener("keydown", event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        write();
      }
    });
    async function reconcile(active, turn) {
      // An acceptance, undo or promotion can create a new version. Read it
      // through the normal document boundary without racing an autosave.
      const before = data;
      const current = () => active() && before === data && !busy && !draft.pending;
      if (!current()) return;
      const latest = await request(null, null, current);
      if (!latest || !current()) return;
      const scroll = editor.scrollTop;
      const selected = [editor.selectionStart, editor.selectionEnd, editor.selectionDirection];
      receive(latest);
      if (draft.review || unsavedDocument()) return;
      if (turn && !turn.stale && before.document.version + 1 === latest.document.version) {
        const delta = turn.hunks.reduce((n, h) => n + (h.state === "accepted" ? h.after.length - h.before.length : 0), 0);
        editor.setSelectionRange(turn.start, turn.end + delta, selected[2]);
      } else if (before.document.text === latest.document.text) editor.setSelectionRange(...selected);
      editor.scrollTop = scroll;
    }
    const syncAssistant = assistantPanel({
      panel:assistant, selection, editor, connections, live, draft,
      documentState:() => data, clean, reconcile
    });
    read();
  }
`;
