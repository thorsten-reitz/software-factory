// Session controls remain separate from the changing live region so an
// operation update cannot interrupt keyboard navigation or a handover choice.
export const recoveryLabels = {
  en: {
    stop: "Stop session", noRecall: "Stopping prevents further calls. It cannot recall data already sent.",
    queued: "Queued. You can withdraw this request before it starts.", withdraw: "Withdraw request",
    stopping: "Stop requested. Checking what the runner already sent.",
    beforeSend: "Cancelled before sending.",
    stopped: "The session has stopped.", interrupted: "Interrupted. Check the last confirmed operation before continuing.",
    revoked: "Access has been revoked. The session cannot continue.",
    restrictedSession: "This session was restricted. Review the remaining permissions before retrying.",
    missingCheckpoint: "The original checkpoint could not be verified. Resume is unavailable.",
    changedInput: "The saved input, sources, permissions or settings changed. Check the current scope.",
    omitted: "No previous context will transfer. Select text and send a fresh question or instruction.",
    actions: {proposed:"Proposed", sent:"Sent", refused:"Refused", confirmed:"Confirmed", unknown:"Unknown outcome",
      cancelled:"Cancelled before sending", review:"Awaiting review"},
    operatorHelp: "Give this reference to an operator to check the destination. A timeout cannot establish whether a call was received.",
    receipt: "Investigation reference", last: "Last confirmed operation", noLast: "No operation confirmed yet.",
    attempt: "Attempt", checkpoint: "Checkpoint", resume: "Resume session", parent: "Previous session reference",
    same: "Resume the original task with the same settings. A new attempt skips confirmed operations.",
    limit: "Block future use of", restrict: "Apply restriction",
    restrictHint: "Restrictions apply to the rest of this session and its descendants. They cannot be lifted here.",
    limited: "Blocked for this session and its descendants",
    kinds: { source:"Source", provider:"Provider", model:"Model", tool:"Tool", destination:"Destination" },
    retrySetup: "Set up a retry", settings: "New session settings", effort: "Effort", driver: "Driver",
    currentSettings: "Session settings", newSession: "Request new session", retryCancel: "Cancel retry",
    fresh: "A retry starts a separate linked session with fresh authorisation. Source restrictions carry over. Other session limits are evaluated anew.",
    separate: "Only the reviewed material can transfer. The previous transcript, credentials, approvals and private experiments stay behind.",
    handover: "Eligible context", emptyHandover: "No additional context is eligible.",
    transfer: "Transfer this text", omit: "Transfer nothing",
    selectedTransfer: "The text above will transfer.", selectedOmit: "No extra context will transfer.",
    chooseTransfer: "Choose what to transfer for these settings.",
    checkingControl: "Checking the session request.",
  },
  de: {
    stop: "Sitzung stoppen", noRecall: "Ein Stopp verhindert weitere Aufrufe. Bereits gesendete Daten lassen sich nicht zurückholen.",
    queued: "Die Anfrage wartet auf den Start. Du kannst sie noch zurückziehen.", withdraw: "Anfrage zurückziehen",
    stopping: "Stopp angefordert. Der bisherige Versand wird geprüft.",
    beforeSend: "Vor dem Senden abgebrochen.",
    stopped: "Die Sitzung wurde gestoppt.", interrupted: "Unterbrochen. Prüfe den letzten bestätigten Vorgang, bevor du fortfährst.",
    revoked: "Der Zugriff wurde entzogen. Die Sitzung kann nicht fortgesetzt werden.",
    restrictedSession: "Die Sitzung wurde eingeschränkt. Prüfe vor einem neuen Versuch die verbleibenden Berechtigungen.",
    missingCheckpoint: "Der ursprüngliche Prüfpunkt ließ sich nicht bestätigen. Eine Fortsetzung ist nicht möglich.",
    changedInput: "Gespeicherter Inhalt, Quellen, Berechtigungen oder Einstellungen haben sich geändert. Prüfe den aktuellen Umfang.",
    omitted: "Bisheriger Kontext wird nicht übernommen. Markiere Text und sende eine neue Frage oder Anweisung.",
    actions: {proposed:"Vorgeschlagen", sent:"Gesendet", refused:"Abgelehnt", confirmed:"Bestätigt", unknown:"Ergebnis unklar",
      cancelled:"Vor dem Senden abgebrochen", review:"Freigabe ausstehend"},
    operatorHelp: "Gib die Referenz zur Prüfung beim Ziel an den Betrieb weiter. Eine Zeitüberschreitung lässt offen, ob der Aufruf angekommen ist.",
    receipt: "Referenz für den Betrieb", last: "Letzter bestätigter Vorgang", noLast: "Noch kein Vorgang bestätigt.",
    attempt: "Versuch", checkpoint: "Prüfpunkt", resume: "Sitzung fortsetzen", parent: "Referenz der vorherigen Sitzung",
    same: "Die ursprüngliche Aufgabe mit denselben Einstellungen fortsetzen. Ein neuer Versuch überspringt bestätigte Vorgänge.",
    limit: "Künftig sperren", restrict: "Einschränkung anwenden",
    restrictHint: "Einschränkungen gelten für den Rest dieser Sitzung und alle daraus entstehenden Sitzungen. Hier lassen sie sich nicht aufheben.",
    limited: "Für diese und daraus entstehende Sitzungen gesperrt",
    kinds: { source:"Quelle", provider:"Anbieter", model:"Modell", tool:"Werkzeug", destination:"Ziel" },
    retrySetup: "Neuen Versuch vorbereiten", settings: "Einstellungen der neuen Sitzung", effort: "Aufwand", driver: "Treiber",
    currentSettings: "Sitzungseinstellungen", newSession: "Neue Sitzung anfordern", retryCancel: "Versuch abbrechen",
    fresh: "Ein neuer Versuch beginnt in einer eigenen, verknüpften Sitzung mit neuer Freigabe. Quellensperren bleiben bestehen. Weitere Grenzen werden neu geprüft.",
    separate: "Nur der geprüfte Inhalt kann übernommen werden. Bisherige Unterhaltung, Zugangsdaten, Freigaben und private Experimente bleiben getrennt.",
    handover: "Zulässiger Kontext", emptyHandover: "Es ist kein zusätzlicher Kontext zulässig.",
    transfer: "Diesen Text übernehmen", omit: "Nichts übernehmen",
    selectedTransfer: "Der angezeigte Text wird übernommen.", selectedOmit: "Kein zusätzlicher Kontext wird übernommen.",
    chooseTransfer: "Wähle, was mit diesen Einstellungen übernommen werden soll.",
    checkingControl: "Die Sitzungsanfrage wird geprüft.",
  },
};

