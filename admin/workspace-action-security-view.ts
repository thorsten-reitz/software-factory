// Inserted into the Security panel. Choices ask the host to check a synthetic
// request. This view neither infers permission nor dispatches the request.
const copy = {
  en: {
    title: "Agent access", preview: "Check a sample model request", demo: "Preview only. No call is sent and no permission is granted.",
    status: { allow: "Permitted", review: "Review required", deny: "Denied", unavailable: "Check unavailable" },
    classification: "Classification", classes: {
      public: "Public", synthetic: "Synthetic", internal: "Internal", customer: "Customer", sensitive: "Sensitive",
      unknown: "Restricted pending review",
    },
    inherited: "Inherited rules", user: "Initiated by", service: "Acting service", expires: "Check valid until",
    pending: "Pending decision", review: "Review required", permissions: "Permitted for this request",
    sources: "Sources", tools: "Tools", writes: "Writes", destinations: "Destinations", models: "Permitted models",
    activity: "Recorded activity", observed: "Observed calls", changes: "Confirmed changes", missing: "Activity data unavailable",
    next: {
      proceed: "Routine work can continue after the runner rechecks the request.",
      review: "Obtain the required review before proceeding.",
      retry: "Refresh to check again before proceeding.",
      change: "Change the request to meet the restrictions.",
      investigate: "Ask an operator to investigate before retrying.",
    },
    reasons: {
      allowed: "The request meets the current requirements.",
      unavailable: "The host could not complete the check. The request cannot run.",
      authority: "The required access could not be verified.",
      unsupported: "The host cannot check this operation.",
      mandate: "The service needs a current mandate for this job.",
      "session-limit": "This session restricts the requested action.",
      expired: "The check has expired.",
      inventory: "The requested capability is unavailable on this host.",
      audience: "The content cannot be shared with the entire audience.",
      policy: "An applicable rule blocks this request.",
      approval: "Approval for the current request is missing.",
      verification: "Verification is outstanding.",
      publication: "Publication requires confirmation of the exact content and audience.",
      changed: "The inputs changed since the last check.",
      claimed: "The runner has already claimed this attempt.",
      unknown: "The outcome of an earlier attempt is unknown.",
    },
  },
  de: {
    title: "Agentenrechte", preview: "Beispielanfrage an ein Modell prüfen", demo: "Nur Vorschau. Es wird weder ein Aufruf gesendet noch eine Berechtigung erteilt.",
    status: { allow: "Zulässig", review: "Prüfung erforderlich", deny: "Abgelehnt", unavailable: "Prüfung nicht verfügbar" },
    classification: "Einstufung", classes: {
      public: "Öffentlich", synthetic: "Synthetisch", internal: "Intern", customer: "Kundendaten", sensitive: "Sensibel",
      unknown: "Bis zur Prüfung eingeschränkt",
    },
    inherited: "Geerbte Regeln", user: "Veranlasst von", service: "Ausführender Dienst", expires: "Prüfung gültig bis",
    pending: "Offene Entscheidung", review: "Prüfung erforderlich", permissions: "Für diese Anfrage zulässig",
    sources: "Quellen", tools: "Werkzeuge", writes: "Schreibzugriffe", destinations: "Ziele", models: "Zulässige Modelle",
    activity: "Erfasste Aktivität", observed: "Beobachtete Aufrufe", changes: "Bestätigte Änderungen", missing: "Aktivitätsdaten nicht verfügbar",
    next: {
      proceed: "Nach erneuter Prüfung durch den Runner kann die Arbeit automatisch weitergehen.",
      review: "Lass die Anfrage vor dem Fortfahren prüfen.",
      retry: "Aktualisiere die Ansicht, um die Anfrage erneut zu prüfen.",
      change: "Passe die Anfrage an die Einschränkungen an.",
      investigate: "Bitte den Betrieb vor einem erneuten Versuch um Klärung.",
    },
    reasons: {
      allowed: "Die Anfrage erfüllt die aktuellen Anforderungen.",
      unavailable: "Der Host konnte die Prüfung nicht abschließen. Die Anfrage bleibt gesperrt.",
      authority: "Die erforderlichen Zugriffsrechte konnten nicht bestätigt werden.",
      unsupported: "Der Host kann diesen Vorgang nicht prüfen.",
      mandate: "Der Dienst benötigt einen gültigen Auftrag für diese Aufgabe.",
      "session-limit": "Diese Sitzung schränkt die gewünschte Aktion ein.",
      expired: "Die Prüfung ist abgelaufen.",
      inventory: "Die gewünschte Funktion ist auf diesem Host nicht verfügbar.",
      audience: "Der Inhalt darf nicht mit dem gesamten Empfängerkreis geteilt werden.",
      policy: "Eine geltende Regel sperrt diese Anfrage.",
      approval: "Die Freigabe für die aktuelle Anfrage fehlt.",
      verification: "Die Verifizierung steht aus.",
      publication: "Die Veröffentlichung erfordert die Bestätigung des genauen Inhalts und Empfängerkreises.",
      changed: "Die Eingaben haben sich seit der letzten Prüfung geändert.",
      claimed: "Der Runner hat diesen Versuch bereits übernommen.",
      unknown: "Das Ergebnis eines früheren Versuchs ist unbekannt.",
    },
  },
};

