import { AGENT_SECURITY_CSS, AGENT_SECURITY_JS } from "./workspace-action-security-view.ts";
import { CALLS_CSS, CALLS_JS } from "./workspace-calls-view.ts";
import { EXECUTION_CSS, EXECUTION_JS } from "./workspace-execution-view.ts";
import { HISTORY_CSS, HISTORY_JS } from "./workspace-history-view.ts";

// Only the server's inspection projection reaches this view. No catalogue,
// evidence, eligibility rules or general-purpose Markdown renderer here.
const copy = {
  en: {
    title: "Security", current: "Current", preview: "Preview", refresh: "Refresh", close: "Close security",
    loading: "Checking requirements…", retry: "Try again", stale: "The item changed. Reload it to check its new revision.",
    failed: "Security information is unavailable. No action has been verified.", reload: "Reload item",
    previewNote: "Preview only. This candidate has no effect on active policy or approvals.",
    noCandidate: "No verified candidate is available for this scope.",
    disabled: "Security profiles are off for this scope. Actions have not been evaluated.",
    summary: "Checks apply to this scope only. They do not grant permission or prove compliance.",
    status: { verified: "Checks passed", blocked: "Blocked", unavailable: "Unavailable", preview: "Preview",
      unverified: "Unverified", off: "Off" },
    offlineTitle: "Offline editing", permitted: "Permitted", wouldPass: "Would pass", wouldApply: "Would apply",
    wouldPermit: "Would be permitted", hypotheticalOffline: "Offline editing would remain available.",
    actions: { send: "External disclosure", "review-access": "Access review", "verify-change": "Change verification", release: "Release" },
    checks: { send: "Review the exact content, audience and destination before sharing.",
      "review-access": "Check the current permissions against project responsibilities.",
      "verify-change": "Check the source revision and the tested build before release review.",
      release: "Independently review the tested artefact and destination before publication." },
    points: { send: "Before sending", "review-access": "During access review",
      "verify-change": "Before release review", release: "Before publication" },
    next: "Next step", resolve: "Ask a project owner to resolve the policy restriction.",
    nextManual: "Ask the project owner for a current review covering these inputs.",
    nextChange: "Obtain a passing check for the exact revision and build.",
    nextRelease: "Confirm the build checks and obtain independent release approval.",
    nextInput: "Supply the required inputs before proceeding.",
    offline: "Offline editing remains available.", waiting: "Shared repository on hold until every linked project has a compatible active policy.",
    project: "Selected project", linked: "Linked project", active: "Active", inactive: "Not active",
    baseline: "Organisation baseline", applied: "Applied", checkedAt: "Checked",
    automaticRule: "Automatic adoption under the approved experiment rule",
    baselines: {
      automatic: ["Applied automatically", "The host checked the owner, intended use and data against the approved experiment rule. Repositories can have additional restrictions."],
      "automatic-pending": ["Automatic adoption pending", "The runner checks eligibility before applying the effective baseline. No owner sign-off is needed."],
      "automatic-blocked": ["Automatic adoption on hold", "The host could not verify a valid baseline. Ask a maintainer to check the policy and project facts."],
      "owner-required": ["Project review required", "Automatic adoption does not apply. Follow the project’s usual policy review."],
      unavailable: ["Status unavailable", "The host could not check the baseline."],
    },
    managed: "Managed", foss: "Open source", revision: "Effective revision", candidate: "Candidate revision",
    require: "Mandatory update", withdraw: "Withdrawal", from: "Effective", until: "Expires",
    inputs: "Inputs", origins: "Applies through", result: "Expected evidence", checkAt: "Checked",
    owner: "Project owner", responsible: "Responsible", procedure: "Manual review", machine: "Automated check",
    approval: "Owner approval for these inputs", passed: "Passing result for these inputs",
    record: "Current record", missing: "No current passing record", bound: "Bound to", age: "Maximum age",
    providers: "Allowed providers", models: "Allowed provider and model pairs",
    tools: "Allowed tools", destinations: "Allowed destinations", maxAge: "Approval validity",
    none: "None", restrictions: "Restrictions", recordPreview: "Preview evidence", checked: "Verified", unverified: "Unverified",
    minute: "min", level: { organisation: "Organisation", offering: "Offering", project: "Project", "work-item": "Work item" },
    fields: { sourceRevision: "Source revision", artefactDigest: "Artefact fingerprint", payloadDigest: "Content fingerprint",
      destination: "Destination", audience: "Audience", grantRevision: "Grant revision", resource: "Resource",
      changeVerification: "Change verification", provider: "Provider", model: "Model", tool: "Tool" },
    reasons: {
      "empty-provider-set": "The policies have no provider in common.",
      "empty-model-set": "The policies have no provider and model pair in common.",
      "excluded-model": "This provider and model pair is excluded.", "missing-model": "A model is required.",
      "empty-destination-set": "The policies have no destination in common.",
      "empty-tool-set": "The policies have no tool in common.",
      "missing-input": "Required inputs are missing.", "missing-provider": "A provider is required.",
      "missing-tool": "A tool is required.", "missing-destination": "A destination is required.",
      "excluded-destination": "This destination is excluded.", "excluded-provider": "This provider is excluded.",
      "shared-approval-required": "A shared repository is waiting for approval from other linked projects.",
      "excluded-tool": "This tool is excluded.", "owner-approval-required": "Project owner approval is outstanding.",
      "isms-approval-required": "ISMS approval is outstanding.", "missing-revision": "No applicable revision is available.",
      "update-required": "The mandatory update has not been adopted.", "not-yet-effective": "The revision is not yet effective.",
      withdrawn: "The revision has been withdrawn.", expired: "The revision or its approval has expired.",
      "conflicting-notices": "Mandatory updates conflict.", "incompatible-baselines": "The required baselines differ.",
      "incompatible-measures": "The measures conflict.", "incompatible-profiles": "The profiles conflict.",
      "incompatible-revisions": "The revisions are incompatible.", "inactive": "The revision is inactive.",
      "example-only": "This example cannot be activated.", "missing-requirement": "A required check is missing.",
    },
    invalid: "The applicable policy could not be verified.",
  },
  de: {
    title: "Sicherheit", current: "Aktuell", preview: "Vorschau", refresh: "Aktualisieren", close: "Sicherheitsansicht schließen",
    loading: "Anforderungen werden geprüft…", retry: "Erneut versuchen", stale: "Der Eintrag wurde geändert. Lade ihn neu, um die aktuelle Revision zu prüfen.",
    failed: "Sicherheitsinformationen sind nicht verfügbar. Keine Aktion wurde verifiziert.", reload: "Eintrag neu laden",
    previewNote: "Nur Vorschau. Dieser Entwurf ändert weder die aktive Richtlinie noch Freigaben.",
    noCandidate: "Für diesen Bereich liegt kein geprüfter Entwurf vor.",
    disabled: "Sicherheitsprofile sind hier ausgeschaltet. Es wurden keine Aktionen bewertet.",
    summary: "Die Prüfungen gelten nur für diesen Bereich. Sie erteilen keine Berechtigung und belegen keine allgemeine Konformität.",
    status: { verified: "Prüfungen bestanden", blocked: "Blockiert", unavailable: "Nicht verfügbar", preview: "Vorschau",
      unverified: "Nicht verifiziert", off: "Aus" },
    offlineTitle: "Offline-Bearbeitung", permitted: "Zulässig", wouldPass: "Wäre erfüllt", wouldApply: "Würde gelten",
    wouldPermit: "Wäre zulässig", hypotheticalOffline: "Offline-Bearbeitung wäre weiterhin möglich.",
    actions: { send: "Externe Weitergabe", "review-access": "Zugriffsprüfung", "verify-change": "Änderungsprüfung", release: "Veröffentlichung" },
    checks: { send: "Prüfe vor der Weitergabe den genauen Inhalt, den Empfängerkreis und das Ziel.",
      "review-access": "Vergleiche die aktuellen Berechtigungen mit den Zuständigkeiten im Projekt.",
      "verify-change": "Prüfe die Quellrevision und den getesteten Build vor der Freigabe.",
      release: "Prüfe das getestete Artefakt und das Ziel vor der Veröffentlichung unabhängig vom Autor." },
    points: { send: "Vor der Weitergabe", "review-access": "Bei der Zugriffsprüfung",
      "verify-change": "Vor der Freigabeprüfung", release: "Vor der Veröffentlichung" },
    next: "Nächster Schritt", resolve: "Bitte die Projektleitung, die Einschränkung zu klären.",
    nextManual: "Bitte die Projektleitung um eine aktuelle Prüfung für diese Eingaben.",
    nextChange: "Lass die genaue Revision und den zugehörigen Build erfolgreich prüfen.",
    nextRelease: "Bestätige die Build-Prüfungen und hole eine unabhängige Freigabe ein.",
    nextInput: "Ergänze zuerst die erforderlichen Eingaben.",
    offline: "Offline-Bearbeitung bleibt möglich.", waiting: "Das gemeinsame Repository wartet auf kompatible aktive Richtlinien aller verknüpften Projekte.",
    project: "Ausgewähltes Projekt", linked: "Verknüpftes Projekt", active: "Aktiv", inactive: "Nicht aktiv",
    baseline: "Sicherheitsstandard der Organisation", applied: "Angewendet", checkedAt: "Geprüft",
    automaticRule: "Automatische Übernahme nach der freigegebenen Regel für Experimente",
    baselines: {
      automatic: ["Automatisch angewendet", "Der Host hat Projektleitung, Nutzung und Daten anhand der freigegebenen Regel für Experimente geprüft. Für Repositorys können weitere Einschränkungen gelten."],
      "automatic-pending": ["Automatische Übernahme steht aus", "Der Runner prüft die Voraussetzungen vor der Übernahme. Die Projektleitung muss den Standard nicht freigeben."],
      "automatic-blocked": ["Automatische Übernahme gesperrt", "Der Host konnte keinen gültigen Standard bestätigen. Bitte die Administration, Richtlinie und Projektdaten zu prüfen."],
      "owner-required": ["Projektprüfung erforderlich", "Die automatische Übernahme entfällt. Die Projektleitung muss die Richtlinie wie üblich prüfen."],
      unavailable: ["Status nicht verfügbar", "Der Host konnte den Standard nicht prüfen."],
    },
    managed: "Verwaltet", foss: "Open Source", revision: "Wirksame Revision", candidate: "Revision des Entwurfs",
    require: "Pflichtaktualisierung", withdraw: "Rücknahme", from: "Wirksam", until: "Läuft ab",
    inputs: "Eingaben", origins: "Gilt über", result: "Erwarteter Nachweis", checkAt: "Prüfzeitpunkt",
    owner: "Projektleitung", responsible: "Verantwortlich", procedure: "Manuelle Prüfung", machine: "Automatische Prüfung",
    approval: "Freigabe dieser Eingaben durch die Projektleitung", passed: "Erfolgreiche Prüfung dieser Eingaben",
    record: "Aktueller Nachweis", missing: "Kein aktueller positiver Nachweis", bound: "Gebunden an", age: "Höchstalter",
    providers: "Zulässige Anbieter", models: "Zulässige Kombinationen von Anbieter und Modell",
    tools: "Zulässige Werkzeuge", destinations: "Zulässige Ziele", maxAge: "Gültigkeit der Freigabe",
    none: "Keine", restrictions: "Einschränkungen", recordPreview: "Nachweis in der Vorschau", checked: "Verifiziert", unverified: "Nicht verifiziert",
    minute: "Min.", level: { organisation: "Organisation", offering: "Angebot", project: "Projekt", "work-item": "Arbeitseintrag" },
    fields: { sourceRevision: "Quellrevision", artefactDigest: "Artefakt-Fingerabdruck", payloadDigest: "Inhalts-Fingerabdruck",
      destination: "Ziel", audience: "Empfängerkreis", grantRevision: "Berechtigungsrevision", resource: "Ressource",
      changeVerification: "Änderungsprüfung", provider: "Anbieter", model: "Modell", tool: "Werkzeug" },
    reasons: {
      "empty-provider-set": "Die Richtlinien erlauben keinen gemeinsamen Anbieter.",
      "empty-model-set": "Keine Kombination von Anbieter und Modell erfüllt alle Richtlinien.",
      "excluded-model": "Diese Kombination von Anbieter und Modell ist ausgeschlossen.", "missing-model": "Ein Modell ist erforderlich.",
      "empty-destination-set": "Die Richtlinien erlauben kein gemeinsames Ziel.",
      "empty-tool-set": "Die Richtlinien erlauben kein gemeinsames Werkzeug.",
      "missing-input": "Erforderliche Eingaben fehlen.", "missing-provider": "Ein Anbieter ist erforderlich.",
      "missing-tool": "Ein Werkzeug ist erforderlich.", "missing-destination": "Ein Ziel ist erforderlich.",
      "excluded-destination": "Dieses Ziel ist ausgeschlossen.", "excluded-provider": "Dieser Anbieter ist ausgeschlossen.",
      "shared-approval-required": "Ein gemeinsames Repository wartet auf die Freigabe weiterer verknüpfter Projekte.",
      "excluded-tool": "Dieses Werkzeug ist ausgeschlossen.", "owner-approval-required": "Die Freigabe der Projektleitung steht aus.",
      "isms-approval-required": "Die ISMS-Freigabe steht aus.", "missing-revision": "Es liegt keine passende Revision vor.",
      "update-required": "Die Pflichtaktualisierung ist noch nicht aktiv.", "not-yet-effective": "Die Revision ist noch nicht wirksam.",
      withdrawn: "Die Revision wurde zurückgenommen.", expired: "Die Revision oder ihre Freigabe ist abgelaufen.",
      "conflicting-notices": "Pflichtaktualisierungen widersprechen sich.", "incompatible-baselines": "Die erforderlichen Grundlagen weichen ab.",
      "incompatible-measures": "Die Maßnahmen widersprechen sich.", "incompatible-profiles": "Die Profile widersprechen sich.",
      "incompatible-revisions": "Die Revisionen sind nicht kompatibel.", "inactive": "Die Revision ist inaktiv.",
      "example-only": "Dieses Beispiel kann nicht aktiviert werden.", "missing-requirement": "Eine erforderliche Prüfung fehlt.",
    },
    invalid: "Die geltende Richtlinie konnte nicht verifiziert werden.",
  },
};

