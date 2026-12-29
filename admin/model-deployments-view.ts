// Operator drill for the installed assistant. The only writable fields are a
// stable deployment ID, a reviewed preset and the options it permits.
const labels = {
  en: {
    title: "Workbench model deployments", refresh: "Refresh", loading: "Checking deployments…",
    denied: "Operator access required.", offline: "The assistant service is unavailable. Refresh to check again.",
    rejected: "Invalid or duplicate entries withheld", pending: "Waiting for the assistant service…",
    unknown: "No result yet. Check the same request again.", retry: "Retry the same request",
    failed: "Failed", error: "Request failed. Review the current revision before trying again.",
    blocked: "Testing and activation are unavailable. Check the staging target, account and assistant settings.",
    unavailable: "Unavailable", stale: "The deployment changed. Review the latest revisions before continuing.",
    saved: "Draft saved. Test the draft before activation.", tested: "Test passed", activated: "Deployment activated.",
    deactivated: "Deployment withdrawn. Open sessions can no longer use this revision.",
    empty: "No deployments yet.", none: "No reviewed presets are available.",
    choose: "Deployment", create: "Create deployment", identifier: "Deployment ID", preset: "Reviewed preset",
    tokens: "Maximum output tokens", effort: "Effort", low: "Low", medium: "Medium", high: "High",
    save: "Save draft", cancel: "Cancel", change: "Edit draft", copy: "Edit as draft",
    replace: "Saving replaces the current draft. The active revision stays in use.",
    draft: "Draft", current: "Active revision", active: "Active", declared: "Not tested", testing: "Testing",
    model: "Model", provider: "Provider and protocol", operator: "Operator", destination: "Destination",
    places: "Processing locations", runtime: "Runtime", audience: "Audience", payer: "Paying account",
    target: "Factory target", staging: "Staging", production: "Production",
    ask: "Ask with citations", edit: "Suggest edits", revision: "Revision", evidence: "Test reference",
    history: "Revision and evidence", expires: "Valid until", made: "Saved", checked: "Tested", enabled: "Activated",
    review: "Review test", payload: "Synthetic test data and limits", test: "Run compatibility test",
    simulation: "Controlled receiver only. Live qualification is still required.",
    measured: "Ask completed", calls: "Model calls", askTokens: "Ask tokens (input / output)",
    askOnly: "Only Ask with citations can be qualified on this deployment.",
    consent: "I authorise this live test at the displayed destination and any charges to the account above.",
    activate: "Activate tested revision", withdraw: "Deactivate", stop: "Stop further calls, including in open sessions?",
    confirm: "Confirm deactivation", next: "Testing never activates a draft. Project approval is still required for use.",
  },
  de: {
    simulation: "Nur am Testempfänger geprüft. Die Live-Prüfung steht noch aus.",
    askOnly: "Für diese Bereitstellung sind nur Fragen mit Quellen vorgesehen.",
    measured: "Fragen abgeschlossen", calls: "Modellaufrufe", askTokens: "Tokens für Fragen (Eingabe / Ausgabe)",
    title: "Modellbereitstellungen für die Workbench", refresh: "Aktualisieren", loading: "Bereitstellungen werden geprüft…",
    denied: "Nur für den Betrieb freigegeben.", offline: "Assistenzdienst nicht erreichbar. Aktualisiere die Ansicht.",
    rejected: "Ungültige oder doppelte Einträge zurückgehalten", pending: "Warte auf den Assistenzdienst…",
    unknown: "Noch kein Ergebnis. Prüfe dieselbe Anfrage erneut.", retry: "Dieselbe Anfrage erneut senden",
    failed: "Fehlgeschlagen", error: "Anfrage fehlgeschlagen. Prüfe vor einem neuen Versuch die aktuelle Version.",
    blocked: "Test und Aktivierung sind nicht verfügbar. Prüfe Staging-Ziel, Konto und Einstellungen des Assistenzdienstes.",
    unavailable: "Nicht verfügbar", stale: "Die Bereitstellung hat sich geändert. Prüfe zuerst die aktuellen Versionen.",
    saved: "Entwurf gespeichert. Teste ihn vor der Aktivierung.", tested: "Test bestanden", activated: "Bereitstellung aktiviert.",
    deactivated: "Bereitstellung deaktiviert. Auch laufende Sitzungen können diese Version nicht mehr verwenden.",
    empty: "Noch keine Bereitstellungen.", none: "Keine geprüften Vorlagen verfügbar.",
    choose: "Bereitstellung", create: "Bereitstellung erstellen", identifier: "Bereitstellungs-ID", preset: "Geprüfte Vorlage",
    tokens: "Maximale Ausgabetoken", effort: "Aufwand", low: "Niedrig", medium: "Mittel", high: "Hoch",
    save: "Entwurf speichern", cancel: "Abbrechen", change: "Entwurf bearbeiten", copy: "Als Entwurf bearbeiten",
    replace: "Beim Speichern wird der Entwurf ersetzt. Die aktive Version bleibt unverändert.",
    draft: "Entwurf", current: "Aktive Version", active: "Aktiv", declared: "Ungeprüft", testing: "Test läuft",
    model: "Modell", provider: "Anbieter und Protokoll", operator: "Betreiber", destination: "Ziel",
    places: "Verarbeitungsorte", runtime: "Laufzeitumgebung", audience: "Zielgruppe", payer: "Abrechnungskonto",
    target: "Factory-Ziel", staging: "Staging", production: "Produktion",
    ask: "Fragen mit Quellen", edit: "Änderungen vorschlagen", revision: "Version", evidence: "Testreferenz",
    history: "Version und Nachweise", expires: "Gültig bis", made: "Gespeichert", checked: "Getestet", enabled: "Aktiviert",
    review: "Test prüfen", payload: "Synthetische Testdaten und Grenzen", test: "Kompatibilität testen",
    consent: "Ich genehmige diesen Live-Test am angezeigten Ziel und die möglichen Kosten für das genannte Konto.",
    activate: "Getestete Version aktivieren", withdraw: "Deaktivieren", stop: "Weitere Aufrufe auch in laufenden Sitzungen stoppen?",
    confirm: "Deaktivierung bestätigen", next: "Ein Test aktiviert keinen Entwurf. Für die Nutzung ist zusätzlich eine Projektfreigabe nötig.",
  },
};

