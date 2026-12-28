import { ROUTE_JS } from "./workspace-route-view.ts";

export const SETUP_CSS = `
.setup :is(button,input,select,textarea),.setup summary {
  min-width:0; max-width:100%; border:1px solid var(--line); border-radius:.5rem; padding:.55rem .8rem;
  font:inherit; background:var(--tile); color:var(--accent); cursor:pointer; overflow-wrap:anywhere
}
.setup :is(button,summary):hover { border-color:var(--accent); text-decoration:underline }
.setup :is(input,select,textarea) { display:block; width:100%; border-color:var(--muted); color:var(--fg); margin-top:.25rem; font-weight:400 }
.setup :is(input,textarea) { cursor:text }
.setup textarea { resize:vertical }
.setup label { display:block; font-weight:600 }
.setup label:has(input[type=checkbox]) { display:flex; align-items:start; gap:.6rem; padding:.5rem 0; cursor:pointer; font-weight:400 }
.setup input[type=checkbox] { width:1.25rem; height:1.25rem; flex:none; cursor:pointer; accent-color:var(--accent) }
.setup .primary { font-weight:650; background:var(--accent); color:var(--accentFg); border-color:var(--accent) }
.setup button:disabled { color:var(--muted); background:var(--soft); cursor:default; border-color:var(--line) }
.setup .setup-row { display:flex; flex-wrap:wrap; gap:.5rem; align-items:center }
.setup .setup-row[hidden] { display:none }
.setup .setup-row > :first-child { margin-inline-end:auto }
.setup .setup-stack { display:grid; gap:1rem; grid-template-columns:minmax(0,1fr) }
.setup .setup-grid,.setup .setup-facts { display:grid; gap:1rem; grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr)) }
.setup .setup-box { border:1px solid var(--line); border-radius:.8rem; background:var(--soft); padding:1rem }
.setup :is(h2,h3,h4,p,ul,ol,dl,dd) { margin:0 }
.setup ul { padding-inline-start:1.25rem }
.setup dt { font-size:.875rem; color:var(--muted); font-weight:600 }
.setup dd { white-space:pre-wrap }
.setup .setup-alert { color:var(--warnText); font-weight:600; border-inline-start:.25rem solid; padding-inline-start:.7rem }
.setup .setup-steps { display:flex; flex-wrap:wrap; gap:.5rem; list-style:none; padding:0; font-size:.9rem; color:var(--muted) }
.setup .setup-steps li { padding:.3rem .6rem; border-radius:.4rem }
.setup .setup-steps [aria-current] { background:var(--sel); color:var(--accent); font-weight:700 }
.setup :is(h2,h3,button,label,summary) { scroll-margin-block:1rem }
#setup-dialog { width:min(45rem,94vw); max-height:90dvh; padding:clamp(.9rem,3vw,1.7rem); color:var(--fg);
  border:1px solid var(--line); border-radius:1rem; background:var(--tile); overflow-wrap:anywhere; overscroll-behavior:contain }
#setup-dialog::backdrop { background:#09152999 }
#setup-dialog h2 { font-size:1.35rem }
#setup-dialog :is(h3,h4) { font-size:1.05rem }
#setup-dialog .setup-actions { padding-block-start:1rem; border-top:1px solid var(--line) }
#setup-panel:not(:empty),.setup-project:not(:empty) { margin-block:1rem }
.setup-project summary { font-weight:600 }
.setup-project details[open] summary { margin-block-end:1rem }
`;

