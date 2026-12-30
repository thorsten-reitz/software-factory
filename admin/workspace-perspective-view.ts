import { perspectives } from "../runner/review-contract.ts";
import { PERSPECTIVE_FINDINGS } from "./workspace-perspective-findings.ts";
import { MEASUREMENT_CSS, MEASUREMENT_JS } from "./workspace-measurement-view.ts";
import { SPECIALIST_CSS, SPECIALIST_DRAFT, SPECIALIST_JS } from "./workspace-specialist-view.ts";
import { CHANGES_CSS, CHANGES_JS } from "./workspace-changes-view.ts";
import { SCENARIO_CSS, SCENARIO_JS, SCENARIO_DRAFT } from "./workspace-scenario-view.ts";

export const PERSPECTIVE_CSS = `
${SCENARIO_CSS}
${MEASUREMENT_CSS}
${SPECIALIST_CSS}
${CHANGES_CSS}
#work-detail.perspectives { width:min(100%,79rem); container-type:inline-size }
.item-tools button[data-action=perspectives],.perspective-view button.primary { background:var(--accent); color:var(--accentFg) }
.item-tools button[data-action=perspectives]:hover,.perspective-view button.primary:hover { text-decoration:underline }
.perspective-view { overflow-wrap:anywhere; line-height:1.5; padding-top:1.1rem }
.perspective-view h1 { margin:.45rem 0 }
.perspective-view h2 { font-size:1.18rem; margin:0 0 .5rem }
.perspective-view h3 { font-size:1.05rem; margin:.45rem 0 }
.perspective-view p { margin:.35rem 0 }
.perspective-view button {
  min-height:2.75rem; font:inherit; font-size:.925rem; font-weight:600; padding:.5rem .8rem;
  cursor:pointer; border:1px solid var(--accent); border-radius:.55rem; color:var(--accent);
  background:var(--tile); max-width:100%; overflow-wrap:anywhere; text-align:left
}
.perspective-view button:hover { background:var(--sel) }
.perspective-view button[aria-disabled=true] { cursor:default }
.perspective-view button.text { background:none; padding-inline:0; border-color:transparent; text-decoration:underline }
.perspective-view .pv-line { display:flex; align-items:baseline; flex-wrap:wrap; gap:.35rem 1rem }
.perspective-view .pv-line > * { min-width:0; max-width:100% }
.perspective-view .pv-note { color:var(--muted); font-size:.9rem }
.perspective-view .pv-context { color:var(--accent); font-weight:650 }
.perspective-view .pv-summary { border-block:1px solid var(--line); padding:.7rem 0; margin:1rem 0 1.25rem }
.perspective-view .pv-split { display:grid; gap:1.5rem; grid-template-columns:minmax(0,1fr) minmax(19rem,33%) }
.perspective-view .pv-filters { background:var(--soft); padding:1rem; border-radius:.85rem; align-self:start }
.perspective-view .pv-choice { padding:.7rem 0; border-bottom:1px solid var(--line) }
.perspective-view .pv-choice button[aria-pressed] { width:100%; display:flex; align-items:center; gap:.65rem; border-color:var(--muted); color:var(--fg) }
.perspective-view button[aria-pressed]::before { content:""; flex:none; width:1.25rem; height:1.25rem; border-radius:.35rem; border:1px solid var(--muted); text-align:center; line-height:1.25rem }
.perspective-view .pv-choice button[aria-pressed=true] { color:var(--accent); border-color:var(--accent); background:var(--sel) }
.perspective-view button[aria-pressed=true]::before { content:"✓"; border-color:var(--accent); background:var(--accent); color:var(--accentFg) }
.perspective-view .pv-actions { margin-top:.8rem }
.perspective-view .pv-tag { display:inline-block; font-size:.875rem; color:var(--accent); background:var(--soft); border-radius:.35rem; padding:.15rem .45rem; font-weight:600 }
.perspective-required,.perspective-finding,.perspective-originals > section {
  border:1px solid var(--line); border-radius:.75rem; margin-bottom:1rem; padding:1rem
}
.perspective-required { background:var(--urgent); border-color:var(--urgentLine) }
.perspective-view .pv-fail { color:var(--failText); font-weight:650 }
.perspective-view .pv-caution { color:var(--warnText); font-weight:650 }
.perspective-finding[data-failed=true] { border-inline-start:.25rem solid var(--failText) }
.perspective-view .pv-foot { margin-block:.7rem 0 }
.perspective-view .pv-evidence { margin:.6rem 0; padding:.5rem .8rem; border-left:.2rem solid var(--line); background:var(--soft) }
@container (max-width:53rem) {
  .perspective-view .pv-split { grid-template-columns:minmax(0,1fr) }
  #work-detail.perspectives .item-tools { position:static }
}
@media(max-width:55rem), (max-height:45rem) {
  #work-detail.perspectives .item-tools { position:static }
}
`;

