import { assistantHolds } from "./workspace-route-view.ts";

// Extra controls for the existing Assistant. All content, including source
// passages and model output, is displayed as text. Only the host can grant
// access to a route, approve an operation or confirm a result.
export const conversationLabels = {
  en: {
    payerType: "Account owner", payerProjects: "Projects in scope",
    payerKinds: { personal: "Personal (you)", project: "Project", organisation: "Organisation" },
    personalConsent: "Charge my API key for this submission and its approved steps within the limits shown.",
    payerHelp: "If billing is unavailable, check the key and balance or ask the owner to renew approval. Start a new request after a key change.",
    mode: "Assistant mode", local: "Local preview", live: "Live assistance", test: "Test assistant",
    holds: assistantHolds.en, chooseModel: "Choose a model", sessionModel: "Model for this session only",
    deployment: "Deployment", operator: "Operator", locations: "Processing locations", unspecified: "Unspecified",
    projectDefault: "Project default", soleModel: "Only eligible choice", sessionOverride: "Chosen for this session only",
    resetModel: "Use project default", noDefault: "No project default. Choose a model and paying account.",
    chooseAccount: "Choose a model and paying account for this session.",
    missingDefault: "The project default is unavailable here. Choose another eligible model for this session.",
    changedModel: "The previous choice is no longer current. Review the available options and choose again.",
    ownerDefault: "Manage project default", ownerModel: "Default deployment for new sessions",
    ownerHelp: "Changes apply to new sessions across this project. Each request still requires access to the model, account and sources.",
    setDefault: "Set project default", clearDefault: "Clear project default", checkDefault: "Check request",
    defaultChecking: "Checking the project default…", defaultSaved: "Project default saved.",
    defaultCleared: "Project default cleared.", defaultDenied: "Only a current project owner can change the default.",
    defaultStale: "The project or deployment changed. Review the latest options.",
    defaultUnknown: "The change is unconfirmed. Check the original request before making another change.",
    defaultFailed: "The project default could not be changed. Refresh and check the available deployments.",
    destination: "Destination", account: "Paying account", remaining: "Remaining session limits",
    confidential: "Leave customer data and other confidential information out of your question and selection. The credential check cannot identify all confidential text.",
    testNotice: "This test uses synthetic data. No live provider is called.",
    scopeTitle: "Provider, sources and limits", provider: "Provider", model: "Model",
    sources: "Permitted sources", expires: "Expires", readers: "Audience", limits: "Session limits",
    turns: "Model calls", tools: "Source operations", bytes: "Bytes", tokens: "Tokens", durationMs: "Time (ms)",
    context: "Selected text in the shared document", excluded: "Excluded", noneExcluded: "No additional exclusions",
    privacy: "Your private experiments stay separate. Only explicit promotion changes the shared document.",
    restricted: "Leave withheld material out. Choose an independent, permitted input and ask again.",
    intended: "Ask sends your question and selected text to the model. Suggest edits sends the instruction and selection for proposed changes. You decide which edits to accept.",
    allowedActions: "Approved actions",
    askOnly: "Only questions are approved for this model. Ask sends your question and selection. Use local preview for suggested edits.",
    editOnly: "Only edit suggestions are approved for this model. Suggest edits sends your instruction and selection. Use local preview for questions.",
    boundary: "Repositories are read-only. This assistant cannot publish, open issues or start engineering.",
    private: "Only your account can see this conversation. Accepted edits become part of the shared document.",
    shared: "Authorised readers of this work item can see the conversation.",
    progress: "Session progress", proposed: "Proposed", confirmed: "Confirmed",
    operations: { model: "Send to model", read: "Read source", search: "Search source" },
    running: "Working on your request. You can keep editing.",
    review: "An independent project owner must review the exact operation in My Work.",
    refused: "This request was refused. Your draft is unchanged.",
    uncertainLive: "The outcome is unknown. Check progress with an operator before sending another request.",
    ready: "The answer is ready to check against the saved selection.", collect: "Check answer",
    collected: "Answer and sources added to the conversation.", shorter: "Shorten the instruction to fit the recorded decision.",
    expired: "The session has expired. Refresh the conversation to check access.",
    connecting: "Checking the request. No operation has been confirmed yet.",
    unavailable: "Assistance is unavailable for this input. You can keep editing or use local preview.",
    off: "The operator has disabled live assistance.", providerOff: "No approved provider is ready.",
    access: "Check your project access.", unsupported: "This work item does not support live assistance.",
    policy: "The current policy prevents this action. Check Security.",
    refusedScope: "Another repository or provider is outside this session. Use the approved sources and provider.",
    customer: "The customer excerpt was withheld.", budget: "The session reached its limit.",
    exclusions: {customer:"Customer material",experiments:"Private experiments"},
    unsent: "Unsent message in another mode", discardOther: "Discard unsent message",
    includedDecision: "Decision included with your request",
    evidence: "Source passages", source: "Inspect source", back: "Return to selection",
    uncertainty: "Missing evidence and uncertainties", attribution: "Suggested by", question: "Question for you",
    partial: "This answer covers only the inspected passages. Checks elsewhere may be missing from the evidence.",
    decision: "Your decision", record: "Record decision", recorded: "Recorded decision",
    saveDecision: "Record your answer in this conversation. The document stays unchanged.",
    discardDecision: "Discard reply", promptRequired: "Enter a question or instruction to continue.",
  },
  de: {
    payerType: "Kontoinhaber", payerProjects: "Betroffene Projekte",
    payerKinds: { personal: "Persönlich (du)", project: "Projekt", organisation: "Organisation" },
    personalConsent: "Meinen API-Schlüssel für diese Anfrage und ihre genehmigten Schritte innerhalb der angezeigten Grenzen verwenden.",
    payerHelp: "Bei Abrechnungsproblemen Schlüssel und Guthaben prüfen oder die Freigabe erneuern lassen. Nach einem Schlüsselwechsel eine neue Anfrage starten.",
    mode: "Assistenzmodus", local: "Lokale Vorschau", live: "Live-Assistenz", test: "Testassistenz",
    holds: assistantHolds.de, chooseModel: "Modell wählen", sessionModel: "Modell nur für diese Sitzung",
    deployment: "Bereitstellung", operator: "Betreiber", locations: "Verarbeitungsorte", unspecified: "Nicht angegeben",
    projectDefault: "Projektstandard", soleModel: "Einzige zulässige Auswahl", sessionOverride: "Nur für diese Sitzung gewählt",
    resetModel: "Projektstandard verwenden", noDefault: "Kein Projektstandard. Wähle Modell und Abrechnungskonto.",
    chooseAccount: "Wähle Modell und Abrechnungskonto für diese Sitzung.",
    missingDefault: "Der Projektstandard ist hier nicht verfügbar. Wähle ein anderes zulässiges Modell für diese Sitzung.",
    changedModel: "Die bisherige Auswahl ist nicht mehr aktuell. Prüfe die verfügbaren Optionen und wähle erneut.",
    ownerDefault: "Projektstandard verwalten", ownerModel: "Standardbereitstellung für neue Sitzungen",
    ownerHelp: "Änderungen gelten für neue Sitzungen im gesamten Projekt. Jede Anfrage erfordert weiterhin Zugriff auf Modell, Konto und Quellen.",
    setDefault: "Projektstandard festlegen", clearDefault: "Projektstandard entfernen", checkDefault: "Anfrage prüfen",
    defaultChecking: "Projektstandard wird geprüft…", defaultSaved: "Projektstandard gespeichert.",
    defaultCleared: "Projektstandard entfernt.", defaultDenied: "Nur aktuelle Projektverantwortliche dürfen den Standard ändern.",
    defaultStale: "Projekt oder Bereitstellung geändert. Prüfe die aktuellen Optionen.",
    defaultUnknown: "Änderung unbestätigt. Prüfe vor einer weiteren Änderung die ursprüngliche Anfrage.",
    defaultFailed: "Der Projektstandard konnte nicht geändert werden. Aktualisiere die Ansicht und prüfe die verfügbaren Bereitstellungen.",
    destination: "Ziel", account: "Abrechnungskonto", remaining: "In dieser Sitzung noch verfügbar",
    confidential: "Gib in Frage und Auswahl keine Kundendaten oder anderen vertraulichen Informationen an. Die Prüfung auf Zugangsdaten erkennt nicht alle vertraulichen Inhalte.",
    testNotice: "Dieser Test nutzt synthetische Daten. Es wird kein produktiver Anbieter aufgerufen.",
    scopeTitle: "Anbieter, Quellen und Grenzen", provider: "Anbieter", model: "Modell",
    sources: "Erlaubte Quellen", expires: "Gültig bis", readers: "Leserkreis", limits: "Sitzungsgrenzen",
    turns: "Modellaufrufe", tools: "Quellenzugriffe", bytes: "Bytes", tokens: "Tokens", durationMs: "Dauer (ms)",
    context: "Markierter Text im gemeinsamen Dokument", excluded: "Ausgeschlossen", noneExcluded: "Keine weiteren Ausschlüsse",
    privacy: "Deine privaten Experimente bleiben getrennt. Nur die ausdrückliche Übernahme ändert das gemeinsame Dokument.",
    restricted: "Lass zurückgehaltenes Material weg. Wähle eine unabhängige, zulässige Eingabe und frage erneut.",
    intended: "„Fragen“ sendet deine Frage und den markierten Text an das Modell. „Änderungen vorschlagen“ sendet Anweisung und Auswahl für Vorschläge. Du entscheidest über jede Änderung.",
    allowedActions: "Freigegebene Aktionen",
    askOnly: "Für dieses Modell sind nur Fragen freigegeben. „Fragen“ sendet deine Frage und Auswahl. Nutze die lokale Vorschau für Änderungsvorschläge.",
    editOnly: "Für dieses Modell sind nur Änderungsvorschläge freigegeben. „Änderungen vorschlagen“ sendet Anweisung und Auswahl. Nutze die lokale Vorschau für Fragen.",
    boundary: "Repositorys sind schreibgeschützt. Die Assistenz kann nichts veröffentlichen, keine Issues anlegen und keine Entwicklung starten.",
    private: "Nur dein Konto sieht diese Unterhaltung. Angenommene Änderungen werden Teil des gemeinsamen Dokuments.",
    shared: "Wer diese Aufgabe lesen darf, sieht auch die Unterhaltung.",
    progress: "Sitzungsverlauf", proposed: "Vorgeschlagen", confirmed: "Bestätigt",
    operations: { model: "An Modell senden", read: "Quelle lesen", search: "Quelle durchsuchen" },
    running: "Deine Anfrage wird bearbeitet. Du kannst weiter am Dokument arbeiten.",
    review: "Eine unabhängige Projektverantwortliche oder ein Projektverantwortlicher muss den genauen Vorgang unter „Meine Arbeit“ prüfen.",
    refused: "Diese Anfrage wurde abgelehnt. Dein Entwurf bleibt unverändert.",
    uncertainLive: "Das Ergebnis ist unklar. Kläre den Stand mit dem Betrieb, bevor du erneut anfragst.",
    ready: "Die Antwort kann mit der gespeicherten Auswahl abgeglichen werden.", collect: "Antwort prüfen",
    collected: "Antwort und Quellen wurden zur Unterhaltung hinzugefügt.", shorter: "Kürze die Anweisung, damit die Entscheidung mitgesendet werden kann.",
    expired: "Die Sitzung ist abgelaufen. Aktualisiere die Unterhaltung, um den Zugriff zu prüfen.",
    connecting: "Die Anfrage wird geprüft. Bisher wurde kein Vorgang bestätigt.",
    unavailable: "Für diese Eingabe ist die Assistenz nicht verfügbar. Du kannst weiterarbeiten oder die lokale Vorschau nutzen.",
    off: "Der Betrieb hat die Live-Assistenz deaktiviert.", providerOff: "Kein freigegebener Anbieter ist bereit.",
    access: "Prüfe deinen Projektzugriff.", unsupported: "Diese Aufgabe unterstützt keine Live-Assistenz.",
    policy: "Die aktuelle Richtlinie verhindert diese Aktion. Prüfe die Einstellungen unter „Sicherheit“.",
    refusedScope: "Ein anderes Repository oder ein anderer Anbieter ist in dieser Sitzung nicht zulässig. Nutze die freigegebenen Quellen und den freigegebenen Anbieter.",
    customer: "Der Kundenauszug wurde zurückgehalten.", budget: "Die Sitzungsgrenze ist erreicht.",
    exclusions: {customer:"Kundenmaterial",experiments:"Private Experimente"},
    unsent: "Ungesendete Nachricht in einem anderen Modus", discardOther: "Ungesendete Nachricht verwerfen",
    includedDecision: "Mitgesendete Entscheidung",
    evidence: "Quellenauszüge", source: "Quelle prüfen", back: "Zurück zur Auswahl",
    uncertainty: "Fehlende Belege und Unsicherheiten", attribution: "Vorgeschlagen von", question: "Rückfrage",
    partial: "Diese Antwort bezieht sich nur auf die geprüften Auszüge. Prüfungen an anderen Stellen könnten in den Belegen fehlen.",
    decision: "Deine Entscheidung", record: "Entscheidung festhalten", recorded: "Festgehaltene Entscheidung",
    saveDecision: "Halte deine Antwort in dieser Unterhaltung fest. Das Dokument bleibt unverändert.",
    discardDecision: "Antwort verwerfen", promptRequired: "Gib eine Frage oder Anweisung ein, um fortzufahren.",
  },
};