const labels = {
  en: {
    new: "New", project: "Project", offering: "Offering", create: "New project", register: "New offering",
    draft: "Saved briefing", resume: "Continue setup", setup: "Project setup", history: "Earlier requests",
    brief: "Briefing", access: "Team and offerings", repositories: "Repositories", review: "Review", preview: "Preview setup",
    back: "Back", next: "Continue", cancel: "Cancel", close: "Close", save: "Save draft", confirm: "Confirm request",
    name: "Name", id: "Stable ID",
    purpose: "Purpose", users: "Who will use it?", outcome: "Intended outcome", constraints: "Constraints",
    responsibilities: "Security responsibilities", exclusions: "Out of scope", owner: "Accountable owner",
    members: "Initial members", contributor: "Contributor", auditor: "Auditor", skip: "No access",
    offerings: "Linked offerings", primary: "Primary offering",
    noOfferings: "No available offerings. You can continue without one.", choose: "Choose one", defaults: "The primary offering sets display defaults. All linked restrictions apply.",
    independent: "Register an offering on its own. Projects and repository access stay unchanged.",
    source: "Source", start: "Start a project", private: "Save an unfinished briefing here and continue later. Keep secrets out of the brief.",
    preserve: "Attaching a repository preserves files, issues and job history. It starts no jobs.",
    needed: "The host checks your repository permission and its own access. New job registrations start paused.",
    attach: "Attach existing repositories", switchPrimary: "Change primary offering", repository: "Repository",
    service: "Operated service", component: "Delivered component", "non-service": "Non-service",
    delivery: "Delivery model", createRepo: "Create a new repository", sensitivity: "Data sensitivity", document: "Document version",
    noRepo: "Continue without a new repository", later: "You can connect repositories later.",
    privateSource: "Only the reference is carried over. Write a briefing that all project members may read.",
    data: "Data sensitivity", public: "Public", synthetic: "Synthetic", internal: "Internal", sensitive: "Sensitive", customer: "Customer data",
    policy: "Policy", evidence: "Evidence", checks: "Requirements", overrides: "Overrides", blockers: "Still needed",
    automatic: "Organisation baseline applies automatically", "automatic-pending": "Waiting for the organisation baseline",
    "automatic-blocked": "Automatic adoption blocked", "owner-required": "Project owner review required", active: "Approved policy",
    foss: "FOSS", off: "Disabled", unavailable: "Unavailable", shared: "Shared repository", current: "Current", proposed: "Proposed",
    verified: "Verified", outstanding: "Outstanding", assistance: "Supervised assistance", engineering: "Engineering",
    context: "Common Context", work: "My Work", spec: "Next specification", files: "Project files",
    completed: "Completed steps", actor: "Next actor", status: "Setup status", retry: "Retry safely", reload: "Refresh status",
    loading: "Checking setup access…", saving: "Submitting request…", saved: "Draft saved.", submitted: "Request submitted.",
    invalid: "Check the fields and try again.", stale: "Setup changed. Check the current status before reviewing again.",
    lost: "The reply was lost. Check the recorded status before trying again.", failed: "Setup is temporarily unavailable.",
    none: "None", yes: "Yes", no: "No", discard: "Discard unsaved setup changes?",
  },
  de: {
    new: "Neu", project: "Projekt", offering: "Angebot", create: "Neues Projekt", register: "Neues Angebot",
    draft: "Gespeichertes Briefing", resume: "Einrichtung fortsetzen", setup: "Projekteinrichtung", history: "Frühere Anfragen",
    brief: "Briefing", access: "Team und Angebote", repositories: "Repositorys", review: "Prüfen", preview: "Einrichtung prüfen",
    back: "Zurück", next: "Weiter", cancel: "Abbrechen", close: "Schließen", save: "Entwurf speichern", confirm: "Anfrage bestätigen",
    name: "Name", id: "Stabile ID",
    purpose: "Zweck", users: "Wer wird es nutzen?", outcome: "Angestrebtes Ergebnis", constraints: "Rahmenbedingungen",
    responsibilities: "Sicherheitsverantwortung", exclusions: "Ausgeschlossen", owner: "Verantwortliche Projektleitung",
    members: "Erste Mitglieder", contributor: "Mitwirkende", auditor: "Auditor", skip: "Kein Zugriff",
    offerings: "Verknüpfte Angebote", primary: "Primäres Angebot",
    noOfferings: "Keine Angebote verfügbar. Du kannst ohne Angebot fortfahren.", choose: "Bitte auswählen", defaults: "Das primäre Angebot bestimmt die Anzeige. Die Auflagen aller verknüpften Angebote gelten.",
    independent: "Du legst nur ein Angebot an. Projekte und Repository-Zugriffe bleiben unverändert.",
    source: "Quelle", start: "Projekt beginnen", private: "Du kannst ein unvollständiges Briefing speichern und später fortsetzen. Gib keine Geheimnisse ein.",
    preserve: "Beim Verknüpfen bleiben Dateien, Issues und der Auftragsverlauf erhalten. Es starten keine Aufträge.",
    needed: "Der Host prüft deine und seine Repository-Berechtigungen. Aufträge für neu registrierte Repositorys sind zunächst pausiert.",
    attach: "Vorhandene Repositorys verknüpfen", switchPrimary: "Primäres Angebot ändern", repository: "Repository",
    service: "Betriebener Dienst", component: "Gelieferte Komponente", "non-service": "Kein Dienst",
    delivery: "Auslieferungsart", createRepo: "Neues Repository anlegen", sensitivity: "Schutzbedarf der Daten", document: "Dokumentversion",
    noRepo: "Ohne neues Repository fortfahren", later: "Du kannst Repositorys später verknüpfen.",
    privateSource: "Nur der Verweis wird übernommen. Schreibe ein Briefing, das alle Projektmitglieder lesen dürfen.",
    data: "Schutzbedarf der Daten", public: "Öffentlich", synthetic: "Synthetisch", internal: "Intern", sensitive: "Sensibel", customer: "Kundendaten",
    policy: "Richtlinie", evidence: "Nachweise", checks: "Anforderungen", overrides: "Abweichungen", blockers: "Noch erforderlich",
    automatic: "Organisationsstandard gilt automatisch", "automatic-pending": "Warten auf den Organisationsstandard",
    "automatic-blocked": "Automatische Übernahme gesperrt", "owner-required": "Prüfung durch die Projektleitung erforderlich", active: "Genehmigte Richtlinie",
    foss: "FOSS", off: "Deaktiviert", unavailable: "Nicht verfügbar", shared: "Gemeinsames Repository", current: "Aktuell", proposed: "Geplant",
    verified: "Geprüft", outstanding: "Ausstehend", assistance: "Beaufsichtigte Assistenz", engineering: "Entwicklung",
    context: "Gemeinsamer Kontext", work: "Meine Arbeit", spec: "Nächste Spezifikation", files: "Projektdateien",
    completed: "Abgeschlossene Schritte", actor: "Nächster Schritt durch", status: "Einrichtungsstatus", retry: "Sicher wiederholen", reload: "Status aktualisieren",
    loading: "Berechtigung wird geprüft…", saving: "Anfrage wird übermittelt…", saved: "Entwurf gespeichert.", submitted: "Anfrage übermittelt.",
    invalid: "Prüfe die Eingaben und versuche es erneut.", stale: "Die Einrichtung hat sich geändert. Prüfe zunächst den aktuellen Status.",
    lost: "Die Antwort ist ausgeblieben. Prüfe vor einem erneuten Versuch den gespeicherten Status.", failed: "Die Einrichtung ist vorübergehend nicht verfügbar.",
    none: "Keine", yes: "Ja", no: "Nein", discard: "Ungespeicherte Änderungen an der Einrichtung verwerfen?",
  },
};

