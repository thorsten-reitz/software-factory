// Inserted into the scoped review. Observations are text, never markup.
export const MEASUREMENT_CSS = `
.measurement-comparison,.measurement-original { margin-top:1rem; font-variant-numeric:tabular-nums }
.measurement-original pre { white-space:pre-wrap; overflow-wrap:anywhere; background:var(--soft); padding:1rem; border-radius:.7rem; font-size:.875rem }
.measurement-comparison h2 { margin-top:1.5rem }
.measurement-pair { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:.6rem 1.5rem }
.measurement-pair > div { min-width:0 }
.measurement-record,.measurement-effect { background:var(--soft); border-radius:.7rem; padding:.75rem 1rem }
.measurement-record button { margin-top:.5rem }
.measurement-metric,.measurement-advisory { border-bottom:1px solid var(--line); padding:.65rem 0 }
.measurement-delta { color:var(--accent); font-weight:650 }
.measurement-comparison summary { cursor:pointer; font-weight:650; color:var(--accent); padding:.55rem 0 }
.measurement-comparison .measurement-effect { margin-top:.8rem }
.measurement-effect .pv-line { margin-bottom:.5rem }
@container (max-width:43rem) {
  .measurement-pair { grid-template-columns:minmax(0,1fr) }
}
`;

export const MEASUREMENT_JS = String.raw`
      const c = review.comparison;
      const finding = measurementIds()[1];
      if (c.synthetic) main.append(tag(say("Includes synthetic evidence","Enthält synthetische Nachweise")));
      const sides = {baseline:say("Baseline","Ausgangswert"),proposed:say("Proposed","Vorschlag")};
      const labels = {scan:say("Dependency scan","Abhängigkeitsprüfung"),performance:say("Performance run","Leistungsmessung")};
      const state = {available:statuses.available,missing:x.result.missing,skipped:x.result.skipped,
        failed:x.result.failure,restricted:say("Restricted","Eingeschränkt"),stale:x.result.stale,unavailable:x.result.unknown};
      if (c.original) {
        const {side,kind,record} = c.original;
        const section = el("section",null,"measurement-original");
        section.append(el("h2",[say("Original record","Originalnachweis"),labels[kind],sides[side]].join(" · ")),
          el("pre",JSON.stringify(record,null,2)));
        main.append(section);
      } else {
        const section = el("section",null,"measurement-comparison");
        const number = n => n.toLocaleString(lang,{maximumSignificantDigits:12,useGrouping:false});
        const signed = n => (n > 0 ? "+" : "") + number(n);
        const pair = () => el("div",null,"measurement-pair");
        const advisoryStatuses = {new:say("New","Neu"),existing:say("Existing","Bereits bekannt"),
          resolved:say("Resolved","Behoben"),uncompared:say("Uncompared","Ohne Vergleich")};
        const when = n => new Date(n).toLocaleString(lang);
        const {requirement} = c;
        const policy = el("details",null,"pv-summary");
        policy.append(el("summary",say("Applicable requirement","Geltende Anforderung") + " · " +
          requirement.id + " v" + requirement.revision));
        const manual = requirement.kind === "manual-review";
        fact(policy,manual ? say("Manual review","Manuelle Prüfung") : say("Automated check","Automatische Prüfung"),
          requirement.display?.[lang] || say("Verify the change","Änderung prüfen"));
        policy.append(note(say("Policy revision","Regelversion") + " · " + requirement.policyRevision));
        const control = proof?.e.checks.find(check => check.control === c.control);
        const checks = line();
        checks.append(el("strong",say("Recorded check","Erfasste Prüfung") + " · " + c.control),
          el("strong",x.result[control?.result] || t.unknown,control?.result === "failure" ? "pv-fail" : ""),
          button(x.checks + " →","checks",() => controls.perspectives("checks"),"text"));
        section.append(el("h2",say("Risk and operating costs","Risiken und Betriebskosten")),checks,
          note(say("This comparison cannot change check results or approve a change.",
            "Dieser Vergleich ändert keine Prüfergebnisse und erteilt keine Freigabe.")),policy);
        const navigation = line();
        const jumps = new Map();
        function topic(id,label) {
          const h = el("h2",label);
          h.tabIndex = -1;
          jumps.set(id,h);
          navigation.append(button(label + " ↓","jump-" + id,() => {
            h.focus();
            h.scrollIntoView({block:"center"});
          },"text"));
        }
        topic("costs",labels.performance);
        topic("scan",labels.scan);
        topic("effects",say("Components and data flows","Komponenten und Datenflüsse"));
        section.append(navigation);
        const totals = Object.entries(advisoryStatuses).map(([status,label]) => {
          const count = c.advisories.filter(a => a.status === status).length;
          return count && label + " " + count;
        }).filter(Boolean);
        if (totals.length) fact(section,say("Advisories","Sicherheitshinweise"),totals.join(" · "));
        const questions = c.effects.filter(e => e.question);
        if (questions.length) {
          section.append(el("h3",say("Open questions","Offene Fragen")));
          for (const e of questions) fact(section,e.component,e.question);
        }

        function sources(kind) {
          const grid = pair();
          for (const side of Object.keys(sides)) {
            const data = c[side][kind];
            const box = el("div",null,"measurement-record " +
              (kind === "scan" ? "measurement-scan " : "measurement-run ") + side);
            box.dataset.state = data.state;
            const title = line();
            title.append(el("strong",sides[side]),el("span",state[data.state],data.state === "available" ? "" : "pv-caution"));
            box.append(title);
            if (data.revision) {
              const dates = line();
              dates.append(commit(side === "baseline" ? x.base : x.head,data.revision),
                note(x.observed + " · " + when(data.observedAt)));
              box.append(dates);
            }
            if (data.original) {
              if (kind === "scan") {
                fact(box,say("Source","Quelle"),data.source + " · " + data.database);
                box.append(el("p",data.dependencies.map(d => d.name + " " + d.version).join(", ")));
              } else {
                fact(box,say("Dataset","Datensatz"),data.dataset);
                fact(box,say("Workload","Arbeitslast"),data.workload);
                fact(box,say("Environment","Umgebung"),data.environment + " · " + data.versions);
                fact(box,say("Samples","Stichproben"),number(data.samples) + " · " + data.method);
              }
              const open = button(say("View original","Original öffnen"),"original-" + data.original,
                () => controls.perspectives("measurements/" + finding + "/" + data.original));
              open.setAttribute("aria-label",[open.textContent,labels[kind],sides[side]].join(" · "));
              box.append(open);
            }
            grid.append(box);
          }
          section.append(grid);
        }

        section.append(jumps.get("costs"));
        sources("performance");
        const categories = {measured:say("Measured","Gemessen"),estimated:say("Estimated","Geschätzt"),
          unknown:t.unknown,inapplicable:say("Inapplicable","Nicht anwendbar")};
        const mismatch = {dataset:say("dataset","Datensatz"),workload:say("workload","Arbeitslast"),
          environment:say("environment","Umgebung"),versions:say("versions","Versionen"),
          method:say("collection method","Erhebungsmethode"),samples:say("sample count","Stichprobenzahl"),
          name:say("metric","Messgröße"),unit:say("unit","Einheit")};
        function limitation(code) {
          if (code === "zero") return say("Zero baseline. Only the absolute difference is defined.",
            "Der Ausgangswert ist null. Nur die absolute Differenz ist definiert.");
          if (code === "range") return say("Percentage out of range.","Prozentsatz außerhalb des Wertebereichs.");
          if (mismatch[code]) return say("Cannot compare. Different ","Kein Vergleich möglich. Abweichung bei ") + mismatch[code] + ".";
          return say("No measured difference available","Keine gemessene Differenz verfügbar") + " · " +
            (categories[code] || state[code] || t.unknown);
        }
        for (const m of c.metrics) {
          const row = el("div",null,"measurement-metric");
          row.dataset.metric = m.id;
          const title = line(), cells = pair();
          title.append(el("h3",m.name));
          if (m.delta !== undefined) title.append(el("span",signed(m.delta) + " " + m.unit +
            (m.percent !== undefined ? " (" + signed(m.percent) + "%)" : ""),"measurement-delta"));
          for (const [side,value] of [["baseline",m.before],["proposed",m.after]]) {
            const cell = el("div");
            const amount = value?.value !== undefined ? number(value.value) + " " + value.unit : "";
            const why = value ? categories[value.kind] :
              state[c[side].performance.state === "available" ? "missing" : c[side].performance.state];
            fact(cell,sides[side],[value && value.name !== m.name && value.name,amount,why].filter(Boolean).join(" · "));
            if (value?.reason) cell.append(note(value.reason));
            const threshold = value?.threshold;
            if (threshold) cell.append(note([say("Threshold","Schwellenwert"),number(threshold.value) + " " + value.unit,
              threshold.source,threshold.reason].join(" · ")));
            cells.append(cell);
          }
          row.append(title,cells);
          if (m.limitation) row.append(note(limitation(m.limitation)));
          section.append(row);
        }
        if (!c.metrics.length) section.append(note(say("No measurements available.","Keine Messungen verfügbar.")));

        section.append(jumps.get("scan"));
        sources("scan");
        const scansComplete = c.baseline.scan.state === "available" && c.proposed.scan.state === "available";
        if (!c.advisories.length) section.append(el("p",scansComplete ?
          say("Neither scan reported advisories.","Beide Prüfungen meldeten keine Sicherheitshinweise.") :
          say("Advisory coverage is incomplete.","Sicherheitshinweise wurden nur unvollständig erfasst.")));
        if (c.advisories.some(a => a.status === "uncompared")) section.append(note(say(
          "A comparison needs both scans, the same source and database, and matching dependency and advisory identities.",
          "Ein Vergleich erfordert beide Prüfungen, dieselbe Quelle und Datenbank sowie eindeutige Paket- und Hinweiskennungen.")));
        section.append(note(say("A scan cannot rule out other security or privacy risks.",
          "Eine Prüfung kann weitere Sicherheits- oder Datenschutzrisiken nicht ausschließen.")));
        for (const a of c.advisories) {
          const row = el("div",null,"measurement-advisory");
          row.dataset.status = a.status;
          const title = line(), cells = pair();
          title.append(el("h3",a.id + " · " + a.dependency),tag(advisoryStatuses[a.status]));
          for (const [side,v,entry] of [["baseline",a.beforeVersion,a.before],["proposed",a.afterVersion,a.after]]) {
            const box = el("div");
            fact(box,sides[side],v || state[c[side].scan.state === "available" ? "missing" : c[side].scan.state]);
            if (entry) {
              const applies = entry.applicability === "applies";
              box.append(note([say("Affected","Betroffen"),entry.affected,entry.reference].filter(Boolean).join(" · ")));
              fact(box,applies ? say("Applies","Zutreffend") : say("Uncertain","Unklar"),entry.reason);
            } else if (v) box.append(note(say("Not reported in this scan.","Bei dieser Prüfung nicht gemeldet.")));
            cells.append(box);
          }
          row.append(title,cells);
          section.append(row);
        }

        const areas = {interface:say("Exposed interface","Externe Schnittstelle"),trust:say("Trust boundary","Vertrauensgrenze"),
          privilege:say("Privileges","Berechtigungen"),secret:say("Secret handling","Umgang mit Geheimnissen"),
          dependency:say("Dependencies","Abhängigkeiten"),collection:say("Collection","Erhebung"),
          transfer:say("Transfer","Übertragung"),logging:say("Logging","Protokollierung"),
          retention:say("Retention","Aufbewahrung"),deletion:say("Deletion","Löschung"),
          compatibility:say("Compatibility","Kompatibilität"),coupling:say("Coupling","Kopplung"),
          failure:say("Failure handling","Fehlerbehandlung"),migration:"Migration",rollback:say("Rollback","Rücknahme")};
        const groups = new Map();
        for (const e of c.effects) {
          const key = JSON.stringify([e.component,e.file]);
          if (!groups.has(key)) groups.set(key,[]);
          groups.get(key).push(e);
        }
        section.append(jumps.get("effects"));
        if (!groups.size) section.append(note(say("No effects recorded.","Keine Auswirkungen erfasst.")));
        for (const effects of groups.values()) {
          const {component,file} = effects[0];
          const box = el("div",null,"measurement-effect"), title = line();
          title.append(el("h3",component));
          if (file && valid(review.head)) {
            const parts = file.split("/");
            if (parts.every(p => p && p !== "." && p !== ".."))
              title.append(link(file,repo + "blob/" + review.head + "/" + parts.map(encodeURIComponent).join("/")));
          }
          box.append(title);
          for (const e of effects) fact(box,areas[e.area],e.change);
          section.append(box);
        }
        main.append(section);
      }
`;
