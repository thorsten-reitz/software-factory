// Workbench continuation uses the host's permission-filtered projection.
// No session handle, checkpoint bytes or private transcript enters a request.
const labels = {
  en: {
    heading: "Continue work", recording: "Test recording. No live services are called.",
    loading: "Checking the session.", sending: "Checking your request.",
    error: "Could not verify the request. Refresh to check the existing session before deciding again.",
    refresh: "Refresh session", history: "Session history", session: "Session", back: "Return to document",
    previous: "View original session", attempt: "Attempt", retryOf: "Retry of session",
    settings: "Original settings", driver: "Driver", provider: "Provider", model: "Model", effort: "Effort",
    checkpoint: "Last checkpoint", observed: "Verified by the host", head: "Revision",
    dirty: "The worktree has changes.", clean: "The worktree is clean.",
    "source-read": "File read confirmed.", modelCall: "Model call confirmed.",
    statement: "Agent statement (unverified)", outstanding: "Outstanding work",
    save: "Save the document and context and resolve pending changes before continuing.",
    resume: "Resume session", same: "Resume adds an attempt with the original settings.",
    retry: "Set up a retry", fresh: "A retry starts a linked session with fresh permission checks. The draft stays here.",
    option: "Settings for the new session", review: "Review the handover", source: "Source revision",
    privacy: "Only the text below can be transferred. The native conversation stays private.",
    empty: "No material is available for transfer.", transfer: "Transfer this text", none: "Transfer nothing",
    confirm: "Request new session", cancel: "Cancel", selected: "Handover decision",
    resumeRequest: "Resume requested", retryRequest: "Retry requested",
    withText: "Transfer approved", withoutText: "No transfer",
    states: {
      ready: "Choose how to continue.", blocked: "Continuation restricted.",
      requested: "Request recorded. Waiting for the host.",
      unknown: "Outcome unknown. Ask an operator to verify the attempt before trying again.",
      resumed: "Another attempt was recorded in the same session.",
      retried: "A new session was recorded.", unsupported: "No supported session is available.",
    },
    reasons: {
      source: "A source changed. Review its current revision.", permission: "Access changed. Check your project permissions.",
      checkpoint: "The checkpoint cannot be verified for resume.", worktree: "The worktree no longer matches the checkpoint.",
      policy: "The current policy prevents continuation.", settings: "The original settings are unavailable for resume.",
      outstanding: "An earlier action is unresolved. Ask an operator to verify the outcome.",
      unavailable: "The host could not verify the session.", stale: "The document or context changed. Check the current version.",
      conflict: "The request no longer matches this session. Refresh before continuing.",
    },
    checkpoints: { current: "Verified", missing: "Missing", corrupt: "Damaged", stale: "Out of date" },
    historyNames: {
      check: "Check", build: "Build", accept: "Acceptance", completed: "Completed", interrupted: "Interrupted",
      active: "Active", paused: "Paused", failed: "Failed", stopped: "Stopped", running: "Running",
    },
  },
  de: {
    heading: "Arbeit fortsetzen", recording: "Testlauf ohne Aufruf produktiver Dienste.",
    loading: "Sitzung wird geprüft.", sending: "Anfrage wird geprüft.",
    error: "Anfrage unbestätigt. Aktualisiere zuerst den Stand der Sitzung, bevor du erneut entscheidest.",
    refresh: "Sitzung aktualisieren", history: "Sitzungsverlauf", session: "Sitzung", back: "Zurück zum Dokument",
    previous: "Ursprüngliche Sitzung anzeigen", attempt: "Versuch", retryOf: "Neustart von Sitzung",
    settings: "Ursprüngliche Einstellungen", driver: "Treiber", provider: "Anbieter", model: "Modell", effort: "Aufwand",
    checkpoint: "Letzter Prüfpunkt", observed: "Vom Host bestätigt", head: "Revision",
    dirty: "Im Arbeitsverzeichnis gibt es Änderungen.", clean: "Im Arbeitsverzeichnis gibt es keine Änderungen.",
    "source-read": "Datei gelesen.", modelCall: "Modellaufruf bestätigt.",
    statement: "Aussage des Agenten (ungeprüft)", outstanding: "Offene Arbeit",
    save: "Speichere Dokument und Kontext und kläre ausstehende Änderungen, bevor du fortfährst.",
    resume: "Sitzung fortsetzen", same: "Ein weiterer Versuch verwendet die ursprünglichen Einstellungen.",
    retry: "Neustart vorbereiten", fresh: "Ein Neustart legt eine verknüpfte Sitzung an und prüft die Rechte erneut. Der Entwurf bleibt hier.",
    option: "Einstellungen für die neue Sitzung", review: "Übergabe prüfen", source: "Quellversion",
    privacy: "Nur der folgende Text kann übergeben werden. Die ursprüngliche Unterhaltung bleibt privat.",
    empty: "Für eine Übergabe steht kein Material zur Verfügung.", transfer: "Diesen Text übergeben", none: "Nichts übergeben",
    confirm: "Neue Sitzung anfordern", cancel: "Abbrechen", selected: "Übergabeentscheidung",
    resumeRequest: "Fortsetzung angefordert", retryRequest: "Neustart angefordert",
    withText: "Übergabe freigegeben", withoutText: "Keine Übergabe",
    states: {
      ready: "Wähle, wie du fortfahren möchtest.", blocked: "Fortsetzung eingeschränkt.",
      requested: "Anfrage erfasst. Warte auf den Host.",
      unknown: "Ergebnis unklar. Lass den Versuch vor einem Neustart vom Betrieb prüfen.",
      resumed: "Ein weiterer Versuch wurde in derselben Sitzung erfasst.",
      retried: "Eine neue Sitzung wurde erfasst.", unsupported: "Keine unterstützte Sitzung verfügbar.",
    },
    reasons: {
      source: "Eine Quelle hat sich geändert. Prüfe die aktuelle Revision.", permission: "Zugriff geändert. Prüfe deine Projektrechte.",
      checkpoint: "Der Prüfpunkt lässt sich für die Fortsetzung nicht bestätigen.", worktree: "Das Arbeitsverzeichnis passt nicht mehr zum Prüfpunkt.",
      policy: "Die aktuelle Richtlinie verhindert die Fortsetzung.", settings: "Die ursprünglichen Einstellungen sind nicht mehr verfügbar.",
      outstanding: "Eine frühere Aktion ist ungeklärt. Lass das Ergebnis vom Betrieb prüfen.",
      unavailable: "Der Host konnte die Sitzung nicht prüfen.", stale: "Dokument oder Kontext geändert. Prüfe die aktuelle Version.",
      conflict: "Die Anfrage passt nicht mehr zur Sitzung. Aktualisiere sie vor dem Fortfahren.",
    },
    checkpoints: { current: "Bestätigt", missing: "Fehlt", corrupt: "Beschädigt", stale: "Veraltet" },
    historyNames: {
      check: "Prüfung", build: "Build", accept: "Abnahme", completed: "Abgeschlossen", interrupted: "Unterbrochen",
      active: "Aktiv", paused: "Pausiert", failed: "Fehlgeschlagen", stopped: "Gestoppt", running: "Läuft",
    },
  },
};

