// In the workspace security closure. A receipt can propose a narrower
// future session scope. The only write is confirmation of that exact request.
const text = {
  en: {
    runtime: { legacy: "Legacy runtime. It cannot enforce limits on individual calls.",
      observed: "Observed only. This policy would put agent work here on hold, but the host does not enforce it for this repository yet.",
      held: "Agent work on this runtime is on hold. Individual calls require a supported adapter and current authorisation." },
    groups: { reads: "Reads", sends: "Sends", changes: "Changes", refusals: "Refusals", held: "Awaiting review", unknown: "Unconfirmed" },
    purposes: { check: "Specification check", build: "Build", accept: "Acceptance", export: "Export", triage: "Triage",
      improvement: "Scheduled improvement", workbench: "Workbench assistance", other: "Other" },
    operations: { model: "Model call", "source-read": "Source read", "tool-read": "Tool read", "tool-write": "Tool write",
      continue: "Resume", handover: "Handover", transfer: "Transfer", export: "Export", "edit-offline": "Local edit", unsupported: "Unsupported operation" },
    outcomes: { reads: "Read confirmed", sends: "Send confirmed", changes: "Change confirmed", refusals: "Blocked before dispatch",
      held: "Held for review", unknown: "Outcome unknown" },
    field: { source: "Source", provider: "Provider", model: "Model", tool: "Tool operation", destination: "Destination" },
    target: "Target", purpose: "Purpose", when: "Time", reason: "Reason", outcome: "Outcome",
    local: "Local", remote: "External destination", title: "Calls for this item", limit: "Restrict future calls",
    scope: "Block this use in the recorded session and its child sessions, including on resume. Previous calls and other sessions stay unchanged.",
    confirm: "Confirm restriction", cancel: "Cancel", pending: "Pending runner check", active: "Restricted", refused: "Request refused",
    failure: "The request could not be confirmed. Refresh to check its status before trying again.",
  },
  de: {
    runtime: { legacy: "Bisherige Laufzeitumgebung. Einzelne Aufrufe lassen sich damit nicht einschränken.",
      observed: "Nur beobachtet. Diese Richtlinie würde die Arbeit der Agenten hier anhalten, der Server setzt sie für dieses Repository aber noch nicht durch.",
      held: "Agentenarbeit in dieser Laufzeitumgebung angehalten. Einzelne Aufrufe erfordern einen unterstützten Adapter und eine gültige Berechtigung." },
    groups: { reads: "Lesezugriffe", sends: "Übertragungen", changes: "Änderungen", refusals: "Ablehnungen", held: "Prüfung ausstehend", unknown: "Unbestätigt" },
    purposes: { check: "Spezifikationsprüfung", build: "Umsetzung", accept: "Abnahme", export: "Export", triage: "Triage",
      improvement: "Geplante Verbesserung", workbench: "Workbench-Assistenz", other: "Sonstiges" },
    operations: { model: "Modellaufruf", "source-read": "Quelle lesen", "tool-read": "Mit Werkzeug lesen", "tool-write": "Mit Werkzeug schreiben",
      continue: "Fortsetzung", handover: "Übergabe", transfer: "Übertragung", export: "Export", "edit-offline": "Lokale Bearbeitung", unsupported: "Nicht unterstützte Operation" },
    outcomes: { reads: "Lesezugriff bestätigt", sends: "Übertragung bestätigt", changes: "Änderung bestätigt", refusals: "Vor Ausführung gesperrt",
      held: "Prüfung ausstehend", unknown: "Ergebnis unbekannt" },
    field: { source: "Quelle", provider: "Anbieter", model: "Modell", tool: "Werkzeugoperation", destination: "Ziel" },
    target: "Ziel", purpose: "Zweck", when: "Zeit", reason: "Grund", outcome: "Ergebnis",
    local: "Lokal", remote: "Externes Ziel", title: "Aufrufe für diesen Eintrag", limit: "Künftige Aufrufe einschränken",
    scope: "Diese Nutzung in der erfassten Sitzung und ihren Untersitzungen sperren, auch nach einer Fortsetzung. Frühere Aufrufe und andere Sitzungen bleiben unverändert.",
    confirm: "Einschränkung bestätigen", cancel: "Abbrechen", pending: "Prüfung durch Runner ausstehend", active: "Eingeschränkt", refused: "Antrag abgelehnt",
    failure: "Bestätigung fehlgeschlagen. Vor einem weiteren Versuch den Status aktualisieren.",
  },
};

