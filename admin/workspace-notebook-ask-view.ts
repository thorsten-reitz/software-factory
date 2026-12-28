const labels = {
  en: {
    title: "Ask about these passages", prompt: "Question", ask: "Find evidence", project: "Compare with a project",
    here: "These passages only", held: "This draft has no release for the selected destination. Your sources and draft are unchanged.",
    local: "Local search on the factory host. No question or passage goes to a model.",
    setup: "Select a linked project or ask a project lead to set one up before using project evidence.",
    saved: "Private version saved", failed: "Could not verify access or the revision. Reopen to check the saved version.",
    checking: "Checking access and pins…", denied: "This evidence is unavailable. Reopen the document to check access.",
    decision: "Domain decision", example: "Example and expected result", save: "Save private draft",
    evidence: "Relevant passages", prepare: "Check specification transfer", inspect: "Inspect passage", back: "Return to citation",
    context: "Context", implementation: "Implementation", bytes: "UTF-8 bytes",
    limit: "These passages cover only part of the evidence. Distinguish link–node geometry from network connectivity. Look for a separate traversal or component count before concluding that connectivity is tested.",
    partial: "Only the quoted lines were matched. Other checks may exist. Inaccessible or missing material cannot establish a gap.",
    absent: "No matching passage could be verified. This does not establish that a check is missing.",
    private: "The draft stays private to you and this project. You need separate approval to use it for a specification.",
    suggest: "Suggest wording for a correction", edit: "Proposed wording", insert: "Add to editable correction",
    test: "Open test assistant in Workbench", live: "Open live assistance in Workbench",
    ready: "Approved for specification drafting. Nothing has been published.", reload: "Reopen saved version",
  },
  de: {
    title: "Frage zu diesen Passagen", prompt: "Frage", ask: "Belege suchen", project: "Mit einem Projekt vergleichen",
    here: "Nur diese Passagen", held: "Für dieses Ziel fehlt die Freigabe. Quellen und Entwurf bleiben unverändert.",
    local: "Lokale Suche auf dem Factory-Host. Fragen und Passagen gehen an kein Modell.",
    setup: "Wähle ein verknüpftes Projekt aus oder bitte die Projektleitung, zuerst eines einzurichten.",
    saved: "Private Version gespeichert", failed: "Zugriff oder Version unklar. Öffne die gespeicherte Version erneut.",
    checking: "Zugriff und Versionen werden geprüft…", denied: "Diese Belege sind nicht verfügbar. Öffne das Dokument erneut, um den Zugriff zu prüfen.",
    decision: "Fachliche Entscheidung", example: "Beispiel und erwartetes Ergebnis", save: "Privaten Entwurf speichern",
    evidence: "Relevante Passagen", prepare: "Übergabe an die Spezifikation prüfen", inspect: "Passage ansehen", back: "Zurück zum Beleg",
    context: "Kontext", implementation: "Implementierung", bytes: "UTF-8-Bytes",
    limit: "Die Passagen decken nur einen Teil der Belege ab. Unterscheide die Geometrie von Kanten und Knoten von der Netzverbindung. Prüfe, ob ein separater Test den Graphen durchläuft oder die Komponenten zählt.",
    partial: "Die Suche ergab die zitierten Zeilen. Weitere Prüfungen sind möglich. Fehlende oder gesperrte Unterlagen belegen keine Lücke.",
    absent: "Keine passende Passage verifiziert. Das belegt keine fehlende Prüfung.",
    private: "Nur du kannst diesen Entwurf im gewählten Projekt lesen. Eine Spezifikation erfordert eine eigene Freigabe.",
    suggest: "Korrektur formulieren lassen", edit: "Formulierungsvorschlag", insert: "In die bearbeitbare Korrektur übernehmen",
    test: "Testassistenz im Workbench öffnen", live: "Live-Assistenz im Workbench öffnen",
    ready: "Zum Spezifikationsentwurf freigegeben. Nichts wurde veröffentlicht.", reload: "Gespeicherte Version erneut öffnen",
  },
};

