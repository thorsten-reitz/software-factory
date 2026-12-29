import { CONTRIBUTION_CSS, CONTRIBUTION_JS } from "./workspace-contribution-view.ts";
import { SESSION_VIEW_CSS, SESSION_VIEW_JS } from "./workspace-session-view.ts";
import { ASSESSMENT_CSS, ASSESSMENT_JS } from "./workspace-assessment-view.ts";

// The project catalogue already knows the permitted projects and offerings.
// Only list rows are fetched up front. An opened plan and its revisions are
// held in the current dialog, never in the bookmark or browser storage.
const labels = {
  en: {
    empty: "No deliveries planned.", create: "Plan a delivery", edit: "Edit plan", reopen: "Reopen",
    close: "Close", cancel: "Cancel", save: "Save plan", saved: "Plan saved.", saving: "Saving plan…",
    loading: "Loading delivery…", missing: "This delivery is unavailable or outside your access.",
    unavailable: "Could not load deliveries.", retry: "Try again", uncertain: "Save unconfirmed. Retry this request to check whether it was saved.",
    invalid: "Check the plan, owner and all completion criteria.", collision: "The request was used for a different change. Reload the plan.",
    replayed: "Already saved. Showing the latest revision.", current: "Latest plan", draft: "Your draft",
    conflict: "Another change was saved first. Compare both versions before editing the latest plan.",
    rebase: "Review my edits on the latest plan", discard: "Use latest plan", required: "Enter a value.",
    name: "Name", owner: "Delivery owner", choose: "Select a project member", kind: "Type",
    release: "Release", outcome: "Outcome", version: "Release identifier or version", result: "Observable result",
    criteria: "Completion criteria", criterion: "Criterion", human: "Requires a human decision",
    remove: "Remove", add: "Add criterion", history: "Earlier revisions", revision: "Revision",
    completed: "Completed", assessment: "Assessment", assessed: "Last assessed", inspect: "Check assessment",
    staleReopen: "The plan or evidence changed. Review the current assessment before reopening.",
    evidence: "Release evidence is unconfirmed in the plan. Open Assessment for the latest checks.", reset: "Changing the target or criteria starts a new assessment.",
    again: "Reopening starts a new assessment and keeps the previous revisions.",
  },
  de: {
    empty: "Noch keine Lieferungen geplant.", create: "Lieferung planen", edit: "Plan bearbeiten", reopen: "Wieder öffnen",
    close: "Schließen", cancel: "Abbrechen", save: "Plan speichern", saved: "Plan gespeichert.", saving: "Plan wird gespeichert…",
    loading: "Lieferung wird geladen…", missing: "Diese Lieferung ist nicht verfügbar oder du hast keinen Zugriff.",
    unavailable: "Lieferungen konnten nicht geladen werden.", retry: "Erneut versuchen",
    uncertain: "Speichern nicht bestätigt. Wiederhole die Anfrage, um zu prüfen, ob der Plan gespeichert wurde.",
    invalid: "Prüfe den Plan, die Zuständigkeit und alle Abschlusskriterien.", collision: "Die Anfrage gehört zu einer anderen Änderung. Lade den Plan neu.",
    replayed: "Bereits gespeichert. Die aktuelle Revision wird angezeigt.", current: "Aktueller Plan", draft: "Dein Entwurf",
    conflict: "Eine andere Änderung wurde zuerst gespeichert. Vergleiche beide Versionen, bevor du den aktuellen Plan bearbeitest.",
    rebase: "Meine Änderungen im aktuellen Plan prüfen", discard: "Aktuellen Plan übernehmen", required: "Gib einen Wert ein.",
    name: "Name", owner: "Verantwortliche Person", choose: "Projektmitglied auswählen", kind: "Typ",
    release: "Release", outcome: "Ergebnis", version: "Release-Kennung oder Version", result: "Beobachtbares Ergebnis",
    criteria: "Abschlusskriterien", criterion: "Kriterium", human: "Erfordert eine menschliche Entscheidung",
    remove: "Entfernen", add: "Kriterium hinzufügen", history: "Frühere Revisionen", revision: "Revision",
    completed: "Abgeschlossen", assessment: "Bewertung", assessed: "Zuletzt bewertet", inspect: "Bewertung prüfen",
    staleReopen: "Der Plan oder die Nachweise haben sich geändert. Prüfe vor dem erneuten Öffnen die aktuelle Bewertung.",
    evidence: "Öffne die Bewertung, um die Release-Nachweise zu prüfen.", reset: "Änderungen am Ziel oder an den Kriterien starten eine neue Bewertung.",
    again: "Das erneute Öffnen startet eine neue Bewertung. Frühere Revisionen bleiben erhalten.",
  },
};

