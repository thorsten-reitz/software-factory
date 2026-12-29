import { STAGING_CSS, STAGING_JS } from "./workspace-staging-view.ts";
import { GUIDED_CLOCK_JS, GUIDED_TIMING_JS } from "./workspace-guided-clock.ts";
import { GUIDED_EFFORT_JS, GUIDED_EFFORT_CSS } from "./workspace-guided-effort.ts";
import { GUIDED_CSS, GUIDED_JS } from "./workspace-guided-view.ts";

export const REHEARSAL_CSS = `
#rehearsals {margin-block:1rem; border-block:1px solid var(--line); padding-bottom:.5rem}
#rehearsal {width:min(50rem,96vw); max-width:96vw; max-height:94dvh; background:var(--tile); color:var(--fg);
  border:1px solid var(--line); border-radius:.8rem; padding:clamp(.8rem,3vw,1.6rem); overscroll-behavior:contain}
#rehearsal::backdrop {background:rgb(10 16 30 / .6)}
:is(#rehearsal,#rehearsals) {overflow-wrap:anywhere; line-height:1.5}
:is(#rehearsal,#rehearsals) :is(button,summary) {cursor:pointer; font:inherit; text-align:start;
  color:var(--accent); padding:.5rem; max-width:100%; white-space:normal}
:is(#rehearsal,#rehearsals) button {background:var(--tile); border:1px solid currentColor; border-radius:.45rem;
  margin-block:.2rem; margin-inline-end:.35rem}
:is(#rehearsal,#rehearsals) :focus-visible {outline:3px solid var(--accent); outline-offset:2px}
#rehearsal details {border-top:1px solid var(--line); padding-block:.25rem}
#rehearsal .current, #rehearsal pre, #rehearsal article {padding:.75rem; background:var(--ground);
  white-space:pre-wrap; border-inline-start:.2rem solid var(--accent)}
#rehearsal h2 {margin:0 0 .4rem; font-size:1.35rem}
#rehearsal p {margin:.45rem 0}
#rehearsal label {display:block; margin-block:.6rem}
#rehearsal input {display:block; width:10rem; max-width:100%; padding:.25rem; background:var(--ground); color:inherit;
  border:1px solid var(--muted); font:inherit}
${STAGING_CSS}
${GUIDED_CSS}
${GUIDED_EFFORT_CSS}
`;

