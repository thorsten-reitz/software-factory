// Inside the security panel's closure. Summary, timeline and individual
// receipts are three separate reads. Closing removes the detailed result.
const copy = {
  en: {
    title: "Action history", last: "Latest event", control: "Execution control",
    states: {
      verified: "History verified",
      pruned: "History verified. Only unexpired receipts are shown.",
      empty: "No receipts are visible for this item.",
      damaged: "History could not be verified. Ask an operator to check the affected range.",
      unavailable: "History is unavailable. Ask an operator to check the independent record.",
    },
    kinds: {
      allowed: "Permitted", blocked: "Blocked", pending: "Review required", review: "Review requested", approved: "Approved",
      refused: "Refused", expired: "Expired", restricted: "Owner restriction", cancelled: "Cancelled",
      dispatch: "Dispatch recorded", observed: "Observation confirmed", changed: "Change confirmed",
      unknown: "Outcome unknown", stopped: "Stopped before sending", reconciled: "Destination checked", other: "Event",
    },
    reasons: {
      allowed: "The request met the requirements at that time.", unknown: "Delivery could not be confirmed. Check the destination before retrying.",
      approved: "The reviewer approved the request.", refused: "The reviewer refused the request.",
      cancelled: "The owner requested a stop.", revoked: "Permission was withdrawn.", permission: "Access was denied.",
      checkpoint: "The checkpoint changed.", observed: "The destination confirmed receipt.",
      changed: "The destination confirmed a change.", absent: "The destination ruled out delivery.",
      dispatch: "The runner recorded its intent to send.", stopped: "The runner stopped before sending.",
      required: "A review is required.", denied: "The request was denied.", review: "A review was requested.", stale: "The decision is no longer current.",
    },
    refs: {
      actor: "Initiator", mandate: "Job mandate", service: "Acting service", reviewer: "Reviewer",
      correlation: "Correlation", attempt: "Attempt", parent: "Parent", session: "Session", request: "Request",
      scope: "Scope", policy: "Policy revision", rule: "Rule revision", target: "Target", audience: "Audience",
      evidence: "Evidence", grant: "Grant", approval: "Approval", source: "Input", payload: "Payload",
      descriptor: "Decision basis", result: "Result", run: "Run", effect: "Effect",
    },
    open: "Review receipts", close: "Close receipts", inspect: "Inspect receipt", back: "Back to events",
    earlier: "Earlier events", latest: "Latest events", receipt: "Redacted receipt", events: "Events, newest first",
    guidance: "Permission and dispatch alone do not confirm an effect. Check the outcome for the same request.",
    loading: "Checking access and history…", failed: "Receipts could not be loaded.",
    stale: "This view is out of date. Refresh security to check again.",
  },
  de: {
    title: "Aktionsverlauf", last: "Letztes Ereignis", control: "Ausführungssteuerung",
    states: {
      verified: "Verlauf verifiziert",
      pruned: "Verlauf verifiziert. Nur Belege innerhalb der Aufbewahrungsfrist sind sichtbar.",
      empty: "Für diesen Eintrag sind keine Belege sichtbar.",
      damaged: "Der Verlauf konnte nicht verifiziert werden. Bitte den Betrieb, den betroffenen Bereich zu prüfen.",
      unavailable: "Verlauf nicht verfügbar. Bitte den Betrieb, die unabhängige Aufzeichnung zu prüfen.",
    },
    kinds: {
      allowed: "Zulässig", blocked: "Gesperrt", pending: "Prüfung erforderlich", review: "Prüfung angefordert", approved: "Freigegeben",
      refused: "Abgelehnt", expired: "Abgelaufen", restricted: "Nutzung eingeschränkt", cancelled: "Stopp angefordert",
      dispatch: "Versandabsicht erfasst", observed: "Beobachtung bestätigt", changed: "Änderung bestätigt",
      unknown: "Ergebnis unbekannt", stopped: "Vor dem Versand gestoppt", reconciled: "Ziel geprüft", other: "Ereignis",
    },
    reasons: {
      allowed: "Die Anfrage entsprach den damaligen Vorgaben.", unknown: "Zustellung nicht sicher. Vor einer Wiederholung das Ziel kontrollieren.",
      approved: "Die Anfrage wurde freigegeben.", refused: "Die Anfrage wurde abgelehnt.",
      cancelled: "Ein Stopp wurde angefordert.", revoked: "Die Berechtigung wurde entzogen.", permission: "Zugriff verweigert.",
      checkpoint: "Der Prüfpunkt hat sich geändert.", observed: "Das Ziel hat den Empfang bestätigt.",
      changed: "Das Ziel hat eine Änderung bestätigt.", absent: "Das Ziel hat eine Zustellung ausgeschlossen.",
      dispatch: "Der Runner hat die Versandabsicht erfasst.", stopped: "Der Runner hat vor dem Versand gestoppt.",
      required: "Eine Prüfung ist erforderlich.", denied: "Anfrage abgelehnt.", review: "Eine Prüfung wurde angefordert.", stale: "Die Entscheidung ist nicht mehr aktuell.",
    },
    refs: {
      actor: "Initiator", mandate: "Auftragsmandat", service: "Ausführender Dienst", reviewer: "Prüfende Person",
      correlation: "Korrelationsreferenz", attempt: "Versuch", parent: "Übergeordneter Versuch", session: "Sitzung", request: "Anfrage",
      scope: "Geltungsbereich", policy: "Richtlinienrevision", rule: "Regelrevision", target: "Ziel", audience: "Empfängerkreis",
      evidence: "Nachweis", grant: "Berechtigung", approval: "Freigabe", source: "Eingabe", payload: "Nutzdaten",
      descriptor: "Entscheidungsgrundlage", result: "Ergebnis", run: "Lauf", effect: "Wirkung",
    },
    open: "Belege prüfen", close: "Belege schließen", inspect: "Beleg ansehen", back: "Zurück zu den Ereignissen",
    earlier: "Frühere Ereignisse", latest: "Neueste Ereignisse", receipt: "Geschwärzter Beleg", events: "Ereignisse, neueste zuerst",
    guidance: "Berechtigung und Versand allein bestätigen keine Wirkung. Prüfe das Ergebnis derselben Anfrage.",
    loading: "Zugriff und Verlauf werden geprüft…", failed: "Belege konnten nicht geladen werden.",
    stale: "Diese Ansicht ist veraltet. Aktualisiere die Sicherheitsansicht für eine erneute Prüfung.",
  },
};