const messages = {
  en: {
    queued: "Waiting for the host", attention: "Action required", complete: "Complete",
    review: "Review", provision: "Provision repository", created: "Repository created", register: "Register repository",
    activate: "Activate revision", admission: "Refresh access", "repository-access": "Check personal and service permissions.",
    "repository-owner": "The repository owner is unavailable.", "repository-collision": "Repository name already in use.",
    "repository-changed": "The repository changed. Review again.", "repository-pending": "Checking whether creation succeeded.",
    "repository-unavailable": "The repository service is unavailable.", "repository-registration": "Check job registration.",
    "organisation-rule": "Organisation rule", "owner-review": "Review by the project owner", "built-in": "Built-in policy",
    disabled: "No policy selected", "policy-unavailable": "Policy unavailable", "policy-conflict": "Conflicting requirements",
    "rebind-required": "Review the policy for the new scope.", "engineering-change": "Review the change to job eligibility.",
    "owner-mapping": "Owner assignment", "customer-obligations": "Customer obligations", "profile-required": "Specific profile required",
    "sensitive-data": "Sensitive data", production: "Production", "project-policy": "Project policy",
    "organisation-policy": "Organisation policy", "public-destinations": "Public destinations", organisation: "Organisation",
    baseline: "Baseline revision", steps: "Planned steps", gained: "Gain access", lostAccess: "Lose access",
    classification: "Reviewed project classification", experiment: "Experiment", standard: "Standard",
    fixed: "Project classification comes from the host. Changing the name or primary offering does not change it.",
    assistanceOnly: "Assistance and job eligibility are checked separately. Existing work stays on its current route.",
    visibility: "Visibility", template: "Template", language: "Language", environments: "Environments", credentials: "Credential names",
    prerequisites: "Human prerequisites", permissions: "Permissions", registered: "Already registered for jobs", privateRepo: "Private",
    choosePrimary: "Choose the primary offering.", chooseDelivery: "Choose a delivery model.", missing: "Complete this field for review.",
    registeredOnly: "No repositories yet. An owner can complete setup later.", accessReview: "Effective access",
    branch: "Default branch", paused: "Jobs paused", verifiedAccess: "Personal and service access verified",
    operating: "Current operating mode", configuredChecks: "Checks configured", previews: "Previews enabled",
    startExperiment: "Create the project without new repositories first. Once its baseline applies, connect the repository.",
    noChanges: "Existing delivery settings and credentials stay unchanged.",
    "brief-required": "A reviewed project briefing is needed.", nextWork: "Choose the next work item to draft a specification.",
    unavailableScope: "No project is available for this source.", operator: "Factory operator", host: "Trusted host",
    configure: "Connect repositories", projects: "Go to Projects", change: "Choose a change to review.",
    refreshFailed: "Access refresh failed. Retry to reconcile the published revision.",
  },
  de: {
    queued: "Warten auf den Host", attention: "Aktion erforderlich", complete: "Abgeschlossen",
    review: "Prüfen", provision: "Repository bereitstellen", created: "Repository angelegt", register: "Repository registrieren",
    activate: "Revision aktivieren", admission: "Zugriff aktualisieren", "repository-access": "Prüfe deine Berechtigungen und die des Dienstes.",
    "repository-owner": "Die für das Repository verantwortliche Person ist nicht verfügbar.", "repository-collision": "Repository-Name bereits vergeben.",
    "repository-changed": "Repository geändert. Erneut prüfen.", "repository-pending": "Erstellung wird geprüft.",
    "repository-unavailable": "Repository-Dienst nicht verfügbar.", "repository-registration": "Prüfe die Registrierung für Aufträge.",
    "organisation-rule": "Organisationsregel", "owner-review": "Prüfung durch die Projektleitung", "built-in": "Integrierte Richtlinie",
    disabled: "Keine Richtlinie gewählt", "policy-unavailable": "Richtlinie nicht verfügbar", "policy-conflict": "Widersprüchliche Anforderungen",
    "rebind-required": "Prüfe die Richtlinie für den neuen Umfang.", "engineering-change": "Prüfe die Änderung der Auftragsfreigabe.",
    "owner-mapping": "Zuständigkeit", "customer-obligations": "Kundenauflagen", "profile-required": "Bestimmtes Profil erforderlich",
    "sensitive-data": "Sensible Daten", production: "Produktion", "project-policy": "Projektrichtlinie",
    "organisation-policy": "Organisationsrichtlinie", "public-destinations": "Öffentliche Ziele", organisation: "Organisation",
    baseline: "Revision des Standards", steps: "Geplante Schritte", gained: "Erhalten Zugriff", lostAccess: "Verlieren Zugriff",
    classification: "Geprüfte Projektklassifizierung", experiment: "Experiment", standard: "Standard",
    fixed: "Der Host legt die Klassifizierung fest. Name und primäres Angebot haben darauf keinen Einfluss.",
    assistanceOnly: "Assistenz und Auftragsfreigabe werden getrennt geprüft. Laufende Arbeiten bleiben unverändert.",
    visibility: "Sichtbarkeit", template: "Vorlage", language: "Sprache", environments: "Umgebungen", credentials: "Namen der Zugangsdaten",
    prerequisites: "Manuelle Voraussetzungen", permissions: "Berechtigungen", registered: "Bereits für Aufträge registriert", privateRepo: "Privat",
    choosePrimary: "Wähle das primäre Angebot.", chooseDelivery: "Wähle die Auslieferungsart.", missing: "Ergänze die Angabe zur Prüfung.",
    registeredOnly: "Noch keine Repositorys. Die Projektleitung kann die Einrichtung später abschließen.", accessReview: "Wirksamer Zugriff",
    branch: "Standardbranch", paused: "Aufträge pausiert", verifiedAccess: "Persönliche und Dienstberechtigung geprüft",
    operating: "Aktuelle Betriebsart", configuredChecks: "Prüfungen eingerichtet", previews: "Vorschau aktiviert",
    startExperiment: "Lege zuerst das Projekt ohne neue Repositorys an. Sobald der Standard gilt, kannst du das Repository verknüpfen.",
    noChanges: "Vorhandene Einstellungen für die Auslieferung und Zugangsdaten bleiben unverändert.",
    "brief-required": "Ein geprüftes Projektbriefing ist erforderlich.", nextWork: "Wähle die nächste Aufgabe für den Spezifikationsentwurf.",
    unavailableScope: "Kein Projekt für diese Quelle verfügbar.", operator: "Factory-Betrieb", host: "Vertrauenswürdiger Host",
    configure: "Repositorys verbinden", projects: "Zu den Projekten", change: "Wähle eine Änderung zur Prüfung.",
    refreshFailed: "Zugriffsaktualisierung fehlgeschlagen. Wiederhole den Abgleich der veröffentlichten Revision.",
  },
};