export const SECURITY_JS = `
window.workspaceSecurity = (() => {
  const labels = ${JSON.stringify(copy)};
  const { login, revision, history:scope } = document.body.dataset;
  const open = new Map();
  let sequence = 0;
  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function button(text, handler, cls) {
    const b = el("button", text, cls);
    b.type = "button";
    b.addEventListener("click", handler);
    return b;
  }
  function line(box, label, value, code = false) {
    const row = el("div", null, "sec-line");
    row.append(el("div", label), el(code ? "code" : "div", value));
    box.append(row);
  }
  function note(text) { return el("div", text, "sec-note"); }
  ${AGENT_SECURITY_JS}
  ${CALLS_JS}
  ${EXECUTION_JS}
  ${HISTORY_JS}

  // Shared by Projects and the owner's read-only detail. The status is a
  // host decision. Neither project labels nor the browser select a policy.
  function baseline(data, lang) {
    const t = labels[lang];
    if (!Object.hasOwn(t.baselines, data.status)) throw new Error();
    const [title, why] = t.baselines[data.status];
    const box = el("div", null, "sec-baseline");
    box.dataset.baseline = data.status;
    box.append(el("strong", t.baseline + " · " + title), el("p", why));
    const dates = [];
    for (const [key, label] of [["at", t.applied], ["effectiveAt", t.from], ["expiresAt", t.until], ["checkedAt", t.checkedAt]]) {
      if ((key === "at" && data.status !== "automatic") || (key === "effectiveAt" && data.status === "automatic")) continue;
      if (Number.isSafeInteger(data[key]) && data[key] >= 0 && data[key] <= 8.64e15)
        dates.push(label + " " + new Date(data[key]).toLocaleString(lang, {dateStyle:"medium", timeStyle:"medium"}));
    }
    if (dates.length) box.append(el("div", dates.join(" · "), "sec-caption"));
    return box;
  }

  function actionLabel(lang, name) {
    const t = labels[lang];
    if (name === "edit-offline") return t.offlineTitle;
    if (!Object.hasOwn(t.actions, name)) throw new Error();
    return t.actions[name];
  }

  // An owner compares individual actions under the same presentation rules.
  // The proposed side describes a hypothetical result, never a live decision.
  function render(result, lang, active, comparison) {
    const t = labels[lang];
    const { preview, project, actions } = result;
    const date = n => new Date(n).toLocaleString(lang, { dateStyle:"medium", timeStyle:"medium" });
    const fields = names => names.map(k => t.fields[k] || k).join(" · ");
    const via = rows => rows.map(o => t.level[o.level] + " (" + o.project + ")").join(" · ");
    const group = el("div", null, "sec-actions");
    const order = comparison ? [comparison.action] : Object.keys(t.actions);
    if (!Array.isArray(actions) || actions.length !== order.length ||
      order.some((name, i) => actions[i].action !== name || actions[i].preview !== preview ||
        !Object.hasOwn(t.status, actions[i].status) || !actions[i].projects.some(p => p.id === project) ||
        !/^[a-f0-9]{64}$/.test(actions[i].policyRevision) || !Number.isSafeInteger(actions[i].evaluatedAt)))
      throw new Error();
    if (!comparison && preview && !actions.some(a => a.projects.some(p => p.mode === "managed"))) {
      group.append(note(t.noCandidate));
      return group;
    }
    if (actions.every(a => a.status === "off")) {
      group.append(note(t.disabled));
      return group;
    }
    if (preview && !comparison) group.append(note(actions.every(a => !a.checks.length) ? t.noCandidate : t.previewNote));

    function measure(check) {
      const box = el("div", null, "sec-check");
      const manual = check.kind === "manual-review";
      const head = el("div", null, "sec-row");
      head.append(el("div", manual ? t.procedure : t.machine),
        el("code", check.measure.id + " · v" + check.measure.revision));
      box.append(head, el("div", check.display?.[lang] || t.checks[check.action], "sec-wording"));
      line(box, t.inputs, fields(check.inputs));
      line(box, t.result, check.expected === "approved" ? t.approval : t.passed);
      line(box, t.checkAt, t.points[check.action]);
      line(box, t.responsible, t.owner);
      line(box, t.origins, via(check.origins));
      line(box, t.bound, fields(check.validity.boundTo));
      if (check.validity.maxAgeMinutes != null)
        line(box, t.age, check.validity.maxAgeMinutes + " " + t.minute);
      const records = el("div", null, "sec-records");
      records.append(el("div", preview ? t.recordPreview : t.record, "sec-caption"));
      for (const r of check.records)
        records.append(el("div", [r.project, preview ? t.preview : t.checked, date(r.at),
          r.expiresAt != null && t.until + " " + date(r.expiresAt)].filter(Boolean).join(" · ")));
      if (!check.verified) records.append(el("div",
        [t.unverified, t.missing, check.unverified.join(", ")].filter(Boolean).join(" · "), "sec-gap"));
      box.append(records);
      return box;
    }

    for (const a of actions) {
      const proposed = comparison?.proposed;
      const item = el(comparison ? "div" : "details", null, "sec-action");
      if (!comparison) item.open = active.has(a.action);
      const head = el(comparison ? "div" : "summary");
      head.dataset.key = a.action;
      const offline = a.action === "edit-offline" && a.ready;
      const status = offline ? (proposed ? t.wouldPermit : t.permitted) :
        proposed && a.status === "verified" ? t.wouldPass : t.status[a.status];
      const tone = proposed && a.ready ? "preview" : offline ? "verified" : a.status;
      if (!comparison) head.append(el("div", actionLabel(lang, a.action)));
      head.append(el("div", status, "sec-badge " + tone));
      item.append(head);
      for (const n of a.notices)
        head.append(el("div", [t[n.type], n.project, date(n.effectiveAt)].join(" · "), "sec-notice"));
      const detail = el("div", null, "sec-body");
      if (a.sharedHold) detail.append(note(t.waiting));
      const reasons = new Set(a.reasons.filter(r => r !== "unverified").map(r => t.reasons[r] || t.invalid));
      for (const message of reasons) detail.append(el("div", message, "sec-reason"));
      for (const c of a.conflicts) {
        if (c.origins.length || c.projects.length)
          line(detail, t.origins, via(c.origins) || c.projects.join(" · "));
      }
      if (!offline && (a.status === "unavailable" || a.status === "blocked")) line(detail, t.next, t.resolve);
      if (a.status === "unverified") {
        const missing = a.checks.find(c => !c.verified);
        line(detail, t.next, !missing ? t.nextInput : a.action === "release" ? t.nextRelease :
          missing.kind === "machine-check" ? t.nextChange : t.nextManual);
      }
      if (a.offline && !a.ready) detail.append(el("div", proposed ? t.hypotheticalOffline : t.offline, "sec-alternative"));
      for (const p of a.projects) {
        const adoption = p.mode === "off" ? t.status.off : p.current ? (proposed ? t.wouldApply : t.active) :
          !p.revision ? t.status.unavailable : preview ? t.preview : t.inactive;
        line(detail, p.id === project ? t.project : t.linked,
          [p.id, p.mode === "managed" ? t.managed : p.mode === "foss" ? t.foss : "", adoption].filter(Boolean).join(" · "));
        if (p.automatic) {
          const applied = p.current && !proposed ? t.baselines.automatic[0] : t.automaticRule;
          line(detail, t.baseline, applied + " · " + t.checkedAt + " " + date(a.evaluatedAt));
        }
        if (p.mode === "managed" && p.revision) detail.append(el("code", p.revision));
        if (p.effectiveAt != null || p.expiresAt != null)
          detail.append(el("div", [p.effectiveAt != null && t.from + " " + date(p.effectiveAt),
            p.expiresAt != null && t.until + " " + date(p.expiresAt)].filter(Boolean).join(" · "), "sec-caption"));
      }
      if (Object.keys(a.constraints).length) {
        detail.append(el("div", t.restrictions, "sec-caption"));
        const names = { allowedProviders:t.providers, allowedModels:t.models, allowedTools:t.tools, allowedDestinations:t.destinations,
          maxApprovalMinutes:t.maxAge };
        for (const [key, value] of Object.entries(a.constraints)) {
          line(detail, names[key], Array.isArray(value) ? value.join(" · ") || t.none : value + " " + t.minute);
          if (a.constraintOrigins[key]?.length) line(detail, t.origins, via(a.constraintOrigins[key]));
        }
      }
      for (const c of a.checks) detail.append(measure(c));
      for (const [key, value] of Object.entries(a.bindings)) line(detail, t.fields[key], value, true);
      line(detail, preview || proposed ? t.candidate : t.revision, a.policyRevision, true);
      item.append(detail);
      group.append(item);
    }
    if (!comparison) group.append(el("div", t.summary, "sec-foot"));
    return group;
  }

  // Keep transient choices on the mounted element. Nothing is placed in
  // history, bookmarks, browser storage or the work item's reply form.
  function mount(parent, context, lang, reloadItem) {
    const { project, repo, ref, stamp } = context;
    const t = labels[lang];
    const key = JSON.stringify([project, repo, ref, stamp]);
    const previous = open.get(key);
    const box = el("div", null, "sec");
    const toggle = button(t.title, () => panel.hidden ? show() : close(true), "sec-toggle");
    const panel = el("section", null, "sec-panel");
    panel.id = "policy-" + ++sequence;
    panel.hidden = true;
    panel.setAttribute("aria-label", t.title + " · " + project + " · " + repo);
    toggle.setAttribute("aria-label", t.title + " · " + project + " · " + repo);
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", panel.id);
    const bar = el("div", null, "sec-bar"), switcher = el("div", null, "sec-switch");
    const current = button(t.current, () => load(false));
    const previewButton = button(t.preview, () => load(true), "sec-preview");
    const refresh = button(t.refresh, () => load(preview), "sec-refresh");
    const status = el("div", null, "sec-status"), content = el("div");
    status.setAttribute("role", "status");
    switcher.append(current, previewButton);
    bar.append(switcher, refresh);
    panel.append(bar, status, content);
    box.append(toggle, panel);
    parent.append(box);

    let preview = false, request, timer, disposeHistory, checked = 0;
    // A refresh can replace the entire item card. Keep only this exact
    // binding's pending example choices, never browser history or defaults.
    const choices = new Map(previous?.choices);
    const expanded = () => new Set([...content.querySelectorAll("details[open] > summary")].map(n => n.dataset.key));
    function close(focus = false) {
      clearTimeout(timer);
      request?.abort();
      disposeHistory?.();
      disposeHistory = null;
      open.delete(key);
      choices.clear();
      panel.hidden = true;
      content.replaceChildren();
      status.textContent = "";
      toggle.setAttribute("aria-expanded", "false");
      if (focus) toggle.focus();
    }
    function show(candidate = false, expandedKeys) {
      toggle.setAttribute("aria-expanded", "true");
      panel.hidden = false;
      open.set(key, { box, close, choices, expanded, preview:() => preview, recheck() {
        if (!request && Date.now() - checked >= 30000) load(preview);
      } });
      load(candidate, expandedKeys);
    }
    box.addEventListener("keydown", event => {
      if (event.key !== "Escape" || panel.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    });
    if (previous) {
      const candidate = previous.preview(), saved = previous.expanded();
      const focused = previous.box.contains(document.activeElement);
      previous.close();
      show(candidate, saved);
      if (focused) queueMicrotask(() => toggle.focus({preventScroll:true}));
    }

    async function load(candidate, saved = expanded(), stopReference) {
      clearTimeout(timer);
      request?.abort();
      const controller = request = new AbortController();
      const valid = () => !controller.signal.aborted && !sessionGuard.closed && box.isConnected;
      const focused = content.contains(document.activeElement) ? document.activeElement : null;
      const focusKey = focused?.dataset.key;
      disposeHistory?.();
      disposeHistory = null;
      if (focused) refresh.focus({preventScroll:true});
      preview = candidate;
      current.setAttribute("aria-pressed", String(!preview));
      previewButton.setAttribute("aria-pressed", String(preview));
      status.textContent = t.loading;
      content.replaceChildren();
      const query = new URLSearchParams({ revision, scope, project, ...(ref ? {ref, stamp} : {repo}) });
      if (preview) query.set("preview", "1");
      else choices.forEach((value, name) => query.set(name, value));
      const start = performance.now();
      try {
        const response = await fetch("/workspace/security?" + query, {
          cache:"no-store", redirect:"manual", signal:AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
        });
        if (!valid()) return;
        if (response.type === "opaqueredirect" || [401,403,409].includes(response.status)) return sessionGuard.restart();
        if (response.status === 404) return sessionGuard.restart();
        if (response.status === 412 && reloadItem) {
          status.textContent = t.stale;
          content.append(button(t.reload, reloadItem));
          return;
        }
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!valid()) return;
        if (data.login !== login || data.revision !== revision) return sessionGuard.restart();
        if (data.project !== project || data.repo !== repo || data.stamp !== stamp || data.preview !== preview)
          throw new Error();
        const actions = render(data, lang, saved);
        const agent = !preview && data.agent ? agentView(data.agent, lang, (name, value) => {
          choices.set(name, value);
          load(false);
        }) : null;
        const calls = data.agent?.calls ?? data.calls;
        if (calls?.length) actions.prepend(recordedCalls(calls, lang, query, saved, () => load(false)));
        if (agent) actions.prepend(agent.box);
        if (!preview && data.runtime) actions.prepend(el("div", callLabels[lang].runtime[data.runtime], "sec-runtime"));
        if (!preview && ref && data.history) {
          const history = historyPanel(data.history, lang, query, repo, () => load(false));
          disposeHistory = history.dispose;
          actions.prepend(history.section);
        }
        if (!preview && ref && data.executions?.length)
          actions.prepend(executionPanel(data.executions, lang, query, id => load(false, expanded(), id), stopReference));
        previewButton.hidden = !preview && !data.actions.some(a => a.projects.some(p => p.mode === "managed"));
        // Re-evaluate on the server at a known expiry, even on a quiet page.
        // A slow response never adds extra validity to a cached check.
        const ttl = Math.min(agent?.ttl ?? Infinity, data.history?.refreshIn ?? Infinity,
          ...data.actions.filter(a => a.refreshAt != null).map(a => a.refreshAt - a.evaluatedAt));
        if (Number.isFinite(ttl)) {
          const remaining = ttl - (performance.now() - start);
          if (remaining <= 0) throw new Error();
          timer = setTimeout(() => load(preview), Math.min(remaining, 2147483647));
        }
        status.textContent = "";
        content.replaceChildren(actions, button(t.close, () => close(true), "sec-close"));
        if (focusKey && document.activeElement === refresh)
          [...content.querySelectorAll("[data-key]")].find(n => n.dataset.key === focusKey)
            ?.focus({preventScroll:!focusKey.startsWith("agent-") && !focusKey.startsWith("execution-")});
      } catch {
        if (!valid()) return;
        status.textContent = t.failed;
        content.replaceChildren(button(t.retry, () => load(preview, saved, stopReference)));
      } finally {
        if (request === controller) {
          request = null;
          checked = Date.now();
          if (valid() && focused && !focusKey && document.activeElement === refresh)
            content.querySelector("button")?.focus({preventScroll:true});
        }
      }
    }
  }
  // Item switching, dialog dismissal and replacement of repository rows
  // dispose of pending requests and private results, even on a late response.
  new MutationObserver(() => {
    for (const entry of open.values()) if (!entry.box.isConnected) entry.close();
  }).observe(document.getElementById("app"), {childList:true, subtree:true});
  for (const event of ["session-ended", "session-unavailable"])
    window.addEventListener(event, () => { for (const entry of open.values()) entry.close(); });
  window.addEventListener("session-validated", () => { for (const entry of open.values()) entry.recheck(); });
  function comparison(project, lang, action, inspection, proposed) {
    return render({project, actions:[inspection], preview:false}, lang, null, {action, proposed});
  }
  return { mount, comparison, actionLabel, baseline };
})();
`;