export const HISTORY_JS = `
  const historyLabels = ${JSON.stringify(copy)};
  function historyPanel(data, lang, query, repo, refresh) {
    const t = historyLabels[lang], calls = callLabels[lang];
    const section = el("section", null, "sec-history");
    const why = row => {
      const decision = row.reason === "changed" && !["changed","reconciled"].includes(row.kind) ||
        row.reason === "unknown" && row.kind !== "unknown";
      return (!decision && t.reasons[row.reason]) || agentLabels[lang].reasons[row.reason] ||
        labels[lang].reasons[row.reason] || labels[lang].invalid;
    };
    const kind = row => t.kinds[row.kind] || t.kinds.other;
    section.dataset.status = data.status;
    section.append(el("h4", t.title), el("div", t.states[data.status], "history-state"));
    if (data.last) line(section, t.last, kind(data.last) + " · " + why(data.last));
    if (!data.details) return { section };

    const base = new URLSearchParams(query);
    base.delete("model");
    base.delete("scenario");
    const body = el("div"), toggle = button(t.open, () => controller ? close() : load(), "history-toggle");
    body.id = "receipts-" + ++sequence;
    toggle.setAttribute("aria-controls", body.id);
    toggle.setAttribute("aria-expanded", "false");
    toggle.dataset.key = "history-toggle";
    section.append(toggle, body);
    let controller, timer, cursor, selected;
    function dispose() {
      controller?.abort();
      clearTimeout(timer);
      body.replaceChildren();
      controller = cursor = selected = undefined;
    }
    function close() {
      dispose();
      toggle.setAttribute("aria-expanded", "false");
      toggle.textContent = t.open;
      toggle.focus();
    }
    section.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !controller) return;
      event.preventDefault();
      event.stopPropagation();
      if (selected) load(cursor);
      else close();
    });
    function describe(row) {
      const card = el("div", null, "sec-check");
      const operation = row.operation === "control" ? t.control : calls.operations[row.operation];
      card.append(el("strong", kind(row) + " · " + operation));
      line(card, calls.when, new Date(row.at).toLocaleString(lang, { dateStyle:"medium", timeStyle:"medium" }));
      line(card, calls.reason, why(row));
      return card;
    }
    async function load(before, receipt) {
      controller?.abort();
      clearTimeout(timer);
      cursor = before;
      selected = receipt;
      const {signal} = controller = new AbortController();
      const valid = () => !signal.aborted && !sessionGuard.closed && section.isConnected;
      toggle.setAttribute("aria-expanded", "true");
      toggle.textContent = t.close;
      const head = el("h5", t.loading, "history-heading");
      head.tabIndex = -1;
      head.setAttribute("role", "status");
      body.replaceChildren(head);
      head.focus();
      const params = new URLSearchParams(base);
      if (receipt) params.set("receipt", receipt);
      else if (before) params.set("before", before);
      const start = performance.now();
      try {
        const response = await fetch("/workspace/history?" + params, {
          cache:"no-store", redirect:"manual", signal:AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        });
        if (!valid()) return;
        if (response.type === "opaqueredirect" || [401,403,404,409].includes(response.status)) return sessionGuard.restart();
        if (response.status === 412) {
          head.textContent = t.stale;
          body.append(button(labels[lang].refresh, refresh));
          return;
        }
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!valid()) return;
        if (result.login !== login || result.revision !== revision) return sessionGuard.restart();
        if (result.repo !== repo || result.project !== base.get("project") || result.stamp !== base.get("stamp"))
          throw new Error();
        if (Number.isFinite(result.refreshIn)) {
          const remaining = result.refreshIn - (performance.now() - start);
          if (remaining <= 0) return refresh();
          timer = setTimeout(() => { if (valid()) refresh(); }, Math.min(remaining, 2147483647));
        }
        if (receipt) {
          if (result.receipt?.id !== receipt) throw new Error();
          head.textContent = t.receipt;
          const card = describe(result.receipt);
          for (const [key, value] of Object.entries(result.receipt.refs))
            line(card, t.refs[key], value, true);
          body.append(button(t.back, () => load(before), "history-back"), card);
        } else {
          head.textContent = t.events;
          const list = el("ol", null, "history-events");
          for (const row of result.entries) {
            const entry = el("li"), card = describe(row);
            line(card, t.refs.request, row.request, true);
            const inspect = button(t.inspect, () => load(before, row.id), "history-inspect");
            inspect.setAttribute("aria-label", t.inspect + " · " + kind(row));
            card.append(inspect);
            entry.append(card);
            list.append(entry);
          }
          body.append(el("div", t.guidance), list);
          if (result.before) body.append(button(t.earlier, () => load(result.before)));
          if (before) body.append(button(t.latest, () => load()));
        }
      } catch {
        if (!valid()) return;
        head.textContent = t.failed;
        body.replaceChildren(head, button(labels[lang].retry, () => load(before, receipt)));
      }
    }
    return { section, dispose };
  }
`;

export const HISTORY_CSS = `
.sec-history { margin-block:.9rem; overflow-wrap:anywhere; border-top:1px solid var(--line) }
.sec-history h4,.sec-history h5 { font-size:1rem; margin:.8rem 0 .4rem }
.history-state { font-weight:600 }
.sec-history[data-status=verified] .history-state { color:var(--okText) }
.sec-history:is([data-status=damaged],[data-status=unavailable]) .history-state { color:var(--warnText) }
.sec-history button { margin-block-start:.45rem }
.history-events { list-style:none; padding:0; margin:.6rem 0 }
.history-heading:focus { outline:2px solid var(--accent); outline-offset:.2rem }
`;
