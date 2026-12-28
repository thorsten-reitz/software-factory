export const NOTEBOOK_CSS = `
#watches .notebook-link { display:inline-block; margin-bottom:.75rem; font-weight:650 }
#notebook .book-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(17rem,100%),1fr)); gap:.8rem }
#notebook .book-grid > * { min-width:0 }
#notebook .book-stack { display:grid; grid-template-columns:minmax(0,1fr); gap:.65rem; align-content:start }
#notebook .book-option { display:grid; text-align:left; width:100%; gap:.15rem }
#notebook .book-option small { color:var(--muted); font-size:.875rem }
#notebook .book-option:hover { background:var(--sel) }
#notebook .book-options { display:grid; gap:.35rem; margin:0; padding:0; list-style:none }
#notebook .book-options li { min-width:0 }
#notebook .book-actions { justify-content:space-between }
#notebook .book-message { border-inline-start:.25rem solid var(--accent); background:var(--sel); padding:.7rem 1rem }
#notebook textarea { font:inherit; font-weight:400; font-size:.95rem; width:100%; display:block; resize:vertical;
  background:var(--soft); color:var(--fg); border-radius:.5rem; padding:.7rem; border:1px solid var(--muted) }
#notebook textarea[name=text] { font-family:ui-monospace,monospace }
#notebook :is(pre,code) { white-space:pre-wrap; overflow-wrap:anywhere }
#notebook p { margin:0 }
#notebook details > summary { font-weight:600; cursor:pointer; padding-block:.5rem }
#notebook [role=status]:not(:empty) { margin-bottom:.8rem }
#notebook .book-change { border-inline-start:3px solid var(--accent); padding-left:.65rem }
`;

