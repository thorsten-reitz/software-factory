import { FEATURE_CONTROLS_CSS, FEATURE_CONTROLS_JS } from "./workspace-feature-controls-view.ts";

const copy = {
  en: {
    title: "Feature specification", repositories: "Choose a repository", drafts: "Private drafts", create: "New specification",
    delivery: "Planned delivery", none: "No delivery", save: "Save private draft", preview: "Preview changes",
    refresh: "Refresh status", saved: "Saved version", close: "Close", cancel: "Cancel", back: "All specifications",
    loading: "Checking access and current revisions…", denied: "Access or source unavailable. Reopen the project to check access.",
    stale: "The source, permissions or saved revision changed. Reload and check again.",
    failed: "Result unknown. Check the saved version before trying again.", invalid: "Check the fields, size and sensitive content.",
    projectLanguage: "Write in the repository language. Use one entry per line.", order: "Possible build order",
    graph: "Feature index", empty: "No features yet.", private: "Private context · kept out of both files and the issue",
    review: "Specification PR", created: "Awaiting human review and merge", rejected: "Proposal declined. Review the draft.",
    merged: "Merged", changed: "The reviewed file changed. Check the repository before continuing.",
    requested: "Requested", pending: "Awaiting observation", confirmed: "Issue confirmed", conflict: "Conflicting results",
    owner: "Feature owner", runner: "Factory runner", operator: "Factory operator", clarification: "Answer the clarification",
    check: "Check default branch", before: "Current index", after: "Proposed index", findings: "Check results",
    ready: "Ready", blocked: "Blocked", question: "Decision needed", human: "Human prerequisite",
    waiting: "Waiting on a factory issue", planned: "Planned", specified: "Specified", privateMatch: "Remove private material before sharing.",
    publish: "Request review", approve: "I checked both files for disclosure and verified who has access to this repository.",
    validate: "Handover preview", handover: "Factory handover", confirm: "Confirm handover", issue: "Outgoing issue",
    disclosure: "Disclosure review", clear: "No automatic flags. Check for sensitive information and internal attribution.",
    policy: "Policy revision", scope: "Scope", audience: "Audience", required: "Review required", verified: "Verified",
    unavailable: "Unavailable", held: "On hold", supervised: "Supervised", legacy: "Legacy", next: "Next",
    test: "Disposable test project · simulated PR and issue", mode: "Existing engineering route",
    locked: "Keep the draft. Review the findings and required approvals before proceeding.",
    hold: "Handover held. No runnable issue or label will be created. Check prerequisites or contact the operator.",
    warning: "The label makes the issue actionable immediately. The runner reserves the supervised route before publication.",
    saveAgain: "The branch moved. Review the index and save against the new revision.",
    fields: {
      id:"Feature ID", title:"Feature title", story:"User story", scope:"Scope", exclusions:"Out of scope",
      criteria:"Acceptance criteria", edges:"Edge cases", security:"Security requirements", inputs:"Named inputs",
      outputs:"Named outputs", decisions:"Public product decisions", dependencies:"Dependencies (PROJ IDs)",
      questions:"Open questions", prerequisites:"Human prerequisites ([x] if met)", limits:"Load and limits",
      constraints:"Technical constraints", costs:"Accepted cost drivers",
    },
  },
  de: {
    title: "Feature-Spezifikation", repositories: "Repository auswählen", drafts: "Private Entwürfe", create: "Neue Spezifikation",
    delivery: "Geplante Lieferung", none: "Keine Lieferung", save: "Entwurf privat speichern", preview: "Änderungen prüfen",
    refresh: "Status aktualisieren", saved: "Gespeicherte Version", close: "Schließen", cancel: "Abbrechen", back: "Alle Spezifikationen",
    loading: "Zugriff und Versionen werden geprüft…", denied: "Zugriff oder Quelle fehlt. Öffne das Projekt erneut.",
    stale: "Quelle, Zugriff oder Version geändert. Lade den Stand neu und prüfe ihn erneut.",
    failed: "Ergebnis unklar. Prüfe zuerst die gespeicherte Version.", invalid: "Prüfe Felder, Länge und sensible Inhalte.",
    projectLanguage: "Schreibe in der Sprache des Repositorys. Pro Zeile ein Eintrag.", order: "Mögliche Reihenfolge",
    graph: "Feature-Verzeichnis", empty: "Noch keine Features.", private: "Privater Kontext · bleibt außerhalb der Dateien und des Issues",
    review: "Spezifikations-PR", created: "Warte auf menschliche Prüfung und Merge", rejected: "Vorschlag abgelehnt. Prüfe den Entwurf.",
    merged: "Übernommen", changed: "Die geprüfte Datei wurde geändert. Prüfe zuerst das Repository.",
    requested: "Angefordert", pending: "Bestätigung ausstehend", confirmed: "Issue bestätigt", conflict: "Widersprüchliche Ergebnisse",
    owner: "Feature-Verantwortliche", runner: "Factory-Runner", operator: "Factory-Betrieb", clarification: "Rückfrage beantworten",
    check: "Standard-Branch prüfen", before: "Aktuelles Verzeichnis", after: "Neues Verzeichnis", findings: "Prüfergebnis",
    ready: "Bereit", blocked: "Blockiert", question: "Entscheidung offen", human: "Manuelle Voraussetzung",
    waiting: "Wartet auf ein Factory-Issue", planned: "Geplant", specified: "Spezifiziert", privateMatch: "Entferne vor der Freigabe private Inhalte.",
    publish: "Review anfordern", approve: "Ich habe beide Dateien auf vertrauliche Inhalte und den Leserkreis des Repositorys geprüft.",
    validate: "Übergabe prüfen", handover: "Übergabe an die Factory", confirm: "Übergabe bestätigen", issue: "Ausgehendes Issue",
    disclosure: "Prüfung der Weitergabe", clear: "Keine automatischen Hinweise. Prüfe sensible Angaben und interne Verweise.",
    policy: "Richtlinienversion", scope: "Geltungsbereich", audience: "Empfänger", required: "Prüfung erforderlich", verified: "Geprüft",
    unavailable: "Nicht verfügbar", held: "Zurückgestellt", supervised: "Beaufsichtigt", legacy: "Legacy", next: "Nächster Schritt",
    test: "Temporäres Testprojekt · simuliertes PR und Issue", mode: "Bestehender Ausführungsweg",
    locked: "Der Entwurf bleibt erhalten. Prüfe die Ergebnisse und erforderlichen Freigaben.",
    hold: "Übergabe gestoppt. Kein ausführbares Issue oder Label. Prüfe die Voraussetzungen oder kontaktiere den Betrieb.",
    warning: "Das Label löst die Bearbeitung sofort aus. Der Runner reserviert vorab die beaufsichtigte Ausführung.",
    saveAgain: "Der Branch hat sich geändert. Prüfe das Verzeichnis und speichere auf dem neuen Stand.",
    fields: {
      id:"Feature-ID", title:"Titel", story:"User Story", scope:"Umfang", exclusions:"Ausgeschlossen",
      criteria:"Akzeptanzkriterien", edges:"Grenzfälle", security:"Sicherheitsanforderungen", inputs:"Benannte Eingaben",
      outputs:"Benannte Ausgaben", decisions:"Öffentliche Produktentscheidungen", dependencies:"Abhängigkeiten (PROJ-IDs)",
      questions:"Offene Fragen", prerequisites:"Manuelle Voraussetzungen ([x] wenn erfüllt)", limits:"Last und Grenzen",
      constraints:"Technische Vorgaben", costs:"Akzeptierte Kostentreiber",
    },
  },
};