export const CONVERSATION_CSS = `
.workbench-assistant :is(.assistant-mode,.assistant-offer,.assistant-settings,.assistant-limit,.assistant-defaultMenu) { box-sizing:border-box; width:100%; min-width:0; min-height:2.75rem; padding:.45rem;
  font:inherit; color:var(--fg); background:var(--tile); border:1px solid var(--muted); border-radius:.5rem }
.workbench-assistant :is(.assistant-scope,.assistant-steps) { margin:.65rem 0; font-size:.875rem }
.workbench-assistant summary { cursor:pointer; color:var(--accent); padding-block:.35rem; font-weight:600 }
.workbench-assistant :is(.assistant-mode,.assistant-offer,.assistant-settings,.assistant-limit,.assistant-defaultMenu,summary,pre):focus-visible { outline:2px solid var(--accent); outline-offset:2px }
.workbench-assistant .assistant-defaultAdmin { margin:.85rem 0; padding:.5rem; border:1px solid var(--line); border-radius:.5rem }
.workbench-assistant .assistant-origin { color:var(--fg); margin-block:.45rem }
.workbench-assistant .assistant-scope dd { margin-inline-start:0 }
.workbench-assistant .assistant-notice { border-inline-start:.2rem solid currentColor; padding-inline-start:.65rem }
.workbench-assistant :is(.assistant-context,.assistant-passage,.assistant-handover) { overflow:auto; max-height:13rem;
  margin:.4rem 0; padding:.65rem; background:var(--tile); color:var(--fg); border:1px solid var(--line);
  border-radius:.5rem; font:.875rem/1.5 ui-monospace,monospace; white-space:pre-wrap; overflow-wrap:anywhere; unicode-bidi:plaintext }
.workbench-assistant :is(.assistant-steps,.assistant-uncertainties) { padding-inline-start:1.4rem }
.workbench-assistant :is(.assistant-excluded,.assistant-scope dd,.assistant-recorded,.assistant-included) { white-space:pre-wrap; color:var(--fg) }
.workbench-assistant .assistant-progress:not(:empty) { padding:.65rem; border-inline-start:.2rem solid var(--accent); background:var(--tile); margin-top:.65rem }
.workbench-assistant .assistant-progress p { margin:.25rem 0 }
.workbench-assistant .assistant-progress .assistant-answer { color:var(--fg) }
.workbench-assistant .assistant-progress dd { margin-inline-start:0; color:var(--fg); white-space:pre-wrap }
.workbench-assistant .assistant-recovery:not(:empty) { padding-block:.65rem; border-bottom:1px solid var(--line) }
.workbench-assistant .assistant-recovery p { margin:.4rem 0 }
.workbench-assistant .assistant-stop { color:var(--warnText); border-color:currentColor }
.workbench-assistant .assistant-decision { height:5rem; font:inherit; padding:.6rem }
.workbench-assistant [hidden] { display:none }
`;

