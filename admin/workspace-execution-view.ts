// Execution data belongs only to the signed-in item's Security panel.
// Cancellation is a scoped request. The UI can only re-read the host's result.
const copy = {
  en: {
    heading: "Protected work", at: "Status time", reference: "Correlation reference",
    last: "Last confirmed effect", none: "No effect confirmed", next: "Next step",
    observed: "Observed", changed: "Change confirmed", reason: "Reason",
    states: {
      queued: ["Queued", "Wait for the runner to recheck permissions."],
      stopped: ["Stopped", "Check the last confirmed effect before planning further work."],
      blocked: ["Blocked", "Resolve the restriction and request a fresh check."],
      "in-flight": ["In flight", "Wait for confirmation. Do not repeat this action."],
      unknown: ["Outcome unknown", "Ask an operator to check the destination using this reference. Do not retry."],
      confirmed: ["Confirmed", "Review the recorded result."],
    },
    reasons: {
      waiting: "The runner has not started this step.", cancelled: "A stop was requested.",
      revoked: "Permission was withdrawn.", policy: "The applicable policy changed or prevents this action.",
      approval: "A current approval is required.", checkpoint: "The checkpoint could not be verified.",
      running: "The result has not been recorded yet.", uncertain: "The destination needs to be checked.",
      received: "The destination confirmed the effect.", permission: "The required grant is missing.",
      unavailable: "Current evidence could not be verified.",
    },
    stop: "Stop work", confirm: "Confirm stop", cancel: "Cancel", checking: "Checking stop request…",
    unconfirmed: "No stop was confirmed. Check the current status before requesting another stop.",
    requested: "Stop requested. This action was already in flight. Its outcome still needs confirmation.",
    scope: "Stop this run and its descendants. Work already in flight may still finish. Confirmed effects stay in place.",
  },
  de: {
    heading: "Geschützte Arbeit", at: "Stand", reference: "Korrelationsreferenz",
    last: "Letzte bestätigte Wirkung", none: "Keine Wirkung bestätigt", next: "Nächster Schritt",
    observed: "Beobachtet", changed: "Änderung bestätigt", reason: "Grund",
    states: {
      queued: ["In der Warteschlange", "Erneute Prüfung der Berechtigungen durch den Runner abwarten."],
      stopped: ["Gestoppt", "Vor weiteren Schritten die letzte bestätigte Wirkung prüfen."],
      blocked: ["Gesperrt", "Einschränkung klären und eine neue Prüfung anfordern."],
      "in-flight": ["In Ausführung", "Bestätigung abwarten. Aktion nicht wiederholen."],
      unknown: ["Ergebnis unbekannt", "Den Betrieb bitten, das Ziel anhand der Referenz zu prüfen. Keine Wiederholung starten."],
      confirmed: ["Bestätigt", "Das erfasste Ergebnis prüfen."],
    },
    reasons: {
      waiting: "Der Runner hat diesen Schritt noch nicht gestartet.", cancelled: "Ein Stopp wurde angefordert.",
      revoked: "Die Berechtigung wurde entzogen.", policy: "Die geltende Richtlinie hat sich geändert oder sperrt diese Aktion.",
      approval: "Eine gültige Freigabe ist erforderlich.", checkpoint: "Der Prüfpunkt konnte nicht verifiziert werden.",
      running: "Das Ergebnis wurde noch nicht erfasst.", uncertain: "Das Ziel muss geprüft werden.",
      received: "Das Ziel hat die Wirkung bestätigt.", permission: "Die erforderliche Berechtigung fehlt.",
      unavailable: "Aktuelle Nachweise konnten nicht geprüft werden.",
    },
    stop: "Arbeit stoppen", confirm: "Stopp bestätigen", cancel: "Abbrechen", checking: "Stopp wird geprüft…",
    unconfirmed: "Kein Stopp bestätigt. Vor einer erneuten Anfrage den aktuellen Stand prüfen.",
    requested: "Stopp angefordert. Diese Aktion lief bereits. Ihr Ergebnis muss noch bestätigt werden.",
    scope: "Diesen Lauf und seine Unteraufträge stoppen. Bereits laufende Aktionen können noch abgeschlossen werden. Bestätigte Wirkungen bleiben bestehen.",
  },
};

