// Rendered inside the existing private rehearsal dialog.
export const GUIDED_EFFORT_JS = String.raw`
  Object.assign(names,{
    selection:l("Candidate selection","Kandidatenauswahl"), approvals:l("Approvals","Freigaben"),
    recoveryTime:l("Recovery and failed attempts","Wiederherstellung und Fehlversuche"),
    corrections:l("Manual corrections","Manuelle Korrekturen"), evidence:l("Evidence collection","Nachweise erfassen"),
    githubReview:l("Formal GitHub review","Formale GitHub-Prüfung"), onboarding:l("One-time onboarding","Einmalige Einrichtung"),
    reviewSwitches:l("Review app switches","App-Wechsel für die Prüfung"), shells:l("Shell or SSH sessions","Shell- oder SSH-Sitzungen"),
    configuration:l("Server or settings edits","Server- oder Konfigurationsänderungen"),
    pastes:l("Pasted commands, secrets, IDs, SHAs or evidence","Eingefügte Befehle, Geheimnisse, IDs, SHAs oder Nachweise"),
    monitoring:l("Idle monitoring sessions","Wartezeiten mit Überwachung"), failedAttempts:l("Failed attempts","Fehlversuche")
  });
  const effortName = key => key === "recovery" ? names.recoveryTime : key === "switches" ?
    l("Routine app switches","App-Wechsel zur Abstimmung") : names[key];
  function guidedEffort(box,effort) {
    const {current,pair} = effort.report, seconds = current.seconds;
    const status = {pending:names.pending,met:l("Met","Erreicht"),missed:l("Missed","Verfehlt")};
    const time = s => Math.floor(s/60)+" min "+s%60+" s";
    box.append(el("p",l("All participants combined","Alle Beteiligten zusammen")),
      el("strong",join(l("Hands-on coordination","Aktive Abstimmung"),time(seconds.coordination)," / 30 min")),
      el("p",join(l("Human time including reviews","Zeitaufwand einschließlich Prüfungen"),time(seconds.human))),
      el("p",join(names.onboarding,time(seconds.onboarding),names.review,time(seconds.review),names.githubReview,time(seconds.githubReview))));
    box.append(el("p",l("The target allows no routine shell sessions, settings edits, pasted values, app switches or idle monitoring.",
      "Das Ziel schließt Shell-Sitzungen, Konfigurationsänderungen, Einfügen von Werten, App-Wechsel und Warten mit Überwachung im Routineablauf aus.")));
    if (current.recording)
      box.append(el("p",l("Simulation only. This run cannot establish the live target.",
        "Nur Simulation. Dieser Lauf kann das Ziel im Live-Betrieb nicht belegen.")));
    else box.append(el("p",join(l("This run","Dieser Lauf"),status[current.target],
      l("Two consecutive comparable runs","Zwei aufeinanderfolgende vergleichbare Läufe"),status[pair])));
    if (effort.finished) {
      box.append(el("p",join(l("Outstanding time confirmations","Ausstehende Zeitbestätigungen"),String(effort.outstanding))));
      if (!effort.outstanding && !current.measured) box.append(el("p",l(
        "Check selection, approval, review and recovery times. Live runs also require formal GitHub review time.",
        "Zeiten für Auswahl, Freigabe, Prüfung und Wiederherstellung prüfen. Live-Läufe benötigen auch Zeit für die formale GitHub-Prüfung.")));
      if (effort.confirmed) box.append(el("p",l("You confirmed your time.","Deine Zeiten sind bestätigt.")));
    }
    const details = fold(l("Private effort report","Privater Aufwandsbericht"));
    details.dataset.effortReport = "";
    details.append(el("p",l("Aggregate seconds and counts only. Review separately before sharing.",
      "Nur summierte Sekunden und Anzahlen. Vor dem Teilen gesondert prüfen.")),
      el("pre",JSON.stringify(effort.report,null,2)));
    box.append(details);
  }
`;
