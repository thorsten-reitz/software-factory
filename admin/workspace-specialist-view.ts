// Read and submit a single finding. The host supplies the permitted people,
// evidence, required reviews and actions on each event.
export const SPECIALIST_CSS = `
.specialist-guide { margin-top:1.25rem }
.specialist-guide label { display:block; margin:.6rem 0 .3rem; font-weight:650 }
.specialist-guide select,.specialist-guide textarea {
  width:100%; min-width:0; max-width:100%; min-height:2.75rem; padding:.5rem;
  color:var(--fg); background:var(--tile); font:inherit; border:1px solid var(--muted); border-radius:.5rem
}
.specialist-guide > select { max-width:34rem }
.specialist-guide textarea { display:block; min-height:6rem; resize:vertical }
.specialist-guide .specialist-rule { margin:1rem 0; border-block:1px solid var(--line); padding:.8rem 0 }
.specialist-guide .specialist-body { display:grid; grid-template-columns:minmax(0,1fr) minmax(21rem,39%); gap:1.5rem }
.specialist-guide .specialist-body > * { min-width:0 }
.specialist-guide form { background:var(--soft); border-radius:.75rem; padding:.9rem 1rem; align-self:start }
.specialist-guide .specialist-event { margin-bottom:.8rem; padding:.5rem 1rem; border-inline-start:.2rem solid var(--line) }
.specialist-guide .specialist-event[data-status=open] { border-color:var(--accent) }
.specialist-guide :focus-visible { scroll-margin-block:1rem }
.specialist-guide button:disabled { cursor:wait }
@container (max-width:54rem) {
  .specialist-guide .specialist-body { grid-template-columns:minmax(0,1fr); gap:.75rem }
}
`;

// Keep unsent text on same-finding repaints only. The history stack
// contains the original navigation state, never the draft.
export const SPECIALIST_DRAFT = `
  let specialistDraft, specialistChoice;
  function discardSpecialist() {
    if (specialistDraft?.input.text && !window.confirm(lang === "de" ?
        "Ungespeicherten Beitrag verwerfen?" : "Discard your unsaved contribution?")) return false;
    specialistDraft = undefined;
    return true;
  }
  function leaveSpecialist() {
    if (!specialistDraft || specialistDraft.url === location.href || discardSpecialist()) return true;
    history.pushState(specialistDraft.state,"",specialistDraft.url);
    return false;
  }
  window.addEventListener("session-ended",() => { specialistDraft = specialistChoice = undefined; });
  window.addEventListener("beforeunload",event => {
    if (!specialistDraft?.input.text || sessionGuard.closed) return;
    event.preventDefault();
    event.returnValue = true;
  });
`;