// Embedded in PROJECTS_JS. Use the same identity checks for every read and
// mutation. A late response cannot repaint a different selection or session.
export const DELIVERY_JS = `
(() => {
  const lang = document.documentElement.lang, x = ${JSON.stringify(labels)}[lang];
  const byId = new Map(cards.map(card => [card.dataset.project, card]));
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const button = (text, click, cls) => {
    const b = el("button", text, cls);
    b.type = "button";
    b.addEventListener("click", click);
    return b;
  };
  const row = (...items) => {
    const n = el("div", null, "delivery-row");
    n.append(...items);
    return n;
  };
  const time = at => new Date(at).toLocaleString(lang, {dateStyle:"medium", timeStyle:"medium"});
  // A saved plan can already have a completed assessment for this reader.
  // Only the opened panel can establish the current result.
  const label = d => [x[d.kind], d.state === "completed" && x.completed,
    d.assessedAt && x.assessed + " " + time(d.assessedAt)].filter(Boolean).join(" · ");
  const url = (project, delivery) => "/workspace?" + new URLSearchParams({view:"projects", project, delivery});
  let projects = new Map(), selected, suspended, listGeneration = 0, generation = 0;
  const dialog = el("dialog"), title = el("h2"), status = el("p"), content = el("div");
  const close = button(x.close, leave, "delivery-close");
  dialog.id = "delivery";
  title.id = "delivery-title";
  title.tabIndex = -1;
  dialog.setAttribute("aria-labelledby", title.id);
  status.setAttribute("role", "status");
  dialog.append(row(title, close), status, content);
  document.getElementById("app").append(dialog);
  ${CONTRIBUTION_JS}
  ${SESSION_VIEW_JS}
  ${ASSESSMENT_JS}

  async function request(params, live, change, token) {
    const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(20000)};
    if (change) Object.assign(options, {
      method:"POST", headers:{"content-type":"application/json", "x-csrf-token":token},
      body:JSON.stringify(change)
    });
    const response = await fetch("/workspace/deliveries?" + new URLSearchParams({revision, ...params}), options);
    if (!live()) return;
    if (response.type === "opaqueredirect" || [401,403,409].includes(response.status)) return sessionGuard.restart();
    if ([400,404,422].includes(response.status)) return {status:response.status};
    if (!response.ok && response.status !== 412) throw new Error();
    const body = await response.json();
    if (!live()) return;
    if (body.login !== login || body.revision !== revision) return sessionGuard.restart();
    if (!await currentWorkspaceScope(live)) return;
    if (params.project && (body.project !== params.project || !body.delivery?.id ||
        (params.id || change?.id) && body.delivery.id !== (params.id || change.id))) throw new Error();
    return {status:response.status, body};
  }

  function renderList(card, p) {
    const box = card.querySelector(".delivery-list");
    if (!p || p.unavailable) {
      box.replaceChildren(row(el("p", x.unavailable), button(x.retry, loadList, "delivery-retry")));
      return;
    }
    const contents = [];
    if (p.deliveries.length) {
      const list = el("ul");
      for (const d of p.deliveries) {
        const link = el("a", d.name);
        link.href = url(p.project, d.id);
        link.dataset.delivery = d.id;
        link.setAttribute("aria-haspopup", "dialog");
        link.addEventListener("click", e => {
          if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          // Keep the catalogue filters with this tab's scoped return entry.
          const catalogue = {search:search.value, offering:offering?.value};
          history.pushState({scope, catalogue}, "", link.href);
          route();
        });
        const li = el("li");
        li.append(link, el("span", d.state === "planned" ? x[d.kind] + " · " + x.inspect : label(d)));
        list.append(li);
      }
      contents.push(list);
    } else contents.push(el("p", x.empty));
    if (p.actions.includes("create")) {
      const create = button(x.create, () => {
        selected = {project:p.project, grant:p};
        edit();
      }, "delivery-new");
      create.setAttribute("aria-haspopup", "dialog");
      contents.push(create);
    }
    box.replaceChildren(...contents);
  }

  async function loadList() {
    const seq = ++listGeneration;
    const live = () => !sessionGuard.closed && seq === listGeneration;
    let fresh;
    try {
      const result = await request({}, live);
      if (!result) return;
      fresh = new Map(result.body.projects.map(p => [p.project, p]));
      if (fresh.size !== byId.size || [...byId.keys()].some(k => !fresh.has(k))) return sessionGuard.restart();
    } catch {
      if (!live()) return;
      fresh = new Map();
    }
    projects = fresh;
    byId.forEach((card, id) => {
      const retry = card.querySelector(".delivery-retry") === document.activeElement;
      renderList(card, projects.get(id));
      if (retry) (card.querySelector("a[data-delivery]") || card.querySelector(".delivery-list button") || search).focus();
    });
    filter();
    if (suspended) {
      suspended = false;
      if (selected && ["edit","uncertain","conflict"].includes(dialog.dataset.state)) {
        dialog.showModal();
        return;
      }
    }
    if (!selected) route();
  }

  function show(state, heading, message, ...children) {
    dialog.dataset.state = state;
    title.textContent = heading + (selected?.project ? " · " + selected.project : "");
    close.disabled = state === "saving";
    status.textContent = message || "";
    content.replaceChildren(...children);
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    title.focus({preventScroll:true});
  }
  function clear() {
    ++generation;
    selected = undefined;
    dialog.close();
    delete dialog.dataset.state;
    title.textContent = status.textContent = "";
    content.replaceChildren();
  }
  function leave() {
    const card = byId.get(selected?.project), id = selected?.id;
    const dest = new URL(location.href);
    if (dest.searchParams.has("delivery")) {
      dest.hash = "";
      const active = document.getElementById("app").dataset.project;
      dest.searchParams.delete("delivery");
      if (active) dest.searchParams.set("project", active);
      else dest.searchParams.delete("project");
      history.replaceState(null, "", dest);
    }
    clear();
    const link = [...(card?.querySelectorAll("a[data-delivery]") ?? [])].find(a => a.dataset.delivery === id);
    (card && !card.hidden && (link || card.querySelector(".delivery-new")) || search).focus();
  }
  function route() {
    clear();
    if (sessionGuard.closed || suspended) return;
    if (history.state?.scope && history.state.scope !== scope) {
      clearSessionSelection();
      history.replaceState(null, "");
    }
    const params = new URL(location.href).searchParams;
    if (!params.has("delivery")) return;
    const project = params.get("project"), id = params.get("delivery");
    if (params.getAll("project").length !== 1 || params.getAll("delivery").length !== 1 || !byId.has(project) || !id)
      return show("error", x.missing);
    const catalogue = history.state?.scope === scope && history.state.catalogue;
    if (catalogue) {
      search.value = catalogue.search;
      if (offering) offering.value = catalogue.offering || "";
      filter();
    }
    selected = {project, id, grant:projects.get(project)};
    openDetail();
  }
  async function openDetail() {
    show("loading", x.loading);
    const seq = ++generation;
    const live = () => !sessionGuard.closed && seq === generation;
    try {
      const result = await request({project:selected.project, id:selected.id}, live);
      if (!result) return;
      if (result.status === 404) {
        clearSessionSelection();
        return show("error", x.missing);
      }
      view(result.body.delivery);
    } catch {
      if (live()) show("error", x.unavailable, "", button(x.retry, openDetail, "delivery-retry"));
    }
  }

  function record(d, showName = true) {
    const part = el("div", null, "delivery-record");
    if (showName) part.append(el("strong", d.name));
    if (d.revision) {
      part.append(el("p", label(d)), el("p", [x.revision + " " + d.revision, x.assessment + " " + d.assessment,
        "@" + d.actor, time(d.at)].join(" · ")));
    }
    const fields = el("dl");
    fields.append(el("dt", d.kind === "release" ? x.version : x.result), el("dd", d.target),
      el("dt", x.owner), el("dd", "@" + d.owner), el("dt", x.criteria));
    const list = el("ol");
    for (const c of d.criteria) {
      const item = el("li", c.text);
      const id = el("code", c.id.slice(0, 8));
      id.title = c.id;
      item.append(" ", id);
      if (c.human) item.append(el("strong", x.human, "delivery-human"));
      list.append(item);
    }
    const criteria = el("dd");
    criteria.append(list);
    fields.append(criteria);
    part.append(fields);
    return part;
  }
  // Keep the list current after a read, write or conflict without storing
  // detailed fields there or reloading every project after one change.
  function updateSummary({id, name, kind, state, revision, assessedAt}) {
    const project = projects.get(selected.project);
    if (!project || project.unavailable) return;
    const index = project.deliveries.findIndex(d => d.id === id);
    if (project.deliveries[index]?.revision === revision) return;
    const summary = {id, name, kind, state, revision, assessedAt};
    if (index === -1) project.deliveries.push(summary);
    else project.deliveries[index] = summary;
    renderList(byId.get(selected.project), project);
    filter();
  }
  const fields = ({name, kind, target, owner, criteria}) => ({name, kind, target, owner, criteria});
  function view(d, message) {
    if (selected.revision && selected.revision !== d.revision) clearSessionSelection();
    selected.revision = d.revision;
    selected.id = d.id;
    updateSummary(d);
    const permissions = selected.grant?.actions ?? [];
    const parts = [record(d, false)];
    if (d.kind === "release" && d.state === "planned") parts.push(el("p", x.evidence, "delivery-evidence-hint"));
    const actions = row();
    if (permissions.includes("edit")) actions.append(button(x.edit, () => edit(d), "delivery-edit"));
    if (d.kind === "release" && typeof window !== "undefined" && window.workspaceRehearsals)
      actions.append(button(lang === "de" ? "Release-Probe" : "Release rehearsal",
        () => window.workspaceRehearsals.forDelivery(selected.project, d.id), "delivery-rehearsal"));
    if (d.state === "planned" && window.workspaceFeatures?.available(selected.project))
      actions.append(button(lang === "de" ? "Spezifikation schreiben" : "Write specification",
        () => window.workspaceFeatures.start(selected.project, d.id), "delivery-specification"));
    if (d.state === "completed" && permissions.includes("reopen")) {
      parts.push(el("p", x.again));
      actions.append(button(x.reopen, () => save(d, fields(d), true), "delivery-reopen"));
    }
    if (actions.childElementCount) parts.push(actions);
    parts.push(assessmentPanel(selected.project, d, permissions.includes("reopen")),
      contributionPanel(selected.project, d, null, openDetail), sessionPanel(selected.project, d));
    if (d.history.length) {
      const earlier = el("details", null, "delivery-history");
      earlier.append(el("summary", x.history + " (" + d.history.length + ")"));
      for (const prior of d.history.slice().reverse()) earlier.append(record(prior));
      parts.push(earlier);
    }
    show("view", d.name, message, ...parts);
  }

  function edit(original, draft = original, message) {
    const form = el("form");
    form.autocomplete = "off";
    const control = (field, label, tag, limit) => {
      const input = el(tag);
      input.id = "delivery-" + field;
      input.required = true;
      if (limit) input.maxLength = limit;
      const caption = el("label", label);
      caption.htmlFor = input.id;
      form.append(caption, input);
      return input;
    };
    const name = control("name", x.name, "input", 160);
    name.value = draft?.name ?? "";
    const kind = control("kind", x.kind, "select");
    for (const key of ["release", "outcome"]) kind.add(new Option(x[key], key));
    kind.value = draft?.kind ?? "release";
    kind.disabled = !!original;
    const target = control("target", "", "textarea", 1000);
    const setTarget = () => target.previousElementSibling.textContent = kind.value === "release" ? x.version : x.result;
    kind.addEventListener("change", setTarget);
    setTarget();
    target.value = draft?.target ?? "";
    const owner = control("owner", x.owner, "select");
    owner.add(new Option(x.choose, ""));
    for (const login of selected.grant.owners) owner.add(new Option("@" + login, login));
    owner.value = draft?.owner ?? "";

    const list = el("div");
    const add = button(x.add, () => addCriterion().focus(), "delivery-add");
    function renumber() {
      add.disabled = list.children.length >= 50;
      [...list.children].forEach((box, i) => {
        const caption = x.criterion + " " + (i+1);
        box.querySelector("legend").textContent = caption;
        box.querySelector("textarea").setAttribute("aria-label", caption);
        box.querySelector("button").disabled = list.children.length === 1;
      });
    }
    function addCriterion(c) {
      const box = el("fieldset", null, "criterion");
      box.dataset.id = c?.id ?? crypto.randomUUID();
      const input = el("textarea"), check = el("input"), label = el("label", null, "human");
      input.required = true;
      input.maxLength = 500;
      input.value = c?.text ?? "";
      check.type = "checkbox";
      check.checked = !!c?.human;
      label.append(check, x.human);
      const remove = button(x.remove, () => {
        const next = box.nextElementSibling || box.previousElementSibling;
        box.remove();
        renumber();
        next.querySelector("textarea").focus();
      });
      box.append(el("legend"), input, row(label, remove));
      list.append(box);
      renumber();
      return input;
    }
    for (const c of draft?.criteria ?? [null]) addCriterion(c);
    form.append(el("h3", x.criteria), list, add);
    if (original) form.append(el("p", x.reset));
    const submit = el("button", x.save, "delivery-save");
    submit.type = "submit";
    form.append(row(submit, button(x.cancel, () => original ? view(original) : leave())));
    form.addEventListener("input", event => event.target.setCustomValidity(""));
    form.addEventListener("submit", event => {
      event.preventDefault();
      for (const input of form.querySelectorAll("input:not([type=checkbox]),textarea")) {
        if (!input.value.trim()) {
          input.setCustomValidity(x.required);
          input.reportValidity();
          return;
        }
      }
      const criteria = [...list.children].map(box => ({ id:box.dataset.id,
        text:box.querySelector("textarea").value.trim(), human:box.querySelector("input").checked }));
      save(original, {name:name.value.trim(), kind:kind.value, target:target.value.trim(), owner:owner.value, criteria});
    });
    show("edit", original ? x.edit : x.create, message, form);
    name.focus();
  }

  function conflict(original, draft, latest) {
    updateSummary(latest);
    const pair = el("div", null, "delivery-conflict");
    for (const [caption, data] of [[x.current, latest], [x.draft, draft]]) {
      const part = el("div");
      part.append(el("h3", caption), record(data));
      pair.append(part);
    }
    // Carry forward only fields changed in this draft. The editor has to
    // inspect and save again against the new base. Never silently resubmit.
    const rebase = button(x.rebase, () => {
      const merged = fields(latest);
      for (const key of ["name","target","owner","criteria"]) {
        if (JSON.stringify(original[key]) !== JSON.stringify(draft[key])) merged[key] = draft[key];
      }
      edit(latest, merged);
    }, "delivery-rebase");
    show("conflict", x.edit, x.conflict, pair, row(rebase, button(x.discard, () => view(latest))));
  }

  async function save(original, draft, reopen = false, requestId = crypto.randomUUID()) {
    if (dialog.dataset.state === "saving") return;
    const change = { ...draft, id:original?.id, base:original?.revision ?? 0, reopen, requestId };
    const { project } = selected;
    const seq = ++generation;
    const live = () => !sessionGuard.closed && seq === generation;
    const retry = () => save(original, draft, reopen, requestId);
    selected.uncertain = () => show("uncertain", x.uncertain, "", record(draft), button(x.retry, retry, "delivery-retry"));
    show("saving", x.saving);
    try {
      const result = await request({project}, live, change, selected.grant.token);
      if (!result) return;
      if (result.status === 404) return show("error", x.missing);
      if (result.status === 422) return show("error", x.collision);
      if (result.status === 400) return edit(original, draft, x.invalid);
      const {delivery, replayed} = result.body;
      if (result.status === 412) return reopen ? view(delivery, x.staleReopen) : conflict(original, draft, delivery);
      if (!original) history.pushState({scope}, "", url(project, delivery.id));
      view(delivery, replayed ? x.replayed : x.saved);
    } catch {
      if (live()) selected.uncertain();
    }
  }

  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    if (!close.disabled) leave();
  });
  window.addEventListener("popstate", route);
  window.addEventListener("session-ended", () => {
    ++listGeneration;
    projects.clear();
    clear();
    cards.forEach(card => card.querySelector(".delivery-list").replaceChildren());
    // Page navigation keeps the scoped history entry for Back. Account
    // and grant changes discard it before this event is dispatched.
    if (history.state?.scope !== scope) clearSessionSelection();
  });
  window.addEventListener("session-unavailable", () => {
    ++listGeneration;
    ++generation;
    suspended = true;
    if (dialog.dataset.state === "saving") selected.uncertain();
    if (!["edit","uncertain","conflict"].includes(dialog.dataset.state)) clear();
    dialog.close();
    cards.forEach(card => card.querySelector(".delivery-list").replaceChildren());
  });
  window.addEventListener("session-validated", () => { if (suspended) loadList(); });
  loadList();
})();
`;

