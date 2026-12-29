// Inserted into the scoped PR review. Display captured values as text.
// Only an explicit launch can navigate a new tab to a separate origin.
export const SCENARIO_CSS = `
.scenario-guide { margin-top:1rem; border-top:1px solid var(--line); padding-top:1rem }
.scenario-guide .scenario-layout { display:grid; grid-template-columns:minmax(0,1fr) minmax(20rem,32%); gap:1.5rem; margin-top:1rem }
.scenario-guide section,.scenario-guide aside { min-width:0 }
.scenario-guide .scenario-panel { padding:1rem; border-radius:.75rem; background:var(--soft); margin-bottom:1rem }
.scenario-guide ol,.scenario-guide ul { margin:.5rem 0; padding-inline-start:1.4rem }
.scenario-guide li + li { margin-top:.55rem }
.scenario-guide details { padding:.6rem 0; border-block:1px solid var(--line); margin:.8rem 0 }
.scenario-guide summary { font-weight:600; cursor:pointer; color:var(--accent); padding:.45rem 0 }
.scenario-guide .scenario-row { border:1px solid var(--line); border-radius:.75rem; margin:1rem 0; overflow:hidden }
.scenario-guide .scenario-row[data-mismatch=true] { border:2px solid var(--failText) }
.scenario-guide .scenario-caption { padding:.65rem 1rem; background:var(--soft) }
.scenario-guide .scenario-caption h3 { margin:0; margin-right:auto }
.scenario-guide .scenario-caption code { font-size:.875rem }
.scenario-guide .scenario-outcomes { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); margin:0 }
.scenario-guide .scenario-outcomes > div { padding:.8rem 1rem }
.scenario-guide .scenario-outcomes > div + div { border-inline-start:1px solid var(--line) }
.scenario-guide dt,.scenario-versions { font-size:.875rem; color:var(--muted) }
.scenario-guide dd { font-weight:650; margin:.15rem 0 0 }
.scenario-guide .scenario-why { border-top:1px solid var(--line); padding:.55rem 1rem }
.scenario-guide label { display:block; font-weight:600; margin:.75rem 0 .25rem }
.scenario-guide select,.scenario-guide textarea {
  width:100%; min-width:0; max-width:100%; min-height:2.75rem; border-radius:.5rem;
  border:1px solid var(--muted); color:var(--fg); background:var(--tile); padding:.55rem; font:inherit
}
.scenario-guide textarea { resize:vertical; min-height:7rem; display:block }
.scenario-guide button { margin-block:.4rem }
.scenario-guide .scenario-saved { border-inline-start:.25rem solid var(--accent); padding:.65rem 1rem; background:var(--tile); white-space:pre-wrap }
.scenario-guide button:disabled { cursor:wait }
.scenario-guide :focus-visible { scroll-margin-block:1rem }
@container (max-width:58rem) {
  .scenario-guide .scenario-layout { grid-template-columns:minmax(0,1fr); gap:.5rem }
}
@container (max-width:36rem) {
  .scenario-guide .scenario-outcomes { grid-template-columns:minmax(0,1fr) }
  .scenario-guide .scenario-outcomes > div + div { border-inline-start:0; border-top:1px solid var(--line) }
}
`;

// Like Workbench, retain unsaved text in memory only, across session
// checks and repainting the same authorised view. Never put it in a link.
export const SCENARIO_DRAFT = `
  let scenarioDraft;
  function leaveScenario() {
    if (!scenarioDraft || scenarioDraft.url === location.href) return true;
    if (window.confirm(lang === "de" ? "Ungespeicherte Beobachtung verwerfen?" : "Discard your unsaved observation?")) {
      scenarioDraft = undefined;
      return true;
    }
    history.pushState(scenarioDraft.state,"",scenarioDraft.url);
    return false;
  }
  window.addEventListener("session-ended",() => { scenarioDraft = undefined; });
  window.addEventListener("beforeunload",event => {
    if (!scenarioDraft || sessionGuard.closed) return;
    event.preventDefault();
    event.returnValue = true;
  });
`;