export const CALLS_JS = `
  const callLabels = ${JSON.stringify(text)};
  function recordedCalls(rows, lang, query, expanded, reload) {
    const t = callLabels[lang], region = el("div", null, "sec-calls");
    region.append(el("h4", t.title));
    for (const [group, name] of Object.entries(t.groups)) {
      const calls = rows.filter(r => r.group === group);
      if (!calls.length) continue;
      const list = el("details", null, "sec-action");
      const summary = el("summary", name + " (" + calls.length + ")");
      summary.dataset.key = "calls-" + group;
      list.open = expanded.has(summary.dataset.key);
      list.append(summary);
      region.append(list);
      for (const row of calls) {
        const card = el("div", null, "sec-check");
        const op = t.operations[row.operation];
        card.append(el("strong", op));
        line(card, t.when, new Date(row.at).toLocaleString(lang, { dateStyle:"medium", timeStyle:"medium" }));
        line(card, t.purpose, t.purposes[row.purpose]);
        line(card, t.target, row.target || (row.remote ? t.remote : t.local));
        line(card, t.reason, agentLabels[lang].reasons[row.reason] || labels[lang].reasons[row.reason] || labels[lang].invalid);
        line(card, t.outcome, t.outcomes[group]);
        list.append(card);
        if (!row.options.some(o => o.token || o.state)) continue;
        const choices = el("div", null, "sec-limits"), decision = el("div", null, "sec-limit-review");
        card.append(el("div", t.limit, "sec-caption"), choices, decision);
        for (const option of row.options) {
          const caption = t.field[option.field] + " · " + option.label + (option.field === "tool" ? " · " + op : "");
          if (option.state) {
            const state = el("div", caption + " · " + t[option.state]);
            state.dataset.state = option.state;
            state.setAttribute("role", "status");
            choices.append(state);
            continue;
          }
          if (!option.token) continue;
          const choose = button(caption, () => {
            choices.hidden = true;
            const cancel = () => {
              decision.replaceChildren();
              choices.hidden = false;
              choose.focus();
            };
            const confirm = button(t.confirm, async () => {
              confirm.disabled = true;
              back.disabled = true;
              try {
                const response = await fetch("/workspace/limits?" + query, {
                  method:"POST", redirect:"manual", cache:"no-store", signal:AbortSignal.timeout(15000),
                  headers:{"Content-Type":"application/json", "X-CSRF-Token":option.token},
                  body:JSON.stringify({ review:option.review }),
                });
                if (sessionGuard.closed || !region.isConnected) return;
                if (response.type === "opaqueredirect" || [401,403,409].includes(response.status)) return sessionGuard.restart();
                if (response.status !== 202) throw new Error();
                summary.focus();
                reload();
              } catch {
                if (!region.isConnected || sessionGuard.closed) return;
                const error = note(t.failure);
                error.setAttribute("role", "alert");
                decision.replaceChildren(error);
                summary.focus();
              }
            }, "limit-confirm");
            const back = button(t.cancel, cancel);
            decision.onkeydown = e => {
              if (e.key !== "Escape" || confirm.disabled) return;
              e.stopPropagation();
              e.preventDefault();
              cancel();
            };
            const description = el("p", caption + ". " + t.scope);
            description.id = "agent-limit-" + ++sequence;
            confirm.setAttribute("aria-describedby", description.id);
            decision.replaceChildren(description, confirm, back);
            confirm.focus();
          });
          choose.dataset.field = option.field;
          choices.append(choose);
        }
      }
    }
    return region;
  }
`;

export const CALLS_CSS = `
.sec-calls { margin-block:.9rem; overflow-wrap:anywhere }
.sec-calls h4 { font-size:1rem; margin:.8rem 0 .4rem }
.sec-calls summary { display:flex }
.sec-limits:not([hidden]), .sec-limit-review:not(:empty) { display:flex; gap:.5rem; flex-wrap:wrap; margin-top:.5rem }
.sec-limit-review p { margin:0; flex-basis:100% }
.sec-runtime { padding:.5rem .75rem; border-left:.2rem solid var(--warnText); background:var(--soft) }
`;
