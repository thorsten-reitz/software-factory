// The Workbench only requests the host's plan, a stop or a comparison.
// Polls, restoration and reconnects can read progress but never dispatch.
const labels = {
  en: {
    heading: "Controlled run", offline: "No test recording plan is available for this item.",
    loading: "Checking the plan and progress.", sending: "Checking your request.",
    error: "Status unavailable. Refresh to check the existing run before taking another action.",
    version: "Document version", actor: "Requested by", service: "Acting service", destination: "Destination",
    plan: "Plan", effect: "External changes are unavailable in this plan.",
    recording: "This test runner records simulated operations. No live services are called.",
    review: "An independent reviewer must approve the exact tool request in My Work.",
    start: "Request run", select: "Select up to 16,000 characters in the saved document.",
    range: "Selected characters", dirty: "Save the document and context before continuing.",
    refresh: "Refresh progress", stop: "Stop run", confirm: "Confirm stop", cancel: "Cancel",
    confirmText: "Stop this run and its child runs? Work already in flight can still finish.",
    requested: "Stop requested. The outstanding call still needs confirmation.",
    diff: "Review suggested changes", history: "Open Security and action history",
    file: "Inspected file", correlation: "Reference", last: "Last confirmed action", none: "No action confirmed",
    observed: "Observed", changed: "Change confirmed", completed: "Steps confirmed",
    steps: { read: "Inspect file", tool: "Use tool", proposal: "Propose changes", effect: "Perform external action" },
    actions: { "source-read": "File read", "tool-read": "Tool read", "tool-write": "Tool write", model: "Model call" },
    states: {
      ready: "Ready to request", requested: "Requested", queued: "Queued", "in-flight": "In flight",
      unknown: "Outcome unknown", confirmed: "Confirmed", stopped: "Stopped", blocked: "Blocked", unsupported: "Unavailable",
    },
    reasons: {
      cancelled: "The stop took effect.", revoked: "Permission was withdrawn.", policy: "The current policy prevents this action.",
      approval: "Awaiting independent review.", checkpoint: "The run could no longer be verified.",
      uncertain: "The destination has not confirmed the effect.", permission: "The required access is missing.",
      unavailable: "The host could not verify this request.", stale: "The document or its sources changed.",
      conflict: "The plan or progress changed before this request arrived.",
      full: "The conversation is full. Review the existing changes or continue editing manually.",
    },
    next: {
      ready: "Review the plan before requesting work. You decide which edits to accept.",
      running: "Progress updates automatically. You can keep editing the document.",
      unknown: "Ask an operator to check the destination using the reference. Do not repeat the operation.",
      confirmed: "Check the confirmed action in Security.", proposed: "Review each change in the conversation.",
      stopped: "Check the last confirmed action before planning more work.",
      blocked: "Check the restrictions in Security. Your document remains available.",
      approval: "Wait for the review decision. This panel will update automatically.",
      stale: "Check the latest version and pinned sources before continuing.",
      conflict: "Refresh progress before continuing.",
      unsupported: "You can keep editing the document and use the local preview.",
    },
  },
  de: {
    heading: "Kontrollierter Lauf", offline: "Für diese Aufgabe liegt kein Plan für eine Testaufzeichnung vor.",
    loading: "Plan und Fortschritt werden geprüft.", sending: "Anfrage wird geprüft.",
    error: "Status nicht verfügbar. Aktualisiere den Fortschritt und prüfe den laufenden Auftrag, bevor du fortfährst.",
    version: "Dokumentversion", actor: "Angefordert von", service: "Ausführender Dienst", destination: "Ziel",
    plan: "Plan", effect: "Externe Änderungen sind in diesem Plan nicht möglich.",
    recording: "Dieser Testlauf zeichnet simulierte Aktionen auf. Es werden keine produktiven Dienste aufgerufen.",
    review: "Eine unabhängige Person muss genau diesen Werkzeugaufruf in „Meine Arbeit“ freigeben.",
    start: "Lauf anfordern", select: "Markiere bis zu 16.000 Zeichen im gespeicherten Dokument.",
    range: "Markierte Zeichen", dirty: "Speichere zuerst das Dokument und den Kontext.",
    refresh: "Fortschritt aktualisieren", stop: "Lauf stoppen", confirm: "Stopp bestätigen", cancel: "Abbrechen",
    confirmText: "Diesen Lauf und seine Unteraufträge stoppen? Bereits laufende Aktionen können noch abgeschlossen werden.",
    requested: "Stopp angefordert. Das Ergebnis des laufenden Aufrufs bleibt unbestätigt.",
    diff: "Vorschläge prüfen", history: "Sicherheit und Aktionsverlauf öffnen",
    file: "Geprüfte Datei", correlation: "Referenz", last: "Letzte bestätigte Aktion", none: "Keine Aktion bestätigt",
    observed: "Beobachtet", changed: "Änderung bestätigt", completed: "Bestätigte Schritte",
    steps: { read: "Datei prüfen", tool: "Werkzeug verwenden", proposal: "Änderungen vorschlagen", effect: "Externe Aktion ausführen" },
    actions: { "source-read": "Datei gelesen", "tool-read": "Lesezugriff per Werkzeug", "tool-write": "Schreibzugriff per Werkzeug", model: "Modellaufruf" },
    states: {
      ready: "Bereit zur Anforderung", requested: "Angefordert", queued: "In der Warteschlange", "in-flight": "In Ausführung",
      unknown: "Ergebnis unbekannt", confirmed: "Bestätigt", stopped: "Gestoppt", blocked: "Gesperrt", unsupported: "Nicht verfügbar",
    },
    reasons: {
      cancelled: "Der Lauf wurde gestoppt.", revoked: "Die Berechtigung wurde entzogen.", policy: "Die aktuelle Richtlinie verhindert diese Aktion.",
      approval: "Unabhängige Prüfung steht aus.", checkpoint: "Der Lauf konnte nicht mehr verifiziert werden.",
      uncertain: "Das Ziel hat die Wirkung nicht bestätigt.", permission: "Die erforderliche Berechtigung fehlt.",
      unavailable: "Der Server konnte diese Anfrage nicht prüfen.", stale: "Das Dokument oder seine Quellen haben sich geändert.",
      conflict: "Plan oder Fortschritt haben sich vor Eingang der Anfrage geändert.",
      full: "Die Unterhaltung ist voll. Prüfe die bisherigen Änderungen oder bearbeite das Dokument manuell."
    },
    next: {
      ready: "Prüfe zuerst den Plan. Du entscheidest über jede Änderung.",
      running: "Der Fortschritt wird automatisch aktualisiert. Du kannst weiter am Dokument arbeiten.",
      unknown: "Bitte den Betrieb, das Ziel anhand der Referenz zu prüfen. Wiederhole die Aktion nicht.",
      confirmed: "Prüfe die bestätigte Aktion unter „Sicherheit“.", proposed: "Prüfe jede Änderung in der Unterhaltung.",
      stopped: "Prüfe die letzte bestätigte Aktion vor weiteren Schritten.",
      blocked: "Prüfe die Einschränkungen unter „Sicherheit“. Dein Dokument bleibt verfügbar.",
      approval: "Warte auf die Entscheidung. Die Anzeige wird automatisch aktualisiert.",
      stale: "Prüfe die aktuelle Version und die gebundenen Quellen, bevor du fortfährst.",
      conflict: "Aktualisiere zuerst den Fortschritt.",
      unsupported: "Du kannst das Dokument weiter bearbeiten und die lokale Vorschau nutzen.",
    },
  },
};