// Embedded inside assistantPanel to share one draft, selection and request
// sequence with local previews, decisions and the existing hunk review.
export const CONVERSATION_JS = `
    const reasons = {
      ...x.holds,
      off:x.off, access:x.access, stale:x.changed, provider:x.providerOff, unavailable:x.unavailable,
      full:x.full, policy:x.policy, unsupported:x.unsupported, scope:x.refusedScope,
      excluded:x.customer + " " + x.restricted, approval:x.review, uncertain:x.uncertainLive,
      expired:x.expired, budget:x.budget, invalid:x.invalid, permission:x.access, revoked:x.revoked,
      cancelled:x.beforeSend, restricted:x.restrictedSession, checkpoint:x.missingCheckpoint, changed:x.changedInput
    };
    const explain = reason => Object.hasOwn(reasons, reason) ? reasons[reason] : x.unavailable;
    const provider = source => [source.mode === "test" ? x.test : x.live, source.provider, source.model].join(" · ");
    function preserveControl() {
      const node = document.activeElement;
      if (!node?.id || !content.contains(node) && !thread.contains(node)) return;
      const {id, selectionStart, selectionEnd, selectionDirection, scrollTop} = node;
      return () => {
        // Never pull focus out of the editor after a background response.
        if (document.activeElement !== document.body) return;
        const next = document.getElementById(id);
        if (!next) return;
        next.focus({preventScroll:true});
        next.setSelectionRange?.(selectionStart, selectionEnd, selectionDirection);
        next.scrollTop = scrollTop;
      };
    }
    function steps(list) {
      const items = el("ol", null, "assistant-steps");
      for (const step of list) {
        if (!Object.hasOwn(x.operations,step.operation)) continue;
        const state = confirmed(step) ? "confirmed" : !step.state ? "proposed" :
          Object.hasOwn(x.actions,step.state) && step.state !== "confirmed" ? step.state : "unknown";
        const item = el("li", summary([x.actions[state],operation(step)]), "assistant-step");
        item.dataset.state = state;
        items.append(item);
      }
      return items;
    }
    const activeRequest = request => request && !["refused","retry","cancelled"].includes(request.status);
    function progressView(source, inspect) {
      const pending = source?.pending;
      progress.replaceChildren();
      delete progress.dataset.state;
      if (!pending) return;
      const status = queued(pending) ? "queued" : pending.status;
      const note = {running:x.running,ready:x.ready,refused:x.refused,review:x.review,uncertain:x.uncertainLive,stale:x.changed,
        queued:x.queued,stopping:x.stopping,stopped:x.stopped,interrupted:x.interrupted,
        restricted:x.restrictedSession,cancelled:x.beforeSend,retry:x.omitted};
      progress.dataset.state = status;
      progress.append(el("p", Object.hasOwn(note,status) ? note[status] : x.unavailable,
        ["queued","running","ready","retry"].includes(status) ? "" : "assistant-warning"), steps(pending.steps));
      if (pending.reason && explain(pending.reason) !== note[status] &&
          !(pending.reason === "checkpoint" && pending.canResume) &&
          !(pending.reason === "cancelled" && ["stopping","stopped","ready"].includes(status)))
        progress.append(el("p", explain(pending.reason), "assistant-warning"));
      if (pending.text && (status === "ready" || status === "running" && pending.cursor))
        progress.append(el("p", pending.text, "assistant-answer"));
      sessionDetails(pending);
      sessionControls(source, inspect);
      if (status === "ready" && source.token) {
        const collect = button("collect", () => {
          if (permitted() && data.live?.pending === pending) collectAnswer(source);
        });
        progress.append(row(collect));
        return collect;
      }
    }

    // A private message never becomes a shared local preview on fallback.
    // Keep unsent text inspectable and discardable even with the provider off.
    function otherDrafts(updates) {
      for (const mode of ["local","live","test"]) {
        const stored = el("details"), text = el("p", null, "assistant-stored");
        stored.append(el("summary", x.unsent + " · " + x[mode]), text, row(button("discardOther", () => {
          delete local.prompts[mode];
          updateControls();
        }, x[mode])));
        content.append(stored);
        updates.push(() => {
          stored.hidden = mode === local.mode || !local.prompts[mode];
          text.textContent = stored.hidden ? "" : local.prompts[mode];
        });
      }
    }
    // Project administration is a separate, versioned request. Never use
    // the session picker or personal billing consent to change a project.
    let defaultRequest, defaultResult, defaultDraft;
    function projectDefaultControls(updates) {
      const view = data, owner = view.projectChoice?.owner;
      const note = el("p", null, "assistant-defaultStatus");
      note.setAttribute("role","status");
      note.id = "assistant-defaultStatus";
      note.tabIndex = -1;
      if (defaultResult) note.textContent = x[defaultResult];
      if (!owner) {
        defaultRequest = defaultDraft = undefined;
        if (defaultResult) content.append(note);
        return;
      }
      const admin = el("details", null, "assistant-defaultAdmin");
      const title = el("summary", summary([x.ownerDefault,view.projectChoice.project]));
      const label = el("label", x.ownerModel), menu = el("select", null, "assistant-defaultMenu");
      menu.id = label.htmlFor = "assistant-defaultMenu";
      menu.autocomplete = "off";
      const empty = el("option", x.chooseModel);
      empty.value = "";
      menu.append(empty);
      for (const option of owner.options) {
        const item = el("option", option.label);
        item.value = option.id;
        menu.append(item);
      }
      if (defaultDraft?.expected !== owner.expected || !owner.options.some(o => o.id === defaultDraft?.id))
        defaultDraft = undefined;
      menu.value = defaultDraft?.id || owner.selected || "";
      const selected = () => owner.options.find(o => o.id === menu.value);
      const configured = view.projectChoice.state !== "none";
      const save = button("setDefault", () => submitDefault(selected()?.id));
      const clear = button("clearDefault", () => submitDefault(null));
      const check = button("checkDefault", () => submitDefault(undefined, true));
      admin.open = !!(defaultRequest || defaultResult || defaultDraft);
      admin.append(title, el("p", x.ownerHelp), label, menu, row(save, clear, check), note);
      content.append(admin);
      let checking = false;
      const active = () => data === view && visible() && !sessionGuard.closed;
      const writable = () => active() && !busy && !checking && !defaultRequest && !view.conflict;
      function update() {
        menu.disabled = !writable() || !owner.options.length;
        save.disabled = !writable() || !selected() || menu.value === owner.selected;
        clear.hidden = !configured;
        clear.disabled = !writable() || !configured;
        check.hidden = !defaultRequest;
        check.disabled = !active() || busy || checking || !defaultRequest;
      }
      updates.push(update);
      menu.addEventListener("change", () => {
        defaultDraft = { expected:owner.expected, id:menu.value };
        update();
      });
      if (defaultRequest) note.textContent = x.defaultUnknown;
      async function submitDefault(choice, recheck = false) {
        if (!active()) return;
        if (recheck ? check.disabled : !writable() || (choice === null ? clear.disabled : !choice || save.disabled)) return;
        checking = true;
        defaultResult = defaultDraft = undefined;
        const requestId = defaultRequest ??= crypto.randomUUID();
        update();
        note.textContent = x.defaultChecking;
        note.focus();
        const url = "/workspace/model-default?" + new URLSearchParams({revision,ref,scope});
        const options = () => ({cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(6000)});
        const currentRequest = () => active() && requestId === defaultRequest;
        function complete(result) {
          if (!currentRequest()) return;
          defaultResult = result;
          defaultRequest = undefined;
          note.textContent = x[result];
          // Reopen through the normal read path, preserving unsent text,
          // editor selection, and focus during the background refresh.
          request(null, false, null, null, false, true);
        }
        if (!recheck) {
          try {
            const response = await fetch(url, {...options(), method:"POST",
              headers:{"content-type":"application/json","x-csrf-token":owner.token},
              body:JSON.stringify({project:view.project, expected:owner.expected, requestId, choice})});
            if (response.status === 412 || response.status === 409) return complete("defaultStale");
            if (response.status === 403) return complete("defaultDenied");
            if (response.status === 400) return complete("defaultFailed");
          } catch { /* A lost reply can conceal a committed decision. */ }
        }
        const outcomes = {saved:"defaultSaved", cleared:"defaultCleared", stale:"defaultStale",
          denied:"defaultDenied", unavailable:"defaultFailed"};
        for (const delay of [0, 500, 1000, 2000]) {
          if (delay) await new Promise(resolve => setTimeout(resolve,delay));
          if (!currentRequest()) return;
          try {
            const response = await fetch(url + "&requestId=" + requestId, options());
            if (response.status === 403) return complete("defaultDenied");
            if (response.status === 412 || response.status === 409) return complete("defaultStale");
            if (!response.ok) break;
            const {result} = await response.json();
            if (result?.requestId === requestId && Object.hasOwn(outcomes,result.status))
              return complete(outcomes[result.status]);
          } catch { break; }
        }
        if (currentRequest()) {
          checking = false;
          note.textContent = x.defaultUnknown;
          update();
        }
      }
    }

    let requireChoice = false, offered, needsChoice = false;
    function clearModelChoice() {
      picked = offered = undefined;
      needsChoice = false;
    }
    function modeControls(source, preview, audience, behaviour, prompt) {
      // Keep an unsent choice through a refresh only while that exact
      // actor, version and registered deployment are still offered.
      const projectChoice = data.projectChoice;
      if (activeRequest(source?.pending) || source?.pending?.status === "retry") clearModelChoice();
      // A refresh must not silently redirect an unsent prompt just because
      // both the old and new defaults are still available.
      if (projectChoice && offered && !picked && local.prompts.live?.trim() &&
          offered !== projectChoice.selected) needsChoice = true;
      if (data.conflict || offered && !source?.offers?.some(o => o.id === offered)) needsChoice = true;
      if (data.conflict || !source?.offers?.some(o => o.id === picked)) picked = undefined;
      if (!source) return;
      if (!["test","live"].includes(source.mode) || !source.token) {
        if (source.reason !== data.routes?.assistance?.reason || ["unavailable","changed"].includes(source.reason))
          content.append(el("p", explain(source.reason), "assistant-warning"));
        return;
      }
      const mode = el("select", null, "assistant-mode"), title = el("label", x.mode);
      mode.id = title.htmlFor = "assistant-mode";
      for (const value of ["local",source.mode]) {
        const option = el("option", x[value]);
        option.value = value;
        mode.append(option);
      }
      mode.value = local.mode === source.mode ? source.mode : "local";
      const info = el("div", null, "assistant-disclosure");
      const retry = source.pending?.status === "retry";
      // Each choice lives only in this view of a new request. A pending
      // session keeps its route. Changing that route requires a reviewed retry.
      const choices = activeRequest(source.pending) || retry ? undefined : source.offers;
      if (choices && !choices.length) {
        content.append(el("p", x.holds.registration, "assistant-warning"));
        return;
      }
      const picker = el("select", null, "assistant-offer");
      // Never automatically choose a replacement after a restricted offer
      // disappears, even if the remaining deployment has no restrictions.
      if (!projectChoice && choices?.some(o => o.actions !== undefined)) requireChoice = true;
      const recommended = projectChoice && choices?.find(o => o.id === projectChoice.selected &&
        o.billing?.ownerType !== "personal" && (projectChoice.state === "available" ||
          projectChoice.state === "none" && choices.length === 1));
      // A sole eligible shared offer needs disclosure, but no redundant
      // selector. Keep the explicit step for personal or stale choices.
      const choose = choices && (choices.length > 1 ||
        (projectChoice ? needsChoice || !recommended : requireChoice));
      const origin = el("p", null, "assistant-origin");
      origin.setAttribute("role", "status");
      origin.id = "assistant-origin";
      const reset = button("resetModel", () => {
        if (!recommended || !enabled()) return;
        picker.value = recommended.id;
        selectChoice();
        picker.focus();
      });
      if (choose) {
        const label = el("label", x.sessionModel);
        picker.id = label.htmlFor = "assistant-offer";
        picker.autocomplete = "off";
        const empty = el("option", x.chooseModel);
        empty.value = "";
        picker.append(empty);
        for (const choice of choices) {
          const option = el("option", summary([choice.provider, choice.model, choice.deployment, choice.account, choice.destination,
            ...(choice.actions ?? []).map(action => x[action])]));
          option.value = choice.id;
          picker.append(option);
        }
        info.append(label, picker);
        if (projectChoice) picker.setAttribute("aria-describedby", origin.id);
      }
      if (choices && projectChoice) info.append(origin, reset);
      let choice = !choices ? source : !choose ? choices[0] :
        choices.find(o => o.id === picked) ?? (!needsChoice ? recommended : undefined);
      if (choose && choice) picker.value = choice.id;
      const details = el("details", null, "assistant-scope"), list = el("dl");
      details.append(el("summary", x.scopeTitle), list);
      const field = (key, text) => list.append(el("dt", x[key]), el("dd", text, "assistant-" + key));
      const included = el("div");
      const consent = el("input", null, "assistant-personal");
      consent.type = "checkbox";
      consent.autocomplete = "off";
      const permission = el("label");
      permission.append(consent, el("span", x.personalConsent));
      const personal = () => choice?.billing?.ownerType === "personal";
      const scopeKey = () => JSON.stringify([mode.value, choice?.id, prompt.value, editor.selectionStart,
        editor.selectionEnd, editor.value.slice(editor.selectionStart, editor.selectionEnd)]);
      let approved;
      const clearConsent = () => { consent.checked = false; approved = undefined; };
      consent.addEventListener("change", () => {
        approved = consent.checked ? scopeKey() : undefined;
        updateControls();
      });
      const limitLabel = source.mode === "live" ? "remaining" : "limits";
      const amounts = el("dd", null, "assistant-" + limitLabel);
      function updateLimits() {
        if (!choice) return;
        const limits = choice.remaining ?? choice.limits ?? source.remaining ?? source.limits;
        const text = ["turns","tools","bytes","tokens","durationMs"].map(key => x[key] + " · " + limits[key]).join("\\n");
        if (amounts.textContent !== text) amounts.textContent = text;
      }
      function disclose() {
        clearConsent();
        permission.hidden = !personal() || activeRequest(source.pending);
        list.replaceChildren();
        included.replaceChildren();
        details.hidden = !choice;
        if (choices && projectChoice) {
          offered = choice?.id;
          const initial = choice && choice === recommended;
          const hasDefault = projectChoice.state === "available";
          const missing = projectChoice.state === "unavailable";
          const noChoice = needsChoice ? x.changedModel : missing ? x.missingDefault : hasDefault ? x.chooseAccount : x.noDefault;
          const automatic = hasDefault ? x.projectDefault : x.soleModel;
          const reason = !choice ? noChoice : initial ? automatic : x.sessionOverride;
          origin.textContent = summary([projectChoice.project, reason]);
          origin.className = !choice && (needsChoice || missing) ? "assistant-origin assistant-warning" : "assistant-origin";
          reset.hidden = !recommended || !hasDefault || !!initial;
        }
        if (!choice) return;
        const scope = {...source, ...choice};
        field("provider",scope.provider);
        field("model",scope.model);
        if (choice.deployment) field("deployment",choice.deployment);
        if (choice.operator || projectChoice) field("operator",choice.operator || x.unspecified);
        if (choice.locations || projectChoice) field("locations",locations(choice.locations));
        if (choice.actions || projectChoice) field("allowedActions", summary((choice.actions ?? ["ask","edit"]).map(action => x[action])));
        if (scope.destination) field("destination",scope.destination);
        if (scope.account) field("account",scope.account);
        if (choice.billing) {
          field("payerType", x.payerKinds[choice.billing.ownerType]);
          field("payerProjects", choice.billing.projects.join("\\n"));
          included.append(el("p", x.payerHelp));
        }
        field("sources",scope.sources.join("\\n"));
        field("readers",scope.audience.filter((a,i) => !i || a !== scope.destination).join("\\n"));
        list.append(el("dt", x[limitLabel]), amounts);
        field("expires",new Date(scope.expires).toLocaleString(lang));
        details.open = scope.mode === "live";
        if (!retry && choice.decision) included.append(el("h3", x.includedDecision), el("p", choice.decision, "assistant-included"));
      }
      const excerpt = el("pre", null, "assistant-context");
      excerpt.tabIndex = 0;
      if (source.mode === "test") info.append(el("p", x.testNotice));
      if (retry) {
        info.append(el("p", x.omitted));
        if (source.pending.settings) info.append(el("p", settings(source.pending.settings), "assistant-retrySettings"));
      }
      info.append(details, el("p", x.boundary), el("h3", x.context), excerpt, included);
      const excluded = source.excluded.map(key => Object.hasOwn(x.exclusions,key) ? x.exclusions[key] : key);
      info.append(el("h3", x.excluded), el("p", excluded.join("\\n") || x.noneExcluded, "assistant-excluded"),
        el("p", x.privacy));
      if (source.excluded.includes("customer")) info.append(el("p", x.restricted));
      const notice = el("p", x.confidential, "assistant-warning assistant-notice");
      if (source.mode === "live") {
        notice.id = "assistant-notice";
        info.append(notice);
      }
      const warning = el("p", x.expired, "assistant-warning");
      const shorter = el("p", x.shorter, "assistant-warning");
      info.append(warning, shorter);
      content.append(title, mode, preview, audience, info);
      const enabled = () => mode.value === source.mode;
      function previewChoice() {
        preview.textContent = !enabled() ? x.preview : choice ? provider({...source,...choice}) : x.chooseModel;
        behaviour.textContent = !enabled() ? x.behaviour : choice?.actions?.length === 1 ?
          choice.actions[0] === "ask" ? x.askOnly : x.editOnly : x.intended;
      }
      function switchMode() {
        clearConsent();
        local.mode = mode.value;
        prompt.value = local.prompts[local.mode] || "";
        info.hidden = !enabled();
        previewChoice();
        audience.textContent = enabled() ? source.private ? x.private : x.shared : x.scope;
      }
      const tooLong = () => !retry && choice?.decision &&
        JSON.stringify({instruction:prompt.value,decision:choice.decision}).length > 4000;
      const expired = () => Date.now() >= (choice?.expires ?? source.expires);
      mode.addEventListener("change", () => { switchMode(); updateControls(); });
      function selectChoice() {
        choice = choices.find(o => o.id === picker.value);
        picked = choice?.id;
        needsChoice = !choice;
        disclose();
        previewChoice();
        updateControls();
      }
      picker.addEventListener("change", selectChoice);
      disclose();
      switchMode();
      return {
        enabled,
        permission,
        personal,
        offer: () => choices && choice?.id,
        hideEdits: () => enabled() && (choice ? choice.provider === "ionos" :
          choices?.every(o => o.provider === "ionos")),
        blocked: action => !choice || choose && picker.value !== choice.id ||
          choice.actions && !choice.actions.includes(action) ||
          personal() && (!consent.checked || approved !== scopeKey()) ||
          activeRequest(source.pending) || expired() || tooLong(),
        update(selection) {
          if (approved && approved !== scopeKey()) clearConsent();
          permission.hidden = !enabled() || !personal() || activeRequest(source.pending);
          consent.disabled = !selection || !prompt.value.trim() || expired();
          updateLimits();
          warning.hidden = !expired();
          prompt.setAttribute("aria-describedby", [preview.id, audience.id, behaviour.id, "assistant-selection",
            enabled() && notice.id].filter(Boolean).join(" "));
          shorter.hidden = !tooLong();
          const text = enabled() && selection ? selection : x.select;
          if (excerpt.textContent !== text) excerpt.textContent = text;
        }
      };
    }

    // Reopen through the conversation boundary on every inspection. A stale
    // tab must never show a cached passage after its source was restricted.
    function reviewLiveTurn(article, turn, by, stale, writable, inspect, updates) {
      const source = turn.live, view = data;
      article.append(el("small", provider(source), "assistant-attribution"), el("small", x.private));
      if (source.account && source.ownerType)
        article.append(el("small", summary([x.account, source.account, x.payerKinds[source.ownerType]]), "assistant-payer"));
      if (source.steps.length) {
        const history = el("details");
        history.append(el("summary", x.progress), steps(source.steps));
        article.append(history);
      }
      if (source.uncertainties?.length) {
        const list = el("ul", null, "assistant-uncertainties");
        for (const text of source.uncertainties) list.append(el("li", text));
        article.append(el("h4", x.uncertainty), list);
      } else article.append(el("small", x.partial, "assistant-partial"));
      article.append(el("h4", x.evidence));
      for (const [index, citation] of source.citations.entries()) {
        const open = button("source", () => {
          if (!visible() || data !== view || busy) return;
          request(null, true, null, {turn:turn.id, index, anchor:documentState().anchor,
            value:editor.value, scroll:editor.scrollTop,
            position:[editor.selectionStart,editor.selectionEnd,editor.selectionDirection]});
        });
        open.textContent += " · " + citation.label;
        article.append(row(open));
        if (inspect?.turn !== turn.id || inspect.index !== index) continue;
        const passage = el("pre", citation.text, "assistant-passage");
        passage.tabIndex = 0;
        const back = button("back", () => {
          if (!visible() || data !== view) return;
          passage.hidden = back.hidden = true;
          editor.focus();
          if (documentState().anchor !== inspect.anchor || editor.value !== inspect.value) return;
          editor.setSelectionRange(...inspect.position);
          editor.scrollTop = inspect.scroll;
        });
        article.append(passage, row(back));
        inspect.target = passage;
      }
      if (!source.question) return;
      article.append(el("h4", x.question), el("p", source.question, "assistant-question"));
      if (source.decision) {
        const decision = source.decision;
        article.append(el("h4", x.recorded), el("p", decision.answer, "assistant-recorded"),
          el("small", by(decision) + " · " + x.version + " " + decision.version));
        return;
      }
      const available = writable && !stale;
      if (stale) article.append(el("p", x.changed, "assistant-warning"));
      if (!available && !local.replies[turn.id]) return;
      const input = el("textarea", null, "assistant-decision"), label = el("label", x.decision);
      input.id = label.htmlFor = "assistant-decision-" + turn.id;
      input.maxLength = 1024;
      input.readOnly = !available;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.value = local.replies[turn.id] || "";
      const enabled = () => available && data === view && permitted() && !!input.value.trim();
      const record = button("record", () => {
        if (enabled()) send({action:"answer", turn:turn.id, answer:input.value});
      }, source.question);
      const discard = button("discardDecision", () => {
        input.value = "";
        delete local.replies[turn.id];
        updateControls();
        input.focus();
      });
      input.addEventListener("input", () => {
        local.replies[turn.id] = input.value;
        updateControls();
      });
      updates.push(() => {
        record.disabled = !enabled();
        discard.hidden = !input.value;
      });
      article.append(label, input, el("small", x.saveDecision), row(record, discard));
    }
`;