export const EXECUTION_JS = `
  const executionLabels = ${JSON.stringify(copy)};
  function executionPanel(rows, lang, query, reload, checking) {
    const t = executionLabels[lang], ops = callLabels[lang].operations;
    const date = at => new Date(at).toLocaleString(lang, { dateStyle:"medium", timeStyle:"medium" });
    const section = el("section", null, "sec-execution");
    section.append(el("h4", t.heading));
    for (const row of rows) {
      const [state, next] = t.states[row.status];
      const entry = el("div", null, "sec-check"), label = el("strong", state, "execution-status");
      entry.dataset.status = row.status;
      label.setAttribute("role", "status");
      label.tabIndex = -1;
      label.dataset.key = "execution-" + row.correlation;
      entry.append(label);
      if (row.stopRequested) entry.append(note(t.requested));
      else if (checking === row.correlation && row.stop) {
        const warning = note(t.unconfirmed);
        warning.setAttribute("role", "alert");
        entry.append(warning);
      }
      line(entry, t.at, date(row.at));
      line(entry, t.reason, t.reasons[row.reason] || t.reasons.unavailable);
      line(entry, t.reference, row.correlation, true);
      const last = row.last;
      line(entry, t.last, last ? [ops[last.operation] || ops.unsupported, t[last.result], date(last.at)].join(" · ") : t.none);
      line(entry, t.next, next);
      section.append(entry);
      if (!row.stop || !row.token) continue;
      const controls = el("div", null, "execution-controls");
      let pending = false;
      async function submit() {
        if (pending || !entry.isConnected || sessionGuard.closed) return;
        pending = true;
        controls.replaceChildren();
        label.textContent = t.checking;
        label.focus();
        const target = new URLSearchParams(query);
        target.delete("model");
        target.delete("scenario");
        try {
          const response = await fetch("/workspace/stop?" + target, {
            method:"POST", cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(15000),
            headers:{"Content-Type":"application/json", "X-CSRF-Token":row.token},
            body:JSON.stringify({ stop:row.stop }),
          });
          if (!entry.isConnected || sessionGuard.closed) return;
          if (response.type === "opaqueredirect" || [401,403,409].includes(response.status)) return sessionGuard.restart();
        } catch {
          // An interrupted reply could follow a committed stop. Read once.
        }
        if (entry.isConnected && !sessionGuard.closed) reload(row.correlation);
      }
      function cancel() {
        controls.onkeydown = null;
        controls.replaceChildren(stop);
        stop.focus();
      }
      const stop = button(t.stop, () => {
        const question = el("p", row.correlation + " · " + t.scope);
        question.id = "stop-work-" + ++sequence;
        const confirm = button(t.confirm, submit, "execution-confirm");
        confirm.setAttribute("aria-describedby", question.id);
        controls.onkeydown = event => {
          if (event.key !== "Escape" || pending) return;
          event.preventDefault();
          event.stopPropagation();
          cancel();
        };
        controls.replaceChildren(question, confirm, button(t.cancel, cancel, "execution-cancel"));
        confirm.focus();
      }, "execution-stop");
      stop.setAttribute("aria-label", t.stop + " · " + row.correlation);
      controls.append(stop);
      entry.append(controls);
    }
    return section;
  }
`;

export const EXECUTION_CSS = `
.sec-execution { margin-block:.9rem; overflow-wrap:anywhere }
.sec-execution h4 { font-size:1rem; margin:.8rem 0 .4rem }
.execution-controls { display:flex; gap:.5rem; flex-wrap:wrap; margin-top:.5rem }
.execution-controls p { margin:0; flex-basis:100% }
.execution-status { display:block }
.execution-status:focus { outline:2px solid var(--accent); outline-offset:.2rem }
.sec-execution [data-status=unknown] .execution-status,.sec-execution [data-status=blocked] .execution-status { color:var(--warnText) }
.sec-execution [data-status=confirmed] .execution-status { color:var(--okText) }
`;