const labels = {
  en: {
    browse:"Notebook", sources:"Sources and access", back:"Back to results", related:"Related documents",
    previous:"Return to previous document", references:"Referenced by", contributes:"Contributing offerings",
    projects:"Projects", organisation:"Organisation", offering:"Offering", search:"Search permitted documents",
    find:"Search", reset:"Show all", empty:"No documents to show here.", loading:"Checking sources…",
    partial:"This view is incomplete. Open a known file under Sources and access or try again.",
    owner:"Owner", changed:"Last change", unknown:"Unspecified", classification:"Classification",
    document:"Document", mission:"Mission", values:"Values", okr:"Key result", decision:"Decision",
    requirement:"Requirement", evidence:"Evidence", approved:"Approved", draft:"Draft", superseded:"Superseded",
    supersedes:"Declares that it supersedes", successor:"Refers to this as an earlier decision",
    compare:"Compare side by side", second:"Second document", close:"Close comparison",
    conflict:"Flag unresolved conflict", assignee:"Follow-up owner’s GitHub login", flag:"Assign follow-up",
    tasks:"Unresolved conflicts", assigned:"Assigned", saved:"Saved privately.", pins:"Kept revisions",
    pin:"Keep this revision", newer:"The source has changed. Your original revision is preserved.",
    diff:"Compare with latest", refresh:"Keep latest revision", retry:"Reload notebook",
    unchanged:"The document text is unchanged.", unavailable:"Access or the source could not be verified.",
    lost:"The response was lost. Reload the notebook and check the saved state before trying again.",
    stale:"The draft, source or access changed. Check source updates and compare again before submitting.",
    invalid:"Check the inputs and remove any credentials or unsupported characters.",
    edit:"Draft a correction", resume:"Continue correction", reason:"Reason for the change",
    text:"Proposed Markdown", save:"Save private draft", discard:"Discard correction", review:"Preview saved correction",
    saveFirst:"Save the correction with a reason before previewing. This keeps a private copy on the host.",
    before:"Before", after:"After", edits:"Individual edits", line:"Line", none:"None",
    affected:"Affected references", unresolved:"Unresolved links", sensitivity:"Potential classification change",
    limited:"Only visible references are checked. Verify the classification and audience before sharing.",
    confirm:"Confirm and request review", cancel:"Return to draft", status:"Check review status",
    disabled:"Publication has not been enabled for this source.", reviewLink:"Open pull request",
    publish:"The repository audience will see the proposed content and reason. Reviewers decide whether to merge.",
    requested:"Review requested", created:"Pull request created", merged:"Merged", rejected:"Rejected",
    staleDraft:"This correction belongs to an older revision. Compare it with the latest version before drafting again.",
    useLatest:"Open latest version", permitted:"Can propose", reader:"Read only", go:"Return to document",
  },
  de: {
    browse:"Notizbuch", sources:"Quellen und Zugriff", back:"Zurück zu den Ergebnissen", related:"Verwandte Dokumente",
    previous:"Zurück zum vorigen Dokument", references:"Verweise aus", contributes:"Beitragende Angebote",
    projects:"Projekte", organisation:"Organisation", offering:"Angebot", search:"Freigegebene Dokumente durchsuchen",
    find:"Suchen", reset:"Alle anzeigen", empty:"Hier sind keine Dokumente verfügbar.", loading:"Quellen werden geprüft…",
    partial:"Diese Ansicht ist unvollständig. Öffne eine bekannte Datei über Quellen und Zugriff oder versuche es erneut.",
    owner:"Verantwortlich", changed:"Letzte Änderung", unknown:"Keine Angabe", classification:"Einstufung",
    document:"Dokument", mission:"Mission", values:"Werte", okr:"Schlüsselergebnis", decision:"Entscheidung",
    requirement:"Anforderung", evidence:"Nachweis", approved:"Genehmigt", draft:"Entwurf", superseded:"Abgelöst",
    supersedes:"Soll diese Entscheidung ablösen", successor:"Nennt diese Entscheidung als Vorgänger",
    compare:"Nebeneinander vergleichen", second:"Zweites Dokument", close:"Vergleich schließen",
    conflict:"Ungelösten Widerspruch melden", assignee:"GitHub-Login der zuständigen Person", flag:"Zur Klärung zuweisen",
    tasks:"Offene Widersprüche", assigned:"Zugewiesen", saved:"Privat gespeichert.", pins:"Gespeicherte Versionen",
    pin:"Diese Version behalten", newer:"Die Quelle hat sich geändert. Deine ursprüngliche Version bleibt erhalten.",
    diff:"Mit aktueller Version vergleichen", refresh:"Aktuelle Version behalten", retry:"Notizbuch neu laden",
    unchanged:"Der Text ist unverändert.", unavailable:"Zugriff oder Quelle konnte nicht bestätigt werden.",
    lost:"Die Antwort fehlt. Lade das Notizbuch neu und prüfe den gespeicherten Stand vor einem erneuten Versuch.",
    stale:"Entwurf, Quelle oder Zugriff hat sich geändert. Prüfe die Quelle und vergleiche vor dem Absenden erneut.",
    invalid:"Prüfe die Eingaben und entferne Zugangsdaten oder unzulässige Zeichen.",
    edit:"Korrektur entwerfen", resume:"Korrektur fortsetzen", reason:"Grund der Änderung",
    text:"Vorgeschlagener Markdown-Text", save:"Entwurf privat speichern", discard:"Korrektur verwerfen",
    review:"Gespeicherte Korrektur prüfen", saveFirst:"Speichere den Entwurf mit Begründung vor der Prüfung privat auf dem Host.",
    before:"Vorher", after:"Nachher", edits:"Einzelne Änderungen", line:"Zeile", none:"Keine",
    affected:"Betroffene Verweise", unresolved:"Unaufgelöste Links", sensitivity:"Mögliche Änderung der Einstufung",
    limited:"Nur sichtbare Verweise werden geprüft. Prüfe Einstufung und Leserkreis vor der Freigabe.",
    confirm:"Bestätigen und Prüfung anfordern", cancel:"Zurück zum Entwurf", status:"Prüfstatus abrufen",
    disabled:"Für diese Quelle ist die Veröffentlichung nicht aktiviert.", reviewLink:"Pull Request öffnen",
    publish:"Text und Begründung werden im Repository sichtbar. Die Prüfer entscheiden über die Übernahme.",
    requested:"Prüfung angefordert", created:"Pull Request erstellt", merged:"Übernommen", rejected:"Abgelehnt",
    staleDraft:"Diese Korrektur gehört zu einer früheren Version. Vergleiche sie vor einem neuen Entwurf mit der aktuellen Version.",
    useLatest:"Aktuelle Version öffnen", permitted:"Darf Änderungen vorschlagen", reader:"Nur lesen", go:"Zurück zum Dokument",
  },
};