export const NOTEBOOK_ASK_CSS = `
.notebook-ask { min-width:0; overflow-wrap:anywhere }
.notebook-ask summary { cursor:pointer; font-weight:600; padding-block:.65rem }
.notebook-ask .ask-fields { display:grid; grid-template-columns:minmax(0,1fr); gap:.75rem; justify-items:start }
.notebook-ask :is(p,blockquote,pre) { margin:0; white-space:pre-wrap; overflow-wrap:anywhere; width:100%; min-width:0 }
.notebook-ask blockquote { border-inline-start:.2rem solid var(--accent); padding-inline-start:.75rem; box-sizing:border-box }
.notebook-ask label { width:100%; display:grid; gap:.25rem; min-width:0 }
.notebook-ask :is(select,textarea) { font:inherit; color:var(--fg); border:1px solid var(--muted); min-width:0;
  width:100%; background:var(--tile); padding:.5rem; resize:vertical; box-sizing:border-box; border-radius:.5rem }
.notebook-ask [hidden] { display:none }
`;

export const NOTEBOOK_ASK_JS = `
window.notebookAsk = (reference, offering, other, suggest) => {
  const t = ${JSON.stringify(labels)}[document.documentElement.lang];
  const { login, revision } = document.body.dataset;
  const references = other ? [reference, other] : [reference];
  const el = (tag, text) => {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    return element;
  };
  const button = (key, click) => {
    const b = el("button", t[key]);
    b.type = "button"; b.dataset.ask = key;
    b.addEventListener("click", click);
    return b;
  };
  function fields() {
    const box = el("div"); box.className = "ask-fields";
    return box;
  }
  const box = el("details"), summary = el("summary", t.title), panel = fields();
  box.className = "notebook-ask"; box.append(summary, panel);
  const status = el("p"), actions = fields(), answer = fields(), notes = fields(), link = fields();
  status.setAttribute("role", "status");
  panel.append(status, actions);
  function field(parent, key, tag = "textarea") {
    const label = el("label", key === "question" ? t.prompt : t[key]), input = el(tag);
    input.name = key;
    if (tag === "textarea") { input.maxLength = 4000; input.rows = 2; }
    label.append(input); parent.append(label);
    return input;
  }
  actions.append(el("p", t.local));
  const project = field(actions, "project", "select"), question = field(actions, "question");
  const decision = field(notes, "decision"), example = field(notes, "example");
  let version = 0, token, proof, pending, ready = false;
  const save = button("save", () => request("save", data => {
    version = data.version; status.textContent = t.saved + " · " + version;
    prepare.hidden = false;
  }));
  let binding;
  const write = button("write", () => window.workspaceFeatures?.start(project.value,undefined,{version,references,binding}));
  write.textContent = document.documentElement.lang === "de" ? "Spezifikation schreiben" : "Write specification";
  write.hidden = true;
  const prepare = button("prepare", () => request("prepare", data => {
    status.textContent = t.ready;
    binding = data.binding;
    write.hidden = !binding || !window.workspaceFeatures?.available(project.value);
  }));
  const reload = button("reload", () => refresh(true));
  const ask = button("ask", () => {
    clearAnswer();
    request("ask", data => {
      proof = data.proof;
      const road = /connect|vernetz|konnektiv|verbind/i.test(question.value);
      answer.append(el("strong", t.evidence), el("p", !data.citations.length ? t.absent : road ? t.limit : t.partial));
      data.citations.forEach((c, i) => {
        const area = fields();
        const inspect = button("inspect", () => request("ask", fresh => {
          const passage = fresh.citations[i];
          if (fresh.proof !== proof || !passage) { clearAnswer(); status.textContent = t.failed; return; }
          area.replaceChildren(el("p", passage.repo + " · " + passage.path + " @ " + passage.revision),
            el("p", t.bytes + " [" + passage.start + ", " + passage.end + ")"));
          const excerpt = el("pre", passage.text);
          excerpt.tabIndex = -1;
          area.append(excerpt, button("back", () => { area.replaceChildren(); inspect.focus(); }));
          excerpt.focus();
        }));
        inspect.textContent += " " + (i + 1) + " · " + t[c.origin] + " · " + c.path + " @ " + c.revision;
        answer.append(el("blockquote", c.text), inspect, area);
      });
      notes.hidden = !project.value && (!suggest || !!other);
      update();
    });
  });
  actions.append(ask, link, answer, notes);
  actions.hidden = notes.hidden = true;
  panel.append(reload);
  reload.hidden = true;
  const privateNote = el("p", t.private), wording = fields();
  notes.append(privateNote, save, prepare, write);
  // An independent correction starts from local wording. Never import
  // restricted project evidence, a saved project decision or model output.
  const propose = button("suggest", () => {
    if (!decision.value.trim() || !example.value.trim()) { (!decision.value.trim() ? decision : example).focus(); return; }
    const text = "### " + t.decision + "\\n\\n" + decision.value.trim() + "\\n\\n### " + t.example + "\\n\\n" + example.value.trim();
    wording.replaceChildren(el("strong", t.edit), el("pre", text), button("insert", () => suggest(text)));
  });
  if (suggest && !other) notes.append(propose, wording);
  function update() {
    ask.disabled = !question.value.trim();
    save.hidden = privateNote.hidden = !project.value;
    propose.hidden = !!project.value;
    save.disabled = !proof || !decision.value.trim() || !example.value.trim();
    wording.replaceChildren();
    binding = undefined;
    prepare.hidden = write.hidden = true;
  }
  function clearAnswer() {
    answer.replaceChildren(); notes.hidden = true; proof = undefined;
    status.textContent = ""; update();
  }
  for (const field of [decision, example]) field.addEventListener("input", update);
  question.addEventListener("input", clearAnswer);
  project.addEventListener("change", () => {
    if (version) question.value = "";
    decision.value = example.value = "";
    refresh(true);
  });
  async function request(action, done) {
    if (pending || !box.isConnected || !box.open || document.hidden || sessionGuard.closed) return;
    actions.inert = true; status.textContent = t.checking; reload.hidden = true;
    const call = pending = new AbortController();
    const current = () => pending === call && box.isConnected && box.open && !sessionGuard.closed;
    async function send(body) {
      const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.any([call.signal, AbortSignal.timeout(30000)])};
      if (body) Object.assign(options, {method:"POST", headers:{"content-type":"application/json","x-csrf-token":token},
        body:JSON.stringify({references, revision, project:project.value, ...body})});
      const response = await fetch("/workspace/notebook-ask", options);
      const data = await response.json();
      if (!current() || !response.ok) throw new Error(data.error);
      if (data.login !== login || data.revision !== revision) { sessionGuard.restart(); throw new Error(); }
      return data;
    }
    try {
      if (!token) token = (await send()).token;
      const data = await send({action, ...(action === "ask" || action === "save" ? {question:question.value} : {}),
        ...(action === "save" || action === "prepare" ? {base:version} : {}),
        ...(action === "save" ? {decision:decision.value, example:example.value, proof} : {})});
      if (current()) { actions.inert = false; status.textContent = ""; done(data); }
    } catch (error) {
      if (!current()) return;
      if (error.message === "held") { status.textContent = t.held; return; }
      clearAnswer(); link.replaceChildren(); actions.hidden = true; reload.hidden = false;
      status.textContent = error.message === "not-found" ? t.denied : t.failed;
    } finally {
      if (pending === call) { actions.inert = false; pending = undefined; }
    }
  }
  function refresh(reset) {
    clearAnswer();
    link.replaceChildren();
    request("open", data => {
      const previous = project.value;
      project.replaceChildren(new Option(t.here, ""), ...data.projects.map(p => new Option(p.name, p.id)));
      project.value = previous;
      project.parentNode.hidden = !data.projects.length;
      if (!data.projects.length) {
        link.append(el("p", t.setup));
        const start = window.workspaceSetup?.start(() => ({reference}), offering);
        if (start) link.append(start);
      }
      if (data.link) {
        const wb = el("a", t[data.link.mode]);
        wb.href = "/workspace?item=" + encodeURIComponent(data.link.ref) + "#workbench";
        link.append(wb);
      }
      if (reset || !ready) {
        version = data.version;
        question.value = data.draft?.question ?? question.value;
        decision.value = data.draft?.decision ?? "";
        example.value = data.draft?.example ?? "";
      }
      ready = true; actions.hidden = false; update();
      if (version) {
        notes.hidden = false;
        status.textContent = t.saved + " · " + version;
        prepare.hidden = data.version !== version || data.draft?.decision !== decision.value ||
          data.draft?.example !== example.value || data.draft?.question !== question.value;
      }
    });
  }
  box.addEventListener("toggle", () => {
    if (box.open) refresh(false);
    else { pending?.abort(); pending = undefined; clearAnswer(); actions.hidden = true; }
  });
  return box;
};
`;
