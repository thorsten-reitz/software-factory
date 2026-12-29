// Render the controller's projection inside the private #286 dialog. All
// resource decisions and effects stay with the trusted staging worker.
export const STAGING_CSS = `
#rehearsal [data-staging] {border:1px solid var(--line); border-radius:.6rem; margin-block:.9rem; padding:.8rem}
#rehearsal [data-staging] h3 {margin:0; font-size:1.15rem}
#rehearsal [data-staging] :focus-visible {scroll-margin-block:1rem}
#rehearsal [data-staging] dl {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,11rem),1fr)); gap:.5rem;
  background:var(--ground); padding:.65rem; margin-block:.6rem; border-radius:.4rem}
#rehearsal [data-staging] dt {font-size:.9rem; color:var(--muted)}
#rehearsal [data-staging] dd {margin:0}
#rehearsal [data-staging] [role=status] {font-weight:600}
#rehearsal [data-staging] code {white-space:normal; overflow-wrap:anywhere}
#rehearsal [data-staging] button:disabled {color:var(--muted); border-color:var(--line); cursor:default}
#rehearsal [data-staging] input[type=checkbox] {display:inline-block; width:1.1rem; height:1.1rem; vertical-align:middle;
  accent-color:var(--accent); margin-inline:0 .5rem}
`;