export const PERSPECTIVE_JS = `
  ${SCENARIO_DRAFT}
  ${SPECIALIST_DRAFT}
  function renderPerspectives(root, selection, tools, result, proof, controls) {
    const { item, project, review } = selection;
    const prefs = review.preferences, selected = prefs.selected, x = prLabels[lang];
    const say = (en,de) => lang === "de" ? de : en;
    const names = say(${JSON.stringify(perspectives)}, {
      "ui-ux":"UI & UX", "security-data-protection":"Sicherheit & Datenschutz",
      "architecture-engineering-operations":"Architektur, Entwicklung, Betrieb",
      "product-delivery-domain":"Produkt, Lieferung, fachliche Korrektheit"
    });
    const drill = new URL(location.href).hash.split("/")[1];
    const card = el("article",null,"item-card perspective-view");
    card.dataset.state = review.state;
    card.dataset.mode = prefs.override ? "override" : prefs.defaults ? "default" : "all";
    card.dataset.default = String(!!prefs.defaults);
    const line = () => el("div",null,"pv-line");
    const note = text => el("p",text,"pv-note");
    const tag = text => el("span",text,"pv-tag");
    const button = (label,action,run,style) => {
      const b = el("button",label,style);
      b.type = "button";
      b.dataset.action = action;
      b.addEventListener("click",run);
      return b;
    };
    const repo = "https://github.com/" + item.repo + "/";
    function link(text,url) {
      const a = el("a",text);
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      return a;
    }
    const valid = sha => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha);
    function commit(label,sha) {
      if (!valid(sha)) return el("span",label + " · " + t.unknown);
      const a = link(label + " " + sha.slice(0,9),repo + "commit/" + sha);
      a.title = sha;
      return a;
    }
    function diff(base,head) {
      return link(say("Compare changes","Änderungen vergleichen"),
        valid(base) && valid(head) ? repo + "compare/" + base + "..." + head : item.url + "/files");
    }
    const here = line();
    here.append(el("strong",say("PR review","PR-Prüfung"),"pv-context"),el("span",projects.get(project)),
      link(ref(item),item.url));
    if (review.synthetic) here.append(tag(x.recording));
    if (item.group === "history" && item.reason !== "open") here.append(tag(x[item.reason]));
    const title = el("h1",item.title);
    title.id = "item-title";
    title.tabIndex = -1;
    const meta = line();
    meta.append(commit(x.base,review.base),commit(x.head,review.head),diff(review.base,review.head),
      el("span",t.assignment + " · " + t[item.assignment]));
    card.append(here,title,meta);
    const current = review.findings.filter(f => !f.stale);
    const context = el("div",null,"pv-summary");
    const all = current.flatMap(f => f.accounts);
    const intent = all.filter(a => ["specification","clarification"].includes(a.phase)).map(a => a.change);
    const changes = all.filter(a => a.phase === "build").map(a => a.change);
    function fact(parent,label,text) {
      const p = el("p");
      p.append(el("strong",label + " · "),el("span",text));
      parent.append(p);
    }
    if (intent.length) fact(context,say("Intended outcome","Ziel"),[...new Set(intent)].join(" "));
    if (changes.length) fact(context,say("Changes","Änderungen"),[...new Set(changes)].join(" "));
    if (proof && proof.e.base === review.base) {
      const status = line();
      status.append(proof.badge);
      if (proof.next) status.append(el("span",t.next + " · " + proof.next));
      const results = new Map();
      for (const check of proof.e.checks) results.set(check.result,(results.get(check.result) || 0) + 1);
      for (const [key,count] of results) status.append(el("span",count + " × " + (x.result[key] || t.unknown),
        key === "failure" ? "pv-fail" : "pv-note"));
      if (drill !== "checks") status.append(button(x.checks + " →","checks",() => controls.perspectives("checks"),"text"));
      context.append(status);
    } else context.append(note(x.noChecks));
    const messages = {
      missing:say("No structured review report is available for this revision. You can still inspect the PR on GitHub.",
        "Für diese Version liegt kein strukturierter Prüfbericht vor. Der Pull Request ist auf GitHub verfügbar."),
      stale:say("The available report covers a different revision.","Der vorliegende Bericht gilt für eine andere Version."),
      restricted:x.restricted,
      unavailable:say("The review sources could not be confirmed.","Die Quellen für diese Prüfung konnten nicht bestätigt werden.")
    };
    if (messages[review.state]) context.append(el("p",messages[review.state],"pv-caution"));
    if (review.state === "unavailable") context.append(button(t.retry,"retry-review",() => load()));
    if (review.state !== "available" || !intent.length || !changes.length) context.append(link(t.source,item.url));
    if (!drill && review.specialistOverview) context.append(button(
      say("Since your last review","Seit deiner letzten Prüfung"),"changes",() => controls.perspectives("changes")));
    if (!["scenario","measurements","specialists","changes"].includes(drill)) card.append(context);
    const specialistTopics = row => review.specialistOverview?.find(r => r.finding === row.id)?.topics;
    const specialistState = {
      optional:say("Optional","Freiwillig"),confirmed:say("Assessment confirmed","Einschätzung bestätigt"),
      outstanding:say("Assessment outstanding","Einschätzung ausstehend"),disputed:say("Concerns raised","Bedenken geäußert"),
      unavailable:say("Assessment unavailable","Einschätzung nicht verfügbar")
    };

    async function save(field,value,focus) {
      if (card.dataset.busy || !card.isConnected || sessionGuard.closed) return;
      const visit = ++generation;
      card.dataset.busy = "true";
      card.setAttribute("aria-busy","true");
      result.textContent = say("Saving…","Wird gespeichert…");
      try {
        const params = new URLSearchParams({revision,ref:selection.ref});
        const res = await fetch("/workspace/perspectives?" + params,{
          method:"POST",cache:"no-store",redirect:"manual",signal:AbortSignal.timeout(30000),
          headers:{"content-type":"application/json","x-csrf-token":review.token},
          body:JSON.stringify({version:prefs.version,change:{field,value}})
        });
        if (visit !== generation) return;
        if (res.type === "opaqueredirect" || [401,403].includes(res.status)) return sessionGuard.restart();
        if (res.status === 409) { purge(); return location.reload(); }
        if (res.status === 404) return detailMessage(t.gone,false);
        if (!res.ok && res.status !== 412) throw Error();
        const body = await res.json();
        if (visit !== generation) return;
        if (body.login !== login || body.revision !== revision) return sessionGuard.restart();
        await load();
        if (visit + 1 !== generation || !inPerspectives()) return;
        const notice = root.querySelector(".item-copy");
        if (notice) notice.textContent = res.ok ? say("View saved.","Ansicht gespeichert.") :
          say("Settings changed elsewhere. Check the latest selection before trying again.",
            "Einstellungen wurden geändert. Prüfe die aktuelle Auswahl und versuche es erneut.");
        if (focus) {
          const control = [...root.querySelectorAll("[data-action]")].find(node => node.dataset.action === focus);
          control?.focus();
        }
      } catch {
        if (visit === generation) detailMessage(say("Save interrupted. Reload to check your selection.",
          "Speichern unterbrochen. Lade die Auswahl zur Kontrolle neu."),true);
      }
    }

    const grid = el("div",null,"pv-split"), main = el("section"), panel = el("section",null,"pv-filters");
    const filters = say("My perspectives","Meine Perspektiven");
    const picker = el("h2",filters);
    picker.tabIndex = -1;
    picker.id = "perspective-filters";
    panel.append(picker);
    const inheritance = prefs.override ? say("Custom selection for this PR.","Eigene Auswahl für diesen PR.") :
      prefs.defaults ? say("Using your personal default.","Deine persönliche Standardauswahl gilt.") :
      say("All four are shown until you save a default.","Ohne eigene Standardauswahl siehst du alle vier.");
    panel.append(el("p",inheritance),note(say(
      "Select one or more. Changes are saved for this PR only. Filters never assign a review, change policy or give approval.",
      "Wähle mindestens eine Perspektive. Die Auswahl gilt nur für diesen PR. Filter ändern weder Zuweisungen noch Regeln und erteilen keine Freigabe.")));
    const statuses = {
      available:say("Available","Verfügbar"),recommended:say("Recommended","Empfohlen"),required:say("Required","Erforderlich")
    };
    const add = id => save("override",[...selected,id],"toggle-" + id);
    for (const [id,name] of Object.entries(names)) {
      const rule = review.applicability.find(a => a.perspective === id);
      const active = selected.includes(id), last = active && selected.length === 1;
      const recommended = rule?.status === "recommended";
      const dismissed = recommended && prefs.dismissed.includes(id);
      const option = el("div",null,"pv-choice");
      const toggle = button(name,"toggle-" + id,() => {
        if (!last) save("override",active ? selected.filter(p => p !== id) : [...selected,id]);
      });
      toggle.setAttribute("aria-pressed",String(active));
      toggle.setAttribute("aria-disabled",String(last));
      toggle.setAttribute("aria-label",name);
      const status = rule?.status || "available";
      const why = !rule || review.state === "unavailable" ? say("Applicability unknown","Anwendbarkeit unbekannt") :
        rule.exclusion ? say("Excluded by policy","Durch Regel ausgenommen") + " · " + rule.exclusion.reason :
        recommended ? say("A finding affects this area.","Ein Befund betrifft diesen Bereich.") :
        status === "required" ? rule.reason : say("Optional perspective","Frei wählbare Perspektive");
      const description = note(dismissed ? say("Suggestion dismissed","Empfehlung ausgeblendet") : statuses[status] + " · " + why);
      description.id = "why-" + id;
      toggle.setAttribute("aria-describedby",description.id);
      option.append(toggle,description);
      if (recommended) {
        const updated = dismissed ? prefs.dismissed.filter(p => p !== id) : [...prefs.dismissed,id];
        option.append(button(dismissed ? say("Restore suggestion","Empfehlung einblenden") :
          say("Dismiss suggestion","Empfehlung ausblenden"),(dismissed ? "restore-" : "dismiss-") + id,
          () => save("dismissed",updated,(dismissed ? "dismiss-" : "restore-") + id),"text"));
      }
      panel.append(option);
      if (status === "required" && drill !== "specialists" && drill !== "changes") {
        const required = el("section",null,"perspective-required");
        required.append(el("strong",statuses.required + " · " + name),el("p",why));
        if (rule.policyRevision) required.append(note(say("Policy revision","Regelversion") + " · " + rule.policyRevision));
        const tasks = review.specialistOverview?.flatMap(r => r.topics.filter(t => t.perspective === id && t.required));
        if (tasks?.length) {
          const total = tasks.filter(t => t.state === "confirmed").length;
          required.append(note(say("Monitored only. Confirmed assessments","Nur beobachtet. Bestätigte Einschätzungen") +
            " · " + total + " / " + tasks.length));
        } else required.append(note(say("Specialist decision and eligible reviewer unconfirmed.",
          "Fachentscheidung und zuständige prüfende Person sind unbestätigt.")));
        if (!active && !drill) required.append(button(say("Show this perspective","Perspektive einblenden"),
          "show-" + id,() => add(id)));
        main.append(required);
      }
    }
    const actions = line();
    actions.classList.add("pv-actions");
    if (prefs.defaults) panel.append(note(say("My default","Meine Standardauswahl") + " · " + prefs.defaults.map(id => names[id]).join(" · ")));
    actions.append(button(say("Set as my default","Als Standard speichern"),"set-default",() => save("defaults",selected)));
    if (prefs.override) actions.append(button(say("Reset this PR","Diesen PR zurücksetzen"),"reset-pr",
      () => save("override",null,"set-default"),"text"));
    if (prefs.defaults) actions.append(button(say("Clear default","Standard löschen"),"clear-default",
      () => save("defaults",null,"set-default"),"text"));
    panel.append(actions);
    ${PERSPECTIVE_FINDINGS}
    if (drill === "changes") {
      ${CHANGES_JS}
    } else if (drill === "specialists") {
      ${SPECIALIST_JS}
    } else if (drill === "measurements") {
      ${MEASUREMENT_JS}
    } else if (drill === "scenario") {
      ${SCENARIO_JS}
    } else if (drill === "checks") {
      if (proof && proof.e.base === review.base) showPrEvidence(main,item,proof);
      else main.append(note(x.noChecks));
    } else if (drill) {
      const finding = review.findings.find(f => f.id === drill);
      if (finding) originals(finding);
      else main.append(el("p",t.gone,"pv-caution"));
    } else {
      const heading = line();
      heading.append(el("h2",say("Decisions to review","Offene Prüffragen")),
        button(filters + " ↓","filters",() => { picker.focus(); picker.scrollIntoView({block:"center"}); },"text"));
      main.append(heading);
      const matches = row => row.perspectives.some(id => selected.includes(id)) ||
        specialistTopics(row)?.some(t => t.required || t.due);
      const rows = current.filter(matches);
      if (!rows.length) main.append(note(current.length ?
        say("No findings match this selection.","Keine Befunde für diese Auswahl.") :
        say("No current findings to display. The review status is unconfirmed.",
          "Keine aktuellen Befunde verfügbar. Der Prüfstatus ist unbestätigt.")));
      for (const row of rows.sort((a,b) => priority(a) - priority(b))) findingCard(row);
      const earlier = review.findings.filter(f => f.stale && matches(f));
      if (earlier.length) {
        main.append(el("h2",say("Earlier revisions","Frühere Versionen")));
        for (const row of earlier) findingCard(row);
      }
    }
    if (drill) card.append(main);
    else { grid.append(main,panel); card.append(grid); }
    root.replaceChildren(tools,result,card);
  }
`;