export const NOTEBOOK_JS = String.raw`
(() => {
  const lang = document.documentElement.lang, t = ` + JSON.stringify(labels) + String.raw`[lang];
  const { login, revision, history:scope } = document.body.dataset;
  const root = document.getElementById("notebook"), sources = document.getElementById("sources");
  const status = el("p"), content = el("div");
  status.setAttribute("role","status");
  status.tabIndex = -1;
  root.append(status,content);
  let snapshot, call, query = "", filter = "", trail = [], checked = 0;
  let unsaved;
  const active = () => location.hash === "#notebook" || location.hash.startsWith("#offering-");
  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function group(cls, ...items) {
    const box = el("div", null, cls);
    box.append(...items);
    return box;
  }
  const row = (...items) => group("watch-row", ...items);
  const stack = (...items) => group("book-stack", ...items);
  const card = (...items) => group("watch-card", ...items);
  const note = text => el("p", text, "book-message");
  const link = (text, href) => Object.assign(el("a", text), {href});
  function button(action, run, primary = false, label = t[action]) {
    const b = el("button", label, primary ? "primary" : "");
    b.type = "button";
    b.dataset.book = action;
    b.addEventListener("click", run);
    return b;
  }
  function field(parent, key, tag, value, max) {
    const label = el("label", t[key]), input = el(tag);
    input.name = key;
    input.autocomplete = "off";
    if (max) input.maxLength = max;
    if (value != null) input.value = value;
    label.append(input);
    parent.append(label);
    return input;
  }
  function display(box, message = "") {
    status.textContent = message;
    content.replaceChildren(box);
    const title = box.querySelector("h2") ?? box;
    title.tabIndex = -1;
    title.focus();
  }
  function end() {
    call?.abort();
    call = snapshot = undefined;
    query = filter = "";
    trail = [];
    content.replaceChildren();
    status.textContent = "";
  }
  function remember(ref, other, edit = false) {
    // Only opaque identifiers survive a reload. Resolve against the new
    // audience and projection, never against browser-cached document text.
    try {
      const feature = history.state?.scope === scope ? history.state.feature : undefined;
      history.replaceState({scope, book:ref?.seal, other:other?.seal, edit, feature}, "");
    } catch {}
  }
  async function request(body, paint, mutation = false) {
    if (!active() || sessionGuard.closed || document.hidden) return;
    call?.abort();
    const controller = call = new AbortController();
    const live = () => call === controller && !sessionGuard.closed && active();
    content.replaceChildren();
    status.textContent = t.loading;
    status.focus();
    let error;
    try {
      const options = {cache:"no-store",redirect:"manual",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(90000)])};
      if (body) Object.assign(options, {method:"POST",body:JSON.stringify({...body,revision}),
        headers:{"content-type":"application/json","x-csrf-token":snapshot.token}});
      const res = await fetch("/workspace/notebook", options);
      if (!live()) return;
      if (res.type === "opaqueredirect" || [401,403].includes(res.status)) return sessionGuard.restart();
      if (!res.ok) {
        error = ({400:t.invalid,404:t.unavailable,412:t.stale})[res.status];
        throw Error();
      }
      const data = await res.json();
      if (!live()) return;
      if (data.login !== login || data.revision !== revision) return sessionGuard.restart();
      paint(data);
    } catch {
      if (!live()) return;
      end();
      status.textContent = error || (mutation ? t.lost : t.unavailable);
      content.append(row(button("retry", () => load(true)), link(t.sources,"#sources")));
    } finally { if (live()) call = undefined; }
  }
  const documents = () => snapshot.graph.documents;
  const scopeName = id => snapshot.graph.scopes.find(s => s.id === id)?.name;
  const current = ref => documents().find(d => d.reference.binding === ref.binding && d.reference.path === ref.path);
  const locationOf = d => d.repo + " · " + [d.root,d.reference.path].filter(Boolean).join("/");
  const pinName = ref => (current(ref) ? locationOf(current(ref)) : ref.path) + " @ " + ref.commit.slice(0,10);
  function load(restore = false, message = "") {
    return request(query ? {action:"search",query} : null, data => {
      snapshot = data;
      checked = Date.now();
      const state = history.state;
      if (restore && state?.scope === scope && state.book) {
        const refs = [...documents().map(d => d.reference), ...data.pins, ...data.flags.flatMap(f => [f.left,f.right])];
        const find = seal => refs.find(r => r.seal === seal);
        const ref = find(state.book), other = find(state.other);
        if (ref && (!state.other || other)) return open(ref, other, message, state.edit);
      }
      tree(message);
    });
  }
  function openScope(id) {
    filter = id;
    query = "";
    load();
  }
  function option(doc, run) {
    const item = button("open",run,false,doc.title);
    item.className = "book-option";
    item.append(el("small", [t[doc.kind], t[doc.state], locationOf(doc), doc.reference.commit.slice(0,10)].join(" · ")));
    return item;
  }
  function tree(message) {
    remember();
    const graph = snapshot.graph;
    const toolbar = row(el("h2",t.browse),link(t.sources,"#sources"));
    toolbar.classList.add("book-actions");
    const box = stack(toolbar);
    const form = el("form",null,"book-stack");
    const input = field(form,"search","input",query,128);
    input.type = "search";
    form.onsubmit = e => { e.preventDefault(); query = input.value.trim(); filter = ""; load(); };
    const find = button("find",() => form.requestSubmit(),true);
    form.append(row(find,button("reset",() => openScope(""))));
    box.append(form);
    if (graph.partial) box.append(note(t.partial));
    if (filter && !graph.scopes.some(s => s.id === filter)) box.append(note(t.empty));
    if (!filter && !query) {
      if (snapshot.flags.length) {
        const tasks = card(el("h3",t.tasks));
        for (const f of snapshot.flags) tasks.append(button("task", () => open(f.left,f.right), false,
          pinName(f.left) + " ↔ " + pinName(f.right) + " · @" + f.assignee));
        box.append(tasks);
      }
      if (snapshot.pins.length) {
        const pins = card(el("h3",t.pins));
        for (const ref of snapshot.pins) pins.append(button("kept",() => open(ref),false,pinName(ref)));
        box.append(pins);
      }
    }
    let count = 0;
    for (const s of graph.scopes) {
      if (filter && s.id !== filter) continue;
      const docs = documents().filter(d => d.scope === s.id && d.match);
      if (query && !docs.length) continue;
      count++;
      const section = card(el("h3",t[s.kind] + " · " + s.name));
      const list = el("ul",null,"book-options");
      for (const d of docs) {
        const li = el("li");
        li.append(option(d,() => open(d.reference)));
        list.append(li);
      }
      section.append(docs.length ? list : el("p",t.empty));
      const projects = graph.projects.filter(p => p.offerings.includes(s.id));
      if (projects.length) section.append(el("strong",t.projects),row(...projects.map(p =>
        link(p.name,"/workspace?" + new URLSearchParams({view:"projects",project:p.id})))));
      box.append(section);
    }
    if (!count) box.append(note(t.empty));
    display(box,message);
  }

  function article(d) {
    const box = card(el("h3",d.title));
    const graphDoc = current(d.reference);
    const changed = (graphDoc?.reference.seal === d.reference.seal && graphDoc.changed) || d.changed;
    box.append(row(...[scopeName(d.scope),t[d.kind],t[d.state],d.propose ? t.permitted : t.reader]
      .filter(Boolean).map(str => el("span",str,"watch-state"))),
      el("code",locationOf(d)),el("code",d.reference.commit));
    if (d.owner) box.append(el("p",t.owner + " · " + d.owner));
    if (changed) box.append(el("p",t.changed + " · " + changed));
    if (d.classification) box.append(el("p",t.classification + " · " + d.classification));
    box.append(el("pre",d.text,"watch-passage"));
    return box;
  }
  function connections(box, ref) {
    const doc = current(ref);
    if (!doc || ref.seal !== doc.reference.seal) return;
    const add = (key, items) => {
      if (!items.length) return;
      box.append(el("h3",t[key]),...items.map(d => option(d,() => {
        trail.push(ref);
        open(d.reference);
      })));
    };
    const related = card();
    if (doc.offerings.length) related.append(el("h3",t.contributes),row(...doc.offerings.map(id =>
      button("offering",() => openScope(id),false,scopeName(id)))));
    if (related.children.length) box.append(related);
    add("related",documents().filter(d => doc.links.includes(d.key)));
    add("references",documents().filter(d => d.links.includes(doc.key)));
    add("supersedes",documents().filter(d => doc.supersedes.includes(d.key)));
    add("successor",documents().filter(d => d.supersedes.includes(doc.key)));
  }
  function changes(hunks) {
    const box = card(el("h3",t.edits));
    if (!hunks.length) box.append(el("p",t.unchanged));
    const side = (label, line, text) => stack(el("strong",label + " · " + t.line + " " + line),
      el("pre",text ? text.replace(/\r/g,"␍").replace(/\n/g,"↵\n") : "—","watch-passage"));
    for (const h of hunks) box.append(group("book-grid book-change",
      side(t.before,h.from,h.removed),side(t.after,h.to,h.added)));
    return box;
  }
  function keep(reference) {
    request({action:"pin",reference},() => {
      remember(reference);
      query = "";
      load(true,t.saved);
    },true);
  }
  function open(reference, other, message = "", editing = false) {
    request({action:"open",reference,other}, data => {
      if (editing && data.edit && (data.edit.draft || unsaved?.seal === reference.seal)) return edit(data);
      unsaved = undefined;
      const {left, right, proposal, edit:state} = data;
      remember(reference,other);
      const box = stack(row(button("back",() => { trail = []; load(); }),link(t.sources,"#sources")));
      if (trail.length) box.prepend(button("previous",() => open(trail.pop())));
      box.append(el("h2",right ? t.compare : left.title));
      const latest = current(reference)?.reference;
      const old = left.head !== reference.commit;
      const compareLatest = old && latest?.commit === left.head;
      if (old) {
        box.append(note(t.newer));
        if (compareLatest && other?.seal !== latest.seal) box.append(button("diff",() => open(reference,latest)));
      }
      const actions = row();
      if (!snapshot.pins.some(p => p.seal === reference.seal)) actions.append(button("pin",() => keep(reference)));
      if (state && (!old || state.draft)) actions.append(button(state.draft ? "resume" : "edit",() => edit(data)));
      if (right) actions.append(button("close",() => open(reference)));
      box.append(actions);
      if (proposal) {
        const review = row(el("strong",t[proposal.status]),button("status",() => open(reference,other)));
        review.dataset.proposal = proposal.status;
        if (proposal.url) review.append(Object.assign(link(t.reviewLink,proposal.url),{rel:"noreferrer"}));
        box.append(review);
      }
      box.append(right ? group("book-grid",article(left),article(right)) : article(left));
      if (data.changes) {
        box.append(changes(data.changes));
        if (compareLatest && other?.seal === latest.seal) box.append(row(
          button("refresh",() => keep(latest),true),button("useLatest",() => open(latest))));
      }
      const offering = snapshot.graph.scopes.find(s => s.id === left.scope && s.kind === "offering");
      box.append(window.notebookAsk(reference,offering?.id,other,state && !old ? text => edit(data,text) : undefined));
      if (right) {
        const assign = card(el("h3",t.conflict));
        const who = field(assign,"assignee","input",login,39);
        assign.append(button("flag",() => request({action:"flag",reference,other,assignee:who.value.trim()},
          () => { query = filter = ""; remember(); load(false,t.assigned); },true)));
        box.append(assign);
      } else {
        connections(box,reference);
        const others = documents().filter(d => d.reference.seal !== reference.seal);
        if (others.length) {
          const compare = card(), select = field(compare,"second","select");
          for (const d of others) select.add(new Option(d.title + " · " + locationOf(d), d.key));
          compare.append(button("compare",() => open(reference,others.find(d => d.key === select.value).reference)));
          box.append(compare);
        }
      }
      display(box,message);
    });
  }
  function edit(data, suggestion = "") {
    const {left, edit:state} = data, reference = left.reference;
    remember(reference,null,true);
    const box = card(el("h2",t.edit),el("code",pinName(reference)),el("p",t.saveFirst));
    const start = state.draft?.text ?? left.text;
    const content = field(box,"text","textarea",start + (suggestion ? "\n\n" + suggestion : ""));
    content.rows = 14;
    const reason = field(box,"reason","textarea",state.draft?.reason ?? "",1000);
    reason.rows = 3;
    if (unsaved?.seal === reference.seal && unsaved.version === state.version) {
      content.value = unsaved.text;
      reason.value = unsaved.reason;
    }
    const old = left.head !== reference.commit;
    if (old) box.append(note(t.staleDraft));
    const preview = button("review",() => request({action:"preview",reference,version:state.version},
      review => showPreview(data,review)),true);
    // Normalise text area line breaks back to a CRLF source on save.
    const value = () => /\r\n/.test(start) && !/(^|[^\r])\n/.test(start) ?
      content.value.replace(/\n/g,"\r\n") : content.value;
    function dirty() {
      unsaved = { seal:reference.seal, version:state.version, text:content.value, reason:reason.value };
      preview.disabled = old || !state.draft?.reason || state.draft.text === left.text ||
        value() !== state.draft.text || reason.value.trim() !== state.draft.reason;
    }
    function save() {
      request({action:"save",reference,version:state.version,text:value(),reason:reason.value},result => {
        unsaved = undefined;
        data.edit = result.edit;
        if (!snapshot.pins.some(p => p.seal === reference.seal)) snapshot.pins.unshift(reference);
        edit(data);
        status.textContent = t.saved;
      },true);
    }
    for (const input of [content,reason]) {
      input.oninput = dirty;
      input.onkeydown = event => {
        if (event.key === "s" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); save(); }
      };
    }
    dirty();
    box.append(row(button("save",save),preview,button("discard",() =>
      request({action:"discard",reference,version:state.version},() => open(reference),true)),
      button("closeEdit",() => open(reference),false,t.go)));
    display(box);
  }
  function showPreview(data, reviewed) {
    const {left:{reference}, edit:{version,draft}} = data;
    const {impact,confirmation} = reviewed;
    const box = stack(el("h2",t.review),el("code",pinName(reference)),el("p",t.reason + " · " + draft.reason),
      changes(reviewed.changes));
    const info = card(el("p",t.limited));
    if (impact.partial) info.append(note(t.partial));
    const list = (title,items) => {
      info.append(el("h3",title));
      for (const text of items.length ? items : [t.none]) info.append(el("p",text));
    };
    list(t.affected,impact.affected.map(d => d.title + " · " + locationOf(d) + " @ " + d.reference.commit));
    list(t.unresolved,impact.unresolved);
    list(t.sensitivity,impact.before === impact.after ? [] : [(impact.before || t.unknown) + " → " + (impact.after || t.unknown)]);
    box.append(info, note(confirmation ? t.publish : t.disabled));
    const actions = row(button("cancel",() => edit(data)));
    if (confirmation) actions.append(button("confirm",() =>
      request({action:"confirm",reference,version,confirmation},() => open(reference),true),true));
    box.append(actions);
    display(box);
  }
  function show() {
    end();
    unsaved = undefined;
    sources.hidden = active();
    root.hidden = !active();
    if (active()) {
      if (location.hash.startsWith("#offering-")) filter = location.hash.slice(10);
      load(true);
    }
  }
  window.addEventListener("hashchange", show);
  window.addEventListener("session-ended",() => { unsaved = undefined; end(); });
  window.addEventListener("session-unavailable",end);
  document.addEventListener("visibilitychange",() => { if (document.hidden) end(); });
  window.addEventListener("session-validated",() => {
    if (!active() || call) return;
    if (!snapshot || Date.now() - checked > 120000 &&
        !content.querySelector("textarea[name=text],.notebook-ask[open],input:focus")) load(true);
  });
  show();
})();
`;
