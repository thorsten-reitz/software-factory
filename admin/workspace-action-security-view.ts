// Inserted into the Security panel. Choices ask the host to check a synthetic
// request. This view neither infers permission nor dispatches the request.
const copy = {
  en: {
    title: "Agent access", preview: "Check a sample model request", demo: "Preview only. No call is sent and no permission is granted.",
    exportPreview: "This export preview uses no model. No data leaves the factory.",
    status: { allow: "Permitted", review: "Review required", deny: "Denied", unavailable: "Check unavailable" },
    classification: "Classification", classes: {
      public: "Public", synthetic: "Synthetic", internal: "Internal", customer: "Customer", sensitive: "Sensitive",
      unknown: "Restricted pending review",
    },
    inherited: "Inherited rules", user: "Initiated by", service: "Acting service", expires: "Check valid until",
    assistance: {
      title: "Assistance session limits", operations: "Allowed operations", classes: "Allowed classifications",
      sources: "Pinned sources", maxCalls: "Maximum calls", maxBytes: "Maximum bytes", expiry: "Session expires",
      exclusions: "Excluded", excluded: {
        writes: "Writes", publication: "Publication", restricted: "Restricted material", unclassified: "Unclassified content",
      },
    },
    pending: "Pending decision", review: "Review required", permissions: "Permitted choices",
    sources: "Sources", tools: "Tools", writes: "Writes", destinations: "Destinations", models: "Permitted models",
    activity: "Recorded activity for this item", observed: "Observed calls", changes: "Confirmed changes", missing: "Activity data unavailable",
    sample: "OFF road network · sample inputs", scenarios: {
      guide: "Start with the guide alone", combined: "Include a customer excerpt",
      branch: "Copy the branch and remove the attachment", export: "Preview an export", unknown: "Try an unclassified input",
    },
    provenance: "Contributing sources and derived work",
    inheritedSource: "Removing an attachment keeps the restrictions on work that already used it.",
    unresolved: "Some inputs could not be verified. Check their origin and classification before reuse.",
    kinds: {
      source: "Document", excerpt: "Excerpt", prompt: "Prompt", summary: "Summary", "model-output": "Model output",
      "tool-output": "Tool output", attachment: "Attachment", note: "Note", copy: "Copy", branch: "Branch",
      session: "Session", export: "Export", redaction: "Redacted version",
    },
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
      "access-review": "Ask a project owner to review the current repository permissions. Approving a prompt cannot replace that review.",
      "independent-owner": "No eligible independent owner can review this request. Ask the project lead to check reviewer access.",
      "assistance-scope": "This request falls outside the reviewed session. Request fresh authorisation for the changed scope.",
      "assistance-content": "Restricted or unclassified material cannot be sent. Keep the work local or start again with authorised sources.",
      budget: "This session has reached its usage limit. Continue locally or request a new session.",
      revoked: "The session authorisation was revoked. Check with a project owner before requesting a new session.",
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
      "source-access": "A required source is outside the current access scope.",
      "source-changed": "A contributing source has changed. Check the current version.",
      "source-review": "A source needs review before use.",
      "source-unavailable": "The host could not verify a contributing source.",
      "source-session": "This session or phase excludes a contributing source.",
      "source-audience": "A contributing source excludes part of this audience.",
      "source-destination": "A contributing source excludes this destination.",
    },
  },
  de: {
    title: "Agentenrechte", preview: "Beispielanfrage an ein Modell prüfen", demo: "Nur Vorschau. Es wird weder ein Aufruf gesendet noch eine Berechtigung erteilt.",
    exportPreview: "Die Exportvorschau verwendet kein Modell. Keine Daten verlassen die Factory.",
    status: { allow: "Zulässig", review: "Prüfung erforderlich", deny: "Abgelehnt", unavailable: "Prüfung nicht verfügbar" },
    classification: "Einstufung", classes: {
      public: "Öffentlich", synthetic: "Synthetisch", internal: "Intern", customer: "Kundendaten", sensitive: "Sensibel",
      unknown: "Bis zur Prüfung eingeschränkt",
    },
    inherited: "Geerbte Regeln", user: "Veranlasst von", service: "Ausführender Dienst", expires: "Prüfung gültig bis",
    assistance: {
      title: "Grenzen der Assistenzsitzung", operations: "Zulässige Vorgänge", classes: "Zulässige Einstufungen",
      sources: "Gebundene Quellen", maxCalls: "Maximale Aufrufe", maxBytes: "Maximale Datenmenge in Byte", expiry: "Sitzungsende",
      exclusions: "Ausgeschlossen", excluded: {
        writes: "Schreibzugriffe", publication: "Veröffentlichung", restricted: "Geschützte Inhalte", unclassified: "Ungeprüfte Inhalte",
      },
    },
    pending: "Offene Entscheidung", review: "Prüfung erforderlich", permissions: "Zulässige Optionen",
    sources: "Quellen", tools: "Werkzeuge", writes: "Schreibzugriffe", destinations: "Ziele", models: "Zulässige Modelle",
    activity: "Erfasste Aktivität für diesen Eintrag", observed: "Beobachtete Aufrufe", changes: "Bestätigte Änderungen", missing: "Aktivitätsdaten nicht verfügbar",
    sample: "OFF-Straßennetz · Beispieleingaben", scenarios: {
      guide: "Nur mit dem Leitfaden beginnen", combined: "Kundenauszug hinzufügen",
      branch: "Branch kopieren und Anhang entfernen", export: "Export prüfen", unknown: "Ungeprüfte Eingabe testen",
    },
    provenance: "Verwendete Quellen und abgeleitete Inhalte",
    inheritedSource: "Auch nach dem Entfernen eines Anhangs gelten seine Einschränkungen für bereits daraus erstellte Inhalte.",
    unresolved: "Einige Eingaben konnten nicht verifiziert werden. Prüfe vor der Wiederverwendung ihre Herkunft und Einstufung.",
    kinds: {
      source: "Dokument", excerpt: "Auszug", prompt: "Prompt", summary: "Zusammenfassung", "model-output": "Modellausgabe",
      "tool-output": "Werkzeugausgabe", attachment: "Anhang", note: "Notiz", copy: "Kopie", branch: "Branch",
      session: "Sitzung", export: "Export", redaction: "Geschwärzte Fassung",
    },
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
      "access-review": "Bitte die Projektleitung, die aktuellen Repository-Rechte zu prüfen. Eine Prompt-Freigabe ersetzt diese Prüfung nicht.",
      "independent-owner": "Niemand mit den nötigen Rechten kann diese Anfrage unabhängig prüfen. Bitte die Projektleitung, die Rollen zu prüfen.",
      "assistance-scope": "Die Anfrage liegt außerhalb des geprüften Rahmens. Beantrage eine neue Freigabe für den geänderten Umfang.",
      "assistance-content": "Geschützte oder ungeprüfte Inhalte dürfen nicht gesendet werden. Arbeite lokal weiter oder beginne mit zugelassenen Quellen neu.",
      budget: "Das Nutzungslimit der Sitzung ist erreicht. Arbeite lokal weiter oder beantrage eine neue Sitzung.",
      revoked: "Die Freigabe wurde widerrufen. Sprich vor einer neuen Sitzung mit der Projektleitung.",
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
      "source-access": "Für eine erforderliche Quelle fehlen die Zugriffsrechte.",
      "source-changed": "Eine verwendete Quelle hat sich geändert. Prüfe die aktuelle Version.",
      "source-review": "Eine Quelle muss vor der Verwendung geprüft werden.",
      "source-unavailable": "Der Host konnte eine verwendete Quelle nicht prüfen.",
      "source-session": "Diese Sitzung oder Phase schließt eine verwendete Quelle aus.",
      "source-audience": "Eine verwendete Quelle schließt einen Teil des Empfängerkreises aus.",
      "source-destination": "Eine verwendete Quelle schließt dieses Ziel aus.",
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
    const limits = agent.assistance;
    const until = Math.min(Date.parse(agent.validUntil), limits ? limits.expiresAt : Infinity);
    if (!Number.isSafeInteger(until) || !Number.isSafeInteger(agent.evaluatedAt) ||
        !["allow", "review", "deny"].includes(agent.status) || !Object.hasOwn(t.next, agent.next)) throw new Error();

    const state = agent.reasons.some(r => r === "unavailable" || r === "source-unavailable") ? "unavailable" : agent.status;
    const tone = { allow:"verified", review:"unverified", deny:"blocked", unavailable:"unavailable" }[state];
    const box = el("section", null, "sec-agent");
    box.dataset.status = state;
    box.append(el("h3", t.title + (agent.demoModels ? " · #42" : "")));
    const codes = [...agent.reasons, ...(agent.provenance?.reasons ?? [])];
    const reasons = new Set(codes.map(r => t.reasons[r] || common.reasons[r] || common.invalid));
    const result = el("div", null, "sec-agent-result");
    result.id = "agent-status-" + ++sequence;
    result.setAttribute("role", "status");
    result.append(el("strong", t.status[state], "sec-badge " + tone));
    for (const reason of reasons) result.append(el("div", reason));
    line(result, common.next, t.next[agent.next]);
    box.append(result);

    function examples(key, label, options, selected) {
      const group = el("fieldset", null, "sec-examples");
      group.append(el("legend", label));
      for (const [value, text] of options) {
        const choice = button(text, () => update(key, value));
        choice.dataset.key = "agent-" + key + "-" + value;
        choice.setAttribute("aria-pressed", String(selected === value));
        if (selected === value) choice.setAttribute("aria-describedby", result.id);
        group.append(choice);
      }
      box.append(group);
    }

    const exporting = agent.scenario === "export";
    if (agent.demoModels) {
      box.append(el("p", exporting ? t.exportPreview : t.demo));
      if (!exporting) examples("model", t.preview, agent.demoModels.map(m => [m, m]), agent.model);
      if (agent.scenario) examples("scenario", t.sample,
        agent.provenance ? Object.entries(t.scenarios) : [["guide", t.scenarios.guide]], agent.scenario);
    }

    line(box, t.classification, !agent.provenance && !agent.classification.length
      ? common.status.unavailable : classes(agent.classification));
    if (agent.provenance) {
      // Show only the permitted kinds and categories provided by the host.
      // Missing rows never remove a contributing restriction.
      const history = el("div", null, "sec-provenance");
      history.append(el("h4", t.provenance));
      for (const source of agent.provenance.sources)
        line(history, t.kinds[source.kind] || t.sources, classes(source.categories));
      if (agent.provenance.unresolved) history.append(note(t.unresolved));
      if (agent.scenario === "branch" || agent.scenario === "export") history.append(el("p", t.inheritedSource));
      box.append(history);
    }
    line(box, t.inherited, list(agent.inherited.map(level => common.level[level])));
    line(box, t.user, agent.user);
    line(box, t.service, agent.service);
    if (!exporting) {
      line(box, common.fields.provider, agent.provider);
      line(box, common.fields.model, agent.model);
    }
    line(box, t.expires, until > 0 ? new Date(until).toLocaleString(lang, { dateStyle:"medium", timeStyle:"medium" }) : common.status.unavailable);
    line(box, t.pending, agent.pending ? t.review : common.none);

    if (limits) {
      const x = t.assistance, calls = callLabels[lang];
      const section = el("div", null, "sec-assistance");
      section.append(el("h4", x.title));
      line(section, common.revision, limits.revision);
      line(section, calls.purpose, calls.purposes[limits.purpose] || calls.purposes.other);
      line(section, common.fields.provider, limits.provider);
      line(section, common.fields.model, limits.model);
      line(section, common.fields.destination, limits.destination);
      line(section, common.fields.audience, limits.audience);
      line(section, x.operations, list(limits.operations.map(k => calls.operations[k] || calls.operations.unsupported)));
      line(section, x.classes, classes(limits.classifications));
      line(section, x.sources, count(limits.sources));
      line(section, x.maxCalls, count(limits.maxCalls));
      line(section, x.maxBytes, count(limits.maxBytes).toLocaleString(lang));
      line(section, x.expiry, new Date(limits.expiresAt).toLocaleString(lang, { dateStyle:"medium", timeStyle:"medium" }));
      line(section, x.exclusions, list(limits.exclusions.map(k => x.excluded[k] || common.invalid)));
      box.append(section);
    }

    box.append(el("h4", t.permissions));
    for (const key of ["sources", "tools", "writes", "destinations"]) line(box, t[key], list(agent[key]));
    if (!exporting) line(box, t.models, list(agent.models));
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
.sec-provenance { margin-bottom:.8rem; padding-bottom:.65rem; border-bottom:1px solid var(--line) }
.sec-agent-result { padding:.65rem .75rem; background:var(--soft); border-radius:.5rem; margin:.8rem 0 }
.sec-agent-result .sec-badge { display:inline-block; margin-bottom:.4rem; font:inherit; font-weight:650; padding:0; background:transparent }
.sec-agent-result .sec-line { margin-bottom:0 }
.sec-agent .sec-examples { padding:0; margin:.65rem 0; border:0; min-width:0 }
.sec-examples legend { font-weight:600; padding:0 }
.sec .sec-examples button { font-size:.875rem; margin:.35rem .35rem 0 0; max-width:calc(100% - .35rem) }
.sec-examples button[aria-pressed=true] { background:var(--sel); border-color:var(--accent); box-shadow:inset 0 -.15rem var(--accent) }
`;