export const REHEARSAL_JS = String.raw`
(() => {
  const de = document.documentElement.lang === "de";
  const l = (en,ger) => de ? ger : en;
  const names = {
    ci:l("Original CI checks","Originale CI-Prüfungen"), upgrade:l("Upgrade and inventory","Upgrade und Bestand"),
    grants:l("Scoped permissions","Berechtigungen"), assistant:l("Four assistant turns","Vier Assistenzschritte"),
    legacy:l("Independent Legacy run","Unabhängiger Legacy-Lauf"), rollback:l("Rollback","Rückkehr zur Vorversion"),
    browser:l("Disposable browser exercise","Browsertest im Testprojekt"), handover:l("Issue handover","Übergabe an das Issue"),
    restriction:l("Restricted operations","Gesperrte Aktionen"), engineering:l("OFF engineering","OFF-Entwicklung"),
    recovery:l("Recovery check","Wiederherstellung"), domain:l("Compare the domain result","Fachliches Ergebnis abgleichen"),
    operator:l("Operator","Betrieb"), owner:l("Project owner","Projektleitung"), consultant:l("Consultant","Beratung"),
    reviewer:l("Reviewer","Prüfung"), provider:l("Provider","Anbieter"), repository:"Repository", publication:l("Publication","Veröffentlichung"),
    pending:l("Pending","Ausstehend"), denied:l("Denied","Abgelehnt"), failed:l("Failed","Fehlgeschlagen"),
    stale:l("Stale","Veraltet"), unknown:l("Unknown","Unbekannt"), verified:l("Verified","Bestätigt"),
    setup:l("Setup","Einrichtung"), coordination:l("Coordination","Abstimmung"), review:l("Review","Prüfung"),
    interruptions:l("Interruptions","Unterbrechungen"), switches:l("App switches","App-Wechsel"), reentries:l("Repeated entries","Wiederholte Eingaben"),
    check:l("Check","Prüfung"), build:"Build", acceptance:l("Acceptance","Abnahme"), queue:l("Queue","Warteschlange"),
    decision:l("Decision","Entscheidung"), example:l("Example","Beispiel"), specification:l("Specification","Spezifikation"),
    issue:"Issue", witness:l("Witness","Unabhängiger Beleg"), archive:l("Archive","Archiv"),
    model:l("Model","Modell"), "source-read":l("Source read","Quellenabruf")
  };
${GUIDED_EFFORT_JS}
  const why = {
    "edit-mix":l("This exercise required one accepted edit and one rejected edit.",
      "Diese Probe erforderte eine angenommene und eine abgelehnte Änderung."),
    recording:l("Recorded check only","Nur aufgezeichnete Prüfung"), verified:l("Original verified","Original bestätigt"),
    incomplete:l("This check is pending. Its result will appear here.","Diese Prüfung steht noch aus. Das Ergebnis erscheint hier."),
    denied:l("Check the refusal and obtain fresh authorisation.","Ablehnung prüfen und neue Freigabe einholen."),
    failed:l("Inspect the failed check before continuing.","Fehler vor dem Fortfahren prüfen."),
    unavailable:l("The result could not be verified. Ask the operator to check the source.",
      "Das Ergebnis ließ sich nicht bestätigen. Bitte den Betrieb, die Quelle zu prüfen."),
    expired:l("Renew the expired authorisation or proof.","Abgelaufene Freigabe oder Nachweis erneuern."),
    changed:l("Inputs changed. Request a new check.","Eingaben geändert. Erneute Prüfung anfordern."),
    inventory:l("Compare installed versions with the approved manifest.","Installierte Versionen mit der Freigabe abgleichen."),
    uncertain:l("Reconcile the original outcome before any retry.","Vor jedem neuen Versuch das ursprüngliche Ergebnis klären."),
    review:l("Compare expected and actual results before deciding.","Vor der Entscheidung Soll und Ist vergleichen."),
    missing:l("Required evidence is missing. Check the permissions and the original record before continuing.",
      "Ein erforderlicher Nachweis fehlt. Prüfe die Berechtigungen und den Originalbeleg, bevor du fortfährst.")
  };
  const title = l("Release rehearsals","Release-Proben"), close = l("Close","Schließen");
  const refresh = l("Refresh evidence","Nachweise aktualisieren"), loading = l("Checking access…","Zugriff wird geprüft…");
  const empty = l("No accessible runs.","Keine zugänglichen Läufe.");
  const restricted = l("This run is unavailable or your access is restricted. Check your access in My Work.",
    "Diese Probe ist nicht verfügbar oder dein Zugriff ist eingeschränkt. Prüfe deinen Zugriff unter „Meine Arbeit“.");
  const reloadRun = l("Reload status","Status neu laden");
  const checkRequest = l("Check request status","Anfragestatus prüfen");
  const disconnected = l("Could not load the current status. Reconnect to see who acts next.",
    "Der aktuelle Stand konnte nicht geladen werden. Stelle die Verbindung wieder her, um den nächsten Schritt zu sehen.");
  const interrupted = error => typeof error !== "number" || error === 0 || error === 408 || error >= 500;
  const recording = l("Recording only · no live approval","Nur Aufzeichnung · keine Live-Freigabe");
  const date = at => new Date(at).toLocaleString(de ? "de-DE" : "en-GB");
  const join = (...items) => items.filter(Boolean).join(" · ");
  function el(tag,text) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function button(label,action,fn) {
    const b = el("button",label);
    b.type = "button";
    b.dataset.run = action;
    b.onclick = fn;
    return b;
  }
  function fold(label) {
    const d = el("details");
    d.append(el("summary",label));
    return d;
  }
  const {login,revision} = document.body.dataset;
  const list = el("section"), dialog = el("dialog");
  list.id = "rehearsals";
  list.hidden = true;
  document.querySelector("#work-list .work-hint")?.after(list);
  dialog.id = "rehearsal";
  dialog.setAttribute("aria-labelledby","run-heading");
  document.getElementById("app").append(dialog);
  function panel(label,status) {
    const h = el("h2",label), note = el("p",status);
    h.id = "run-heading";
    h.tabIndex = -1;
    note.setAttribute("role","status");
    dialog.replaceChildren(h,button(close,"close",() => dialog.close()),note);
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    h.focus();
  }
  async function fetchData(run,body,token) {
    const res = await fetch("/workspace/rehearsals" + (run ? "?run="+encodeURIComponent(run) : ""),{
      cache:"no-store",redirect:"manual",signal:AbortSignal.timeout(12000),keepalive:body?.action === "measure",
      ...(body && {method:"POST",headers:{"content-type":"application/json","x-csrf-token":token},body:JSON.stringify(body)})
    });
    if (!res.ok) throw res.status;
    const data = await res.json();
    if (data.login !== login || data.revision !== revision) throw 403;
    return data;
  }
  let sequence = 0, listing = 0, timer, current, loadingRun = false, suspended = false, selection;
  const saved = () => /^#rehearsal-[a-f0-9-]{36}$/.test(location.hash) ? location.hash.slice(11) : "";
  let returnUrl;
  function remember(run) {
    if (!run && returnUrl) {
      history.replaceState(history.state,"",returnUrl);
      returnUrl = undefined;
      return;
    }
    const url = new URL(location.href);
    if (run && !saved()) returnUrl = url.href;
    // A fresh browser should open a single dialog. The delivery remains
    // underneath in this tab and regains its original URL on close.
    if (run) url.searchParams.delete("delivery");
    url.hash = run ? "rehearsal-"+run : "";
    history.replaceState(history.state,"",url);
  }
  const openRun = row => row.guided ? guidedItem(row) : button(join(row.name,row.target,row.candidate.slice(0,10),row.recording && recording,
    row.tasks.length ? l("For you","Für dich")+" · "+row.tasks.map(k => names[k]).join(", ") :
      row.next && join(names[row.next.id],row.next.actor)),"open",() => load(row.run));
  async function directory(project,delivery) {
    const choosing = !!project;
    if (!choosing && !list.isConnected) return;
    const seq = choosing ? ++sequence : ++listing;
    if (choosing) {
      selection = {project,delivery};
      panel(title,loading);
    }
    const live = () => !sessionGuard.closed && !suspended && (choosing ? dialog.open && seq === sequence : seq === listing);
    const into = choosing ? dialog : list;
    try {
      const data = await fetchData();
      if (!live()) return;
      const runs = data.runs.filter(r => !choosing || r.project === project && r.delivery === delivery);
      if (choosing) panel(title,runs.length ? l("Choose the candidate and target.","Kandidat und Ziel auswählen.") : empty);
      else {
        const key = JSON.stringify([runs,location.hash === "#rehearsals"]);
        if (currentList === key) return;
        currentList = key;
        list.hidden = !runs.length && location.hash !== "#rehearsals";
        list.replaceChildren(el("h2",title));
        if (!runs.length) list.append(el("p",empty));
      }
      const other = fold(l("Other runs","Weitere Läufe"));
      for (const row of runs) (choosing || row.tasks.length || location.hash === "#rehearsals" ? into : other).append(openRun(row));
      if (other.childElementCount > 1) into.append(other);
    } catch (error) {
      if (!live()) return;
      currentList = undefined;
      const message = [401,403,404].includes(error) ? empty : disconnected;
      if (choosing) panel(title,message);
      else { list.hidden = false; list.replaceChildren(el("h2",title),el("p",message)); }
      into.append(button(reloadRun,"reload",() => directory(project,delivery)));
    }
  }
  let currentList;
${STAGING_JS}
${GUIDED_JS}
  // Keep the task, evidence and personal time separate. All three use the
  // same authorised snapshot and the same run bookmark.
  let activePane = "work";
${GUIDED_CLOCK_JS}
${GUIDED_TIMING_JS}
  function guidedLayout(data,send,evidence) {
    const {record:r,guided:g,effort} = data;
    const heading = dialog.querySelector("#run-heading"), closeButton = dialog.querySelector("[data-run=close]");
    const top = el("header"), identity = el("div"), tabs = el("nav");
    top.className = "guide-heading";
    const roles = g.roles.map(k => guideRoles[k]).join(" + ") || l("Read only","Nur lesen");
    identity.append(heading,el("p",join(r.recording ? l("Local simulation","Lokale Simulation") :
      l("Private rehearsal","Private Probe"),roles,"@"+login)));
    top.append(identity,closeButton);
    const clock = el("small");
    clock.dataset.clock = "";
    clock.hidden = true;
    clock.title = l("Pauses in Time, when you leave or after one minute without input. You can correct the estimate.",
      "Pausiert unter Aufwand, beim Verlassen und nach einer Minute ohne Eingabe. Du kannst die Zeit korrigieren.");
    dialog.replaceChildren(top,tabs,clock);
    tabs.className = "guide-tabs";
    tabs.setAttribute("aria-label",title);
    const time = renderGuidedEffort(data,send);
    if (effort.confirmed && data.demoPending?.length) {
      const next = el("footer");
      next.className = "guide-next";
      next.append(el("strong",l("Still to confirm","Noch zu bestätigen")));
      demoTimeLinks(data,next);
      time.append(next);
    }
    if (data.staging) {
      const stage = fold(l("Staging and cleanup","Testumgebung und Abbau"));
      stage.dataset.stageInfo = "";
      stage.open = g.status === "cleanup";
      stage.append(stagingPanel(data.staging,send));
      evidence.prepend(stage);
    }
    if (g.legacy) {
      const proof = fold(l("Legacy PR and handover","Legacy-PR und Übergabe"));
      proof.append(el("p",join("Legacy #"+g.legacy.issue,"PR #"+g.legacy.pr,g.legacy.head,
        names.handover+" #"+g.legacy.linked)),el("p",join(...g.decisions.map(c => c === "accept" ?
          l("Accepted","Angenommen") : l("Rejected","Abgelehnt")))));
      evidence.append(proof);
    }
    const work = guidedPanel(data,send,show);
    const panes = {work,effort:time,evidence};
    const labels = {work:l("Current step","Aktueller Schritt"),
      effort:join(l("Time","Aufwand"),effort.running && effortName(effort.running)),
      evidence:l("Evidence","Nachweise")};
    function show(key,target,focus=true) {
      activePane = key;
      if (key === "effort" && timing) {
        // Reopen the time form with the just-recorded seconds and revision.
        load(r.run);
        return;
      }
      for (const [id,pane] of Object.entries(panes)) {
        pane.hidden = id !== key;
        tabs.querySelector("[data-run=show-"+id+"]").setAttribute("aria-pressed",String(id === key));
      }
      if (key === "effort") time.open = true;
      else beginTiming(data);
      const point = target && panes[key].querySelector(target);
      if (point) point.open = true;
      if (focus) {
        dialog.scrollTop = 0;
        (point?.firstChild || (key === "work" ? work.querySelector("#guide-heading") :
          key === "effort" ? time.firstChild : tabs.querySelector("[data-run=show-evidence]"))).focus();
      }
    }
    for (const [key,pane] of Object.entries(panes)) {
      pane.id = "guide-"+key;
      const link = button(labels[key],"show-"+key,() => show(key));
      link.setAttribute("aria-controls",pane.id);
      tabs.append(link);
      dialog.append(pane);
    }
    tabs.append(button(l("Refresh","Aktualisieren"),"refresh",() => load(r.run)));
    show(activePane,undefined,false);
    heading.focus({preventScroll:true});
  }
  function inspect(data,send) {
    const {record:r,overview:o,editor,resume,effort} = data;
    const next = data.guided ? undefined : o.next, done = r.steps.filter(s => s.state === "verified").length;
    panel(join(o.name,r.version,r.target),r.recording ? recording : l("Private evidence","Private Nachweise"));
    dialog.append(button(refresh,"refresh",() => load(r.run)));
    const evidence = data.guided ? el("section") : dialog;
    if (!data.guided && data.staging) dialog.append(stagingPanel(data.staging,send));
    const box = el("section");
    box.className = "current";
    if (next) box.append(el("strong",join(l("Next","Als Nächstes"),names[next.id],names[next.role],next.actor)),el("p",why[next.reason]));
    else if (!data.guided) box.append(el("strong",r.recording ? recording : l("Checks complete. Release decision stays separate.","Prüfungen abgeschlossen. Die Release-Entscheidung erfolgt separat.")));
    box.append(el("p",join(done+"/"+r.steps.length,names.verified,date(o.at))));
    if (!data.guided) box.append(el("p",join(l("Can continue unattended","Ohne Eingriff möglich"),
      data.unattended.map(id => names[id]).join(", ") || l("None","Nichts"))));
    box.append(el("p",Object.entries(r.milestones).map(([m,state]) => m+" · "+names[state]).join(" / ")));
    if (resume) box.append(el("p",join(l("Saved place","Gespeicherte Stelle"),names[resume.step],resume.actor,date(resume.at))));
    if (next && next.id !== resume?.step) box.append(button(l("Go to next check","Zur nächsten Prüfung"),"next",() => {
      const point = dialog.querySelector("[data-step="+next.id+"]");
      point.open = true;
      point.firstChild.focus();
    }));
    if (data.checkpointChanged) box.append(el("p",why.changed));
    evidence.append(box);
    const inventory = fold(join(l("Versions and access","Versionen und Zugriff"),r.project,r.target));
    inventory.dataset.inventory = "";
    inventory.append(el("p",join(r.version,r.candidate)),el("p",join(r.previous,r.previousCommit)),
      el("p",join(l("Initiated by","Gestartet von"),r.actor,date(r.startedAt))),
      el("p",join(l("Read access until","Lesezugriff bis"),date(data.accessUntil))));
    if (data.staging) inventory.append(el("p",l(
      "The inventory shows the baseline until the upgrade is observed. It then preserves that observation. Check rollback separately.",
      "Bis zur Prüfung des Upgrades zeigt der Bestand die Ausgangsversion. Danach bleibt der Stand zum Prüfzeitpunkt sichtbar. Die Rückkehr zur Vorversion wird separat geprüft.")));
    for (const i of r.images) inventory.append(el("h3",i.role),
      el("p",join(l("Expected","Soll"),i.expectedProtocol,i.expected)),
      el("p",join(l("Installed","Ist"),i.version,i.commit,i.protocol,i.installed)));
    for (const g of r.grants) inventory.append(el("p",join(names[g.scope],!g.allowed ? names.denied :
      g.expiresAt <= Date.now() ? names.stale : l("Granted until","Erlaubt bis"),date(g.expiresAt))));
    inventory.open = next?.reason === "inventory";
    evidence.append(inventory,el("h3",l("Private evidence index","Privates Nachweisverzeichnis")));
    for (const step of r.steps) {
      const {id,milestone,role,actor,details} = step;
      const reviewer = data.guided && id === "assistant";
      const state = step.reason === "missing" ? l("Required evidence missing","Erforderlicher Nachweis fehlt") : names[step.state];
      const d = fold(join(milestone,names[id],state,!data.guided && actor));
      d.dataset.step = id;
      d.dataset.state = step.state;
      d.open = id === (resume?.step || next?.id);
      if (reviewer) d.append(el("p",person("reviewer",data.guided.actors.reviewer)));
      d.append(el("p",join(!data.guided && names[role],!data.guided && actor,why[step.reason],step.at && date(step.at))));
      if (data.guided && step.reference) {
        const original = fold(l("Evidence reference","Nachweisreferenz"));
        original.append(el("p",join(l("Source role","Ursprüngliche Rolle"),names[role],"@"+actor)),
          el("code","SHA-256 · "+step.reference));
        d.append(original);
      }
      if (editor) d.append(button(l("Save our place here","Stelle für alle speichern"),"checkpoint",() => send("checkpoint",{step:id})));
      if (!data.guided && step.reference) d.append(el("p","SHA-256 · "+step.reference));
      if (details?.originals?.length) {
        const originals = fold(l("Original references","Originalbelege"));
        for (const item of details.originals) originals.append(el("p",join(names[item.kind],item.reference)));
        d.append(originals);
      }
      for (const rev of details?.reviews || []) {
        const article = el("article");
        article.append(el("strong",rev.answer));
        for (const c of rev.citations) article.append(el("p",join(c.label,c.text)));
        for (const e of rev.edits) article.append(el("p",e.before+" → "+e.after));
        article.append(el("code",rev.reference));
        d.append(article);
      }
      if (details?.expected) d.append(el("p",join(l("Expected","Soll"),details.expected)),el("p",join(l("Actual","Ist"),details.actual)));
      if (details?.url && new URL(details.url).origin === "https://github.com") {
        const link = el("a",l("Review PR in a new tab, then return here","PR in neuem Tab prüfen und hierher zurückkehren"));
        link.href = details.url; link.target = "_blank"; link.rel = "noopener noreferrer";
        d.append(link);
      }
      evidence.append(d);
    }
    const report = fold(l("Redacted summary","Geschwärzte Zusammenfassung"));
    report.dataset.report = data.reviewed ? "reviewed" : "draft";
    report.append(el("p",l("Private draft. Review covers this version only and confers no release approval.",
      "Privater Entwurf. Die Prüfung gilt nur für diese Version und erteilt keine Release-Freigabe.")),
      el("pre",JSON.stringify(data.summary,null,2)));
    if (data.reviewed) report.append(el("p",join(l("Reviewed by","Geprüft von"),data.reviewed.actor,date(data.reviewed.at))));
    else if (data.review) report.append(button(l("Mark summary reviewed","Zusammenfassung als geprüft markieren"),"review",() => send("review")));
    else report.append(el("p",l("Waiting for independent review","Unabhängige Prüfung steht aus")));
    if (data.guided) {
      evidence.append(report);
      return guidedLayout(data,send,evidence);
    }
    const labelOf = key => names[key];
    const effortBox = fold(join(l("Effort","Aufwand"),effort.running && labelOf(effort.running)));
    effortBox.dataset.effort = effort.running || "idle";
    const timed = effort.timers || ["setup","coordination","review"];
    effortBox.append(el("p",join(l("Elapsed","Gesamtdauer"),effort.elapsed+" s",l("Machine waits","Wartezeiten"),effort.wait+" s")));
    effortBox.append(el("p",Object.entries(effort.totals).map(([k,v]) => join(names[k],String(v)+(timed.includes(k) ? " s" : ""))).join(" / ")));
    if (editor) {
      effortBox.append(el("h3",l("Your time and counts","Deine Zeiten und Anzahl")),
        el("p",l("Timers continue until you stop them. No activity tracking.","Timer laufen bis zum Stoppen weiter. Keine Aufzeichnung von Aktivitäten.")));
      if (effort.running) effortBox.append(button(join(l("Stop","Stoppen"),labelOf(effort.running)),"stop",() => send("stop")));
      else {
        if (!effort.finished) for (const timer of timed)
          effortBox.append(button(join(l("Start","Starten"),labelOf(timer)),"start-"+timer,() => send("start",{timer})));
        const inputs = effortBox;
        const fields = {};
        for (const [key,value] of Object.entries(effort.own)) {
          const label = el("label",labelOf(key)+(timed.includes(key) ? " (s)" : ""));
          const input = fields[key] = el("input");
          input.name = key;
          input.type = "number"; input.min = "0"; input.max = "2678400"; input.required = true; input.value = String(value);
          label.append(input);
          inputs.append(label);
        }
        const save = action => {
          const totals = {};
          for (const [k,input] of Object.entries(fields)) {
            if (!input.reportValidity()) return;
            totals[k] = input.valueAsNumber;
          }
          send(action,{totals});
        };
        inputs.append(button(l("Save corrections","Korrekturen speichern"),"correct",() => save("correct")));
      }
    }
    dialog.append(report,effortBox);
  }

  function failureMessage(error,phase,action,recovery) {
    if ([401,403,404].includes(error)) return restricted;
    if (phase === "display") return l("Could not display the run. Reload its status before continuing.",
      "Die Probe konnte nicht angezeigt werden. Lade den Stand vor dem Fortfahren neu.");
    if (recovery) return l("Reply lost. We still cannot confirm the outcome. Check the status again without repeating the action.",
      "Antwort ausgeblieben. Das Ergebnis ist weiterhin unklar. Prüfe den Stand erneut, ohne die Aktion zu wiederholen.");
    if (phase === "timing") return l("Could not confirm the time entry. No further action was sent. Reload and check your time.",
      "Die Zeitangabe ließ sich nicht bestätigen. Es wurde keine weitere Aktion gesendet. Lade den Stand neu und prüfe deinen Aufwand.");
    if (error === 412) return l("The run changed. Reload and review the current step.",
      "Die Probe hat sich geändert. Lade den aktuellen Schritt neu und prüfe ihn.");
    if (phase === "read") return disconnected;
    if (error === 400) return l("The controller rejected this request. Review the current step.",
      "Der Controller hat die Anfrage abgelehnt. Prüfe den aktuellen Schritt.");
    return action === "stage" ? stagingError(error) : why.uncertain;
  }

  // Read the same authorised record after an interrupted guided action. A
  // different tab may have advanced the workflow, so a phase alone cannot
  // confirm that this operator's request was saved.
  function showRecovery(data,recovery) {
    const matched = recovery.requestId && recovery.requestId === data.guided?.ownRequestId;
    const notice = el("div");
    notice.dataset.recovery = matched ? "confirmed" : "unconfirmed";
    notice.setAttribute("role","status");
    notice.tabIndex = -1;
    notice.className = matched ? "guide-callout" : "guide-callout guide-warning";
    if (matched) {
      notice.append(el("strong",l("Request recovered","Anfrage wiedergefunden")),
        el("p",l("The reply was lost. The factory saved your original request. The browser did not resend it.",
          "Die Antwort ging verloren. Die Factory hat deine ursprüngliche Anfrage gespeichert. Der Browser hat sie nur einmal gesendet.")));
      if (data.guided.status === "approve" && data.guided.missing.length === 3)
        notice.append(el("p",l("Checks have not started. The project owner needs to approve all three permissions.",
          "Der Prüflauf hat noch nicht begonnen. Die Projektleitung muss alle drei Berechtigungen freigeben.")));
    } else {
      notice.append(el("strong",l("Reply lost","Antwort ausgeblieben")),
        el("p",l("We could not confirm the action. Check the current step below before continuing.",
          "Die Aktion ließ sich nicht bestätigen. Prüfe den aktuellen Schritt, bevor du fortfährst.")));
    }
    (dialog.querySelector(".guide-heading") || dialog.querySelector("#run-heading")).after(notice);
    notice.focus({preventScroll:true});
  }

  async function load(run,update,background = false,recovery) {
    if (!run || suspended || sessionGuard.closed || background && loadingRun) return;
    const seq = ++sequence;
    clearTimeout(timer);
    loadingRun = true;
    selection = undefined;
    const sample = !background && takeTiming();
    if (!background) {
      remember(run);
      panel(title,recovery ? l("Reply lost. Checking the saved status without repeating the action…",
        "Antwort ausgeblieben. Der gespeicherte Stand wird geprüft, ohne die Aktion zu wiederholen…") :
        update?.action === "stage" ? l("Checking the staging request…","Anfrage für die Testumgebung wird geprüft…") : loading);
    }
    const live = () => seq === sequence && dialog.open && !sessionGuard.closed && !suspended;
    let phase = "read";
    try {
      if (leaving) {
        await leaving;
        leaving = undefined;
        if (!live()) return;
      }
      let data;
      if (sample && sample.run === run) {
        phase = "timing";
        data = await fetchData(run,sample.body,sample.token);
        if (!live()) return;
        // Advance only over our own time entry. Never bind a pending
        // approval to a different task, candidate or subsequent edit.
        if (update) {
          if (data.version !== update.base+1 || data.overview.version !== update.subject ||
              data.guided?.revision !== sample.body.guidedRevision) throw 412;
          update.base = data.version;
        }
      }
      if (update) {
        phase = "write";
        data = await fetchData(run,update,current?.token);
      } else if (!data) {
        // A handover can change the record between the access and freshness
        // checks. Retry only that read, once, against the new revision.
        try { data = await fetchData(run); }
        catch (error) {
          if (error !== 412 || !live()) throw error;
          data = await fetchData(run);
        }
      }
      if (!live()) return;
      if (data.record.run !== run) throw 404;
      phase = "display";
      const until = Math.min(data.accessUntil,data.effort.refreshAt ?? Infinity);
      const follow = ["running","uncertain","approve","ready","review"].includes(data.guided?.status) &&
        (!data.guided.tasks.length || data.guided.status === "running");
      timer = setTimeout(() => load(run,undefined,follow),Math.max(100,Math.min(follow ? 3000 : 2147483647,until-Date.now())));
      const send = (action,extra) => load(run,{action,requestId:crypto.randomUUID(),base:data.version,
        subject:data.overview.version,...extra});
      if (background && current?.version === data.version && current?.overview.version === data.overview.version &&
          current.guided?.revision === data.guided?.revision &&
          JSON.stringify(current.effort.report?.prior) === JSON.stringify(data.effort.report?.prior) &&
          current.editor === data.editor && current.review === data.review) {
        // Within one running revision only the phase label changes. Keep
        // keyboard focus, expanded details and in-progress time edits.
        if (data.guided?.status === "running" && current.guided.phase !== data.guided.phase)
          dialog.querySelector("#guide-heading").textContent = guidePhases[data.guided.phase];
        if (current.staging?.revision === data.staging?.revision) {
          current = data;
          return;
        }
        const old = dialog.querySelector("[data-staging]");
        const focused = old?.contains(document.activeElement);
        current = data;
        // Progress must not replace an open review or unsaved effort corrections.
        if (!data.staging) old?.remove();
        else {
          const updated = stagingPanel(data.staging,send);
          if (old) {
            for (const selector of ["[data-staging-plan]","[data-manifests]","[data-receipts]"]) {
              const details = updated.querySelector(selector);
              if (details && old.querySelector(selector)?.open) details.open = true;
            }
            old.replaceWith(updated);
          } else dialog.querySelector("[data-run=refresh]").after(updated);
        }
        if (focused) (dialog.querySelector("#staging-heading") || dialog.querySelector("#run-heading")).focus();
        return;
      }
      if (data.guided && update) activePane = update.action === "guide" ? "work" :
        ["review","stage","checkpoint"].includes(update.action) ? "evidence" : "effort";
      if (background && !data.guided) takeTiming();
      current = data;
      inspect(data,send);
      if (recovery) showRecovery(data,recovery);
      if (sample && !update && activePane === "effort") dialog.querySelector("[data-effort] > summary")?.focus();
      if (update?.action === "guide") {
        const choices = data.guided?.draft;
        const incomplete = choices && (choices[0] === undefined || choices[1] === undefined);
        const next = update.operation === "choose" ?
          incomplete ? "[data-run=guide-accept-"+(choices[0] ? 1 : 0)+"]" :
          choices?.[0] === choices?.[1] ? "[data-run=guide-"+(update.choice === "accept" ? "reject" : "accept")+"-"+update.edit+"]" :
          "[data-run=guide-decide]:enabled" :
          "[data-permission] button";
        (dialog.querySelector(next) || dialog.querySelector("#guide-heading"))?.focus();
      }
      else if (update?.action === "stage") dialog.querySelector("#staging-heading")?.focus();
      else if (update) {
        const selector = update.action === "review" ? "[data-report]" :
          update.action === "checkpoint" ? "[data-step="+update.step+"]" : "[data-effort]";
        const point = dialog.querySelector(selector);
        point.open = true;
        point.firstChild.focus();
      }
    } catch (error) {
      if (!live()) return;
      clearTimeout(timer);
      takeTiming();
      current = undefined;
      // Only an attempted guided write can lose its acknowledgement. A
      // failed time save happens earlier and prevents dispatch altogether.
      if (phase === "write" && update.action === "guide" && interrupted(error)) {
        return load(run,undefined,false,{requestId:update.operation === "request" ? update.requestId : undefined});
      }
      // A slow worker can outlast a poll. Resume passive observation with a
      // fresh read, never a write. Keep the explicit status check for a lost
      // acknowledgement separate so a heartbeat cannot discard its ID.
      const resume = !recovery && !update && (phase === "display" ||
        phase === "read" && (interrupted(error) || error === 412));
      const reconnect = background && resume;
      panel(title,reconnect ? l("Status update interrupted. Checking again automatically…",
        "Aktualisierung unterbrochen. Der Stand wird automatisch erneut geprüft…") :
        failureMessage(error,phase,update?.action,recovery));
      const retry = button(recovery ? checkRequest : reloadRun,"retry",() => load(run,undefined,false,recovery));
      if (!resume) retry.dataset.manual = "";
      dialog.append(retry);
      if (reconnect) timer = setTimeout(() => { if (live()) load(run); },3000);
      directory();
    } finally {
      if (seq === sequence) loadingRun = false;
    }
  }
  function clearRun() {
    takeTiming();
    ++sequence;
    clearTimeout(timer);
    current = undefined;
    activePane = "work";
    loadingRun = false;
    dialog.replaceChildren();
  }
  dialog.onclose = () => {
    if (dialog.open) return;
    leaveTask();
    clearRun();
    if (!suspended && !sessionGuard.closed) {
      selection = undefined;
      if (saved()) remember("");
      directory();
    }
  };
  function hide() {
    suspended = true;
    ++listing;
    currentList = undefined;
    list.hidden = true;
    list.replaceChildren();
    clearRun();
    dialog.close();
  }
  window.workspaceRehearsals = {forDelivery:directory};
  document.getElementById("work-refresh")?.addEventListener("click",() => directory());
  window.addEventListener("session-ended",hide);
  window.addEventListener("session-unavailable",hide);
  document.addEventListener("visibilitychange",() => {
    if (document.hidden) {
      leaveTask();
      hide();
    }
  });
  window.addEventListener("session-validated",() => {
    if (document.hidden) return;
    suspended = false;
    directory();
    // A session heartbeat must not replace an unresolved status check.
    if (saved() && !loadingRun && !dialog.querySelector("[data-run=retry][data-manual]")) load(saved(),undefined,!!current);
    else if (selection && !dialog.open) directory(selection.project,selection.delivery);
  });
  directory();
  if (saved()) load(saved());
})();
`;