export const RECOVERY_JS = `
    const watching = status => ["queued", "running", "stopping"].includes(status);
    const queued = pending => pending.status === "queued" || pending.status === "running" && pending.attempt === 0;
    const summary = parts => parts.filter(Boolean).join(" · ");
    const confirmed = step => step.evidence && (!step.state || step.state === "confirmed");
    const operation = step => summary([x.operations[step.operation], step.source, step.destination]);
    const locations = values => values?.map(value => value === "unspecified" ? x.unspecified : value).join(", ") || x.unspecified;
    const settings = option => summary(["provider","model","deployment","operator","destination","account","driver","effort"]
      .filter(k => option[k] != null).map(k => x[k] + " " + option[k])
      .concat(option.locations ? [x.locations + " " + locations(option.locations)] : [])
      .concat(option.billing ? [x.payerType + " " + x.payerKinds[option.billing.ownerType]] : [])
      .concat((option.actions ?? []).map(action => x[action])));
    function sessionDetails(pending) {
      if (pending.attempt == null && !pending.receipt && !pending.checkpoint && !pending.restrictions?.length &&
          !pending.settings && !pending.parent) return;
      const fields = el("dl");
      function field(key, value) {
        if (value != null) fields.append(el("dt", x[key]), el("dd", String(value), "assistant-" + key));
      }
      field("attempt", pending.attempt);
      if (pending.settings) field("currentSettings", settings(pending.settings));
      field("parent", pending.parent);
      const last = pending.steps.findLast(step => confirmed(step) && Object.hasOwn(x.operations,step.operation));
      field("last", last ? operation(last) : x.noLast);
      if (pending.restrictions?.length) field("limited", pending.restrictions.join("\\n"));
      field("checkpoint", pending.checkpoint);
      field("receipt", pending.receipt);
      progress.append(fields);
      if (pending.status === "uncertain" && pending.receipt) progress.append(el("p", x.operatorHelp, "assistant-warning"));
    }

    // Keep focus and tentative choices across operation updates. If a
    // capability changes, the old control's closure becomes inert.
    function sessionControls(source, inspect) {
      const pending = source?.pending;
      if (!pending || !source.token || !pending.reference) {
        recovery.replaceChildren();
        recoveryKey = updateRecovery = undefined;
        return;
      }
      const { requestId, canStop, canResume, limits } = pending;
      const retry = pending.status === "uncertain" || pending.reason === "uncertain" ? undefined : pending.retry;
      const key = JSON.stringify([requestId, queued(pending), canStop, canResume, limits, retry, source.token]);
      if (recoveryKey === key) return;
      recoveryKey = key;
      recovery.replaceChildren();
      updateRecovery = undefined;
      const view = data;
      const owner = () => data === view && visible() && !busy && !local.pending && recoveryKey === key &&
        view.live.pending?.requestId === requestId;
      const canContinue = () => owner() && permitted() && !data.conflict && Date.now() < source.expires;
      function command(action, extra = {}) {
        if (!(["stop","restrict"].includes(action) ? owner() : canContinue())) return;
        const reference = view.live.pending.reference;
        submitted = undefined;
        request({ conversation:true, control:true, token:source.token, body:{action, requestId, reference, ...extra} }, true);
      }
      const buttons = [];
      if (canStop) {
        const stop = button("stop", () => command("stop"));
        if (queued(pending)) stop.textContent = x.withdraw;
        recovery.append(el("p", x.noRecall), row(stop));
      }
      if (limits?.length) {
        const label = el("label", x.limit), select = el("select", null, "assistant-limit");
        select.id = label.htmlFor = "assistant-limit";
        for (const limit of limits) {
          if (!Object.hasOwn(x.kinds,limit.kind)) continue;
          const option = el("option", summary([x.kinds[limit.kind],limit.label]));
          option.value = limit.id;
          select.append(option);
        }
        select.value = limits[0].id;
        const block = button("restrict", () => {
          if (limits.some(limit => limit.id === select.value && Object.hasOwn(x.kinds,limit.kind)))
            command("restrict",{limit:select.value});
        });
        recovery.append(label, select, el("small", x.restrictHint), row(block));
      }
      if (canResume && pending.status === "interrupted" && pending.checkpoint && pending.reason !== "changed") {
        recovery.append(el("p", x.same));
        buttons.push(button("resume", () => command("resume")));
      }
      if (!buttons.length && !retry?.length) return;
      const hint = el("p", x.dirty, "assistant-warning");
      const form = el("div", null, "assistant-retryForm");
      let review;
      if (retry?.length) {
        const setup = button("retrySetup", () => {
          if (canContinue()) request(null,true,null,{retry:requestId});
        });
        buttons.push(setup);
        if (inspect?.retry === requestId && canContinue()) {
          const close = () => {
            if (!owner() || !review) return;
            review = undefined;
            form.replaceChildren();
            updateRecovery();
            setup.focus();
          };
          review = handover(form,retry,() => !!review && canContinue(),command,close);
        }
      }
      recovery.append(hint, row(...buttons), form);
      updateRecovery = () => {
        hint.hidden = clean() && Date.now() < source.expires;
        hint.textContent = Date.now() >= source.expires ? x.expired : x.dirty;
        for (const control of buttons) control.disabled = !canContinue() || !!review;
        review?.update();
      };
      updateRecovery();
      review?.focus();
    }

    // The server provides each option and binds the exact eligible text.
    // Nothing in this form can supply replacement text or choose a model
    // by name. The transfer decision has no default and no persistent state.
    function handover(form, options, enabled, command, close) {
      const label = el("label", x.settings), select = el("select", null, "assistant-settings");
      const details = el("p", null, "assistant-settingDetails");
      select.id = label.htmlFor = "assistant-settings";
      select.autocomplete = "off";
      const manual = options[0].billing?.ownerType === "personal";
      if (manual) {
        const empty = el("option", x.chooseModel);
        empty.value = "";
        select.append(empty);
      }
      for (const option of options) {
        const choice = el("option", settings(option));
        choice.value = option.id;
        select.append(choice);
      }
      select.value = manual ? "" : options[0].id;
      const selected = () => options.find(option => option.id === select.value);
      const preview = el("pre", null, "assistant-handover"), empty = el("p",x.emptyHandover);
      preview.tabIndex = 0;
      const hint = el("p",null,"assistant-selectionNote");
      hint.setAttribute("role","status");
      let decision;
      function choose(transfer) {
        const option = selected();
        if (!enabled() || !option || transfer && !option.context) return;
        decision = {option, transfer};
        update();
        confirm.focus();
      }
      const yes = button("transfer", () => choose(true)), no = button("omit", () => choose(false));
      const confirm = button("newSession", () => {
        const option = selected();
        if (enabled() && decision && option && option === decision.option)
          command("retry",{settings:option.id,reference:option.reference,transfer:decision.transfer});
      });
      if (options.some(option => option.account)) form.append(el("p", x.confidential, "assistant-warning"));
      form.append(el("p", x.fresh), label, select, details, el("h3",x.handover), el("p",x.separate),
        preview, empty, row(yes,no), hint, row(confirm,button("retryCancel",close)));
      function update() {
        const option = selected();
        const active = enabled();
        if (!active) decision = undefined;
        details.textContent = option ? settings(option) : "";
        select.disabled = !active;
        const text = option?.context || "";
        if (preview.textContent !== text) preview.textContent = text;
        preview.hidden = yes.hidden = !text;
        empty.hidden = !!text;
        yes.disabled = !active || !text;
        no.disabled = !active || !option;
        yes.setAttribute("aria-pressed", String(decision?.transfer === true));
        no.setAttribute("aria-pressed", String(decision?.transfer === false));
        hint.textContent = !decision ? x.chooseTransfer : decision.transfer ? x.selectedTransfer : x.selectedOmit;
        confirm.disabled = !active || !decision || decision.option !== option;
      }
      select.addEventListener("change", () => { decision = undefined; update(); });
      form.addEventListener("keydown", event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
      });
      return {update,focus:() => select.focus()};
    }
`;