export const AGENT_SECURITY_JS = `
  const agentLabels = ${JSON.stringify(copy)};

  function agentView(agent, lang, update) {
    const t = agentLabels[lang], common = labels[lang];
    const list = values => values.join(" · ") || common.none;
    const classes = values => values.map(value => t.classes[value] || t.classes.unknown).join(" · ") || t.classes.unknown;
    const count = n => Number.isSafeInteger(n) && n >= 0 ? n : t.missing;
    const until = Date.parse(agent.validUntil);
    if (!Number.isSafeInteger(until) || !Number.isSafeInteger(agent.evaluatedAt) ||
        !["allow", "review", "deny"].includes(agent.status) || !Object.hasOwn(t.next, agent.next)) throw new Error();

    const state = agent.reasons.includes("unavailable") ? "unavailable" : agent.status;
    const tone = { allow:"verified", review:"unverified", deny:"blocked", unavailable:"unavailable" }[state];
    const box = el("section", null, "sec-agent");
    box.dataset.status = state;
    box.append(el("h3", t.title + (agent.demoModels ? " · #42" : "")));
    function examples(key, label, options, selected) {
      const group = el("fieldset", null, "sec-examples");
      group.append(el("legend", label));
      for (const [value, text] of options) {
        const choice = button(text, () => update(key, value));
        choice.dataset.key = "agent-" + key + "-" + value;
        choice.setAttribute("aria-pressed", String(selected === value));
        group.append(choice);
      }
      box.append(group);
    }

    if (agent.demoModels) {
      box.append(el("p", t.demo));
      examples("model", t.preview, agent.demoModels.map(m => [m, m]), agent.model);
    }
    const reasons = new Set(agent.reasons.map(r => t.reasons[r] || common.reasons[r] || common.invalid));
    const result = el("div", null, "sec-agent-result");
    result.setAttribute("role", "status");
    result.append(el("strong", t.status[state], "sec-badge " + tone));
    for (const reason of reasons) result.append(el("div", reason));
    line(result, common.next, t.next[agent.next]);
    box.append(result);

    line(box, t.classification, classes(agent.classification));
    line(box, t.inherited, list(agent.inherited.map(level => common.level[level])));
    line(box, t.user, agent.user);
    line(box, t.service, agent.service);
    line(box, common.fields.provider, agent.provider);
    line(box, common.fields.model, agent.model);
    line(box, t.expires, new Date(until).toLocaleString(lang, { dateStyle:"medium", timeStyle:"medium" }));
    line(box, t.pending, agent.pending ? t.review : common.none);

    box.append(el("h4", t.permissions));
    for (const key of ["sources", "tools", "writes", "destinations", "models"]) line(box, t[key], list(agent[key]));
    box.append(el("h4", t.activity));
    line(box, t.observed, count(agent.observed));
    line(box, t.changes, count(agent.changes));
    // An already expired request may still explain a denial. It cannot
    // yield an up-to-date permission.
    return { box, ttl:agent.status === "deny" && until <= agent.evaluatedAt ? Infinity : until - agent.evaluatedAt };
  }
`;

export const AGENT_SECURITY_CSS = `
.sec-agent { margin:.9rem 0; overflow-wrap:anywhere }
.sec-agent h3,.sec-agent h4 { font-size:1rem; margin:.8rem 0 .4rem }
.sec-agent h4 { border-top:1px solid var(--line); padding-top:.65rem }
.sec-agent-result { padding:.65rem .75rem; background:var(--soft); border-radius:.5rem; margin:.8rem 0 }
.sec-agent-result .sec-badge { display:inline-block; margin-bottom:.4rem; font:inherit; font-weight:650; padding:0; background:transparent }
.sec-agent-result .sec-line { margin-bottom:0 }
.sec-agent .sec-examples { padding:0; margin:.65rem 0; border:0; min-width:0 }
.sec-examples legend { font-weight:600; padding:0 }
.sec .sec-examples button { font-size:.875rem; margin:.35rem .35rem 0 0; max-width:calc(100% - .35rem) }
.sec-examples button[aria-pressed=true] { background:var(--sel); border-color:var(--accent); box-shadow:inset 0 -.15rem var(--accent) }
`;
