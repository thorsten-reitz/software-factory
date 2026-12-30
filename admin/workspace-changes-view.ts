// The host compares authorised records for the signed-in reviewer. Visits
// and navigation never advance a baseline or submit an assessment.
export const CHANGES_CSS = `
.changes-guide { margin-top:1.25rem }
.changes-topic { min-inline-size:0; margin-block:1rem; border:1px solid var(--line); border-radius:.75rem; padding-inline:1rem }
.changes-topic[data-attention=true] { border-inline-start:.25rem solid var(--accent) }
.changes-topic summary { cursor:pointer; font-weight:650; padding-block:.8rem }
.changes-topic summary .pv-tag { margin-inline-start:.6rem }
.changes-topic[open] { padding-bottom:.8rem }
.changes-previous { background:var(--soft); border-radius:.5rem; padding:.65rem .85rem }
.changes-row { margin-top:.8rem; padding-top:.65rem; border-top:1px solid var(--line) }
.changes-pair { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:.5rem 1.25rem }
.changes-guide :focus-visible { scroll-margin-block:1rem }
@container (max-width:43rem) {
  .changes-pair { grid-template-columns:minmax(0,1fr) }
}
`;

export const CHANGES_JS = `
      if (!review.changes) return detailMessage(t.gone,false);
      const findings = new Map(review.findings.map(f => [f.id,f]));
      function previousFinding(row) {
        const finding = findings.get(row.before);
        if (!finding) return;
        const accounts = row.beforeAccounts.map(i => finding.accounts[i]);
        return { ...finding,accounts,perspectives:[...new Set(accounts.flatMap(a => a.perspectives))] };
      }
      const path = reviewPath();
      if (path) {
        // Repeat the authorised comparison on a deep link. A later report
        // on the same head must not be presented as previously assessed.
        const topic = review.changes.topics.find(t => t.perspective === path.perspective);
        const row = topic?.rows.find(r => r.before === path.finding);
        const finding = row && previousFinding(row);
        if (!finding) return detailMessage(t.gone,false);
        originals(finding);
      } else showChanges();
      function showChanges() {
        const guide = el("section",null,"changes-guide");
        guide.append(el("h2",say("Since your last review","Seit deiner letzten Prüfung")),
          note(say("Each perspective uses your last assessment. Opening this view keeps it intact. Previous approvals never carry over to a new revision.",
            "Jede Perspektive bezieht sich auf deine letzte Beurteilung. Das Öffnen der Ansicht ändert sie nicht. Frühere Freigaben gelten nie für eine neue Version.")));
        const status = {
          added:say("Added","Hinzugefügt"),changed:say("Changed","Geändert"),resolved:say("Resolved","Behoben"),
          unchanged:say("Unchanged","Unverändert"),unverified:say("Unverified","Unbestätigt")
        };
        const judgement = {
          clear:say("No concern","Keine Bedenken"),concern:say("Concern","Bedenken"),
          changes:say("Changes needed","Änderungen nötig"),unable:say("Unable to assess","Nicht beurteilbar"),
          advice:say("Advice requested","Rat erbeten"),investigate:say("Investigation requested","Untersuchung angefragt")
        };
        const reason = {
          first:say("First review","Erste Prüfung"),unavailable:say("History unavailable","Verlauf nicht verfügbar"),
          withdrawn:say("Assessment withdrawn","Beurteilung zurückgezogen"),
          base:say("Base changed","Basis geändert"),head:say("Head changed","Head geändert"),
          policy:say("Policy changed","Regel geändert"),required:say("Required for this revision","Für diese Version erforderlich"),
          scope:say("Scope changed","Umfang geändert"),criteria:say("Criteria changed","Kriterien geändert"),
          evidence:say("Evidence changed","Nachweise geändert"),examples:say("Examples changed","Beispiele geändert"),
          scenario:say("Scenario changed","Prüfbeispiel geändert"),measurements:say("Measurements changed","Messungen geändert"),
          dependency:say("Dependency changed","Abhängigkeit geändert"),shared:say("Shared finding","Gemeinsamer Befund"),
          change:say("Finding changed","Befund geändert"),open:say("Open feedback","Offene Rückmeldung"),
          missing:say("Evidence incomplete","Nachweise unvollständig"),added:status.added,resolved:status.resolved,
          reviewed:say("Already assessed","Bereits beurteilt")
        };
        const reasons = keys => keys.map(key => reason[key] || t.unknown).join(" · ");
        const policy = say("Policy revision","Regelversion");
        const summary = f => (f.accounts.find(a => a.phase === "build") || f.accounts[0]).change;
        function showBaseline(box,topic) {
          const prev = topic.previous;
          if (prev) {
            const last = el("div",null,"changes-previous");
            const links = line();
            links.append(el("strong",say("Your assessment","Deine Beurteilung")),commit(x.base,prev.base),commit(x.head,prev.head));
            if (valid(prev.head) && valid(review.head) && prev.head !== review.head)
              links.append(link(say("Compare with current head","Mit aktuellem Head vergleichen"),
                repo + "compare/" + prev.head + ".." + review.head));
            last.append(links,note([new Date(prev.at).toLocaleString(lang),judgement[prev.judgement],policy,prev.policyRevision].join(" · ")));
            box.append(last);
          }
          if (topic.baseline !== "available") box.append(el("p",reason[topic.baseline] + (topic.attention ? " · " +
            say("Review the current revision from the start.","Prüfe die aktuelle Version von Grund auf.") : ""),
            topic.attention ? "pv-caution" : "pv-note"));
          box.append(note([policy,topic.policyRevision,topic.required ?
            say("Monitored only. The factory records this requirement without enforcing it.",
              "Nur beobachtet. Die Factory erfasst diese Anforderung ohne automatische Durchsetzung.") :
            say("Optional review","Freiwillige Prüfung")].join(" · ")));
        }
        function showChange(box,topic,row) {
          const before = previousFinding(row), after = findings.get(row.after);
          const section = el("section",null,"changes-row");
          section.dataset.status = row.status;
          const label = line();
          label.append(el("strong",status[row.status],row.status === "unverified" ? "pv-caution" : "pv-context"));
          const why = row.reasons.filter(key => key !== row.status);
          if (why.length) label.append(note(reasons(why)));
          section.append(label);
          const pair = el("div",null,"changes-pair");
          const changed = before && after && summary(before) !== summary(after);
          if (changed) section.append(pair);
          else if (after || before) section.append(el("p",summary(after || before)));
          const actions = line();
          function drillButton(label,kind,id) {
            // A shared finding can occur twice. Return to the exact row.
            const focus = kind + "-" + id + "-" + topic.perspective;
            const target = kind === "previous" ? "changes/" + id + "/" + topic.perspective :
              kind === "finding" ? id : kind + "/" + id;
            return button(label,focus,() => controls.perspectives(target,false,focus),"text");
          }
          function evidence(f,label) {
            const control = drillButton(label,f === before ? "previous" : "finding",f.id);
            if (!changed) return actions.append(control);
            const side = el("div");
            side.append(el("p",summary(f)),control);
            pair.append(side);
          }
          if (before && before !== after) evidence(before,say("Previous evidence","Frühere Nachweise"));
          if (after) evidence(after,say("Current evidence","Aktuelle Nachweise"));
          if (after && row.scenario) actions.append(drillButton(say("Walk through scenario","Prüfbeispiel öffnen"),
            "scenario",after.id));
          if (after && row.measurements) actions.append(drillButton(say("Compare evidence","Nachweise vergleichen"),
            "measurements",after.id));
          if (actions.children.length) section.append(actions);
          for (const event of row.open) {
            const open = el("div",null,"pv-evidence");
            open.append(el("strong",[say("Open","Offen"),judgement[event.kind],event.actor +
              (event.to ? " → " + event.to : "")].join(" · ")));
            if (event.text) open.append(el("p",event.text));
            section.append(open);
          }
          if (after && (row.renew || row.open.length)) {
            const title = row.renew && row.canAssess ? say("Assess this finding","Befund beurteilen") :
              row.renew && row.canRequest ? say("Request a specialist review","Fachprüfung anfragen") :
              say("Open specialist review","Fachprüfung öffnen");
            section.append(button(title,"renew-" + after.id + "-" + topic.perspective,
              () => controls.perspectives("specialists/" + after.id + "/" + topic.perspective),row.renew ? "primary" : ""));
          }
          box.append(section);
        }
        const priorityOf = topic => Number(topic.attention) * 2 + Number(topic.required);
        const rowPriority = row => row.renew ? 0 : row.open.length ? 1 : row.status === "unchanged" ? 3 : 2;
        for (const topic of [...review.changes.topics].sort((a,b) => priorityOf(b) - priorityOf(a))) {
          const box = el("details",null,"changes-topic");
          box.dataset.perspective = topic.perspective;
          box.dataset.attention = String(topic.attention);
          box.dataset.baseline = topic.baseline;
          const title = el("summary",names[topic.perspective]);
          title.append(tag(topic.required ? statuses.required : specialistState.optional),
            tag(topic.attention ? say("Needs attention","Prüfung nötig") : say("No action for you","Für dich nichts zu tun")));
          box.append(title);
          showBaseline(box,topic);
          const why = topic.reasons.filter(key => key !== topic.baseline);
          if (why.length) fact(box,say("Why","Grund"),reasons(why));
          if (topic.attention && !topic.rows.some(r => r.renew && r.after))
            box.append(el("p",say("Check the current sources and follow up on any open questions.",
              "Prüfe die aktuellen Quellen und kläre offene Fragen."),"pv-caution"),link(t.source,item.url));
          for (const row of [...topic.rows].sort((a,b) => rowPriority(a) - rowPriority(b))) showChange(box,topic,row);
          box.open = topic.attention ||
            [...box.querySelectorAll("[data-action]")].some(n => n.dataset.action === history.state?.returnTo);
          guide.append(box);
        }
        main.append(guide);
      }
`;