export const FEATURE_CSS = `
#feature {width:min(52rem,96vw); max-width:96vw; max-height:94dvh; border:1px solid var(--line);
  background:var(--tile); color:var(--fg); padding:clamp(.85rem,3vw,1.7rem); border-radius:.9rem; overflow-wrap:anywhere}
#feature::backdrop {background:rgb(8 18 35 / .7)}
#feature :is(h2,h3,p,pre) {margin:.35rem 0 .7rem}
#feature h2 {font-size:1.25rem}
#feature .feature-row {display:flex; flex-wrap:wrap; gap:.65rem; align-items:center; margin:.6rem 0}
#feature :is(label,summary) {display:block; font-weight:600; margin-block:.6rem}
#feature summary {display:list-item; cursor:pointer}
#feature :is(select,textarea,input:not([type=checkbox])) {display:block; width:100%; min-width:0; font:inherit; font-weight:400;
  color:inherit; padding:.45rem; border-radius:.35rem; border:1px solid var(--muted); background:var(--ground); resize:vertical}
#feature :is(pre,aside) {white-space:pre-wrap; overflow-wrap:anywhere; padding:.75rem; background:var(--ground); border-inline-start:.2rem solid var(--accent)}
#feature :is(code,pre) {font: .88rem/1.5 ui-monospace,monospace}
#feature button,[data-feature-project] {max-width:100%; white-space:normal; overflow-wrap:anywhere; font:inherit;
  color:var(--accent); background:var(--tile); border:1px solid var(--accent); border-radius:.45rem; padding:.4rem .65rem; cursor:pointer}
#feature button:disabled {color:var(--muted); background:var(--ground); border-color:var(--line); cursor:default}
#feature .primary {color:var(--tile); background:var(--accent)}
#feature [hidden] {display:none}
#feature :focus-visible {scroll-margin-block:1rem}
${FEATURE_CONTROLS_CSS}
`;