export const DEPLOYMENT_CSS = `
#models { font-size:.875rem; overflow-wrap:anywhere }
#models :is(h2,h3,h4,button,select,input) { font-size:inherit; margin:0 }
#models :is(label,dt) { color:var(--muted) }
#models :is(label,.model-fields) { display:grid; gap:.25rem; min-width:0 }
#models .model-fields { grid-template-columns:repeat(auto-fit,minmax(min(13rem,100%),1fr)); gap:.65rem }
#models :is(input:not([type=checkbox]),select) { padding:.4rem; border:1px solid var(--line); border-radius:4px;
  min-width:0; width:100%; background:var(--soft) }
#models fieldset { min-inline-size:0; padding:0; margin:0; border:none }
#models .model-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(22rem,100%),1fr)); gap:1px }
#models .tile { display:grid; gap:.6rem; align-content:start; padding:.85rem }
#models :is(p,dl,dd) { margin:0 }
#models dl > div { display:grid; grid-template-columns:minmax(0,2fr) minmax(0,3fr); gap:.5rem; padding:.18rem 0 }
#models .model-option { background:var(--soft); padding:.6rem; display:grid; gap:.5rem }
#models summary { color:var(--accent) }
#models summary::marker { color:var(--muted) }
#models details[open] summary { margin-bottom:.5rem }
#models .model-consent { display:block; color:var(--fg) }
#models .model-consent input { inline-size:1em; block-size:1em; vertical-align:middle }
#models [role=status] { border-inline-start:3px solid currentColor; padding-inline-start:.6rem }
#models [role=status]:empty { display:none }
#models .row { margin:0; gap:.5rem }
#models .model-top { gap:.6rem; border-bottom:1px solid var(--line) }
#models .model-top h2 { flex:1 }
#models .model-picker { flex:1 }
#models .model-picker + button { align-self:end }
#models .model-test { white-space:pre-wrap }
`;