export const CONTINUATION_CSS = `
.workbench-assistant .continuation-panel { margin:.8rem 0; padding:.8rem; border:1px solid var(--line); border-radius:.65rem; background:var(--tile); font-size:.9rem }
.continuation-panel :is(.continuation-status,.continuation-reason) { font-weight:650 }
.workbench-assistant .continuation-panel :is(.continuation-reason,[data-state=error],[data-state=unknown]) { color:var(--warnText) }
.continuation-panel .continuation-option { width:100%; min-width:0; padding:.5rem; border:1px solid var(--muted); border-radius:.5rem; font:inherit; background:var(--soft); color:var(--fg) }
.continuation-panel .continuation-preview { white-space:pre-wrap; overflow-wrap:anywhere; padding:.55rem; background:var(--soft); margin:.5rem 0; max-height:14rem; overflow:auto }
.continuation-panel .workbench-button:is(.continuation-resume,.continuation-confirm,[aria-pressed=true]):enabled { background:var(--accent); color:var(--accentFg) }
.continuation-panel .continuation-session { border-top:1px solid var(--line); margin-top:.7rem; padding-top:.2rem }
.continuation-panel ol { padding-inline-start:1.4rem }
`;

export const CONTINUATION_JS = `
  function continuationPanel({panel,selection,editor,connections,documentState,clean,live}) {
    const x = ${JSON.stringify(labels)}[lang], {ref,project} = selection;
    const box = el("section", null, "continuation-panel"), status = el("div", null, "continuation-status");
    const body = el("div"), actions = el("div", null, "assistant-actions");
    box.hidden = true;
    status.setAttribute("role", "status");
    status.tabIndex = -1;
    box.append(el("h2", x.heading), status, body, actions);
    panel.append(box);
    const visible = () => live() && panel.open && documentState()?.continuation;
    let seq = 0, timer, busy = false, data, version, update;
    const writable = row => visible() && !busy && row === data && clean() && documentState().editable &&
      row.version === documentState().document.version && !!row.token && !!row.base && !row.conflict &&
      (row.status === "ready" || row.status === "blocked");
    function button(name, click, label = x[name]) {
      const node = el("button", label, "workbench-button continuation-" + name);
      node.type = "button";
      node.addEventListener("click", click);
      return node;
    }
    function clear() {
      data = update = undefined;
      body.replaceChildren();
      actions.replaceChildren();
    }
    function state(name, message) {
      status.dataset.state = name;
      if (status.textContent !== message) status.textContent = message;
    }
    function close() {
      ++seq;
      clearTimeout(timer);
      busy = false;
      version = undefined;
      clear();
      box.hidden = true;
    }
    const date = at => at == null ? "" : new Date(at).toLocaleString(lang);
    const join = fields => fields.filter(Boolean).join(" · ");
    const settings = s => join(["driver","provider","model","effort"].map(k => s[k] && x[k] + " " + s[k]));
    function history(row) {
      const position = [editor.selectionStart, editor.selectionEnd, editor.selectionDirection];
      const scroll = editor.scrollTop, anchor = documentState().anchor;
      const title = el("h3", x.history);
      title.tabIndex = -1;
      body.append(title);
      const entries = new Map(row.sessions.map((session, i) =>
        [session.id, { index:i + 1, node:el("section", null, "continuation-session") }]));
      for (const s of row.sessions) {
        const { node, index } = entries.get(s.id);
        node.tabIndex = -1;
        node.append(el("h4", join([x.session + " " + index, x.historyNames[s.phase], x.historyNames[s.status]])));
        if (s.settings) node.append(el("small", settings(s.settings)));
        const parent = entries.get(s.retryOf);
        if (parent) node.append(button("parent", () => parent.node.focus(),
          join([x.retryOf + " " + parent.index, x.previous])));
        const list = el("ol");
        for (const a of s.attempts) {
          const attempt = el("li", join([x.attempt + " " + a.sequence, x.historyNames[a.outcome]]), "continuation-attempt");
          attempt.append(el("small", join([date(a.startedAt), date(a.endedAt)])));
          list.append(attempt);
        }
        node.append(list);
        body.append(node);
      }
      actions.append(button("back", () => {
        if (!visible() || row !== data) return;
        show(row);
        editor.focus();
        if (anchor !== documentState().anchor) return;
        editor.setSelectionRange(...position);
        editor.scrollTop = scroll;
      }));
      title.focus();
    }
    function review(row) {
      const form = el("div", null, "continuation-form");
      body.append(form);
      const select = el("select", null, "continuation-option"), label = el("label", x.option);
      select.id = label.htmlFor = "continuation-option";
      for (const s of row.options) {
        const entry = el("option", join([s.model, s.effort, s.provider, s.driver]));
        entry.value = s.id;
        select.append(entry);
      }
      select.value = row.options[0].id;
      const choice = el("p", null, "continuation-choice");
      const hint = el("p", x.save, "assistant-warning");
      form.append(el("h3", x.retry), el("p", x.fresh), label, select, choice, el("h4", x.review));
      const preview = row.handover?.preview;
      if (preview) {
        const text = el("pre", preview, "continuation-preview");
        text.tabIndex = 0;
        form.append(el("p", x.privacy),
          el("small", join([row.handover.name, x.source + " " + row.handover.sourceRevision]), "continuation-source"), text);
      } else form.append(el("p", x.empty));
      const options = el("div", null, "assistant-actions");
      const decision = el("p", null, "continuation-selected");
      decision.setAttribute("role", "status");
      form.append(options, decision, hint);
      const selected = () => row.options.find(s => s.id === select.value);
      let reviewed;
      function choose(transfer) {
        if (!writable(row) || !form.isConnected || !selected() || (transfer && !preview)) return;
        reviewed = {option:select.value, transfer};
        update();
        confirm.focus();
      }
      const yes = button("transfer", () => choose(true)), no = button("none", () => choose(false));
      if (preview) options.append(yes);
      options.append(no);
      const confirm = button("confirm", () => {
        if (!writable(row) || !form.isConnected || !reviewed || reviewed.option !== select.value || !selected()) return;
        request({action:"retry", base:row.base, ...reviewed});
      });
      function cancel() {
        if (row !== data || !visible()) return;
        show(row);
        (actions.querySelector(".continuation-retry") ?? refresh).focus();
      }
      const submit = el("div", null, "assistant-actions");
      submit.append(confirm, button("cancel", cancel));
      form.append(submit);
      const escape = event => {
        if (event.key !== "Escape" || row !== data) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      };
      form.addEventListener("keydown", escape);
      update = () => {
        const enabled = writable(row);
        hint.hidden = clean();
        select.disabled = !enabled;
        yes.disabled = no.disabled = !enabled || !selected();
        yes.setAttribute("aria-pressed", String(reviewed?.transfer === true));
        no.setAttribute("aria-pressed", String(reviewed?.transfer === false));
        choice.textContent = selected() ? settings(selected()) : "";
        decision.textContent = reviewed ? join([x.selected, reviewed.transfer ? x.withText : x.withoutText]) : "";
        confirm.disabled = !enabled || !reviewed || reviewed.option !== select.value || !selected();
      };
      // A decision only applies to the reviewed destination and bytes.
      select.addEventListener("change", () => { reviewed = undefined; update?.(); });
      update();
      select.focus();
    }

    function show(row, mode) {
      clear();
      data = row;
      state(row.status, x.states[row.status]);
      if (row.status === "unsupported") return;
      body.append(el("p", x.recording));
      if (mode === "history" && row.sessions?.length) return history(row);
      const stale = row.version !== documentState().document.version;
      const reasons = new Set(row.reasons ?? []);
      if (row.conflict) reasons.add("conflict");
      if (stale) reasons.add("stale");
      for (const key of reasons) {
        const warning = el("p", Object.hasOwn(x.reasons,key) ? x.reasons[key] : x.reasons.unavailable, "continuation-reason");
        warning.dataset.reason = key;
        body.append(warning);
      }
      const current = row.checkpoint?.state === "current";
      const ready = !stale && !row.conflict && row.token && row.base && documentState().editable &&
        ["ready","blocked"].includes(row.status);
      const retry = ready && row.canRetry && row.options?.length;
      if (mode === "retry" && retry && writable(row)) return review(row);
      const list = el("dl");
      function field(key,text) {
        if (!text) return;
        const value = el("dd", text, "continuation-" + key);
        list.append(el("dt", x[key]), value);
        return value;
      }
      if (row.settings) field("settings", settings(row.settings));
      const checkpoint = row.checkpoint;
      if (checkpoint && Object.hasOwn(x.checkpoints,checkpoint.state))
        field("checkpoint", join([x.checkpoints[checkpoint.state], date(checkpoint.at)])).dataset.state = checkpoint.state;
      const o = row.observed;
      if (o) field("observed", join([o.head && x.head + " " + o.head,
        typeof o.dirty === "boolean" && (o.dirty ? x.dirty : x.clean),
        o.last === "source-read" ? x["source-read"] : o.last === "model" ? x.modelCall : ""]));
      field("statement", row.statement);
      field("outstanding", row.outstanding);
      body.append(list);
      const d = row.decision;
      if (d) {
        const retry = d.action === "retry";
        const note = el("p", join([retry ? x.retryRequest : x.resumeRequest, "@" + d.actor, date(d.at),
          d.settings && settings(d.settings), retry && (d.transfer ? x.withText : x.withoutText)]), "continuation-decision");
        note.dataset.action = d.action;
        if (retry) note.dataset.transfer = d.transfer ? "yes" : "no";
        body.append(note);
      }
      const controls = [];
      if (ready && current && row.canResume) {
        body.append(el("p", x.same));
        controls.push(button("resume", () => {
          if (writable(row)) request({action:"resume", base:row.base});
        }));
      }
      if (retry) controls.push(button("retry", () => {
        if (writable(row)) request(null, "retry");
      }));
      if (controls.length) {
        const hint = el("p", x.save, "assistant-warning");
        body.append(hint);
        actions.append(...controls);
        update = () => {
          hint.hidden = clean();
          for (const control of controls) control.disabled = !writable(row);
        };
        update();
      }
      if (row.sessions?.length && row.status !== "requested")
        actions.append(button("history", () => { if (row === data) request(null, "history"); }));
      actions.append(refresh);
    }
    const refresh = button("refresh", () => request(null, "refresh"));
    async function request(change, mode) {
      if (!visible() || busy) return;
      const serial = ++seq;
      const active = () => serial === seq && visible();
      const token = data?.token;
      clearTimeout(timer);
      busy = true;
      version = documentState().document.version;
      if (mode !== "poll") {
        clear();
        state("loading", change ? x.sending : x.loading);
        if (change || mode) status.focus();
      }
      try {
        const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(15000)};
        if (change) Object.assign(options, {method:"POST", body:JSON.stringify(change),
          headers:{"content-type":"application/json", "x-csrf-token":token}});
        const response = await fetch("/workspace/continuation?" + new URLSearchParams({revision, ref, scope}), options);
        if (!active()) return;
        if (response.type === "opaqueredirect" || [401,403,409].includes(response.status)) return sessionGuard.restart();
        if (!response.ok && response.status !== 412) throw new Error();
        const next = await response.json();
        if (!active()) return;
        if (next.login !== login || next.revision !== revision || next.project !== project || next.ref !== ref)
          return sessionGuard.restart();
        if (!Object.hasOwn(x.states,next.status) || (response.status === 412 && !next.conflict)) throw new Error();
        if (!await currentWorkspaceScope(active)) return;
        busy = false;
        if (version !== documentState().document.version) return sync();
        show(next, mode);
        // A refresh, including after an ambiguous response, can only read.
        if (next.status === "requested") timer = setTimeout(() => request(null, "poll"), 1200);
      } catch {
        if (!active()) return;
        busy = false;
        clear();
        state("error", x.error);
        actions.append(refresh);
      }
    }
    function sync() {
      if (!visible()) return close();
      box.hidden = false;
      if (!busy && version !== documentState().document.version) return request();
      update?.();
    }
    for (const name of ["input","click"]) connections.addEventListener(name, () => update?.());
    connections.addEventListener("workbench-layout", () => {
      if (visible() && !busy) request();
    });
    panel.addEventListener("toggle", () => panel.open ? sync() : close());
    return sync;
  }
`;