// Only the reviewed host projection can supply identities, grants, policy
// and repository choices. No draft, source reference or approval in storage.
export const SETUP_JS = String.raw`
(() => {
  ${ROUTE_JS}
  const lang = document.documentElement.lang, t = ${JSON.stringify(labels)}[lang], m = ${JSON.stringify(messages)}[lang];
  const { login, revision } = document.body.dataset;
  const panel = document.getElementById("setup-panel");
  const briefKeys = ["purpose","users","outcome","constraints","sensitivity","responsibilities","exclusions"];
  const translate = key => Object.hasOwn(m,key) ? m[key] : Object.hasOwn(t,key) ? t[key] : key;
  const line = list => list.length ? list.join(" · ") : t.none;
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  function group(cls, ...nodes) {
    const box = el("div", null, cls);
    box.append(...nodes);
    return box;
  }
  const stack = (...nodes) => group("setup-stack", ...nodes);
  const row = (...nodes) => group("setup-row", ...nodes);
  function button(key, click, primary = false) {
    const control = el("button", t[key] ?? m[key], primary ? "primary" : "");
    control.type = "button";
    control.dataset.setup = key;
    control.addEventListener("click", click);
    return control;
  }
  function facts(rows) {
    const list = el("dl", null, "setup-facts");
    for (const [key, value] of rows) {
      if (value == null) continue;
      const item = el("div");
      item.append(el("dt", translate(key)), el("dd", value));
      list.append(item);
    }
    return list;
  }
  function field(parent, key, value, set, options, label = t[key]) {
    const node = el("label", label);
    const input = el(options ? "select" : key === "name" ? "input" : "textarea");
    input.autocomplete = "off";
    input.id = "setup-" + key;
    if (options) for (const [id, text] of options) input.add(new Option(text ?? id, id));
    else input.maxLength = key === "name" ? 100 : 2000;
    input.value = value ?? "";
    input.addEventListener(options ? "change" : "input", () => {
      input.setCustomValidity("");
      set(input.value);
    });
    node.append(input);
    parent.append(node);
    return input;
  }
  function checkbox(parent, text, id, selected, change, locked = false) {
    const check = el("input"), label = el("label");
    check.type = "checkbox";
    check.checked = selected.includes(id);
    check.disabled = locked;
    check.value = id;
    check.addEventListener("change", () => {
      if (check.checked) selected.push(id);
      else selected.splice(selected.indexOf(id), 1);
      change();
    });
    label.append(check, el("span", text));
    parent.append(label);
  }
  const dialog = el("dialog", null, "setup");
  dialog.id = "setup-dialog";
  dialog.setAttribute("aria-labelledby","setup-title");
  document.getElementById("app").append(dialog);
  const notice = el("p"), body = stack();
  notice.setAttribute("role","status");
  notice.tabIndex = -1;
  dialog.append(notice, body);
  let current, call, poll, resume, suspended, dirty = false;
  function dismiss() {
    dirty = false;
    resume = undefined;
    dialog.close();
    body.replaceChildren();
    notice.textContent = "";
  }
  function cancel() {
    if (!call && (!dirty || window.confirm(t.discard))) dismiss();
  }
  dialog.addEventListener("cancel", e => { e.preventDefault(); cancel(); });
  dialog.addEventListener("input", () => { dirty = true; });
  window.addEventListener("beforeunload", e => {
    if (dirty && !sessionGuard.closed) { e.preventDefault(); e.returnValue = true; }
  });
  function paint(title, stages, index, contents, actions) {
    const heading = el("h2", title);
    heading.id = "setup-title";
    heading.tabIndex = -1;
    notice.textContent = "";
    body.replaceChildren(row(heading, button("cancel", cancel)));
    if (stages.length > 1) {
      const trail = el("ol", null, "setup-steps");
      for (const [n, key] of stages.entries()) {
        const step = el("li", (n + 1) + " · " + t[key]);
        if (n === index) step.setAttribute("aria-current","step");
        trail.append(step);
      }
      body.append(trail);
    }
    body.append(contents, group("setup-row setup-actions", ...actions));
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    heading.focus();
  }

  const project = id => current.projects.find(p => p.id === id);
  const scope = id => current.scopes.find(s => s.id === id);
  const offeringName = id => current.offerings.find(o => o.id === id)?.name ?? id;
  const newIds = pinned => current.scopes.filter(s => !project(s.id) && (!pinned || s.offerings.includes(pinned)))
    .map(s => s.id).sort((a,b) => Number(current.drafts.some(d => d.id === a)) - Number(current.drafts.some(d => d.id === b)));
  function sourceNote(source) {
    const pin = source.reference;
    return stack(facts([["source", pin ? line([pin.id,pin.path,pin.commit]) : t.document + " " + source.version]]),
      el("p", t.privateSource));
  }
  function team(box, draft, allowed, pinned) {
    const roles = stack();
    const members = draft.members ??= [];
    function render() {
      const people = allowed.members.filter(p => p.login !== draft.owner);
      roles.replaceChildren();
      if (people.length) roles.append(el("h3",t.members));
      const fields = group("setup-grid");
      for (const person of people) {
        const { login } = person;
        field(fields, "member-" + login, members.find(m => m.login === login)?.role, role => {
          const i = members.findIndex(m => m.login === login);
          if (i !== -1) members.splice(i,1);
          if (role) members.push({login,role});
        }, [["",t.skip], ...person.roles.map(r => [r,t[r]])], "@" + login);
      }
      if (people.length) roles.append(fields);
    }
    field(box,"owner",draft.owner,value => {
      draft.owner = value || undefined;
      const i = members.findIndex(m => m.login === value);
      if (i !== -1) members.splice(i,1);
      render();
    }, [["",t.choose],...allowed.owners.map(id => [id,"@" + id])]);
    box.append(roles,el("h3",t.offerings));
    render();
    const choices = current.offerings.filter(o => allowed.offerings.includes(o.id));
    if (!choices.length) return box.append(el("p",t.noOfferings));
    const list = el("div"), primary = el("div"), selected = draft.offerings ??= [];
    function primaryOptions() {
      primary.replaceChildren();
      if (selected.length < 2 || !selected.includes(draft.primary)) delete draft.primary;
      if (selected.length > 1) field(primary,"primary",draft.primary,id => draft.primary = id || undefined,
        [["",t.choose], ...selected.map(id => [id,offeringName(id)])]);
    }
    for (const o of choices) checkbox(list,o.name + " · " + o.id,o.id,selected,primaryOptions,o.id === pinned);
    primaryOptions();
    box.append(list,primary,el("p",t.defaults));
  }
  function repositories(box, draft, allowed) {
    const selected = draft.attach ??= [];
    const model = el("div");
    const refresh = () => {
      model.replaceChildren();
      if (draft.create || selected.length) field(model,"delivery",draft.delivery,value => draft.delivery = value || undefined,
        [["",t.choose], ...["service","component","non-service"].map(k => [k,t[k]])]);
      else delete draft.delivery;
    };
    if (allowed.attach.length) {
      const list = el("div");
      for (const repo of allowed.attach) checkbox(list,repo,repo,selected,refresh);
      box.append(el("h3",t.attach),el("p",t.preserve),el("p",t.needed),list);
    }
    if (allowed.create.length) field(box,"createRepo",draft.create,value => {
      draft.create = value || undefined;
      refresh();
    }, [["",t.noRepo],...allowed.create.map(repo => [repo])]);
    refresh();
    box.append(model);
  }

  function edit(draft, change, pinned) {
    const existing = project(draft.id), offering = draft.kind === "offering";
    const stages = offering ? ["offering","review"] : existing ? [change,"review"] : ["brief","access","repositories","review"];
    const title = t[change || (offering ? "register" : "create")];
    const save = () => request({action:"save",draft}, () => finish(t.saved));
    function advance(index) {
      resume = () => advance(index);
      const stage = stages[index], box = stack(), actions = [];
      const allowed = scope(draft.id);
      if (!index && !existing) {
        const ids = (offering ? current.offerIds : newIds(pinned)).filter(id => id === draft.id || !current.drafts.some(d => d.id === id));
        const identity = group("setup-grid");
        const idField = field(identity,"id",draft.id,id => {
          draft.id = id;
          for (const key of ["owner","members","offerings","primary","attach","create","delivery"]) delete draft[key];
          if (pinned) draft.offerings = [pinned];
        },ids.map(id => [id]));
        idField.disabled = ids.length === 1 || current.drafts.some(d => d.id === draft.id);
        field(identity,"name",draft.name,value => draft.name = value);
        box.append(identity,el("p",offering ? t.independent : t.private));
      }
      if (existing) box.append(el("strong",draft.name + " · " + draft.id));
      if (stage === "brief") {
        if (draft.source) box.append(sourceNote(draft.source));
        const fields = group("setup-grid"), brief = draft.brief ??= {};
        for (const key of briefKeys) field(fields,key,brief[key],value => brief[key] = value);
        box.append(fields);
      } else if (stage === "access") {
        if (allowed.owners.length === 1) draft.owner = allowed.owners[0];
        team(box,draft,allowed,pinned);
      } else if (stage === "switchPrimary") {
        box.append(el("p",t.defaults));
        field(box,"primary",draft.primary,id => draft.primary = id,existing.offerings.map(o => [o.id,o.name]));
      } else if (stage === "repositories" || stage === "attach") {
        if (!existing) box.append(el("p",t.later));
        repositories(box,draft,allowed);
      }
      if (index) actions.push(button("back", () => advance(index - 1)));
      if (!offering && !existing) actions.push(button("save",save));
      const last = index === stages.length - 2;
      actions.push(button(last ? "preview" : "next", () => {
        for (const input of box.querySelectorAll("input,textarea,select")) {
          if (input.value.trim()) continue;
          const id = input.id.slice(6);
          if (!["name","owner","delivery","primary",...briefKeys].includes(id)) continue;
          input.setCustomValidity(id === "primary" ? m.choosePrimary : id === "delivery" ? m.chooseDelivery : m.missing);
          input.reportValidity();
          return;
        }
        if (!last) return advance(index + 1);
        if (existing && !draft.create && !draft.attach?.length && draft.primary === existing.primary) {
          notice.textContent = m.change;
          notice.focus();
          return;
        }
        request({action:"preview",draft}, ({preview}) => {
          const controls = [button("back", () => advance(index))];
          if (!existing && !offering) controls.push(button("save",save));
          if (preview.approval && !preview.blockers.length)
            controls.push(button("confirm", () => request({action:"confirm",draft,approval:preview.approval},
              () => finish(t.submitted)), true));
          paint(t.review + " · " + draft.name,stages,index + 1,review(draft,preview),controls);
        });
      },true));
      paint(title,stages,index,box,actions);
    }
    advance(0);
  }

  function requirements(box, checks) {
    if (!checks.length) return;
    const details = el("details"), list = el("ul");
    const count = checks.filter(c => !c.verified).length;
    details.append(el("summary",t.evidence + " · " + t.outstanding + " " + count + "/" + checks.length));
    for (const c of checks) {
      const action = window.workspaceSecurity?.actionLabel(lang,c.action) ?? c.action;
      const result = c.verified ? t.verified : t.outstanding;
      const before = c.currentVerified == null ? "" : (c.currentVerified ? t.verified : t.outstanding) + " → ";
      list.append(el("li",line([action,c.id + " v" + c.revision,c.kind,...c.inherited.map(translate),before + result])));
    }
    details.append(list);
    box.append(details);
  }
  function policy(p) {
    const section = stack(el("h3",t.policy), facts([
      ["policy",line([translate(p.status),translate(p.reason),p.revision].filter(Boolean))], ["baseline",p.baselineRevision],
      ["assistance",routeText(lang,"assistance",p.assistance)],
    ]),el("p",m.assistanceOnly));
    if (p.blockers.length) section.append(el("p",t.blockers + " · " + line(p.blockers.map(translate)),"setup-alert"));
    requirements(section,p.checks);
    for (const r of p.repositories) {
      const box = group("setup-box setup-stack",el("strong",r.repo + (r.shared ? " · " + t.shared : "")),facts([
        ["current",routeText(lang,"engineering",r.current)],["proposed",routeText(lang,"engineering",r.proposed)],
        ["overrides",line(r.overrides.map(translate))],["constraints",line(r.constraints)],
      ]));
      if (r.reasons.length) box.append(el("p",line(r.reasons.map(translate))));
      requirements(box,r.checks);
      section.append(box);
    }
    return section;
  }
  function briefing(brief) {
    return facts(briefKeys.map(k => [k,brief[k]]));
  }
  function review(d, p) {
    const contents = stack(facts([["id",d.id], ["owner",d.owner], ["delivery",d.delivery && t[d.delivery]],
      ["offerings",d.offerings && line(d.offerings.map(offeringName))],["primary",d.primary && offeringName(d.primary)]]));
    if (d.source) contents.append(sourceNote(d.source));
    if (d.brief) contents.append(el("h3",t.brief),briefing(d.brief));
    if (d.kind === "project") {
      const classification = !project(d.id) && scope(d.id).facts;
      if (classification) contents.append(el("p",m.fixed),facts([
        ["classification",translate(classification.kind)],["data",translate(classification.data)],
        ["production",classification.production ? t.yes : t.no],
        ["customer-obligations",classification.customerObligations ? t.yes : t.no],
        ["profile-required",classification.requiresProfile ? t.yes : t.no],
      ]));
      if (p.access.length) contents.append(el("h3",m.accessReview),
        facts(p.access.map(a => ["@" + a.login + " · " + t[a.role],line(a.repositories)])));
      for (const s of p.shared) contents.append(el("h3",s.repo + " · " + t.shared),facts([["gained",s.gained],["lostAccess",s.lost]]));
      contents.append(policy(p.policy));
      if (p.attach.length) contents.append(el("h3",t.attach),el("p",t.preserve));
      for (const r of p.attach) contents.append(inspection(r));
      if (p.create) contents.append(plan(d.create,p.create));
      if (p.blockers.includes("automatic-pending")) contents.append(el("p",m.startExperiment));
      if (!d.attach?.length && !d.create && !project(d.id)) contents.append(el("p",m.registeredOnly));
    } else contents.append(el("p",t.independent));
    if (p.blockers.length) contents.append(el("p",line(p.blockers.map(translate)),"setup-alert"));
    contents.append(facts([["steps",line(p.steps.map(translate))]]));
    return contents;
  }

  function inspection(r) {
    const visibility = r.visibility === "private" ? m.privateRepo : t[r.visibility];
    const c = r.configuration;
    const operating = {operated:t.service,delivered:t.component,none:t["non-service"]};
    return group("setup-box setup-stack",el("strong",r.repo),facts([
      ["visibility",visibility],["branch",r.defaultBranch],["registered",r.registered ? t.yes : t.no],
      ["operating",c && operating[c.mode]],["language",c?.language],["environments",c && line(c.environments)],
      ["configuredChecks",c && (c.checks ? t.yes : t.no)],["previews",c?.preview == null ? null : c.preview ? t.yes : t.no],
      ["paused",r.paused ? t.yes : t.no],["permissions",m.verifiedAccess],["files",line(r.files)],["current",r.revision],
    ]),el("p",m.noChanges));
  }
  function plan(repo, r) {
    return group("setup-box setup-stack",el("h3",t.createRepo + " · " + repo),facts([
      ["owner",repo.split("/")[0]],["visibility",m.privateRepo],["template",r.template],["language",r.language],
      ["environments",line(r.environments)],["credentials",line(r.credentials)],["files",line(r.files)],
      ["prerequisites",r.prerequisites.join("\n")],
    ]));
  }
  function link(text, path) {
    const node = el("a",text);
    node.href = path;
    return node;
  }
  function reviewLink(path) {
    if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/.test(path)) return el("span",t.unavailable);
    const node = link(t.files + " · " + path.slice("https://github.com/".length),path);
    node.rel = "noreferrer";
    return node;
  }
  function projectFiles(box, settings) {
    for (const { repo, delivery, revision, files } of settings) {
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[a-f0-9]{40}$/.test(revision)) continue;
      box.append(el("h3",repo + " · " + t[delivery]));
      const list = el("ul");
      for (const path of files) {
        if (!/^[\w./-]+$/.test(path) || path.includes("..")) continue;
        const file = link(path,"https://github.com/" + repo + "/blob/" + revision + "/" + path);
        file.rel = "noreferrer";
        const item = el("li");
        item.append(file);
        list.append(item);
      }
      if (list.children.length) box.append(list);
    }
  }
  function overview(card,p) {
    const details = el("details"), box = stack();
    const allowed = scope(p.id), controls = row();
    const change = key => edit({kind:"project",id:p.id,name:p.name,primary:p.primary},key);
    if (allowed) {
      if (allowed.create.length || allowed.attach.length) controls.append(button("configure", () => change("attach")));
      if (p.offerings.length > 1) controls.append(button("switchPrimary", () => change("switchPrimary")));
    }
    if (controls.children.length) box.append(controls);
    if (p.brief) box.append(el("h3",t.brief),facts([["owner",p.owner]]),briefing(p.brief));
    if (p.policy) box.append(policy(p.policy));
    projectFiles(box,p.settings);
    for (const file of p.files) box.append(reviewLink(file.pullRequest));
    const href = view => "/workspace?" + new URLSearchParams({view,project:p.id});
    const contexts = stack(el("h3",t.context));
    if (p.offerings.length) for (const o of p.offerings)
      contexts.append(link(o.name,href("context") + "#offering-" + encodeURIComponent(o.id)));
    else contexts.append(link(t.context,href("context")));
    box.append(contexts,el("h3",t.spec),el("p",m.nextWork),link(t.work,href("work")));
    details.append(el("summary",t.setup),box);
    const mount = card.querySelector(".setup-project") ?? el("div",null,"setup setup-project");
    details.open = !!mount.querySelector("details[open]");
    mount.replaceChildren(details);
    card.querySelector(".deliveries").before(mount);
  }
  function receipt(r) {
    const box = group("setup-box setup-stack",el("strong",r.target + " · " + translate(r.state)));
    box.dataset.state = r.state;
    if (r.reason) box.append(el("p",r.reason === "admission" ? m.refreshFailed : translate(r.reason),"setup-alert"));
    const actor = r.state === "queued" ? m.host : r.retry ? "@" + r.actor : m.operator;
    box.append(facts([["completed",line(r.steps.map(translate))],["actor",r.state !== "complete" ? actor : null]]));
    if (r.pullRequest) box.append(reviewLink(r.pullRequest));
    if (r.retry) box.append(button("retry", () => request({action:"retry",id:r.id}, () => finish(t.submitted))));
    return box;
  }
  function begin(source,pinned) {
    const id = newIds(pinned)[0];
    if (!id) return paint(t.create,[],0,el("p",m.unavailableScope),[button("close",dismiss)]);
    const saved = current.drafts.find(d => d.id === id);
    const draft = saved ? structuredClone(saved) : {kind:"project",id,name:""};
    if (source) {
      draft.source = source;
      if (pinned && !draft.offerings?.includes(pinned)) {
        (draft.offerings ??= []).push(pinned);
        if (draft.offerings.length > 1) delete draft.primary;
      }
    }
    edit(draft,undefined,pinned);
  }
  function catalogue(message) {
    if (!panel) return;
    const nodes = stack();
    const newProject = newIds().length, newOffering = current.offerIds.length;
    if (newProject || newOffering) {
      const menu = row(), trigger = button("new", () => {
        menu.hidden = !menu.hidden;
        trigger.setAttribute("aria-expanded",String(!menu.hidden));
      }, true);
      menu.hidden = true;
      trigger.setAttribute("aria-expanded","false");
      if (newProject) menu.append(button("project", () => begin()));
      if (newOffering) menu.append(button("offering", () => edit({kind:"offering",id:current.offerIds[0],name:""})));
      nodes.append(row(trigger,menu));
    }
    if (message) {
      const status = el("p",message);
      status.setAttribute("role","status");
      status.tabIndex = -1;
      nodes.append(status);
    }
    for (const draft of current.drafts) {
      const title = t.draft + " · " + (draft.name || draft.id);
      nodes.append(row(el("strong",title),button("resume", () => edit(structuredClone(draft)))));
    }
    if (current.requests.length) {
      nodes.append(row(el("h2",t.status),button("reload", () => refresh())));
      const history = el("details");
      history.append(el("summary",t.history));
      for (const r of [...current.requests].reverse())
        (r.state !== "complete" || r === current.requests.at(-1) ? nodes : history).append(receipt(r));
      if (history.children.length > 1) nodes.append(history);
    }
    panel.replaceChildren();
    if (nodes.children.length) panel.append(nodes);
    for (const card of document.querySelectorAll("article[data-project]")) {
      const p = project(card.dataset.project);
      if (p) overview(card,p);
    }
    panel.querySelector("[role=status]")?.focus();
  }

  function finish(message) {
    dirty = false;
    if (panel) {
      dismiss();
      refresh(message);
    } else paint(t.setup,[],0,el("p",message),[button("close",dismiss),link(m.projects,"/workspace?view=projects")]);
  }
  function refresh(message = "", attempts = 0) {
    request(null, data => {
      current = data;
      catalogue(message);
      if (suspended) {
        const saved = suspended;
        suspended = undefined;
        if (saved.grant === grant(data)) {
          dirty = saved.dirty;
          return saved.resume();
        }
      }
      // Initial ticks can be quick on a test host. Back off over several
      // normal runner cycles. The explicit refresh only reads the receipt.
      if (data.requests.some(r => r.state === "queued") && attempts < 30)
        poll = setTimeout(() => { if (!dialog.open) refresh("",attempts + 1); }, Math.min(10000,1200 * (attempts + 1)));
    });
  }
  function purge() {
    clearTimeout(poll);
    call?.abort();
    current = call = undefined;
    dismiss();
    panel?.replaceChildren();
    for (const box of document.querySelectorAll(".setup-project")) box.remove();
  }
  async function request(change, done) {
    if (call || sessionGuard.closed || document.hidden) return;
    clearTimeout(poll);
    const controller = call = new AbortController();
    const live = () => call === controller && !sessionGuard.closed;
    const mutation = change && change.action !== "preview";
    if (dialog.open) {
      notice.textContent = mutation ? t.saving : t.loading;
      body.inert = true;
    }
    if (panel) panel.inert = true;
    try {
      const options = {cache:"no-store",redirect:"manual",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(60000)])};
      if (change) Object.assign(options,{method:"POST",body:JSON.stringify({revision,...change}),
        headers:{"content-type":"application/json","x-csrf-token":current.token}});
      const response = await fetch("/workspace/setup",options);
      if (!live()) return;
      if (response.type === "opaqueredirect" || [401,403].includes(response.status)) return sessionGuard.restart();
      if (dialog.open && [400,412].includes(response.status)) {
        notice.textContent = response.status === 412 ? t.stale : t.invalid;
        const old = body.querySelector('[data-setup="confirm"]');
        if (old) old.disabled = true;
        notice.focus();
        return;
      }
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!live()) return;
      if (data.login !== login) return sessionGuard.restart();
      if (data.revision !== revision) { purge(); return location.reload(); }
      body.inert = false;
      call = undefined;
      done(data);
    } catch {
      if (sessionGuard.closed || controller.signal.aborted || call && call !== controller) return;
      call = undefined;
      if (mutation) return finish(t.lost);
      if (dialog.open && change) {
        notice.textContent = t.failed;
        notice.focus();
        return;
      }
      purge();
      if (panel) panel.append(row(el("p",t.failed),button("reload", () => refresh())));
      else paint(t.setup,[],0,el("p",t.failed),[button("close",dismiss)]);
    } finally {
      if (live()) call = undefined;
      if (!call) {
        body.inert = false;
        if (panel) panel.inert = false;
      }
    }
  }
  // Keep unfinished fields only in memory while the session is unavailable.
  // Return to the editable step, never to a previous confirmation.
  const grant = data => JSON.stringify([data.scopes,data.offerings,data.offerIds,data.drafts,data.requests]);
  window.addEventListener("session-unavailable", () => {
    if (resume && current) suspended = {resume,dirty,grant:grant(current)};
    purge();
  });
  window.addEventListener("session-ended", () => { suspended = undefined; purge(); });
  window.addEventListener("session-validated", () => {
    if ((panel || suspended) && !call && !dialog.open && !current) refresh();
  });
  if (panel) refresh();
  else window.workspaceSetup = {
    start: (read,pinned) => button("start", () => {
      const source = read();
      request(null, data => { current = data; begin(source,pinned); });
    }),
  };
})();
`;