export const DEPLOYMENT_JS = String.raw`
const modelDeployments = (() => {
  const x = ${JSON.stringify(labels)}[LANG];
  const root = document.getElementById("models");
  const api = "/api/model-deployments";
  const button = (id, label, onclick, cls) => el("button", { id, type:"button", onclick, class:cls }, label);
  const notice = el("p", { role:"status", tabindex:"-1" });
  const refreshButton = button("model-refresh", x.refresh, () => refresh());
  const retry = button("model-retry", x.retry, () => submit(pending));
  retry.hidden = true;
  const controls = el("fieldset", { "aria-label":x.title });
  root.append(el("div", { class:"tile model-top" },
    el("div", { class:"row" }, el("h2", {}, x.title), refreshButton, retry), notice), controls);

  let view, selected, editor, pending, timer, busy = false;
  const row = () => view.deployments.find(d => d.deploymentId === selected);
  function report(code) {
    notice.textContent = code === "failed" ? x.error : x[code] || "";
    notice.dataset.state = code;
    notice.className = ["stale","failed","unknown","offline","unavailable","denied"].includes(code) ? "warn" : "";
  }
  function lock(value) {
    busy = value;
    refreshButton.disabled = retry.disabled = value;
    controls.disabled = value || !!pending || !view;
  }
  function denied() {
    view = editor = pending = selected = undefined;
    controls.replaceChildren();
    report("denied");
  }

  // A 202 only acknowledges the inbox. Look up the exact request, including
  // after a dropped response. A manual retry reuses its ID and payload.
  async function submit(request) {
    if (busy || !request || sessionGuard.closed || pending && pending !== request) return;
    pending = request;
    lock(true);
    retry.hidden = true;
    report("pending");
    notice.focus();
    try {
      const res = await fetch(api, { method:"POST", redirect:"manual", credentials:"same-origin",
        headers:{ "content-type":"application/json", "x-csrf-token":CSRF },
        body:JSON.stringify(request), signal:AbortSignal.timeout(10000) });
      if (res.type === "opaqueredirect" || [401,403].includes(res.status)) return denied();
      if ([400,409].includes(res.status)) { pending = null; report("failed"); return; }
    } catch { /* Unconfirmed. Reconcile via GET before offering any retry. */ }
    finally { lock(false); }
    await refresh();
  }
  async function refresh(attempt = 0, watching) {
    if (busy || sessionGuard.closed) return;
    clearTimeout(timer);
    const previous = view;
    if (watching) {
      if (pending || editor || root.hidden || row()?.draft?.status !== "testing") return;
    } else {
      lock(true);
      retry.hidden = true;
      report(pending ? "pending" : "loading");
    }
    try {
      const requestId = pending?.requestId || watching;
      const res = await fetch(api + (requestId ? "?requestId=" + requestId : ""), {
        cache:"no-store", credentials:"same-origin", redirect:"manual", signal:AbortSignal.timeout(10000) });
      if (res.type === "opaqueredirect" || [401,403].includes(res.status)) return denied();
      if (!res.ok) throw Error();
      const data = await res.json();
      if (sessionGuard.closed || watching && (busy || editor || previous !== view || pending)) return;
      let code = "";
      if (requestId) {
        const result = data.result?.requestId === requestId ? data.result : undefined;
        // Once the service has claimed a test, watch it without blocking
        // withdrawals or rebuilding the controls on each poll.
        if (result?.status === "pending" && (pending?.action === "test" || watching)) {
          timer = setTimeout(() => refresh(0, requestId), 2000);
          if (watching) return;
          code = "testing";
        } else if (!result || result.status === "pending") {
          if (watching) return;
          if (!result && attempt >= 3) {
            report("unknown");
            retry.hidden = false;
          } else if (!root.hidden) timer = setTimeout(() => refresh(attempt + 1), 1000);
          return;
        } else code = result.status;
        if (code === "saved") { selected = pending.deploymentId; editor = null; }
        pending = null;
      }
      view = data;
      if (editor && editor.stale()) code = "stale";
      render();
      report(code);
    } catch {
      if (watching) return;
      report("offline");
      // Preserve any unsaved form in memory but prevent action on stale data.
      view = undefined;
    } finally { if (!watching) lock(false); }
  }
  window.addEventListener("session-ended", () => {
    clearTimeout(timer);
    view = editor = pending = selected = undefined;
    root.replaceChildren();
  });

  function facts(entries) {
    return el("dl", {}, entries.filter(([,value]) => value != null).map(([label,value]) =>
      el("div", {}, el("dt", {}, label), el("dd", {}, value))));
  }
  function description(p, selection) {
    return facts([[x.model, p.model + " · " + p.modelRevision], [x.preset, p.id], [x.provider, p.provider + " · " + p.protocol],
      [x.operator, p.operator], [x.target, x[p.deployment] + " · " + p.target], [x.destination, p.destination],
      [x.places, p.locations.join(", ") || x.unavailable],
      [x.runtime, p.runtime], [x.audience, p.audience], [x.payer, p.accountLabel],
      [x.tokens, selection?.maxOutputTokens], [x.effort, x[selection?.effort]]]);
  }
  function edit(entry, source) {
    const base = entry?.expected ?? "new";
    const id = el("input", { id:"model-id", type:"text", value:entry?.deploymentId ?? "", readonly:!!entry,
      autocomplete:"off", maxlength:100, required:true, pattern:"[a-zA-Z0-9][a-zA-Z0-9._:\\-]{0,99}" });
    const preset = el("select", { id:"model-preset", required:true },
      view.presets.map(p => el("option", { value:p.id }, p.id + " · " + p.model)));
    const presets = view.presets;
    const chosen = () => presets.find(p => p.id === preset.value);
    const tokens = el("input", { id:"model-tokens", type:"number", min:1, required:true });
    const effort = el("select", { id:"model-effort" },
      ["low","medium","high"].map(v => el("option", { value:v }, x[v])));
    const effortField = el("label", {}, x.effort, effort);
    const preview = el("div", { class:"model-option" });
    function update(selection) {
      const p = chosen();
      tokens.min = p.provider === "ionos" ? "256" : "1";
      tokens.max = String(p.maxOutputTokens);
      tokens.value = selection?.maxOutputTokens ?? p.maxOutputTokens;
      effortField.hidden = !p.effort;
      effort.value = selection?.effort ?? "low";
      preview.replaceChildren(description(p));
    }
    if (source) preset.value = source.selection.preset;
    if (chosen()) update(source?.selection);
    else { preset.selectedIndex = -1; effortField.hidden = true; }
    preset.addEventListener("change", () => update());
    const cancel = button("model-cancel", x.cancel, () => {
      editor = null;
      report("");
      render();
      document.getElementById("model-create").focus();
    });
    const save = el("button", { type:"submit", id:"model-save", class:"primary" }, x.save);
    const form = el("form", { class:"tile" }, el("h3", {}, source ? x.change : x.create),
      entry?.draft && el("p", { class:"warn" }, x.replace),
      el("div", { class:"model-fields" }, el("label", {}, x.identifier, id), el("label", {}, x.preset, preset),
        el("label", {}, x.tokens, tokens), effortField),
      preview, el("div", { class:"row" }, save, cancel));
    form.addEventListener("submit", e => {
      e.preventDefault();
      if (save.disabled || !view || !chosen() || pending || editor.stale()) return;
      submit({ action:"save", requestId:crypto.randomUUID(), deploymentId:id.value, expected:base,
        selection:{ preset:preset.value, maxOutputTokens:tokens.valueAsNumber,
          ...(chosen().effort ? {effort:effort.value} : {}) } });
    });
    editor = { form, stale() {
      save.disabled = (!!entry && row()?.expected !== base) || JSON.stringify(presets) !== JSON.stringify(view.presets);
      return save.disabled;
    }};
    report("");
    render();
    (entry ? preset : id).focus();
  }
  function card(entry, revision, draft) {
    const { deploymentId, expected } = entry;
    const request = (action, fields = {}) => submit({ action, requestId:crypto.randomUUID(), deploymentId, expected, ...fields });
    const stamp = event => event && event.actor + " · " + time(event.at);
    const { status, summary, selection, testRef, consent } = revision;
    const askOnly = summary.provider === "ionos";
    const payload = askOnly ? revision.preview ?? [] : view.preview;
    const tone = ["active","tested"].includes(status) ? "ok" : ["unavailable","failed"].includes(status) ? "warn" : "muted";
    const actions = el("div", { class:"row" });
    const panel = el("article", { class:"tile", "data-version":draft ? "draft" : "active", "data-status":status },
      el("h3", { class:"row" }, draft ? x.draft : x.current, el("span", { class:tone }, x[status])),
      description(summary, selection),
      facts([[x.ask, x[revision.ask]], [x.edit, x[revision.edit]], [x.expires, revision.expiresAt && time(revision.expiresAt)]]),
      el("details", {}, el("summary", {}, x.history), facts([[x.revision, revision.revision], [x.evidence, testRef],
        [x.measured, revision.askUsage && time(revision.askUsage.testedAt)],
        [x.calls, revision.askUsage?.calls],
        [x.askTokens, revision.askUsage && revision.askUsage.input + " / " + revision.askUsage.output],
        [x.made, stamp(revision.saved)], [x.checked, stamp(revision.tested)], [x.enabled, stamp(revision.activated)]])),
      actions);
    if (askOnly) panel.append(el("p", {}, x.askOnly));
    if (revision.evidenceMode === "test") panel.append(el("p", { class:"warn" }, x.simulation));
    if (view.presets.length) actions.append(button(draft ? "model-edit" : "model-copy", draft ? x.change : x.copy, () => edit(entry, revision)));
    if (draft) {
      if (!consent && status !== "testing") panel.append(el("p", { class:"warn" }, x.blocked));
      if (consent && status === "tested" && revision.ask === "tested" &&
          (askOnly ? revision.edit === "unavailable" && revision.evidenceMode === "live" : revision.edit === "tested"))
        actions.append(button("model-activate", x.activate, () => request("activate"), "primary"));
      if (consent && payload.length) {
        const run = button("model-test", x.test, () => {
          if (check.checked) request("test", { consent });
        }, "primary");
        run.disabled = true;
        const check = el("input", { id:"model-consent", type:"checkbox", autocomplete:"off",
          onchange:() => { run.disabled = !check.checked; } });
        panel.append(el("details", { id:"model-preview", class:"model-option" }, el("summary", {}, x.review),
          el("h4", {}, x.payload), payload.map(line => el("p", { class:"model-test", lang:"en" }, line)),
          facts([[x.target, x[summary.deployment] + " · " + summary.target], [x.destination, summary.destination],
            [x.payer, summary.accountLabel], [x.tokens, selection.maxOutputTokens]]),
          el("label", { class:"model-consent" }, check, " ", x.consent), el("div", { class:"row" }, run)));
      }
    } else {
      panel.append(el("details", { id:"model-stop", class:"model-option" }, el("summary", {}, x.withdraw),
        el("p", {}, x.stop), button("model-deactivate", x.confirm, () => request("deactivate"), "warn")));
    }
    return panel;
  }

  function render() {
    if (editor) {
      if (!editor.form.isConnected) controls.replaceChildren(editor.form);
      return;
    }
    if (!row()) selected = view.deployments[0]?.deploymentId;
    const entry = row();
    const select = el("select", { id:"model-select", onchange:() => {
      selected = select.value;
      report("");
      render();
      document.getElementById("model-select").focus();
    }}, view.deployments.map(d => el("option", { value:d.deploymentId, selected:d === entry },
      [d.deploymentId, d.active && x[d.active.status], d.draft && x.draft].filter(Boolean).join(" · "))));
    const create = button("model-create", x.create, () => edit(), entry ? "" : "primary");
    create.disabled = !view.presets.length;
    controls.replaceChildren(el("div", { class:"tile" },
      el("div", { class:"row" }, entry ? el("label", { class:"model-picker" }, x.choose, select) : el("p", {}, x.empty), create),
      !view.presets.length && el("p", { class:"warn" }, x.none),
      entry && !entry.active && !entry.draft && !!view.presets.length &&
        button("model-copy", x.copy, () => edit(entry)),
      view.rejected > 0 && el("p", { class:"warn" }, x.rejected + " · " + view.rejected),
      entry?.draft && el("p", { class:"muted" }, x.next)),
      el("div", { class:"model-grid" }, entry?.active && card(entry, entry.active, false),
        entry?.draft && card(entry, entry.draft, true)));
  }
  return { refresh };
})();
`;
