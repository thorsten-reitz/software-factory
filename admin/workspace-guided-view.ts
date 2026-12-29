// Only reviewed choices and opaque confirmations travel back to the controller.
export const GUIDED_CSS = `
#rehearsal [data-guide] {border-inline-start:.25rem solid var(--accent); padding:1rem; margin-block:1rem; background:var(--ground)}
#rehearsal [data-guide] h3 {margin-top:0}
#rehearsal [data-guide] [aria-pressed=true] {font-weight:bold; outline:2px solid currentColor}
#rehearsal [data-guide] input[type=checkbox] {width:1.2rem; height:1.2rem; display:inline; vertical-align:middle; margin-inline-end:.5rem}
#rehearsal [data-guide] button:disabled {color:var(--muted); border-color:var(--line); cursor:default}
#rehearsal [data-guide] article {margin-block:1rem; border:1px solid var(--line); background:var(--tile)}
#rehearsal [data-guide] code {white-space:normal; overflow-wrap:anywhere}
`;
export const GUIDED_JS = String.raw`
  names.effort = l("Confirm time and interruptions","Aufwand und Unterbrechungen bestätigen");
  const guidedStatus = {
    ready:l("Review the plan","Plan prüfen"), approve:l("Approve each scope","Berechtigungen einzeln freigeben"),
    running:l("Checks in progress","Prüfungen laufen"), review:l("Review the four answers","Vier Antworten prüfen"),
    complete:l("Record complete","Protokoll abgeschlossen"), cleanup:l("Check remaining resources","Verbliebene Ressourcen prüfen"),
    changed:l("Plan or access changed","Plan oder Zugriff geändert"), cancelled:l("Cancellation recorded","Abbruch erfasst"),
    pending:l("Waiting for a live source","Live-Quelle ausstehend"), failed:l("Check failed","Prüfung fehlgeschlagen"),
    uncertain:l("Waiting for the original result","Ursprüngliches Ergebnis ausstehend")
  };
  function guidedPanel(data,send) {
    const g = data.guided, r = data.record, p = g.plan, ops = g.operations;
    const section = el("section"), h = el("h3",guidedStatus[g.status]);
    section.dataset.guide = g.status;
    h.tabIndex = -1;
    h.id = "guide-heading";
    section.setAttribute("aria-labelledby",h.id);
    section.append(h);
    const ask = (operation,extra={}) => send("guide",{operation,confirmation:g.confirmation,...extra});
    const money = cents => new Intl.NumberFormat(de ? "de-DE" : "en-GB",{style:"currency",currency:"EUR"}).format(cents/100);
    const notice = {
      running:l("You can leave. My Work will show the next human decision. Refreshing only reads progress.",
        "Du kannst die Seite verlassen. Meine Arbeit zeigt die nächste Entscheidung an. Aktualisieren liest nur den Stand."),
      changed:l("Review the changed scope or expired access with the operator. Register a fresh plan before trying again.",
        "Geänderten Umfang oder abgelaufenen Zugriff mit dem Betrieb prüfen. Vor einem neuen Versuch einen neuen Plan registrieren."),
      cleanup:l("The operator can reconcile ownership in Isolated staging below. Do not start a replacement.",
        "Der Betrieb kann unten in der Testumgebung die Zuordnung abgleichen. Keinen Ersatz starten."),
      pending:l("The approved adapter or original evidence is missing. The live step stays pending.",
        "Freigegebener Adapter oder Originalnachweis fehlt. Die Live-Prüfung bleibt offen."),
      uncertain:l("Refresh to reconcile the original receipt. Do not repeat the model call or publication.",
        "Aktualisieren, um den Originalbeleg abzugleichen. Modellaufruf oder Veröffentlichung nicht wiederholen."),
      failed:l("Check the private evidence and remaining resources with the operator before another run.",
        "Vor dem nächsten Lauf private Nachweise und verbliebene Ressourcen mit dem Betrieb prüfen."),
      cancelled:l("Check the teardown receipt before starting another run.","Vor einem neuen Lauf den Abbaubeleg prüfen."),
      complete:r.recording ? l("Simulation recorded. Live OFF engineering and independent domain review remain pending.",
        "Simulation protokolliert. Live-Entwicklung für OFF und unabhängige fachliche Prüfung bleiben offen.") :
        l("Review the private summary. Merging and production require separate decisions.",
          "Private Zusammenfassung prüfen. Merge und Produktion erfordern eigene Entscheidungen.")
    };
    const message = el("p",notice[g.status] || join(l("Next","Als Nächstes"),g.actor));
    message.setAttribute("role","status");
    section.append(message);
    if (g.removed) section.append(el("strong",l("Teardown verified","Abbau bestätigt")));
    if (p) {
      const plan = fold(join(l("Approved scope","Freigegebener Umfang"),r.target,p.repo));
      plan.dataset.guidedPlan = "";
      plan.open = ["ready","approve"].includes(g.status);
      plan.append(el("p",join(r.previous+" → "+r.version,r.project,p.boundary)),
        el("code",r.candidate),el("p",join(p.limit+" min",l("Staging","Testumgebung")+" ≤ "+money(p.stagingCost),
          l("Expires","Gültig bis"),date(p.expiresAt))),
        el("p",l("Back up and upgrade the isolated installation. Run the read-only assistant alongside one Legacy job. Verify a restricted excerpt and recover one interrupted handover. Restore under hold, roll back, revoke access and remove the test installation.",
          "Testumgebung sichern und aktualisieren. Nur lesende Assistenz parallel zu einem Legacy-Auftrag ausführen. Geschützten Auszug prüfen und eine unterbrochene Übergabe abgleichen. Gesperrt wiederherstellen, zurückrollen, Zugriff entziehen und Testumgebung abbauen.")),
        el("p",r.recording ? l("All recipients are local simulations. No external writes or charges.",
          "Alle Empfänger sind lokal simuliert. Keine externen Änderungen oder Kosten.") :
          l("Only approved recipients may receive test data. Specification review, implementation merge and production stay separate.",
          "Nur freigegebene Empfänger erhalten Testdaten. Spezifikationsprüfung, Implementierungs-Merge und Produktion bleiben getrennt.")));
      const scopes = {
        provider:join(l("Model calls for four reviews","Modellaufrufe für vier Prüfungen"),p.provider,p.model,p.assistant,
          "≤ "+p.maxCalls+" "+l("calls","Aufrufe"),"≤ "+money(p.maxCostCents)),
        repository:join(l("Read approved guides, label events, PR and CI","Freigegebene Leitfäden, Label-Ereignisse, PR und CI lesen"),p.repo,p.legacyRepo,p.observer),
        publication:join(l("One disposable Legacy issue","Ein temporäres Legacy-Issue"),p.legacyRepo || p.repo,p.publisher,
          l("Reviewed handover","Geprüfte Übergabe"),p.repo)
      };
      for (const k of Object.keys(scopes)) {
        const allowed = !g.missing.includes(k);
        plan.append(el("p",join(names[k],scopes[k],allowed && l("Approved","Freigegeben"))));
        if (ops.includes(k)) plan.append(button(join(l("Approve","Freigeben"),names[k]),"guide-"+k,() => ask(k)));
      }
      section.append(plan);
    }
    if (ops.includes("request")) {
      const label = el("label"), input = el("input");
      input.type = "checkbox";
      input.autocomplete = "off";
      label.append(input,l("Authorise rollback of this test installation to ","Rückkehr dieser Testumgebung genehmigen auf ")+r.previous);
      const start = button(l("Request rehearsal","Probe anfordern"),"guide-request",() => {
        if (input.checked) ask("request",{rollback:true});
      });
      start.disabled = true;
      input.onchange = () => { start.disabled = !input.checked; };
      section.append(label,start);
    }
    if (ops.includes("cancel")) section.append(button(l("Cancel and clean up","Abbrechen und abbauen"),"guide-cancel",() => ask("cancel")));
    if (g.reviews) {
      section.append(el("p",join(l("Independent reviewer","Unabhängige Prüfung"),g.actor)),
        el("p",l("Only your decisions change the isolated draft. This exercise checks one acceptance and one rejection.",
          "Nur deine Entscheidungen ändern den isolierten Entwurf. Diese Probe prüft eine Annahme und eine Ablehnung.")));
      g.reviews.forEach((item,k) => {
        const card = el("article");
        card.dataset.answer = k;
        card.append(el("strong",(k+1)+". "+item.answer));
        for (const c of item.citations) card.append(el("p",join(c.label,c.text)));
        item.edits.forEach((edit,j) => {
          const change = el("p");
          change.append(el("del",edit.before)," → ",el("ins",edit.after));
          card.append(change);
          if (ops.includes("choose")) for (const choice of ["accept","reject"]) {
            const selected = g.draft?.[j] === choice;
            const control = button(join(choice === "accept" ? l("Accept","Annehmen") : l("Reject","Ablehnen"),
              String(j+1),selected && l("Selected","Ausgewählt")),"guide-"+choice+"-"+j,() => ask("choose",{edit:j,choice}));
            control.setAttribute("aria-pressed",String(selected));
            card.append(control);
          }
        });
        section.append(card);
      });
      if (ops.includes("decide")) {
        const choices = [g.draft?.[0],g.draft?.[1]];
        const confirm = button(l("Confirm both decisions","Beide Entscheidungen bestätigen"),"guide-decide",() => ask("decide",{choices}));
        confirm.disabled = !choices.every(Boolean);
        section.append(confirm);
      }
    }
    if (g.legacy) section.append(el("p",join("Legacy #"+g.legacy.issue,"PR #"+g.legacy.pr,g.legacy.head,
      l("Handover","Übergabe")+" #"+g.legacy.linked)),el("p",join(...g.decisions.map(c => c === "accept" ?
        l("Accepted","Angenommen") : l("Rejected","Abgelehnt")))));
    if (data.effort.report) section.append(button(l("Record effort","Aufwand erfassen"),"guide-effort",() => {
      const effort = dialog.querySelector("[data-effort]");
      effort.open = true;
      effort.firstChild.focus();
    }));
    return section;
  }
`;