export const DELIVERY_CSS = `
${CONTRIBUTION_CSS}
${SESSION_VIEW_CSS}
${ASSESSMENT_CSS}
.deliveries { border-top:1px solid var(--line); padding-block:1rem; margin-top:1rem }
.deliveries h3 { font-size:1rem; margin:0 }
.delivery-list ul { list-style:none; padding:0 }
.delivery-list li,.delivery-row { display:flex; flex-wrap:wrap; gap:.5rem 1rem; align-items:center; justify-content:space-between }
.delivery-list li { background:var(--soft); border-radius:.5rem; margin-top:.5rem; padding:.2rem .65rem }
.delivery-list a { font-weight:600 }
.delivery-list li span { color:var(--muted); font-size:.9rem }
.delivery-list button,#delivery button,#delivery :is(input:not([type=checkbox]),textarea,select) {
  font:inherit; padding:.5rem .75rem; border-radius:.5rem; min-height:2.6rem; max-width:100%;
  color:var(--accent); background:var(--tile); border:1px solid var(--line); cursor:pointer; overflow-wrap:anywhere
}
.delivery-list button { margin-top:.75rem }
.delivery-list button:hover,#delivery button:hover { border-color:var(--accent) }
#delivery button:disabled { color:var(--muted); cursor:default }
#delivery .delivery-save { background:var(--accent); color:var(--accentFg); border-color:var(--accent) }
#delivery {
  width:min(42rem,96%); max-width:100%; max-height:94dvh; padding:clamp(.9rem,3vw,1.75rem);
  color:var(--fg); background:var(--tile); border:1px solid var(--line); border-radius:1rem;
  overflow:auto; overscroll-behavior:contain; scroll-padding-block:1rem
}
#delivery::backdrop { background:#06142b88 }
#delivery h2,#delivery h3 { margin:0; line-height:1.35 }
#delivery h3 { font-size:1rem; margin-top:1rem }
#delivery p { margin-top:.6rem; font-size:.94rem }
#delivery [role=status]:not(:empty) { background:var(--sel); color:var(--fg); padding:.65rem; border-radius:.5rem }
#delivery .delivery-row:not(:first-child) { margin-top:.9rem; justify-content:flex-start }
#delivery dt,#delivery label:not(.human) { display:block; margin-top:.8rem; font-weight:600 }
#delivery dd { margin:0; white-space:pre-wrap }
#delivery ol { padding-inline-start:1.5rem; margin:.4rem 0 }
#delivery li { margin-top:.5rem }
#delivery .delivery-human { display:block; font-size:.875rem; color:var(--accent) }
#delivery details,.delivery-history .delivery-record { margin-top:1rem; padding-top:1rem; border-top:1px solid var(--line) }
#delivery summary { cursor:pointer; font-weight:600 }
#delivery :is(input:not([type=checkbox]),textarea,select) {
  display:block; margin-top:.3rem; color:var(--fg); border-color:var(--muted); width:100%; cursor:auto; resize:vertical
}
#delivery fieldset { padding:.75rem; margin:.8rem 0; border:1px solid var(--line); min-width:0; border-radius:.6rem }
#delivery .human { display:flex; align-items:center; gap:.5rem; margin-right:auto; cursor:pointer }
#delivery .human input { width:1.15rem; height:1.15rem; accent-color:var(--accent); flex:none }
.delivery-conflict { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr)); gap:1rem }
.delivery-conflict h3 { color:var(--accent) }
`;
