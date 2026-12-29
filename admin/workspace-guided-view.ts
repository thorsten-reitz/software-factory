// The controller owns assignments and permissions. Only the local demo can
// offer links between its fixed loopback views. Nothing here changes identity.
export const GUIDED_CSS = `
#rehearsal [hidden] {display:none !important}
#rehearsal:has([data-guide]) {width:min(48rem,95vw); padding:clamp(.9rem,2.8vw,1.65rem)}
#rehearsal .guide-row {display:flex; align-items:center; gap:.5rem; flex-wrap:wrap}
#rehearsal .guide-heading {display:flex; align-items:start; justify-content:space-between; gap:1rem}
#rehearsal .guide-heading h2 {font-size:1.25rem; margin:0}
#rehearsal .guide-heading button {margin:0; padding:.25rem .6rem; color:var(--fg); border-color:var(--line)}
#rehearsal .guide-heading p, #rehearsal .guide-meta {color:var(--muted); font-size:.92rem; margin:.2rem 0}
#rehearsal .guide-tabs {display:flex; gap:.3rem; flex-wrap:wrap; border-bottom:1px solid var(--line); margin:.75rem 0 1rem}
#rehearsal .guide-tabs button {border:0; border-radius:0; margin:0; padding:.45rem .6rem; font-size:.94rem}
#rehearsal .guide-tabs [aria-pressed=true] {font-weight:650; color:var(--fg); box-shadow:inset 0 -.18rem var(--accent)}
#rehearsal .guide-tabs [data-run=refresh] {margin-inline-start:auto}
#rehearsal [data-guide] h3 {font-size:1.3rem; line-height:1.28; margin:.3rem 0 .55rem}
#rehearsal [data-guide] h4 {margin:.4rem 0; font-size:1rem}
#rehearsal .guide-progress {display:flex; list-style:none; gap:.4rem; padding:0; margin:.25rem 0 1.1rem}
#rehearsal .guide-progress li {flex:1; min-width:0; font-size:.86rem; border-top:.23rem solid var(--line);
  color:var(--muted); padding-top:.3rem}
#rehearsal .guide-progress [data-past] {border-color:var(--accent); color:var(--fg)}
#rehearsal .guide-progress [aria-current] {border-color:var(--accent); color:var(--accent); font-weight:700}
#rehearsal .guide-caption {font-size:.88rem; font-weight:650; color:var(--accent)}
#rehearsal .guide-facts {display:flex; flex-wrap:wrap; gap:.5rem 1.6rem; background:var(--ground);
  border-radius:.55rem; padding:.75rem 1rem; margin:.85rem 0}
#rehearsal .guide-facts dt {font-size:.9rem; color:var(--muted)}
#rehearsal .guide-facts dd {font-weight:600; margin:0}
#rehearsal [data-guide] code {white-space:normal; overflow-wrap:anywhere}
#rehearsal [data-guide] details {border:0}
#rehearsal [data-guide] summary {padding:.3rem 0}
#rehearsal .guide-callout {margin:.8rem 0; padding:.75rem 1rem; border-radius:.55rem; background:var(--sel)}
#rehearsal .guide-warning {background:var(--urgent); border:1px solid var(--urgentLine)}
#rehearsal [data-guide] input[type=checkbox] {width:1.2rem; height:1.2rem; display:inline; vertical-align:middle;
  margin-inline:0 .55rem; accent-color:var(--accent)}
#rehearsal [data-guide] button {margin-inline-end:0; padding:.45rem .8rem}
#rehearsal [data-guide] button:disabled {color:var(--muted); border-color:var(--line); cursor:default}
#rehearsal [data-guide] button[aria-pressed=true], #rehearsal .guide-primary:enabled {
  background:var(--accent); border-color:var(--accent); color:var(--accentFg); font-weight:650}
#rehearsal .guide-permit {border-bottom:1px solid var(--line); padding:.6rem 0; display:flex; align-items:center; flex-wrap:wrap; gap:.6rem}
#rehearsal .guide-permit div {flex:1 1 16rem; min-width:0}
#rehearsal .guide-permit p {margin:.18rem 0; font-size:.94rem}
#rehearsal [data-guide] article {background:transparent; padding:.75rem 0; border:0; border-bottom:1px solid var(--line); white-space:normal}
#rehearsal [data-guide] article p {margin:.15rem 0}
#rehearsal [data-guide] blockquote {margin:.5rem 0; border-inline-start:2px solid var(--line); padding-inline-start:.8rem}
#rehearsal .guide-edit {margin:.8rem 0; background:var(--ground); border-radius:.5rem; padding:.8rem}
#rehearsal .guide-edit del, #rehearsal .guide-edit ins {display:block; margin:.25rem 0}
#rehearsal .guide-edit ins {text-decoration:none; font-weight:600}
#rehearsal .guide-edit button {font-size:.94rem}
#rehearsal [data-guide] :focus-visible {scroll-margin-block:1rem}
#rehearsal .guide-next {margin-top:1.2rem; padding-top:.9rem; border-top:1px solid var(--line)}
#rehearsal .guide-next p {margin:0 0 .4rem}
#rehearsal .guide-next a {display:inline-block; color:var(--accent); padding:.35rem 0; text-underline-offset:.2em}
#rehearsals [data-run=open][data-guided] {display:block; padding:.6rem .8rem; border-color:var(--line); width:100%; margin:.5rem 0}
#rehearsals [data-guided] strong {display:block}
#rehearsals [data-guided] small {display:block; color:var(--muted)}
#rehearsals [data-guided][data-mine] {background:var(--sel); border-color:var(--selLine)}
@media (max-width:42rem) {
  #rehearsal .guide-progress span {position:absolute; height:1px; width:1px; overflow:hidden; clip-path:inset(50%)}
  #rehearsal .guide-progress {margin-bottom:.5rem}
}
`;
export const GUIDED_JS = String.raw`
  const guideRoles = {...names,reviewer:l("Independent reviewer","Unabhängige Prüfung")};
  const guideSteps = [
    l("Request","Anfrage"),l("Approvals","Freigaben"),l("Checks","Prüflauf"),l("Review","Prüfung"),l("Finish","Abschluss")
  ];
  const guidedStatus = {
    ready:l("Request rehearsal","Probe anfordern"), approve:l("Approve permissions","Berechtigungen freigeben"),
    running:l("Checks in progress","Prüflauf läuft"), review:l("Review answers and edits","Antworten und Änderungen prüfen"),
    complete:l("Rehearsal complete","Probe abgeschlossen"), cleanup:l("Reconcile cleanup","Abbau abgleichen"),
    changed:l("Plan or access changed","Plan oder Zugriff geändert"), cancelled:l("Cancellation recorded","Abbruch erfasst"),
    pending:l("Waiting for a live source","Live-Quelle ausstehend"), failed:l("Check failed","Prüfung fehlgeschlagen"),
    uncertain:l("Verify the original result","Ursprüngliches Ergebnis prüfen")
  };
  const guideTime = l("Confirm your time","Zeit bestätigen");
  const guidePhases = {
    install:l("Preparing the test installation","Testumgebung wird vorbereitet"),
    exercise:l("Checking answers and handover","Antworten und Übergabe werden geprüft"),
    retire:l("Verifying recovery and cleanup","Wiederherstellung und Abbau werden geprüft"),
    saving:l("Saving the rehearsal record","Protokoll wird gespeichert")
  };
  const person = (role,actor) => guideRoles[role]+" (@"+actor+")";
  function guidedItem(row) {
    const task = row.tasks[0], state = guidedStatus[row.guided];
    const waiting = ["ready","approve","review","cleanup"].includes(row.guided);
    const action = task ? join(l("For you","Für dich"),task === "effort" ? guideTime : state) :
      waiting ? join(l("Waiting for","Warten auf")+" "+person(row.role,row.actor),state) : state;
    const b = button("","open",() => load(row.run));
    b.dataset.guided = row.guided;
    if (task) b.dataset.mine = "";
    b.append(el("strong",join(row.name,action)),el("small",join(row.recording && l("Simulation","Simulation"),
      row.target,row.candidate.slice(0,10),date(row.startedAt),
      task === "effort" && state)));
    return b;
  }

  // Offer direct links to the next participants in the demo. Each port still
  // authenticates exactly one fixed identity. Installed responses omit ports.
  function demoLink(data,actor) {
    const ports = data.demoPorts, p = ports?.[actor];
    if (!data.record.recording || location.hostname !== "127.0.0.1" || location.protocol !== "http:" ||
        !["owner","author","contributor"].includes(actor) || !Number.isInteger(p) || p < 1 || p > 65535 ||
        !Number.isInteger(ports[login]) || ports[login] !== Number(location.port) || p === ports[login]) return;
    const url = new URL("http://127.0.0.1:"+p+"/workspace");
    url.searchParams.set("view","work");
    url.searchParams.set("lang",de ? "de" : "en");
    url.searchParams.set("theme",document.documentElement.dataset.theme === "navy" ? "navy" : "light");
    url.hash = "rehearsal-"+data.record.run;
    const label = {owner:l("Operator + project owner","Betrieb + Projektleitung"),
      author:guideRoles.reviewer,contributor:names.consultant}[actor];
    const link = el("a",l("Open demo as ","Demo öffnen als ")+label+" →");
    link.dataset.demo = actor;
    link.href = url.href;
    link.rel = "noreferrer";
    return link;
  }

  function demoTimeLinks(data,container) {
    for (const person of data.demoPending || []) {
      const link = demoLink(data,person);
      if (link) container.append(el("br"),link);
    }
  }

  function guideScope(g,r,ask) {
    const p = g.plan, box = el("div"), money = cents =>
      (cents/100).toLocaleString(de ? "de-DE" : "en-GB",{style:"currency",currency:"EUR"});
    const scopes = {
      provider:[l("Model spend","Modellkosten"),join(p.provider,p.model,p.assistant,
        "≤ "+p.maxCalls+" "+l("calls","Aufrufe"),"≤ "+money(p.maxCostCents))],
      repository:[l("Repository access","Repository-Zugriff"),
        join(l("Read guides, issue history, PR and CI","Leitfäden, Issue-Verlauf, PR und CI lesen"),p.repo,p.legacyRepo,p.observer)],
      publication:[l("External publication","Externe Veröffentlichung"),
        join(l("One Legacy test issue","Ein Legacy-Test-Issue"),p.legacyRepo || p.repo,p.publisher,l("Reviewed handover","Geprüfte Übergabe"),p.repo)]
    };
    const approve = g.status === "approve" && g.roles.includes("owner");
    const summary = fold(l("Scope, recipients and limits","Umfang, Empfänger und Grenzen"));
    summary.dataset.guidedPlan = "";
    summary.append(el("p",join(r.project,p.repo,p.boundary,l("Expires","Gültig bis"),date(p.expiresAt))),
      el("p",l("Candidate","Kandidat")),el("code",r.candidate),
      el("p",l("Back up the installation, upgrade under hold, run four read-only turns alongside a Legacy job, test a restricted excerpt and recover an interrupted handover. Check the restore, roll back and remove the installation.",
        "Sicherung erstellen, unter Sperre aktualisieren, vier lesende Assistenzschritte parallel zu einem Legacy-Auftrag ausführen, einen geschützten Auszug prüfen und eine Übergabe wiederherstellen. Wiederherstellung prüfen, zurückrollen und Testumgebung abbauen.")));
    if (g.status === "ready" || approve) {
      const dl = el("dl");
      dl.className = "guide-facts";
      for (const [name,value] of [
        [l("Installation","Installation"),r.previous+" → "+r.version],
        [l("Staging limit","Betriebsgrenze"),p.limit+" min · "+money(p.stagingCost)],
        [l("Model limit","Modellgrenze"),money(p.maxCostCents)]
      ]) {
        const field = el("div");
        field.append(el("dt",name),el("dd",value));
        dl.append(field);
      }
      box.append(dl);
    }
    box.append(summary);
    for (const [scope,[title,body]] of Object.entries(scopes)) {
      const row = el("div"), text = el("div");
      row.className = "guide-permit";
      row.dataset.permission = scope;
      text.append(el("strong",title),el("p",body));
      row.append(text);
      if (g.operations.includes(scope)) {
        const permit = button(l("Approve","Freigeben"),"guide-"+scope,() => ask(scope));
        permit.setAttribute("aria-label",permit.textContent+" · "+title);
        row.append(permit);
      } else if (!g.missing.includes(scope)) row.append(el("strong",l("Approved","Freigegeben")));
      (approve ? box : summary).append(row);
    }
    return box;
  }

  function guideReview(g,ask) {
    const box = el("div"), choices = [g.draft?.[0],g.draft?.[1]];
    const both = choices.every(Boolean), same = both && choices[0] === choices[1];
    const rule = l("For this exercise, accept one edit and reject the other. Either order works.",
      "Für diese Probe eine Änderung annehmen und die andere ablehnen. Die Reihenfolge ist frei.");
    box.append(el("p",l("Check the four answers against their sources. ","Prüfe die vier Antworten anhand der Quellen. ")+rule));
    const titles = [l("Endpoint tolerance","Toleranz für Endpunkte"),l("Disconnected loops","Getrennte Schleifen"),
      l("Network connectivity","Netzzusammenhang"),l("Proposed criteria","Vorgeschlagene Kriterien")];
    g.reviews.forEach((item,k) => {
      const card = el("article");
      card.dataset.answer = k;
      card.append(el("strong",(k+1)+". "+titles[k]),el("p",item.answer));
      const sources = fold(l("Sources","Quellen")+" ("+item.citations.length+")");
      for (const c of item.citations) sources.append(el("code",c.label),el("blockquote",c.text));
      card.append(sources);
      box.append(card);
    });
    if (!g.operations.includes("choose")) return box;
    g.reviews[3].edits.forEach((edit,j) => {
      const group = el("section"), h = el("strong",l("Edit ","Änderung ")+(j+1));
      group.className = "guide-edit";
      group.dataset.edit = j;
      h.id = "edit-"+j;
      group.setAttribute("aria-labelledby",h.id);
      group.append(h,el("del",edit.before),el("ins",edit.after));
      const controls = el("div");
      controls.className = "guide-row";
      for (const choice of ["accept","reject"]) {
        const chosen = choices[j] === choice;
        const label = choice === "accept" ? l("Accept","Annehmen") : l("Reject","Ablehnen");
        const b = button((chosen ? "✓ " : "")+label,"guide-"+choice+"-"+j,() => {
          if (!chosen) ask("choose",{edit:j,choice});
        });
        b.setAttribute("aria-pressed",String(chosen));
        b.setAttribute("aria-label",label+" · "+h.textContent);
        if (same && !chosen) b.setAttribute("aria-describedby","guide-hint");
        controls.append(b);
      }
      group.append(controls);
      box.append(group);
    });
    const hint = el("p",same ? (choices[0] === "accept" ? l("Both edits are accepted. Change one to Reject.",
      "Beide Änderungen sind angenommen. Lehne eine davon ab.") : l("Both edits are rejected. Change one to Accept.",
      "Beide Änderungen sind abgelehnt. Nimm eine davon an.")) :
      both ? l("One accepted and one rejected. Confirm to finish this review.","Eine Änderung angenommen und eine abgelehnt. Bestätige die Prüfung.") :
      choices.some(Boolean) ? l("One choice saved. Decide on the other edit.","Eine Auswahl gespeichert. Entscheide über die andere Änderung.") : rule);
    hint.dataset.choiceStatus = same ? "conflict" : both ? "ready" : "pending";
    hint.id = "guide-hint";
    hint.className = "guide-callout"+(same ? " guide-warning" : "");
    hint.setAttribute("role",same ? "alert" : "status");
    const confirm = button(l("Confirm both decisions","Beide Entscheidungen bestätigen"),"guide-decide",() => {
      if (both && !same) ask("decide",{choices});
    });
    confirm.setAttribute("aria-describedby",hint.id);
    confirm.className = "guide-primary";
    confirm.disabled = !both || same;
    box.append(hint,confirm);
    return box;
  }
  function guidedPanel(data,send,show) {
    const {guided:g,record:r,effort} = data, status = g.status, ops = g.operations;
    const ask = (operation,extra={}) => send("guide",{operation,confirmation:g.confirmation,...extra});
    const actor = role => person(role,g.actors[role]);
    const mine = g.roles.includes(g.role), canReview = ops.includes("choose");
    const waiting = ["ready","approve","review"].includes(status) && !mine;
    const section = el("section"), h = el("h3");
    section.dataset.guide = status;
    h.id = "guide-heading";
    h.tabIndex = -1;
    section.setAttribute("aria-labelledby",h.id);
    const main = (name,action,fn) => {
      const b = button(name,action,fn);
      b.className = "guide-primary";
      return b;
    };
    const mixed = r.steps.find(s => s.id === "assistant")?.reason === "edit-mix";
    const step = {ready:0,approve:1,running:g.phase === "saving" ? 4 : 2,review:3,complete:4}[status];
    if (step !== undefined) {
      const progress = el("ol");
      progress.className = "guide-progress";
      guideSteps.forEach((text,i) => {
        const li = el("li");
        if (i === step) li.setAttribute("aria-current","step");
        if (i < step) li.dataset.past = "";
        li.append(el("span",(i < step ? "✓ " : (i+1)+" ")+text));
        progress.append(li);
      });
      section.append(progress);
    }
    const prompt = el("div");
    prompt.className = "guide-caption";
    prompt.textContent = join(step !== undefined && l("Step ","Schritt ")+(step+1)+"/5",
      ["ready","approve","review"].includes(status) ?
        (mine ? join(l("Your turn","Du bist dran"),actor(g.role)) : l("Waiting for ","Warten auf ")+actor(g.role)) :
      status === "running" ? l("Automatic","Automatisch") : guidedStatus[status]);
    section.append(prompt,h);
    const next = el("footer");
    next.className = "guide-next";
    const handoff = (role,text) => {
      const own = g.roles.includes(role);
      next.append(el("strong",join(l("Up next","Als Nächstes"),actor(role),own && l("You","Du"))),el("p",text));
      // While waiting, link only to the person whose turn it is now.
      const link = !waiting && demoLink(data,g.actors[role]);
      if (link) next.append(link);
    };
    const scope = () => { if (g.plan) section.append(guideScope(g,r,ask)); };
    const handover = text => {
      const info = el("p",text);
      info.dataset.guideHandover = "";
      info.id = "guide-handover";
      info.setAttribute("role","status");
      h.setAttribute("aria-describedby",info.id);
      section.append(info);
    };
    if (waiting) {
      h.textContent = l("No action needed from you","Du musst gerade nichts tun");
      if (status === "ready") handover(l("The operator reviews the plan and requests the rehearsal.",
        "Der Betrieb prüft den Plan und fordert die Probe an."));
      if (status === "approve") handover(l("Request saved. The project owner has approved ","Anfrage gespeichert. Die Projektleitung hat ")+
        (3-g.missing.length)+l(" of 3 permissions. Checks start automatically after the last approval.",
          " von 3 Berechtigungen freigegeben. Nach der letzten Freigabe startet der Prüflauf automatisch."));
      if (status === "review") handover(l("The four answers are ready. The independent reviewer checks their sources and decides on the two edits.",
        "Die vier Antworten liegen vor. Die prüfende Person gleicht sie mit den Quellen ab und entscheidet über die beiden Änderungen."));
      if (g.roles.includes("consultant")) section.append(el("p",l(
        "As consultant, confirm your own time at the end, including zero if you did no work. This does not block the checks.",
        "Als Beratung bestätigst du am Ende deinen eigenen Aufwand, bei keiner Mitarbeit auch null. Der Prüflauf wartet darauf nicht.")));
      const link = demoLink(data,g.actor);
      if (link) section.append(link);
      if (status === "ready") handoff("owner",l("Approve the three permissions.","Die drei Berechtigungen freigeben."));
      if (status === "review") next.append(el("p",l("After review, everyone confirms their time.","Nach der Prüfung bestätigen alle ihren Aufwand.")));
    } else if (status === "ready" || status === "approve") {
      h.textContent = status === "ready" ? l("Check the plan and request a run","Plan prüfen und Probe anfordern") :
        l("Approve each permission","Berechtigungen einzeln freigeben")+" · "+(3-g.missing.length)+"/3";
      section.append(el("p",r.recording ? l("This simulation uses local test data. No charges or external writes.",
        "Die Simulation nutzt lokale Testdaten. Es entstehen keine Kosten oder externen Schreibzugriffe.") :
        l("Only approved test data may go to the listed recipients. Merge and deployment require separate approval.",
        "Nur freigegebene Testdaten dürfen an diese Empfänger gehen. Merge und Betrieb erfordern eigene Freigaben.")));
      scope();
      if (ops.includes("request")) {
        const label = el("label"), input = el("input");
        input.type = "checkbox";
        input.autocomplete = "off";
        label.append(input,l("I authorise rollback of the test installation to ","Ich genehmige die Rückkehr der Testumgebung zu ")+r.previous+".");
        const start = main(l("Request rehearsal","Probe anfordern"),"guide-request",() => {
          if (input.checked) ask("request",{rollback:true});
        });
        start.disabled = true;
        input.onchange = () => { start.disabled = !input.checked; };
        section.append(label,start);
      }
      if (status === "ready") handoff("owner",g.roles.includes("owner") ?
        l("You also own this project. Approve three permissions here after requesting the run.",
          "Du hast auch die Projektleitung. Gib nach der Anfrage hier die drei Berechtigungen frei.") :
        l("My Work will ask the project owner to approve three permissions.","Die Projektleitung erhält die drei Freigaben in Meine Arbeit."));
      else next.append(el("p",l("After the last approval the checks start automatically. The reviewer takes over when they finish.",
        "Nach der letzten Freigabe beginnt der Prüflauf automatisch. Danach übernimmt die unabhängige Prüfung.")+" "+actor("reviewer")));
    } else if (status === "running") {
      h.textContent = guidePhases[g.phase];
      h.setAttribute("aria-live","polite");
      const saving = g.phase === "saving";
      handover((saving ? l("The reviewer confirmed both decisions.","Beide Entscheidungen sind bestätigt.") :
        l("All three permissions are approved.","Alle drei Freigaben liegen vor."))+" "+
        l("You can close this window. My Work will show any tasks assigned to you.",
          "Du kannst dieses Fenster schließen. Neue Aufgaben für dich erscheinen in „Meine Arbeit“."));
      if (saving) next.append(el("p",l("Once the record is saved, everyone confirms their own time.",
        "Sobald das Protokoll gespeichert ist, bestätigen alle ihren eigenen Aufwand.")));
      else handoff("reviewer",l("Check the answers and decide on the edits after the automated checks.",
        "Nach dem Prüflauf die Antworten prüfen und über die Änderungen entscheiden."));
    } else if (status === "review" && canReview) {
      h.textContent = l("Review four answers and two edits","Vier Antworten und zwei Änderungen prüfen");
      section.append(guideReview(g,ask));
      next.append(el("p",l("After confirmation the worker saves the record. Everyone then confirms their own time.",
        "Nach der Bestätigung speichert der Dienst das Protokoll. Danach bestätigen alle ihren Aufwand.")));
    } else if (status === "complete") {
      h.textContent = r.recording ? l("Simulation completed","Simulation abgeschlossen") : l("Record saved","Protokoll gespeichert");
      section.append(el("p",join(g.removed && l("Teardown verified","Abbau bestätigt"),
        r.recording && l("Live OFF engineering and domain review are still pending.","Live-Entwicklung für OFF und fachliche Prüfung stehen noch aus."))));
      if (data.review && !data.reviewed) section.append(button(l("Review redacted summary","Geschwärzte Zusammenfassung prüfen"),
        "guide-summary",() => show("evidence","[data-report]")));
    } else {
      h.textContent = mixed ? l("The edit exercise needs both actions","Für die Probe sind beide Aktionen nötig") :
        g.failedCheck ? names[g.failedCheck] : guidedStatus[status];
      const advice = {
        cleanup:l("Resources may remain. The operator must verify ownership before resuming cleanup.",
          "Es können Ressourcen verbleiben. Der Betrieb muss vor dem Abbau die Zuordnung prüfen."),
        uncertain:l("Wait for the original receipt. Do not repeat the model call or publication.",
          "Originalbeleg abwarten. Modellaufruf oder Veröffentlichung nicht wiederholen."),
        changed:l("The operator must check access and scope before requesting another run.",
          "Der Betrieb muss Zugriff und Umfang vor einer neuen Anfrage prüfen."),
        pending:l("The live adapter or original evidence is missing. The operator can check the connection.",
          "Der Live-Adapter oder ein Originalnachweis fehlt. Der Betrieb kann die Verbindung prüfen."),
        cancelled:l("Check the cleanup receipt before another run.","Vor einer neuen Probe den Abbaubeleg prüfen."),
        failed:l("The operator can inspect the failed check before starting another run.",
          "Der Betrieb kann die fehlgeschlagene Prüfung vor einer neuen Probe untersuchen.")
      };
      const issue = el("p",mixed ? (g.decisions?.[0] === "accept" ? l("Both edits were accepted. ","Beide Änderungen wurden angenommen. ") :
        g.decisions?.[0] === "reject" ? l("Both edits were rejected. ","Beide Änderungen wurden abgelehnt. ") : "")+
        l("This result is saved. Start a fresh rehearsal and accept one edit and reject the other. The consultant had no decision here.",
          "Das Ergebnis ist gespeichert. Neue Probe starten und eine Änderung annehmen, die andere ablehnen. Die Beratung hatte hier keine Entscheidung.") :
        advice[status]);
      issue.className = "guide-callout guide-warning";
      section.append(issue);
      if (g.removed) section.append(el("strong",l("Teardown verified","Abbau bestätigt")));
      const target = g.failedCheck ? "[data-step="+g.failedCheck+"]" : "[data-stage-info]";
      section.append(button(l("Inspect evidence","Nachweise prüfen"),"guide-problem",() => show("evidence",target)));
      handoff("operator",mixed ? l("Request a new rehearsal.","Neue Probe anfordern.") : advice[status]);
    }
    if (effort.finished && data.editor) {
      const needed = !effort.confirmed && g.roles.length;
      const line = el("div");
      line.className = "guide-callout";
      line.append(el("strong",effort.confirmed ? l("Your time is confirmed","Deine Zeit ist bestätigt") :
        l("Team time","Zeitaufwand im Team")));
      line.append(el("p",join(l("Confirmations outstanding","Offene Bestätigungen"),String(effort.outstanding))));
      if (needed) {
        if (g.roles.includes("consultant")) line.append(el("p",l("If you did no work, confirm zero. The check result stays the same.",
          "Wenn du nicht mitgearbeitet hast, bestätige null. Das Prüfergebnis bleibt unverändert.")));
        line.append(main(guideTime,"guide-effort",() => show("effort")));
      }
      section.append(line);
      if (status === "complete" && effort.outstanding) {
        next.append(el("strong",l("Each participant confirms their own time","Alle bestätigen ihren eigenen Aufwand")));
        demoTimeLinks(data,next);
      }
    }
    if (status !== "ready" && status !== "approve" && g.plan) scope();
    if (ops.includes("cancel")) {
      const cancel = fold(l("Stop this run","Probe stoppen"));
      cancel.append(button(l("Cancel and clean up","Abbrechen und abbauen"),"guide-cancel",() => ask("cancel")));
      section.append(cancel);
    }
    if (next.childElementCount) section.append(next);
    return section;
  }
`;