export const STAGING_JS = String.raw`
  const stages = {
    preflight:l("Check identity, permissions and limits","Identität, Rechte und Grenzen prüfen"),
    provision:l("Prepare the isolated installation","Isolierte Installation vorbereiten"),
    hold:l("Pause intake","Annahme pausieren"), drain:l("Drain active jobs","Laufende Aufträge abschließen"),
    backup:l("Back up the test state","Testzustand sichern"), upgrade:l("Install the candidate","Kandidat installieren"),
    restart:l("Restart services","Dienste neu starten"), observe:l("Verify inventory and state","Bestand und Zustand prüfen"),
    restore:l("Check a fenced restore","Abgeschottete Wiederherstellung prüfen"),
    rollback:l("Return to the baseline","Zur Ausgangsversion zurückkehren"),
    legacy:l("Verify one Legacy job","Einen Legacy-Auftrag prüfen"),
    fence:l("Isolate remaining work","Verbleibende Aufgaben sperren"),
    revoke:l("Revoke temporary access","Temporäre Zugriffe entziehen"),
    remove:l("Retire owned resources","Eigene Ressourcen abbauen")
  };
  const stageStatus = {
    ready:l("Ready for review","Bereit zur Prüfung"), blocked:l("Blocked","Gesperrt"),
    queued:l("Request queued","Anfrage vorgemerkt"), running:l("In progress","In Arbeit"),
    uncertain:l("Result unknown","Ergebnis unklar"), failed:names.failed,
    cancelled:l("Cancelled","Abgebrochen"), cleaning:l("Cleanup requested","Abbau angefordert"),
    complete:l("Rehearsal infrastructure retired","Testumgebung abgebaut")
  };
  function stagingError(status) {
    if ([401,403,404].includes(status)) return l("Access unavailable. Refresh to check your permissions.",
      "Kein Zugriff. Aktualisieren, um die Berechtigungen zu prüfen.");
    if (status === 412) return l("The plan or run changed. Refresh and review the current limits.",
      "Plan oder Lauf geändert. Aktualisieren und aktuelle Grenzen prüfen.");
    return l("Reply lost. Refresh to check the original request before taking any further action.",
      "Antwort ausgeblieben. Erst aktualisieren und die ursprüngliche Anfrage prüfen.");
  }

  function stagingPlan(profile) {
    const details = fold(l("Versions and required CI","Versionen und erforderliche CI-Prüfungen"));
    details.dataset.manifests = "";
    for (const [label,images] of [[l("Baseline","Ausgangsversion"),profile.baseline],
                                  [l("Candidate","Kandidat"),profile.candidate]]) {
      details.append(el("h4",join(label,images.runner.version)),el("code",images.runner.commit));
      for (const role of ["runner","admin","job"]) {
        const item = images[role];
        details.append(el("p",join(role,l("Protocol","Protokoll")+" "+item.protocol)),el("code",item.digest));
      }
    }
    details.append(el("p",join(names.ci,profile.requiredCI.join(", "))));
    return details;
  }

  function stagingPanel(state,send) {
    const p = state.profile, {status,reason,confirmation,operations} = state;
    const money = cents => (cents/100).toLocaleString(de ? "de-DE" : "en-GB",{style:"currency",currency:"EUR"});
    const box = el("section");
    box.dataset.staging = status;
    const heading = el("h3",l("Isolated staging","Isolierte Testumgebung"));
    heading.id = "staging-heading";
    heading.tabIndex = -1;
    box.setAttribute("aria-labelledby",heading.id);
    const message = el("p",join(stageStatus[status],status !== "blocked" && state.next && stages[state.next]));
    message.setAttribute("role","status");
    box.append(heading,message);
    if (reason) {
      const reasons = {
        changed:l("The plan changed. Have the operator verify its scope.","Plan geändert. Der Betrieb muss den Umfang prüfen."),
        expired:l("Request a fresh, approved profile.","Ein neu freigegebenes Profil anfordern."),
        denied:why.denied, failed:why.failed, uncertain:why.uncertain,
        cancelled:l("Cancellation recorded. Check cleanup receipts.","Abbruch erfasst. Belege für den Abbau prüfen."),
        foreign:l("Ownership cannot be verified. Ask the operator to inspect the pool before any cleanup.",
          "Zugehörigkeit unklar. Vor dem Abbau den Pool durch den Betrieb prüfen lassen."),
        invalid:l("The operator must check the approved profile.","Der Betrieb muss das freigegebene Profil prüfen."),
        budget:l("The approved limits are insufficient. Ask the operator to review them.",
          "Die freigegebenen Grenzen reichen nicht aus. Der Betrieb muss sie prüfen.")
      };
      box.append(el("p",reasons[reason]));
    }
    if (state.residual && status !== "running") box.append(el("strong",l(
      "Resources may remain. Verify ownership and cleanup receipts.",
      "Möglicherweise bestehen noch Ressourcen. Zugehörigkeit und Belege für den Abbau prüfen.")));
    box.append(el("p",join(p.provider === "local" ? l("Local simulation","Lokale Simulation") :
      l("Approved staging pool","Freigegebener Testpool"),p.target,p.baseline.runner.version+" → "+p.candidate.runner.version)));
    const limits = el("dl");
    for (const [label,value] of [
      [l("Profile","Profil"),p.id+" · "+p.revision],
      [l("Cost limit","Kostenlimit"),money(p.maxCostCents)],
      [l("Recorded cost","Erfasste Kosten"),money(state.costCents)],
      [l("Time limit","Zeitlimit"),p.maxMinutes+" min"],
      [l("Storage","Speicher"),p.storageMiB+" MiB"],
      [l("Expires","Gültig bis"),date(p.expiresAt)]
    ]) {
      const group = el("div");
      group.append(el("dt",label),el("dd",value));
      limits.append(group);
    }
    const preview = operations.includes("start") ? box :
      fold(join(l("Approved plan","Freigegebener Plan"),money(state.costCents)+" / "+money(p.maxCostCents)));
    if (preview !== box) {
      preview.dataset.stagingPlan = "";
      box.append(preview);
    }
    preview.append(limits,el("p",join(l("Network","Netz"),p.boundary,l("Test data","Testdaten"),p.fixture)),
      el("p",join(l("Disposable repository","Temporäres Repository"),p.repo)),stagingPlan(p));
    if (state.receipts.length) {
      const receipts = fold(join(l("Confirmed steps","Bestätigte Schritte"),String(state.completed.length)));
      receipts.dataset.receipts = "";
      for (const row of state.receipts)
        receipts.append(el("p",join(stages[row.step],date(row.at))),el("code",row.reference));
      box.append(receipts);
    }
    if (["queued","running","cleaning"].includes(status))
      box.append(el("p",l("You can leave. Reopen this run or refresh the evidence to check progress.",
        "Du kannst die Seite verlassen. Den Lauf erneut öffnen oder die Nachweise aktualisieren, um den Fortschritt zu prüfen.")));
    if (!confirmation) return box;
    if (operations.includes("start")) {
      box.append(el("p",l("The worker checks isolation and CI, pauses jobs, backs up the test state, installs the candidate, verifies a fenced restore, rolls back, checks one Legacy job and removes this run’s resources.",
        "Der Dienst prüft Isolation und CI, pausiert Aufträge, sichert den Testzustand und installiert den Kandidaten. Er prüft die abgeschottete Wiederherstellung, kehrt zur Ausgangsversion zurück, prüft einen Legacy-Auftrag und baut die Ressourcen dieses Laufs ab.")));
      const label = el("label"), consent = el("input");
      consent.type = "checkbox";
      consent.autocomplete = "off";
      label.append(consent,l("I authorise rollback on this test installation to ","Ich genehmige die Rückkehr dieser Testinstallation zu ")+
        p.baseline.runner.version+".");
      const start = button(l("Request staging","Testumgebung anfordern"),"stage-start",() => {
        if (consent.checked) send("stage",{operation:"start",confirmation,rollback:true});
      });
      start.disabled = true;
      consent.onchange = () => { start.disabled = !consent.checked; };
      box.append(label,start);
    }
    if (operations.includes("reconcile"))
      box.append(button(l("Request reconciliation","Abgleich anfordern"),"stage-reconcile",
        () => send("stage",{operation:"reconcile",confirmation})));
    if (operations.includes("cancel"))
      box.append(button(l("Cancel and request cleanup","Abbrechen und Abbau anfordern"),"stage-cancel",
        () => send("stage",{operation:"cancel",confirmation})));
    return box;
  }
`;