export const FEATURE_JS = String.raw`
(() => {
  const lang = document.documentElement.lang, t = ${JSON.stringify(copy)}[lang];
  const projects = JSON.parse(document.currentScript.dataset.projects);
  const {login, revision, history:scope} = document.body.dataset;
  const el = (tag,text) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    return n;
  };
  function button(key,click,text = t[key],primary = false) {
    const b = el("button",text);
    b.type = "button"; b.dataset.feature = key;
    if (primary) b.className = "primary";
    b.onclick = click;
    return b;
  }
  function row(...nodes) {
    const r = el("div");
    r.className = "feature-row"; r.append(...nodes);
    return r;
  }
  function labelled(key, field) {
    const label = el("label",t.fields[key] || t[key]);
    field.name = key;
    label.append(field);
    return label;
  }
  const dialog = el("dialog"), heading = el("h2"), status = el("p"), panel = el("div");
  dialog.id = "feature"; dialog.setAttribute("aria-labelledby","feature-title");
  heading.id = "feature-title"; heading.tabIndex = -1;
  status.setAttribute("role","status");
  dialog.append(row(heading,button("close",() => end(true))),status,panel);
  document.getElementById("app").append(dialog);
  let pending, token, slot, project, origin, delivery, catalogue, current, suspended, id;
  const saved = () => history.state?.scope === scope && history.state.feature;
  function remember(feature) {
    try { history.replaceState({...history.state,scope,feature}, ""); } catch {}
  }
  function end(clear) {
    if (clear) remember(undefined);
    pending?.abort();
    pending = token = slot = project = origin = delivery = catalogue = current = id = undefined;
    panel.replaceChildren();
    heading.textContent = status.textContent = "";
    dialog.close();
  }
  dialog.oncancel = e => { e.preventDefault(); end(true); };
  function page(title,...nodes) {
    heading.textContent = title;
    status.textContent = "";
    panel.replaceChildren(...nodes);
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    heading.focus({preventScroll:true});
  }
  function info(data) {
    const n = el("div");
    if (data.recording) n.append(el("strong",t.test));
    n.append(el("p",[data.project,data.repo,data.branch,data.language.toUpperCase()].join(" · ")),el("code",data.head));
    return n;
  }
  function request(action,body,done) {
    if (pending || sessionGuard.closed || document.hidden) return;
    const call = pending = new AbortController();
    const live = () => pending === call && !sessionGuard.closed;
    const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.any([call.signal,AbortSignal.timeout(30000)])};
    if (action) Object.assign(options,{method:"POST",headers:{"content-type":"application/json","x-csrf-token":token},
      body:JSON.stringify({action,revision,slot,...body})});
    panel.inert = true; status.textContent = t.loading;
    fetch("/workspace/features",options).then(async response => {
      const data = await response.json();
      if (!response.ok) throw Error(data.error);
      if (!live()) return;
      if (data.login !== login || data.revision !== revision) return sessionGuard.restart();
      panel.inert = false; pending = undefined;
      done(data);
    }).catch(error => {
      if (!live()) return;
      pending = undefined; panel.inert = false;
      if (error.message === "invalid" && action === "save") {
        status.textContent = t.invalid; status.scrollIntoView(); return;
      }
      const denied = ["denied","not-found"].includes(error.message);
      const retry = () => id && slot ? open(id) : start(project,delivery,origin);
      page(t.title,el("p",denied ? t.denied : error.message === "stale" ? t.stale : t.failed),
        row(button("refresh",retry),button("back",() => start(project))));
    });
  }
  function start(projectId,preset,pointer,restore) {
    end(false); panel.inert = false;
    project = projectId; origin = pointer; delivery = preset;
    page(t.title);
    request(null,null,data => {
      token = data.token;
      if (restore) {
        const target = data.targets.find(item => item.slot === restore.slot);
        if (!target) return page(t.title,el("p",t.denied));
        project = target.project; slot = target.slot;
        return open(restore.id);
      }
      const targets = data.targets.filter(item => item.project === project);
      page(t.repositories,...targets.map(item => row(button("repo",() => {
        slot = item.slot; list();
      },item.name + " · " + item.repo))));
      if (!targets.length) panel.append(el("p",t.denied));
    });
  }
  function graph(data) {
    const {features,order,findings} = data.catalogue, box = el("div");
    box.append(el("h3",t.graph),el("p",t.mode + " · " + (t[data.route?.mode] || t.unavailable)));
    if (!features.length) box.append(el("p",t.empty));
    for (const f of features) {
      const item = el("details");
      item.append(el("summary",[f.id,f.title,t[f.state],f.issue && "#" + f.issue].filter(Boolean).join(" · ")));
      for (const key of ["inputs","outputs","dependencies"])
        item.append(el("p",t.fields[key] + " · " + (f[key].join(", ") || "—")));
      box.append(item);
    }
    for (const f of findings) box.append(el("p",f.feature + " · " + f.detail));
    if (order.length) box.append(el("p",t.order + " · " + order.join(" → ")));
    return box;
  }
  function list() {
    current = id = undefined; remember(undefined);
    request("catalogue",{origin},data => {
      catalogue = data;
      page(t.title,info(data),row(button("create",() => {
        id = crypto.randomUUID();
        edit({...data,draft:{form:data.blank,base:data.head,delivery},version:0});
      },t.create,true)),el("h3",t.drafts));
      for (const d of data.drafts) panel.append(row(button("open",() => open(d.id),
        (d.title || "#" + d.id.slice(0,8)) + " · v" + d.version + " · " + new Date(d.at).toLocaleString(lang))));
      panel.append(graph(data));
    });
  }
  function open(key) {
    id = key;
    request("open",{id},data => {
      origin = undefined;
      edit(data);
    });
  }
  function note(data) {
    const box = el("aside");
    if (!data.note) { box.hidden = true; return box; }
    const {decision,example,references} = data.note;
    box.append(el("strong",t.private),el("p",decision),el("p",example));
    for (const ref of references) box.append(el("p",ref.path + " @ " + ref.commit +
      (ref.start == null ? "" : " [" + ref.start + ", " + ref.end + ")")));
    return box;
  }
  const identity = () => ({id,version:current.version,head:current.head});
${FEATURE_CONTROLS_JS}
  function edit(data) {
    current = catalogue = data;
    const {version,draft,review,merged,status:state} = data;
    const active = state && !["none","stale"].includes(state.state);
    const frozen = active || ["requested","created"].includes(review?.status);
    page(t.title,info(data),row(button("back",list)));
    if (version) {
      panel.append(el("strong",t.saved + " · " + version),row(button("refresh",() => open(id))));
      remember({slot,id});
    }
    if (review) {
      const result = el("p",t.review + " · " + t[review.status]);
      result.dataset.review = review.status;
      if (review.url && !data.recording) {
        const link = el("a",t.review);
        link.href = review.url; link.target = "_blank"; link.rel = "noreferrer";
        result.append(" ",link);
      }
      panel.append(result);
      if (review.status === "merged" && !merged) panel.append(el("p",t.changed));
    }
    if (state && state.state !== "none") {
      const result = el("p",t.handover + " · " + t[state.state] + " · " + t.next + " · " + t[state.next]);
      result.dataset.handover = state.state;
      result.dataset.next = state.next;
      if (state.issue && data.ref) {
        const link = el("a",state.issue.repo + " #" + state.issue.number);
        link.href = "/workspace?item=" + encodeURIComponent(data.ref);
        result.append(" ",link);
      }
      panel.append(result);
    }
    const action = merged ? button("check",() => request("validate",identity(),handover),t.check,true)
      : button("preview",() => request("preview",identity(),proposal),t.preview,true);
    if (version && !frozen && (merged || draft.base === data.head)) panel.append(row(action));
    if (!review && draft.base !== data.head) panel.append(el("p",t.saveAgain));
    const assessment = data.inventory && impact(data.inventory,!active);
    if (assessment) panel.append(assessment);
    const form = el("div"), plan = el("select");
    plan.add(new Option(t.none,""));
    for (const d of catalogue.deliveries) plan.add(new Option(d.name,d.id));
    plan.value = draft.delivery || "";
    plan.disabled = frozen;
    form.append(labelled("delivery",plan),el("p",t.projectLanguage + " · " + data.language.toUpperCase()));
    const fields = {};
    for (const key of Object.keys(t.fields)) {
      const input = fields[key] = el(["title","id"].includes(key) ? "input" : "textarea");
      input.value = draft.form[key] || "";
      input.readOnly = frozen || key === "id" && !!(draft.existing || merged);
      if (key === "criteria" || key === "edges") input.placeholder = data.language === "de"
        ? "Angenommen … wenn … dann …" : "Given … when … then …";
      form.append(labelled(key,input));
    }
    form.oninput = () => {
      if (action.disabled) return;
      action.disabled = true;
      if (assessment) {
        assessment.dataset.impact = "stale";
        const offset = form.getBoundingClientRect().top;
        assessment.replaceChildren(el("p",impactLabels.stale));
        dialog.scrollTop += form.getBoundingClientRect().top - offset;
      }
    };
    form.onchange = form.oninput;
    panel.append(note(data),form);
    if (!frozen) panel.append(row(button("save",() => {
      const values = Object.fromEntries(Object.entries(fields).map(([key,input]) => [key,input.value]));
      request("save",{...identity(),form:values,delivery:plan.value || undefined,origin:version ? undefined : origin},
        saved => { origin = undefined; edit(saved); });
    },t.save,true)));
    panel.append(graph(catalogue));
  }
  dialog.addEventListener("keydown",e => {
    const save = panel.querySelector(e.target.closest(".feature-impact") ?
      "[data-feature=classify]" : "[data-feature=save]");
    if (save && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault(); e.stopPropagation(); save.click();
    }
  });
  function results(data) {
    const r = data.report, summary = el("h3",t.findings + " · " + t[r.state]);
    summary.dataset.check = r.state;
    panel.append(summary,el("code",data.path));
    for (const f of r.findings) panel.append(el("p",[f.feature,t[f.state],"§" + f.rule,f.detail].join(" · ")));
    for (const d of r.dependencies) panel.append(el("p",[d.id,t[d.state],d.issue && "#" + d.issue].filter(Boolean).join(" · ")));
    for (const p of r.prerequisites) panel.append(el("p",(p.done ? "[x] " : "[ ] ") + p.text));
    panel.append(el("h3",t.disclosure),el("p",data.privateMatch ? t.privateMatch : r.disclosure.join("\n") || t.clear));
  }
  function approvals(data,manual) {
    if (!data) return;
    for (const [label,value] of [[t.audience,data.audience],[t.policy,data.policyRevision],[t.scope,data.scope]])
      if (value) panel.append(el("p",label + " · " + value));
    for (const a of data.approvals) panel.append(el("p",[a.action,a.measure,
      !manual && a.verified ? t.verified : t.required].join(" · ")));
  }
  const cancel = () => button("cancel",() => open(id));
  function proposal(data) {
    page(t.preview,info(data),cancel());
    panel.append(impact(data.inventory));
    results(data);
    const before = el("details");
    before.append(el("summary",t.before),el("pre",data.before));
    panel.append(el("h3",data.path),el("pre",data.spec),el("h3",t.after + " · features/INDEX.md"),
      before,el("pre",data.index));
    approvals(data.policy,true);
    if (!data.confirmation) return panel.append(el("p",t.locked));
    const approve = el("input");
    approve.type = "checkbox";
    const publish = button("publish",() => {
      if (approve.checked) request("publish",{...identity(),approvedAt:data.approvedAt,confirmation:data.confirmation,
        approveDisclosure:true},() => open(id));
    },t.publish,true);
    publish.disabled = true; approve.onchange = () => { publish.disabled = !approve.checked; };
    const label = el("label");
    label.append(approve," ",t.approve);
    panel.append(label,row(publish));
  }
  function handover(data) {
    const h = data.handover;
    page(t.validate,info(data),cancel(),el("p",t.delivery + " · " + (data.delivery ?
      data.delivery.name + " · " + data.delivery.id + " · v" + data.delivery.revision : t.none)));
    panel.append(impact(data.inventory));
    results(data);
    panel.append(el("h3",t.issue + " · " + data.label),el("strong",data.issue.title),el("pre",data.issue.body),
      el("h3",t.handover + " · " + (t[h?.route] || t.held)));
    if (h) panel.append(el("p",[t[h.reason] || h.reason,...h.pending,h.producer].filter(Boolean).join(" · ")));
    approvals(h,false);
    if (!h?.confirmation) return panel.append(el("p",t.hold));
    panel.append(el("p",t.warning),row(button("confirm",() =>
      request("confirm",{...identity(),confirmation:h.confirmation},() => open(id)),t.confirm,true)));
  }

  window.workspaceFeatures = {start,available:project => projects.includes(project)};
  for (const b of document.querySelectorAll("[data-feature-project]"))
    b.onclick = () => start(b.dataset.featureProject);
  window.addEventListener("session-ended",() => { suspended = undefined; end(false); });
  window.addEventListener("session-unavailable",() => {
    if (dialog.open) { suspended = saved(); end(false); }
  });
  window.addEventListener("session-validated",() => {
    if (suspended) { start(undefined,undefined,undefined,suspended); suspended = undefined; }
  });
  if (saved()) start(undefined,undefined,undefined,saved());
})();
`;