export const SECURITY_CSS = `
${AGENT_SECURITY_CSS}
${CALLS_CSS}
${EXECUTION_CSS}
${HISTORY_CSS}
.sec { min-width:0; flex-basis:100%; max-width:100%; font-size:.9375rem; line-height:1.5 }
.item-card > .sec { margin:.65rem 0 1rem }
.sec button { display:inline-flex; align-items:center; gap:.55rem; min-height:2.6rem; max-width:100%; padding:.45rem .72rem; font:inherit; font-weight:600; color:var(--accent); background:var(--tile); border:1px solid var(--line); border-radius:.5rem; cursor:pointer; overflow-wrap:anywhere }
.sec button[hidden] { display:none }
.sec button:hover { border-color:var(--accent) }
.sec .sec-toggle { border-color:transparent; background:transparent; padding-inline:.2rem; margin-top:.15rem }
.sec .sec-toggle::before { content:""; width:.92rem; height:1.05rem; background:currentColor; clip-path:polygon(50% 0%,98% 16%,96% 52%,85% 74%,50% 100%,15% 74%,4% 52%,2% 16%,50% 0%,50% 12%,14% 25%,16% 50%,25% 68%,50% 87%,75% 68%,84% 50%,86% 25%,50% 12%) }
.sec .sec-toggle::after,.sec-action > summary::after { content:""; width:.42rem; height:.42rem; border-right:2px solid; border-bottom:2px solid; transform:rotate(45deg); margin:-.22rem .2rem 0 }
.sec .sec-toggle[aria-expanded=true]::after,.sec-action[open] > summary::after { transform:rotate(225deg); margin-top:.25rem }
.sec-panel { background:var(--tile); border:1px solid var(--line); border-radius:.8rem; margin:.25rem 0 .6rem; padding:clamp(.65rem,2vw,1rem); container-type:inline-size }
.sec-bar,.sec-row,.sec-switch { display:flex; align-items:center; gap:.5rem; flex-wrap:wrap; justify-content:space-between }
.sec-switch { gap:.15rem; border-radius:.55rem; background:var(--soft); padding:.2rem }
.sec-switch button { background:transparent; border-color:transparent; color:var(--muted); font-size:.875rem; min-height:2.35rem }
.sec-switch button[aria-pressed=true] { color:var(--accent); border-color:var(--selLine); background:var(--sel) }
.sec .sec-refresh,.sec .sec-close { font-size:.875rem; font-weight:500 }
.sec-status:not(:empty),.sec-actions,.sec-note { margin-block:.75rem }
.repositories .sec-baseline { background:var(--soft); padding:.85rem; border-radius:.5rem; margin-bottom:1rem }
.sec-baseline[data-baseline="automatic"] strong { color:var(--accent) }
.sec-baseline:is([data-baseline="automatic-blocked"],[data-baseline="unavailable"]) strong { color:var(--warnText) }
.sec-note { border-left:.2rem solid var(--warnText); background:var(--urgent); padding:.65rem .75rem; border-radius:.2rem .5rem .5rem .2rem }
.sec-action { border-top:1px solid var(--line); padding:.15rem 0 }
.sec-action:last-of-type { border-bottom:1px solid var(--line) }
.sec-action > summary { display:grid; grid-template-columns:1fr auto .9rem; align-items:center; gap:.35rem .6rem; padding:.7rem .15rem; cursor:pointer; list-style:none; font-weight:650; border-radius:.35rem }
.sec-action > summary::-webkit-details-marker { display:none }
.sec-action > summary:hover { color:var(--accent) }
.sec-action > summary::after { grid-column:3; grid-row:1; color:var(--muted) }
.sec-badge { padding:.2rem .55rem; border-radius:.4rem; background:var(--soft); font-size:.8125rem; color:var(--muted); justify-self:start }
.sec-badge.verified { color:var(--okText) }
.sec-badge.blocked,.sec-badge.unavailable { color:var(--failText) }
.sec-badge.unverified,.sec-gap,.sec-notice { color:var(--warnText) }
.sec-badge.unverified { background:var(--urgent) }
.sec-badge.preview { color:var(--accent); background:var(--sel) }
.sec-notice { grid-column:1/-1; font-weight:500; font-size:.875rem }
.sec-body { padding:.1rem .1rem .85rem }
.sec-check { margin:.75rem 0; padding:clamp(.65rem,2vw,.95rem); background:var(--soft); border-radius:.65rem }
.sec-check .sec-row { font-weight:650 }
.sec-wording { margin:.35rem 0 .8rem }
.sec-line { display:grid; grid-template-columns:minmax(7.5rem,32%) minmax(0,1fr); font-size:.9rem; gap:.15rem .85rem; margin:.4rem 0 }
.sec-line > :first-child,.sec-caption,.sec-foot { color:var(--muted); font-size:.875rem }
.sec-caption { font-weight:600; margin-top:.75rem }
.sec-records { font-size:.875rem; margin-top:.7rem; border-top:1px solid var(--line) }
.sec-reason { margin-bottom:.3rem }
.sec-alternative { color:var(--accent); margin-bottom:.65rem }
.sec-foot { margin-top:.8rem }
@container (max-width:25rem) {
  .sec-line { grid-template-columns:minmax(0,1fr) }
  .sec-action > summary { grid-template-columns:minmax(0,1fr) .9rem }
  .sec-action > summary::after { grid-column:2 }
  .sec-badge { grid-column:1 }
  .sec-bar { align-items:start }
}
`;