export const RUN_CSS = `
.workbench-assistant .run-panel { margin:.8rem 0; padding:.8rem; border:1px solid var(--line); border-radius:.65rem; background:var(--tile); font-size:.9rem }
.workbench-assistant .run-panel h2 { margin-top:0 }
.run-status { font-weight:650; color:var(--accent) }
.run-plan { padding-inline-start:1.3rem; margin:.35rem 0 }
.run-plan li + li { margin-top:.25rem }
.run-panel .run-file pre { margin:.3rem 0; padding:.5rem; max-height:12rem; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; background:var(--soft) }
.run-panel .run-start:enabled { background:var(--accent); color:var(--accentFg) }
.workbench-assistant .run-panel :is(.run-requested,.run-reason,[data-state=unknown],[data-state=error]) { color:var(--warnText); font-weight:600 }
`;

export const RUN_JS = `
  function runPanel({panel,selection,editor,connections,documentState,clean,live,onProposal}) {
    const x = ${JSON.stringify(labels)}[lang], {ref,project} = selection;
    const box = el("section", null, "run-panel"), status = el("div", null, "run-status");
    const body = el("div"), actions = el("div", null, "assistant-actions");
    status.setAttribute("role", "status");
    status.tabIndex = -1;
    box.hidden = true;
    box.append(el("h2", x.heading), status, body, actions);
    panel.append(box);
    const available = () => live() && panel.open && documentState()?.run;
    const running = row => ["requested","queued","in-flight"].includes(row.status) ||
      row.status === "blocked" && row.reason === "approval";
    let seq = 0, timer, version, data, busy = false, update, confirming, checkProposal = false;
    function button(name, click) {
      const node = el("button", x[name], "workbench-button run-" + name);
      node.type = "button";
      node.addEventListener("click", click);
      return node;
    }
    function state(name, text) {
      status.dataset.state = name;
      if (status.textContent !== text) status.textContent = text;
    }
    function clear() {
      data = update = confirming = undefined;
      body.replaceChildren();
      actions.replaceChildren();
    }
    function close() {
      ++seq;
      clearTimeout(timer);
      busy = false;
      version = undefined;
      clear();
      box.hidden = true;
    }
    const refresh = button("refresh", () => request(null, true));
    function stopControls(row) {
      const group = el("div", null, "assistant-actions");
      const stop = button("stop", () => {
        if (busy || row !== data) return;
        confirming = row.stop;
        const confirm = button("confirm", () => {
          if (data === row && confirming === row.stop) request({action:"stop", stop:row.stop});
        });
        const prompt = el("span", x.confirmText);
        prompt.id = "workbench-stop-question";
        confirm.setAttribute("aria-describedby", prompt.id);
        group.replaceChildren(prompt, confirm, button("cancel", cancel));
        confirm.focus();
      });
      function cancel() {
        confirming = undefined;
        group.replaceChildren(stop);
        stop.focus();
      }
      group.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !confirming) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      });
      group.append(stop);
      return group;
    }
    function show(row) {
      // Do not move focus or interrupt a stop confirmation for an unchanged
      // progress update. A new stop capability always needs a fresh choice.
      if (JSON.stringify(row) === JSON.stringify(data)) return;
      const focused = actions.contains(document.activeElement);
      clear();
      data = row;
      const stale = row.reason === "stale" || row.version !== documentState().document.version;
      const info = el("dl");
      function field(key,value) {
        if (value != null && value !== "") info.append(el("dt", x[key]), el("dd", value, "run-" + key));
      }
      const plan = el("ol", null, "run-plan");
      for (const kind of row.steps) {
        const step = el("li", [x.steps[kind], (kind === "tool" || kind === "effect") && row.tool].filter(Boolean).join(" · "), "run-step");
        step.dataset.kind = kind;
        plan.append(step);
      }
      const count = row.steps.length ? " · " + x.completed + " " + row.completed + "/" + row.steps.length : "";
      state(row.status, x.states[row.status] + count);
      if (row.stopRequested) body.append(el("p", x.requested, "run-requested"));
      const reason = row.status === "unknown" ? "uncertain" : stale ? "stale" : row.conflict ? "conflict" : row.reason;
      if (Object.hasOwn(x.reasons,reason)) {
        const line = el("p", x.reasons[reason], "run-reason");
        line.dataset.reason = reason;
        body.append(line);
      }
      const next = row.status === "unknown" ? "unknown" : stale ? "stale" : row.conflict ? "conflict" : row.reason === "approval" ? "approval" :
        running(row) ? "running" : row.proposed ? "proposed" : row.status;
      body.append(el("p", x.next[next], "run-next"));
      if (row.steps.length) {
        body.append(el("h3", x.plan), el("p", x.recording, "run-recording"), plan);
        if (row.review) body.append(el("p", x.review, "run-review"));
        if (!row.steps.includes("effect")) body.append(el("p", x.effect, "run-effect"));
      }
      field("version", row.version);
      field("actor", row.actor);
      field("service", row.service);
      field("destination", row.destination);
      if (row.correlation) field("correlation", row.correlation);
      const last = row.last;
      field("last", last ? [x.actions[last.operation] || x.states.unsupported, x[last.result],
        new Date(last.at).toLocaleString(lang)].join(" · ") : x.none);
      body.append(info);
      if (row.file && !stale) {
        const file = el("div", null, "run-file");
        file.append(el("h3", x.file), el("code", row.file.name),
          el("small", row.file.revision + " · " + row.file.bytes + " B"));
        if (row.file.preview) {
          const preview = el("pre", row.file.preview);
          preview.tabIndex = 0;
          file.append(preview);
        }
        body.append(file);
      }
      const canWrite = () => data === row && !busy && available() && clean() && documentState().editable &&
        !stale && row.version === documentState().document.version;
      const needsSelection = row.status === "ready";
      if (row.token && row.base && !stale && !row.conflict &&
          (needsSelection || row.status === "confirmed" && row.canPropose && !row.proposed)) {
        const validSelection = text => text.length <= 16000 && !!text.trim() && text.isWellFormed();
        const hint = el("small", null, "run-hint");
        const submit = button(needsSelection ? "start" : "diff", () => {
          if (!canWrite()) return;
          if (!needsSelection) return request({action:"propose", base:row.base});
          const start = editor.selectionStart, end = editor.selectionEnd;
          const selection = editor.value.slice(start, end);
          if (validSelection(selection))
            request({action:"start", base:row.base, version:row.version, start, end, selection, lang});
        });
        body.append(hint);
        actions.append(submit);
        update = () => {
          const selected = editor.value.slice(editor.selectionStart, editor.selectionEnd);
          const valid = validSelection(selected);
          submit.disabled = !canWrite() || needsSelection && !valid;
          hint.textContent = !clean() ? x.dirty : !needsSelection ? "" : valid ?
            x.range + " · " + (editor.selectionStart + 1) + "–" + editor.selectionEnd : x.select;
        };
        update();
      }
      if (row.stop && row.token && !row.stopRequested) actions.append(stopControls(row));
      actions.append(refresh);
      const context = connections.closest?.(".workbench-context");
      const security = context?.querySelector(".sec-toggle");
      if (security && row.correlation) actions.append(button("history", () => {
        context.open = true;
        if (security.getAttribute("aria-expanded") !== "true") security.click();
        else context.querySelector(".sec-refresh")?.click();
        security.focus();
      }));
      if (focused) status.focus();
    }
    async function request(change, manual = false) {
      if (!available() || busy) return;
      const serial = ++seq;
      const active = () => serial === seq && available();
      const token = data?.token;
      clearTimeout(timer);
      version = documentState().document.version;
      busy = !!change;
      if (change?.action === "propose") checkProposal = true;
      if (change || manual || !data) {
        clear();
        state("loading", change ? x.sending : x.loading);
        if (change || manual) status.focus();
      }
      try {
        const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(15000)};
        if (change) Object.assign(options, {method:"POST", body:JSON.stringify(change),
          headers:{"content-type":"application/json", "x-csrf-token":token}});
        const response = await fetch("/workspace/run?" + new URLSearchParams({revision, ref, scope}), options);
        if (!active()) return;
        if (response.type === "opaqueredirect" || [401,403,409].includes(response.status)) return sessionGuard.restart();
        if (!response.ok && response.status !== 412) throw new Error();
        const next = await response.json();
        if (!active()) return;
        if (next.login !== login || next.revision !== revision || next.ref !== ref || next.project !== project)
          return sessionGuard.restart();
        if (response.status === 412 && !next.conflict) throw new Error();
        if (!Object.hasOwn(x.states,next.status) || !Array.isArray(next.steps) ||
            next.steps.some(step => !Object.hasOwn(x.steps,step))) throw new Error();
        if (!await currentWorkspaceScope(active)) return;
        busy = false;
        if (version !== documentState().document.version) return sync();
        show(next);
        // A lost response can be reconciled by a read. Never repeat the write.
        if (checkProposal && next.proposed) {
          checkProposal = false;
          onProposal(document.activeElement === status);
        }
        if (running(next)) timer = setTimeout(() => request(), 1200);
      } catch {
        if (!active()) return;
        busy = false;
        clear();
        state("error", x.error);
        actions.append(refresh);
      }
    }
    function sync() {
      if (!available()) {
        close();
        if (live() && panel.open && documentState()?.assistant && !documentState().continuation) {
          box.hidden = false;
          state("unsupported", x.offline);
        }
        return;
      }
      box.hidden = false;
      if (!busy && version !== documentState().document.version) {
        clear();
        return request();
      }
      update?.();
    }
    for (const name of ["select","selectionchange"]) editor.addEventListener(name, () => update?.());
    for (const name of ["input","click"]) connections.addEventListener(name, () => update?.());
    connections.addEventListener("workbench-layout", () => {
      if (available() && !busy) request();
    });
    panel.addEventListener("toggle", () => panel.open ? sync() : close());
    return sync;
  }
`;