export const SPECIALIST_JS = `
      const guide = review.specialists;
      const finding = current.find(f => f.id === guide?.finding);
      if (!finding || !guide.topics.length) return detailMessage(t.gone,false);
      const area = el("section",null,"specialist-guide");
      const topicBox = el("div",null,"specialist-topic");
      const states = {
        optional:say("Optional feedback","Freiwillige Rückmeldung"),
        outstanding:say("Assessment outstanding","Beurteilung ausstehend"),
        confirmed:say("Assessment confirmed","Beurteilung bestätigt"),
        disputed:say("Concern unresolved","Bedenken ungeklärt"),unavailable:x.result.unknown
      };
      const kinds = {
        advice:say("Request advice","Um Rat bitten"),investigate:say("Request investigation","Untersuchung anfragen"),
        answer:say("Answer question","Frage beantworten"),assess:say("Record assessment","Beurteilung abgeben"),
        withdraw:say("Withdraw assessment","Beurteilung zurückziehen")
      };
      const judgements = {
        clear:say("No concern","Keine Bedenken"),concern:say("Concern","Bedenken"),
        changes:say("Changes needed","Änderungen nötig"),unable:say("Unable to assess","Nicht beurteilbar")
      };
      const eventNames = {
        advice:say("Advice requested","Rat erbeten"),investigate:say("Investigation requested","Untersuchung angefragt"),
        answer:say("Investigation result","Untersuchungsergebnis"),assess:say("Assessment","Beurteilung"),
        withdraw:say("Withdrawal","Rücknahme")
      };
      const eventStates = {
        open:say("Open","Offen"),answered:say("Answered","Beantwortet"),current:say("Current","Aktuell"),
        withdrawn:say("Withdrawn","Zurückgezogen"),superseded:say("Superseded","Ersetzt"),stale:x.result.stale
      };
      const heading = line();
      heading.append(el("h2",say("Specialist review","Fachprüfung")),tag(say("Internal","Intern")));
      area.append(heading,el("p",finding.accounts[0]?.change),note(say(
        "These entries stay in the factory. GitHub review, independent acceptance, merge and production approval remain separate.",
        "Diese Beiträge bleiben in der Factory. GitHub-Review, unabhängige Abnahme, Merge und Produktionsfreigabe erfolgen separat.")));
      function field(parent,id,title,options) {
        const label = el("label",title), input = el(options ? "select" : "textarea");
        input.id = "specialist-" + id;
        input.dataset.action = input.id;
        input.required = true;
        label.htmlFor = input.id;
        if (options) for (const [value,caption] of options) input.add(new Option(caption,value));
        parent.append(label,input);
        return input;
      }
      const picker = field(area,"perspective",say("Review perspective","Prüfperspektive"),
        guide.topics.map(t => [t.perspective,names[t.perspective] + " · " +
          (t.due.includes(login.toLowerCase()) ? say("Your turn","Du bist gefragt") : states[t.state])]));
      const params = new URLSearchParams({revision,ref:selection.ref,finding:finding.id});
      const choose = [ [ "",say("Choose…","Auswählen…") ] ];
      const url = location.href;
      if (specialistDraft?.url !== url) specialistDraft = undefined;
      const selected = specialistDraft?.input.perspective || (specialistChoice?.url === url && specialistChoice.perspective) ||
        reviewPath()?.perspective;
      function showTopic(topic) {
        const { perspective,events,required,rule,canRequest,canAssess } = topic;
        const reviewers = topic.reviewers.filter(r => r.toLowerCase() !== login.toLowerCase());
        picker.value = perspective;
        specialistChoice = {url,perspective};
        topicBox.dataset.perspective = perspective;
        topicBox.dataset.state = topic.state;
        const ruleBox = el("section",null,"specialist-rule"), label = line();
        label.append(el("strong",names[perspective]),tag(states[topic.state]));
        ruleBox.append(label);
        if (required) {
          const transition = topic.transition === "merge" ? "Merge" : topic.transition === "release" ? "Release" : t.unknown;
          fact(ruleBox,say("Required for","Erforderlich für"),transition + (rule ? " · " + rule.id + " v" + rule.revision : ""));
          const reason = review.applicability.find(a => a.perspective === perspective && a.status === "required")?.reason;
          if (reason) ruleBox.append(el("p",reason));
          if (topic.state === "outstanding") ruleBox.append(el("p",say(
            "One eligible reviewer needs to confirm they have no concerns.",
            "Eine berechtigte Person muss bestätigen, dass sie keine Bedenken hat.")));
          if (topic.state === "disputed") ruleBox.append(el("p",say(
            "A concern remains open until its reviewer revises or withdraws it.",
            "Bedenken bleiben offen, bis die betreffende Person ihre Beurteilung ändert oder zurückzieht.")));
          ruleBox.append(el("p",say("Monitored only. The factory records this requirement without enforcing it.",
            "Nur beobachtet. Die Factory erfasst diese Anforderung ohne automatische Durchsetzung."),"pv-caution"));
        } else ruleBox.append(note(say("Optional feedback does not block delivery.","Freiwillige Rückmeldungen blockieren die Lieferung nicht.")));
        if (topic.qualification) fact(ruleBox,say("Qualification","Qualifikation"),topic.qualification);
        if (topic.independent) ruleBox.append(note(say("An independent reviewer must assess the change. Authors cannot assess it themselves.",
          "Eine unabhängige Person muss die Änderung beurteilen. Eine Selbstprüfung ist ausgeschlossen.")));
        if (topic.policyRevision) ruleBox.append(note(say("Policy revision","Regelversion") + " · " + topic.policyRevision));
        const awaiting = events.filter(e => e.status === "open").map(e => e.to);
        if (awaiting.length) fact(ruleBox,say("Awaiting reply from","Antwort ausstehend von"),[...new Set(awaiting)].join(", "));
        if (required && topic.state === "outstanding" && topic.reviewers.length)
          fact(ruleBox,say("Eligible reviewers","Berechtigte Personen"),topic.reviewers.join(", "));
        else if (required && topic.state === "outstanding")
          ruleBox.append(note(say("No eligible reviewer available.","Keine berechtigte Person verfügbar.")));
        if (topic.evidence.length) fact(ruleBox,say("Evidence","Nachweise"),topic.evidence.join(", "));
        const links = line();
        links.append(button(x.checks + " →","checks",() => controls.perspectives("checks"),"text"),
          button(say("Finding sources","Quellen zum Befund"),"finding-" + finding.id,() => controls.perspectives(finding.id),"text"));
        if (topic.scenario) links.append(button(say("Walk through scenario","Prüfbeispiel öffnen"),
          "scenario-" + finding.id,() => controls.perspectives("scenario/" + finding.id),"text"));
        if (topic.measurements) links.append(button(say("Compare evidence","Nachweise vergleichen"),
          "measurements-" + finding.id,() => controls.perspectives("measurements/" + finding.id),"text"));
        ruleBox.append(links);
        const body = el("div",null,"specialist-body"), historyBox = el("section"), form = el("form");
        form.autocomplete = "off";
        let send;
        form.addEventListener("submit",event => {
          event.preventDefault();
          if (send && !card.dataset.busy && form.isConnected && !sessionGuard.closed) send();
        });
        body.append(historyBox,form);
        topicBox.replaceChildren(ruleBox,body);
        historyBox.append(el("h3",say("Questions and assessments","Fragen und Beurteilungen")));
        if (!events.length) historyBox.append(note(say("No entries yet.","Noch keine Beiträge.")));
        const available = topic.state !== "unavailable";
        const eventFor = id => events.find(e => e.id === id);
        for (const e of events) {
          const row = el("section",null,"specialist-event"), caption = line();
          row.tabIndex = -1;
          row.dataset.kind = e.kind;
          row.dataset.status = e.status;
          row.dataset.action = "specialist-event-" + e.id;
          caption.append(el("strong",judgements[e.judgement] || eventNames[e.kind]),tag(eventStates[e.status]));
          row.append(caption,note([e.actor + (e.to ? " → " + e.to : ""),new Date(e.at).toLocaleString(lang)].join(" · ")));
          const previous = eventFor(e.reply);
          if (previous) row.append(note(say("Regarding","Bezug") + " · " + previous.text));
          row.append(el("p",e.text));
          if (e.evidence?.length) row.append(note(say("Evidence","Nachweise") + " · " + e.evidence.join(", ")));
          if (available && e.kind === "advice" && e.status === "open" && e.to === login.toLowerCase() && canAssess)
            row.append(note(say("Record your assessment to respond.","Antworte mit deiner Beurteilung.")));
          if (available && (e.canAnswer || e.canWithdraw)) {
            const kind = e.canAnswer ? "answer" : "withdraw";
            row.append(button(kinds[kind],"specialist-" + kind + "-" + e.id,() => {
              if (!discardSpecialist()) return;
              compose({kind,reply:e.id});
              form.querySelector("textarea").focus();
            }));
          }
          historyBox.append(row);
        }

        const canAsk = canRequest && reviewers.length;
        const options = [...choose];
        if (canAsk) options.push(["advice",kinds.advice],["investigate",kinds.investigate]);
        if (canAssess) options.push(["assess",kinds.assess]);
        function compose(input = {}) {
          send = undefined;
          form.replaceChildren();
          const parent = eventFor(input.reply);
          if (parent) {
            form.append(el("h3",kinds[input.kind]),el("p",parent.text));
          } else if (options.length === 1) {
            form.append(note(say("No further action is available to you here.","Hier kannst du keine weitere Aktion ausführen.")));
            return;
          }
          const action = !parent && field(form,"kind",say("What would you like to do?","Was möchtest du tun?"),options);
          const fields = el("div");
          form.append(fields);
          function edit(data) {
            const {kind} = data;
            send = undefined;
            if (action) action.value = kind || "";
            fields.replaceChildren();
            if (!kind) return;
            const request = kind === "advice" || kind === "investigate";
            let to,judgement;
            if (request) {
              to = field(fields,"to",say("Reviewer","Prüfende Person"),[...choose,...reviewers.map(r => [r,r])]);
              to.value = data.to || "";
            }
            if (kind === "assess") {
              if (events.some(e => e.canWithdraw)) fields.append(note(say(
                "A new assessment replaces your current one. Both stay in the history.",
                "Eine neue Beurteilung ersetzt deine aktuelle. Beide bleiben im Verlauf.")));
              judgement = field(fields,"judgement",say("Your judgement","Dein Urteil"),[...choose,...Object.entries(judgements)]);
              judgement.value = data.judgement || "";
            }
            if (kind === "investigate" || kind === "answer")
              fields.append(note(say("An answer does not change the human assessment.",
                "Die Antwort ändert die menschliche Beurteilung nicht.")));
            const message = field(fields,"text",request ? say("Question","Frage") : kind === "answer" ?
              say("What did you find?","Was hast du festgestellt?") : say("Reason","Begründung"));
            message.maxLength = 500;
            message.value = data.text || "";
            const help = note(say("One line, up to 500 characters. Omit credentials, personal data and links.",
              "Eine Zeile, bis zu 500 Zeichen. Keine Zugangsdaten, persönlichen Daten oder Links eingeben."));
            help.id = "specialist-help";
            message.setAttribute("aria-describedby",help.id);
            const status = note("");
            status.setAttribute("role","status");
            const submit = el("button",kinds[kind],"primary");
            submit.type = "submit";
            submit.dataset.action = "save-specialist";
            const cancel = button(say("Cancel","Abbrechen"),"specialist-cancel",() => {
              if (!discardSpecialist()) return;
              compose();
              (form.querySelector("select") || picker).focus();
            },"text");
            const foot = line();
            foot.append(submit,cancel);
            fields.append(help,foot,status);
            const remember = () => {
              specialistDraft = {url,state:history.state,policy:topic.policyRevision,input:{
                version:guide.version,perspective,kind,text:message.value,
                ...(to && {to:to.value}),...(judgement && {judgement:judgement.value}),...(parent && {reply:parent.id})
              }};
            };
            for (const element of [to,judgement,message]) element?.addEventListener("input",remember);
            if (data.version && data.version !== guide.version) {
              status.className = "specialist-conflict pv-caution";
              status.tabIndex = -1;
              status.textContent = say("This review changed. Check the current evidence and entries before sending a new contribution.",
                "Die Prüfung hat sich geändert. Prüfe die aktuellen Nachweise und Beiträge vor dem erneuten Senden.");
            }
            remember();
            send = async () => {
              remember();
              const payload = {...specialistDraft.input,text:message.value.trim()};
              if (!payload.text || /[\\r\\n]/.test(payload.text)) {
                status.textContent = say("Enter one line of text.","Gib eine Zeile Text ein.");
                message.focus();
                return;
              }
              specialistDraft.sent = events.map(e => e.id);
              const visit = ++generation;
              const controls = [...area.querySelectorAll("button"),picker,action,to,judgement,message].filter(Boolean);
              for (const field of controls) field.disabled = true;
              card.dataset.busy = "true";
              status.textContent = say("Saving…","Wird gespeichert…");
              try {
                const res = await fetch("/workspace/specialists?" + params,{
                  method:"POST",cache:"no-store",redirect:"manual",signal:AbortSignal.timeout(30000),
                  headers:{"content-type":"application/json","x-csrf-token":guide.token},body:JSON.stringify(payload)
                });
                if (visit !== generation) return;
                if (res.type === "opaqueredirect" || [401,403].includes(res.status)) return sessionGuard.restart();
                if (res.status === 409) { specialistDraft = undefined; purge(); return location.reload(); }
                if (res.status === 404) return detailMessage(t.gone,false);
                if (res.status === 400) {
                  status.textContent = say("Check your choices and enter text without credentials or links.",
                    "Prüfe die Auswahl und verwende Text ohne Zugangsdaten oder Links.");
                  for (const field of controls) field.disabled = false;
                  delete card.dataset.busy;
                  message.focus();
                  return;
                }
                if (res.status === 412) {
                  await load();
                  if (visit + 1 === generation) root.querySelector(".specialist-conflict")?.focus();
                  return;
                }
                if (!res.ok) throw Error();
                const saved = await res.json();
                if (visit !== generation) return;
                if (saved.login !== login || saved.revision !== revision) return sessionGuard.restart();
                specialistDraft = undefined;
                await load();
                if (visit + 1 !== generation) return;
                const row = [...root.querySelectorAll(".specialist-event")].find(e => e.dataset.action === "specialist-event-" + saved.id);
                if (row) {
                  row.focus();
                  row.scrollIntoView({block:"nearest"});
                  root.querySelector(".item-copy").textContent = say("Entry recorded.","Beitrag erfasst.");
                }
              } catch {
                if (visit === generation) detailMessage(say("Save interrupted. Reload to check the latest entries.",
                  "Speichern unterbrochen. Lade die aktuellen Beiträge zur Kontrolle neu."),true);
              }
            };
          }
          if (action) action.addEventListener("change",() => {
            const previous = specialistDraft?.input.kind;
            if (!discardSpecialist()) { action.value = previous; return; }
            edit({kind:action.value});
          });
          edit(input);
        }

        // If a response was lost, look for the corresponding new event
        // before offering to send anything. Never resubmit on refresh.
        const draft = specialistDraft?.input;
        if (draft) {
          const saved = specialistDraft.sent && events.some(e => !specialistDraft.sent.includes(e.id) &&
            e.actor.toLowerCase() === login.toLowerCase() && e.kind === draft.kind && e.text === draft.text.trim() &&
            e.to === draft.to && e.judgement === draft.judgement && e.reply === draft.reply);
          const allowed = draft.reply ? eventFor(draft.reply)?.[draft.kind === "answer" ? "canAnswer" : "canWithdraw"] :
            options.some(([id]) => id === draft.kind) && (!draft.to || reviewers.includes(draft.to));
          if (saved || !allowed || !available || draft.perspective !== perspective || specialistDraft.policy !== topic.policyRevision) {
            specialistDraft = undefined;
            result.textContent = saved ? say("Entry recorded.","Beitrag erfasst.") :
              say("The earlier draft no longer applies.","Der frühere Entwurf ist nicht mehr gültig.");
          }
        }
        if (available) compose(specialistDraft?.input);
        else form.append(el("p",topic.evidence.length ? say("The current reviewer qualifications could not be confirmed.",
          "Die aktuellen Qualifikationen der Prüfenden konnten nicht bestätigt werden.") :
          say("The finding needs a verified original check on this revision before you can submit a review.",
            "Für eine Fachprüfung muss zuerst ein Originalnachweis zu diesem Befund und dieser Version bestätigt sein."),"pv-caution"),
          button(t.retry,"specialist-retry",() => load()));
      }
      picker.addEventListener("change",() => {
        if (!discardSpecialist()) { picker.value = specialistChoice.perspective; return; }
        showTopic(guide.topics.find(t => t.perspective === picker.value));
      });
      showTopic(guide.topics.find(t => t.perspective === selected) || guide.topics[0]);
      area.append(topicBox);
      main.append(area);
`;
