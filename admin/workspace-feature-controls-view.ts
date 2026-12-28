// Embedded in FEATURE_JS. The host supplies the inventory, including
// exclusions and clarifications. This view cannot add or waive a check.
const labels = {
  en: {
    title:"Change impact", privacy:"Private · excluded from the public files and issue",
    planned:"Estimate from the specification", actual:"Implementation change", risk:"Risk", asset:"Affected asset",
    complete:"Expected checks", incomplete:"Clarification required", held:"On hold",
    empty:"No checks apply to this scope.", unknown:"Scope to clarify", stale:"Save your edits to refresh the impact.",
    authority:"These requirements explain what will be checked. Only the enforcing service can clear a gate.",
    assets:{documentation:"Documentation",application:"Application",authentication:"Authentication",unknown:"Undetermined"},
    scope:"Which asset does the change affect?", decide:"Save private clarification", revise:"Review private clarification",
    controls:"Inspect requirements", history:"Previous assessments", version:"Draft version",
    why:"Reason", who:"Responsible role", next:"Next action", policy:"Source and revision",
    operations:{publish:"Publication",review:"Review",tested:"Tested status",merge:"Merge",release:"Release"},
    classes:{required:"Required",optional:"Optional",excluded:"Excluded"},
  },
  de: {
    title:"Auswirkungen der Änderung", privacy:"Privat · bleibt außerhalb der öffentlichen Dateien und des Issues",
    planned:"Einschätzung anhand der Spezifikation", actual:"Änderung an der Implementierung", risk:"Risiko", asset:"Betroffener Bereich",
    complete:"Vorgesehene Prüfungen", incomplete:"Klärung erforderlich", held:"Zurückgestellt",
    empty:"Für diesen Umfang gelten keine Prüfungen.", unknown:"Bereich klären", stale:"Speichere deine Änderungen für eine neue Einschätzung.",
    authority:"Hier siehst du die vorgesehenen Prüfungen. Nur der zuständige Dienst kann den Schritt freigeben.",
    assets:{documentation:"Dokumentation",application:"Anwendung",authentication:"Authentifizierung",unknown:"Ungeklärt"},
    scope:"Welchen Bereich betrifft die Änderung?", decide:"Klärung privat speichern", revise:"Private Klärung prüfen",
    controls:"Anforderungen prüfen", history:"Frühere Einschätzungen", version:"Entwurfsversion",
    why:"Begründung", who:"Zuständige Rolle", next:"Nächster Schritt", policy:"Quelle und Version",
    operations:{publish:"Veröffentlichung",review:"Review",tested:"Teststatus",merge:"Merge",release:"Release"},
    classes:{required:"Erforderlich",optional:"Optional",excluded:"Ausgenommen"},
  },
};

export const FEATURE_CONTROLS_CSS = `
#feature .feature-impact {border:1px solid var(--line); border-radius:.65rem; margin-block:.85rem; padding:.8rem}
#feature .feature-impact small {display:block; color:var(--muted); font-size:.9rem; margin-bottom:.55rem}
#feature .feature-impact dl {margin:.65rem 0; background:var(--ground); padding:.65rem; border-radius:.45rem}
#feature .feature-impact dt {color:var(--muted); margin-top:.4rem}
#feature .feature-impact dd {margin:0}
#feature .feature-impact details {border-top:1px solid var(--line); padding-block:.15rem}
`;

export const FEATURE_CONTROLS_JS = `
  const impactLabels = ${JSON.stringify(labels)}[lang];
  function impact(inventory, canEdit = false) {
    const x = impactLabels, box = el("section");
    box.className = "feature-impact";
    box.dataset.impact = inventory.complete ? "complete" : "incomplete";
    box.setAttribute("aria-label",x.title);
    box.append(el("h3",x.title),el("small",x.privacy));

    function summary(host, record) {
      const state = record.complete ? x.complete : x.incomplete;
      host.append(el("strong",state + " · " + (record.actual ? x.actual : x.planned)),
        el("p",x.asset + " · " + x.assets[record.asset]),el("p",x.risk + " · " + record.risk[lang]));
      for (const reason of record.holds) host.append(el("p",x.held + " · " + reason[lang]));
      if (!record.controls.length && record.complete) host.append(el("p",x.empty));
    }
    function requirements(host, record) {
      if (!record.controls.length) return;
      const counts = Object.entries(x.classes).map(([key,label]) =>
        label + " " + record.controls.filter(item => item.classification === key).length);
      const list = el("details");
      list.dataset.requirements = "";
      list.append(el("summary",x.controls + " · " + counts.join(" · ")));
      for (const item of record.controls) {
        const row = el("dl");
        row.dataset.classification = item.classification;
        row.append(el("dt",x.operations[item.operation] + " · " + x.classes[item.classification]),
          el("dd",item.requirement[lang]));
        for (const [label,text] of [[x.why,item.reason[lang]],[x.who,item.role[lang]],[x.next,item.next[lang]],
            [x.policy,item.source + " · " + item.revision]]) row.append(el("dt",label),el("dd",text));
        list.append(row);
      }
      host.append(list);
    }
    summary(box,inventory);
    if (canEdit && inventory.canDecide) {
      const field = el("select"), label = el("label",x.scope);
      field.name = "asset";
      field.add(new Option(x.unknown,""));
      for (const [key,name] of Object.entries(x.assets)) if (key !== "unknown") field.add(new Option(name,key));
      field.value = inventory.decision || "";
      label.append(field);
      const save = button("classify",() => {
        if (field.value) request("classify",{...identity(),asset:field.value,priorRef:inventory.ref},edit);
      },x.decide);
      save.disabled = true;
      field.onchange = () => { save.disabled = !field.value || field.value === inventory.decision; };
      if (inventory.decision) {
        const revise = el("details");
        revise.append(el("summary",x.revise + " · " + x.assets[inventory.decision]),label,save);
        box.append(revise);
      } else box.append(label,save);
    }
    requirements(box,inventory);
    if (inventory.history.length) {
      const history = el("details");
      history.dataset.impactHistory = "";
      history.append(el("summary",x.history));
      for (const prior of inventory.history) {
        const revision = el("details");
        revision.append(el("summary",x.version + " " + prior.version + " · " + new Date(prior.at).toLocaleString(lang)));
        summary(revision,prior);
        requirements(revision,prior);
        history.append(revision);
      }
      box.append(history);
    }
    box.append(el("small",x.authority));
    return box;
  }
`;
