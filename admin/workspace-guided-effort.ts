// Rendered inside the existing private rehearsal dialog.
export const GUIDED_EFFORT_CSS = `
#rehearsal [data-auto-time] {display:block; color:var(--muted); margin-bottom:.75rem; font-variant-numeric:tabular-nums}
#rehearsal [data-guided-effort] select {
  display:block; width:100%; max-width:23rem; font:inherit; background:var(--tile); color:inherit;
  padding:.4rem; border:1px solid var(--muted); border-radius:.3rem; margin-block-start:.25rem;
}
#rehearsal [data-guided-effort] button:disabled {color:var(--muted); border-color:var(--line); cursor:default}
#rehearsal [data-guided-effort] [hidden] {display:none}
#rehearsal [data-effort-zero] {
  display:inline-block; width:1.15rem; height:1.15rem; accent-color:var(--accent);
  margin-inline:0 .45rem; vertical-align:middle;
}
#rehearsal [data-effort-group] label {
  display:flex; flex-wrap:wrap; align-items:center; gap:.35rem; justify-content:space-between;
  margin-inline:.5rem;
}
#rehearsal [data-effort-group] input {width:7rem; max-width:100%; border-radius:.25rem}
#rehearsal [data-effort-group] details {margin-inline-start:.5rem}
`;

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
  const effortTime = s => Math.floor(s/60)+" min "+s%60+" s";
  function teamEffort(effort) {
    const {current,pair} = effort.report, seconds = current.seconds;
    const status = {pending:names.pending,met:l("Met","Erreicht"),missed:l("Missed","Verfehlt")};
    const box = fold(l("Team effort","Aufwand im Team"));
    box.dataset.effortTeam = "";
    box.append(el("strong",join(l("Hands-on coordination","Aktive Abstimmung"),effortTime(seconds.coordination)+" / 30 min")),
      el("p",join(l("Human time including reviews","Zeitaufwand einschließlich Prüfungen"),effortTime(seconds.human))),
      el("p",join(names.onboarding,effortTime(seconds.onboarding),names.review,effortTime(seconds.review),
        names.githubReview,effortTime(seconds.githubReview))),
      el("p",join(l("Elapsed","Gesamtdauer"),effortTime(effort.elapsed),l("Machine waits","Wartezeiten"),effortTime(effort.wait))));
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
    }
    const details = fold(l("Private effort report","Privater Aufwandsbericht"));
    details.dataset.effortReport = "";
    details.append(el("p",l("Aggregate seconds and counts only. Review separately before sharing.",
      "Nur summierte Sekunden und Anzahlen. Vor dem Teilen gesondert prüfen.")),
      el("pre",JSON.stringify(effort.report,null,2)));
    box.append(details);
    return box;
  }

  function renderGuidedEffort(data,send) {
    const {effort:e,editor} = data;
    const box = fold(join(l("Effort","Aufwand"),e.running && effortName(e.running),
      e.confirmed && l("Confirmed","Bestätigt")));
    box.dataset.effort = e.running || "idle";
    box.dataset.guidedEffort = "";
    if (editor) {
      if (e.running) {
        box.append(el("p",e.finished ?
          l("Timing ended with this run. Stop the timer to check the recorded time.",
            "Die Zeitmessung endete mit dem Lauf. Stoppe den Timer, um die Zeiten zu prüfen.") :
          l("Timing continues after you leave. Stop before switching tasks.",
            "Die Zeitmessung läuft beim Verlassen weiter. Stoppe den Timer vor einem Aufgabenwechsel.")),
          button(join(l("Stop timer","Timer stoppen"),effortName(e.running)),"stop",() => send("stop")));
      } else editEffort(box,e,data.guided,send);
    }
    box.append(teamEffort(e));
    return box;
  }

  function editEffort(box,e,guide,send) {
    let start;
    if (!e.finished) {
      const label = el("label",l("Activity","Tätigkeit")), select = el("select");
      select.dataset.effortTimer = "";
      for (const key of e.timers) {
        const option = el("option",effortName(key));
        option.value = key;
        select.append(option);
      }
      if (guide.activity) box.append(el("p",l(
        "Automatic timing is paused here. Return to Current step or Evidence to resume. Use the manual timer for work elsewhere.",
        "Die automatische Zeitmessung pausiert hier. Sie läuft unter Aktueller Schritt oder Nachweise weiter. Nutze den manuellen Timer für andere Arbeiten.")));
      select.value = guide.activity || "coordination";
      label.append(select);
      start = button(l("Start manual timer","Manuellen Timer starten"),"start-effort",() => send("start",{timer:select.value}));
      box.append(label,start,el("p",l("Manual timing replaces automatic timing until you stop it.",
        "Der manuelle Timer ersetzt die automatische Zeitmessung, bis du ihn stoppst.")));
    }
    if (e.confirmed) {
      box.dataset.confirmed = "true";
      box.append(el("p",l("Your effort is confirmed. Changes need a new confirmation.",
        "Dein Aufwand ist bestätigt. Änderungen erfordern eine neue Bestätigung.")));
    } else if (e.finished) box.append(el("p",l(
      "Check your recorded time and add any missing work before confirming. Only confirm zero if you did no work.",
      "Prüfe die erfasste Zeit und ergänze fehlenden Aufwand. Bestätige null nur, wenn du nicht mitgearbeitet hast.")));
    const summary = el("p");
    const edit = fold(l("Check your times and counts","Eigene Zeiten und Anzahlen prüfen"));
    edit.dataset.effortEdit = "";
    edit.append(el("p",l("Enter only your own work. Include failed attempts and repeated setup. Count each second once.",
      "Nur deinen eigenen Aufwand eintragen. Fehlversuche und erneute Einrichtung mitzählen. Jede Sekunde einmal zählen.")));
    box.append(summary,edit);
    const fields = {};
    const groups = [
      ["work",l("Coordination","Abstimmung"),["selection","setup","approvals","coordination","recovery","corrections","evidence"]],
      ["review",l("Review and onboarding","Prüfung und Ersteinrichtung"),["review","githubReview","onboarding"]],
      ["interruptions",l("Interruptions and switches","Unterbrechungen und Wechsel"),
        ["interruptions","failedAttempts","reentries","switches","reviewSwitches"]],
      ["manual",l("Manual steps","Manuelle Schritte"),["shells","configuration","pastes","monitoring"]]
    ];
    for (const [id,title,keys] of groups) {
      const group = fold(title);
      group.dataset.effortGroup = id;
      for (const key of keys) {
        const label = el("label",effortName(key)+(e.timers.includes(key) ? " (s)" : ""));
        const input = fields[key] = el("input");
        input.name = key;
        input.type = "number";
        input.min = "0";
        input.max = "2678400";
        input.required = true;
        input.value = String(e.own[key]);
        label.append(input);
        group.append(label);
      }
      edit.append(group);
    }
    const save = action => {
      const totals = {};
      for (const [key,input] of Object.entries(fields)) {
        if (!input.validity.valid) {
          edit.open = input.closest("details").open = true;
          input.reportValidity();
          return;
        }
        totals[key] = input.valueAsNumber;
      }
      if (action === "confirmEffort" && !Object.values(totals).some(Boolean) && !zero.checked) return;
      send(action,{totals});
    };
    const correct = button(l("Save corrections","Korrekturen speichern"),"correct",() => save("correct"));
    edit.append(correct);
    const zeroLabel = el("label"), zero = el("input");
    zero.dataset.effortZero = "";
    zero.type = "checkbox";
    zero.autocomplete = "off";
    zeroLabel.append(zero,l("I spent no time on this run.","Ich hatte bei diesem Lauf keinen Aufwand."));
    const confirm = button("","confirmEffort",() => save("confirmEffort"));
    if (e.finished) box.append(zeroLabel,confirm);
    function refresh() {
      const rows = Object.entries(fields);
      const changed = rows.some(([key,input]) => input.valueAsNumber !== e.own[key]);
      const nonzero = rows.filter(([,input]) => input.valueAsNumber > 0);
      const none = rows.every(([,input]) => input.valueAsNumber === 0);
      const entries = nonzero.map(([key,input]) =>
        effortName(key)+" "+(e.timers.includes(key) ? effortTime(input.valueAsNumber) : input.value));
      summary.textContent = join(l("Your effort","Dein Aufwand"),...(entries.length ? entries :
        [e.confirmed || changed ? "0 s" : l("No time recorded","Keine Zeit erfasst")]),
        changed && l("Unsaved","Nicht gespeichert"));
      if (start) start.disabled = changed;
      correct.disabled = !changed;
      confirm.hidden = e.confirmed && !changed;
      zeroLabel.hidden = !none || confirm.hidden;
      confirm.disabled = none && !zero.checked;
      confirm.textContent = none ? l("Confirm zero effort","Keinen Aufwand bestätigen") :
        l("Confirm my complete effort","Meinen gesamten Aufwand bestätigen");
    }
    edit.oninput = () => { zero.checked = false; refresh(); };
    zero.onchange = refresh;
    refresh();
  }
`;