export const SCENARIO_JS = `
      const guide = review.scenario;
      if (!guide || !scenarioId()) return detailMessage(t.gone,false);
      const { preview,versions,rows,observation,binding } = guide;
      const area = el("section",null,"scenario-guide");
      area.dataset.preview = preview.state;
      const label = line();
      label.append(tag(say("Guided scenario","Prüfbeispiel")),tag(guide.criterion),
        el("span",guide.id,"pv-note"),el("span",say("Synthetic sample","Synthetisches Beispiel"),"pv-note"));
      const goal = el("h2",guide.goal);
      area.append(label,goal,el("p",guide.scope));
      const versionsNote = el("p",null,"scenario-versions");
      versionsNote.classList.add("pv-line");
      for (const [name,version] of [[say("Sample","Eingabe"),versions.input],
        [say("Independent expectation","Unabhängige Vorgabe"),versions.expected],
        [say("Previous","Bisher"),versions.previous],[say("Proposed","Vorgeschlagen"),versions.proposed]]) {
        const value = el("span",name + " · " + (valid(version) ? version.slice(0,9) : version));
        value.title = version;
        versionsNote.append(value);
      }
      area.append(versionsNote);
      const layout = el("div",null,"scenario-layout"), comparison = el("section"), side = el("aside");
      function steps(values,ordered = false) {
        const list = el(ordered ? "ol" : "ul");
        for (const value of values) list.append(el("li",value));
        return list;
      }
      const instruction = el("details");
      instruction.open = preview.state !== "available";
      instruction.append(el("summary",say("Reproduce this check","Prüfung nachvollziehen")),
        el("h3",say("Before you start","Voraussetzungen")),steps(guide.preconditions),
        el("h3",say("Steps","Schritte")),steps(guide.steps,true));
      fact(instruction,say("Known limits","Grenzen"),guide.limits);
      const differences = rows.filter(r => r.mismatch);
      comparison.append(el("h2",say("Captured results","Aufgezeichnete Ergebnisse")),
        el("p",say("Differences from expected","Abweichungen von der Vorgabe") + " · " + differences.length + " / " + rows.length,
          differences.length ? "pv-fail" : "pv-note"));
      fact(comparison,say("Delivery impact","Auswirkung auf die Lieferung"),guide.delivery);
      comparison.append(instruction);
      for (const row of rows) {
        const box = el("section",null,"scenario-row"), caption = el("div",null,"scenario-caption");
        box.dataset.record = row.id;
        box.dataset.changed = String(row.changed);
        box.dataset.mismatch = String(row.mismatch);
        const heading = line();
        heading.append(el("h3",row.name),
          el("span",row.counterexample ? say("Counterexample","Gegenbeispiel") : say("Normal case","Normalfall"),"pv-note"));
        caption.append(heading,el("code",row.sample));
        const values = el("dl",null,"scenario-outcomes");
        for (const [key,name] of [["previous",say("Previous","Bisher")],["expected",say("Expected","Erwartet")],
          ["proposed",say("Proposed","Vorgeschlagen")]]) {
          const cell = el("div"), term = el("dt",name);
          term.title = versions[key];
          cell.append(term,el("dd",row[key],key === "proposed" && row.mismatch ? "pv-fail" : ""));
          values.append(cell);
        }
        const detail = el("div",null,"scenario-why"), status = line();
        status.append(el("span",row.changed ? say("Changed","Geändert") : say("Unchanged","Unverändert"),"pv-note"),
          el("strong",row.mismatch ? say("Mismatch","Abweichung") : say("As expected","Wie erwartet"),row.mismatch ? "pv-fail" : ""));
        detail.append(status,el("p",row.why));
        box.append(caption,values,detail);
        comparison.append(box);
      }
      const ux = el("section",null,"scenario-panel");
      ux.append(el("h2",say("Check the interaction","Bedienung prüfen")),el("strong",guide.path));
      const how = el("ol");
      for (const [key,name] of [["keyboard",say("Keyboard","Tastatur")],["feedback",say("Feedback","Rückmeldung")],
        ["loading",say("Loading","Laden")],["error",say("Error","Fehler")],["recovery",say("Recovery","Wiederholen")]]) {
        const step = el("li");
        step.append(el("strong",name + " · "),el("span",guide.ux[key]));
        how.append(step);
      }
      ux.append(how);
      const previewState = el("p",null,"pv-note");
      previewState.setAttribute("role","status");
      const fallback = say("Use the captured results and reproduction steps.","Nutze die Aufzeichnung und die Prüfschritte.");
      const reasons = {
        expired:say("Preview expired.","Vorschau abgelaufen."),
        stale:say("Preview belongs to another revision.","Die Vorschau gehört zu einer anderen Version."),
        unavailable:say("Preview unavailable.","Vorschau nicht verfügbar.")
      };
      const params = new URLSearchParams({revision,ref:selection.ref,finding:scenarioId()});
      const post = body => fetch("/workspace/scenario?" + params,{
        method:"POST",cache:"no-store",redirect:"manual",signal:AbortSignal.timeout(30000),
        headers:{"content-type":"application/json","x-csrf-token":guide.token},
        body:JSON.stringify({binding,...body})
      });
      function denied(res) {
        if (res.type === "opaqueredirect" || [401,403].includes(res.status)) { sessionGuard.restart(); return true; }
        if (res.status === 409) { scenarioDraft = undefined; purge(); location.reload(); return true; }
        if (res.status === 404) { detailMessage(t.gone,false); return true; }
        return false;
      }
      function expire(state) {
        area.dataset.preview = state;
        instruction.open = true;
        previewState.textContent = reasons[state] + " " + fallback;
        previewState.className = "pv-caution";
      }
      if (preview.state !== "available") expire(preview.state);
      else {
        const launch = button(say("Open preview ↗","Vorschau öffnen ↗"),"open-preview",async () => {
          if (Date.now() >= preview.expiresAt) { launch.hidden = true; expire("expired"); return; }
          // Reserve an isolated tab during the user gesture. No preview URL
          // or private workspace context is placed in that tab before the
          // server rechecks the current PR, all originals and preview lease.
          const url = location.href;
          const popup = window.open("about:blank","_blank");
          if (!popup) {
            previewState.textContent = say("Allow a new tab to open the preview.","Erlaube einen neuen Tab für die Vorschau.");
            return;
          }
          popup.opener = null;
          launch.disabled = true;
          try {
            const response = await post({preview:preview.ticket});
            if (sessionGuard.closed || location.href !== url || denied(response)) { popup.close(); return; }
            if (!response.ok) {
              popup.close();
              if (response.status === 412) { await load(); return; }
              throw Error();
            }
            const body = await response.json();
            if (sessionGuard.closed || location.href !== url || popup.closed) { popup.close(); return; }
            if (body.login !== login || body.revision !== revision) { popup.close(); return sessionGuard.restart(); }
            if (Date.now() >= preview.expiresAt) { popup.close(); launch.hidden = true; expire("expired"); return; }
            const dest = popup.document.createElement("a");
            dest.href = body.url;
            dest.rel = "noopener noreferrer";
            dest.referrerPolicy = "no-referrer";
            popup.document.body.append(dest);
            dest.click();
          } catch {
            popup.close();
            expire("unavailable");
          } finally { launch.disabled = false; }
        },"primary");
        ux.append(launch);
        previewState.textContent = say("Opens the candidate in a separate tab. Use only the synthetic sample.",
          "Öffnet den Vorschlag in einem eigenen Tab. Nutze nur das synthetische Beispiel.") + " " +
          say("Build","Version") + " · " + review.head.slice(0,9) + " · " +
          say("Expires","Gültig bis") + " " + new Date(preview.expiresAt).toLocaleString(lang);
      }
      ux.append(previewState);
      side.append(ux);

      const box = el("section",null,"scenario-panel");
      box.append(el("h2",say("My observation","Meine Beobachtung")),note(say(
        "Private to you for this revision. Saving leaves approvals and required reviews unchanged.",
        "Nur für dich und diese Version sichtbar. Freigaben und Pflichtprüfungen bleiben unverändert.")));
      const choices = {
        matched:say("As expected","Wie erwartet"),
        mismatch:say("Mismatch","Abweichung"),
        blocked:say("Unable to test","Nicht prüfbar")
      };
      if (observation) {
        const saved = el("div",null,"scenario-saved");
        saved.tabIndex = -1;
        saved.setAttribute("role","status");
        saved.dataset.result = observation.result;
        saved.append(el("strong",rows.find(r => r.id === observation.record).name + " · " + choices[observation.result]),
          el("p",observation.note),note(observation.actor + " · " + new Date(observation.at).toLocaleString(lang)));
        box.append(saved);
      }
      if (scenarioDraft?.binding !== binding || !guide.canRecord) scenarioDraft = undefined;
      if (!guide.canRecord) box.append(note(say("You have read-only access.","Du hast nur Lesezugriff.")));
      else {
        const status = el("p",null,"pv-note");
        status.setAttribute("role","status");
        const form = el("form");
        form.autocomplete = "off";
        function field(id,name,options) {
          const label = el("label",name), input = el(options ? "select" : "textarea");
          input.id = "observation-" + id;
          input.dataset.action = input.id;
          input.required = true;
          label.htmlFor = input.id;
          if (options) {
            input.add(new Option(say("Choose…","Auswählen…"),""));
            for (const [key,value] of options) input.add(new Option(value,key));
          }
          form.append(label,input);
          return input;
        }
        const record = field("record",say("Record","Datensatz"),rows.map(r => [r.id,r.name]));
        const verdict = field("result",say("What happened?","Was ist passiert?"),Object.entries(choices));
        const noteText = field("note",say("What did you observe?","Was hast du beobachtet?"));
        noteText.maxLength = 500;
        const help = note(say("Up to 500 characters. Leave out secrets, personal data and links.",
          "Bis zu 500 Zeichen. Keine Zugangsdaten, persönlichen Daten oder Links eingeben."));
        help.id = "observation-help";
        noteText.setAttribute("aria-describedby",help.id);
        form.append(help);
        const fields = [record,verdict,noteText];
        const fill = value => {
          record.value = value?.record || "";
          verdict.value = value?.result || "";
          noteText.value = value?.note || "";
        };
        const matches = draft => observation && observation.record === draft.record &&
          observation.result === draft.result && observation.note === draft.note.trim();
        if (scenarioDraft && matches(scenarioDraft)) {
          scenarioDraft = undefined;
          status.textContent = say("Observation saved.","Beobachtung gespeichert.");
        }
        fill(scenarioDraft || observation);
        const remember = () => {
          const draft = {binding,url:location.href,state:history.state,version:scenarioDraft?.version || guide.version,
            record:record.value,result:verdict.value,note:noteText.value};
          scenarioDraft = matches(draft) || !observation && !draft.record && !draft.result && !draft.note ? undefined : draft;
        };
        for (const input of fields) input.addEventListener("input",remember);
        const store = el("button",say("Save observation","Beobachtung speichern"),"primary");
        store.type = "submit";
        store.dataset.action = "save-observation";
        const conflicting = scenarioDraft && scenarioDraft.version !== guide.version;
        if (conflicting) {
          status.className = "scenario-conflict pv-caution";
          status.tabIndex = -1;
          status.textContent = say("Another tab saved an observation. Compare it with your draft before saving again.",
            "In einem anderen Tab wurde gespeichert. Vergleiche die Beobachtung vor dem erneuten Speichern mit deinem Entwurf.");
          store.textContent = say("Save my draft as a new version","Entwurf als neue Version speichern");
        }
        const reset = button(say("Discard edits","Änderungen verwerfen"),"reset-observation",() => {
          scenarioDraft = undefined;
          fill(observation);
          status.textContent = "";
          record.focus();
        },"text");
        form.append(store,reset,status);
        form.addEventListener("submit",async e => {
          e.preventDefault();
          if (store.disabled || !form.isConnected || sessionGuard.closed) return;
          remember();
          if (!scenarioDraft) { status.textContent = say("No changes.","Keine Änderungen."); return; }
          const visit = ++generation;
          const observation = {version:guide.version,result:verdict.value,record:record.value,note:noteText.value};
          for (const field of [...fields,store,reset]) field.disabled = true;
          status.textContent = say("Saving…","Wird gespeichert…");
          try {
            const response = await post({observation});
            if (visit !== generation || denied(response)) return;
            if (response.status === 400) {
              status.textContent = say("Check the selected record and outcome. Enter a note without secrets or links.",
                "Prüfe Datensatz und Ergebnis. Gib eine Notiz ohne Zugangsdaten oder Links ein.");
              for (const field of [...fields,store,reset]) field.disabled = false;
              noteText.focus();
              return;
            }
            if (!response.ok && response.status !== 412) throw Error();
            const body = await response.json();
            if (visit !== generation) return;
            if (response.status === 412 && !body.conflict) { scenarioDraft = undefined; return detailMessage(t.evidenceStale,false); }
            if (body.login !== login || body.revision !== revision) return sessionGuard.restart();
            await load();
            if (visit + 1 === generation) {
              const outcome = root.querySelector(".scenario-conflict") || root.querySelector(".scenario-saved");
              outcome?.focus();
              outcome?.scrollIntoView({block:"nearest"});
            }
          } catch {
            // A lost reply might be a completed write. Only offer a fresh
            // read, retaining the draft until it agrees with the receipt.
            if (visit === generation) detailMessage(say("Save interrupted. Check your observation before retrying.",
              "Speichern unterbrochen. Prüfe die Beobachtung vor einem neuen Versuch."),true);
          }
        });
        box.append(form);
      }
      side.append(box);
      layout.append(comparison,side);
      area.append(layout);
      main.append(area);
`;
