// Scoped to the open delivery. The browser receives displayable facts and
// explicit decision choices. The host alone determines completion.
const labels = {
  en: {
    title: "Assessment", loading: "Checking evidence.", saving: "Recording decision.",
    synthetic: "Synthetic evidence", complete: "Completed", open: "Open",
    progress: "Work progress", release: "Release publication", deployment: "Deployment",
    outcome: "Outcome acceptance", gate: "Required check", observed: "Last observation",
    confirmed: "Confirmed", failed: "Failed", unknown: "Unconfirmed", na: "Not required", pending: "Awaiting a decision",
    check: "Check the source and refresh the assessment.", fix: "Review the failed criterion and refresh after correction.",
    decide: "Review the evidence before deciding.", wait: "An eligible reviewer needs to decide.",
    original: "Open release delivery", item: "Open work item", record: "Evidence reference",
    accept: "Accept", refuse: "Refuse", withdraw: "Withdraw decision",
    accepted: "Accepted", refused: "Refused", withdrawn: "Withdrawn", history: "Decision history",
    previous: "Previous assessments", refresh: "Refresh", retry: "Try again",
    saved: "Decision recorded.", replayed: "Decision already recorded. Showing the current assessment.",
    stale: "The plan or evidence changed. Reload the current plan before deciding.", reload: "Reload plan",
    failedRead: "Could not verify this assessment.", uncertain: "Decision unconfirmed. Retry to check the same request.",
  },
  de: {
    title: "Bewertung", loading: "Nachweise werden geprüft.", saving: "Entscheidung wird gespeichert.",
    synthetic: "Synthetische Nachweise", complete: "Abgeschlossen", open: "Offen",
    progress: "Arbeitsfortschritt", release: "Veröffentlichung", deployment: "Bereitstellung",
    outcome: "Abnahme des Ergebnisses", gate: "Erforderliche Prüfung", observed: "Zuletzt beobachtet",
    confirmed: "Bestätigt", failed: "Fehlgeschlagen", unknown: "Unbestätigt", na: "Nicht erforderlich", pending: "Entscheidung ausstehend",
    check: "Prüfe die Quelle und aktualisiere die Bewertung.", fix: "Prüfe das nicht erfüllte Kriterium und aktualisiere die Bewertung nach der Korrektur.",
    decide: "Prüfe die Nachweise vor deiner Entscheidung.", wait: "Eine berechtigte Person muss noch entscheiden.",
    original: "Release-Lieferung öffnen", item: "Aufgabe öffnen", record: "Nachweisreferenz",
    accept: "Akzeptieren", refuse: "Ablehnen", withdraw: "Entscheidung zurückziehen",
    accepted: "Akzeptiert", refused: "Abgelehnt", withdrawn: "Zurückgezogen", history: "Entscheidungsverlauf",
    previous: "Frühere Bewertungen", refresh: "Aktualisieren", retry: "Erneut versuchen",
    saved: "Entscheidung gespeichert.", replayed: "Entscheidung bereits gespeichert. Du siehst die aktuelle Bewertung.",
    stale: "Der Plan oder die Nachweise haben sich geändert. Lade vor der Entscheidung den aktuellen Plan.", reload: "Plan neu laden",
    failedRead: "Bewertung konnte nicht geprüft werden.", uncertain: "Entscheidung unbestätigt. Versuche es erneut, um dieselbe Anfrage zu prüfen.",
  },
};

export const ASSESSMENT_JS = `
  function assessmentPanel(project, delivery, canReopen) {
    const t = ${JSON.stringify(labels)}[lang];
    const panel = el("details", null, "delivery-assessment");
    panel.name = "delivery-work";
    const summary = el("summary", t.title);
    const status = el("div", null, "assessment-status"), body = el("div");
    status.setAttribute("role", "status");
    status.tabIndex = -1;
    panel.append(summary, status, body);
    let sequence = 0;

    function checkLine(check) {
      const li = el("li", null, "assessment-check");
      li.append(el("strong", [t[check.kind], check.subject, t[check.state]].filter(Boolean).join(" · ")));
      if (check.observedAt) li.append(el("small", time(check.observedAt)));
      if (check.record) {
        li.dataset.record = check.record;
        li.tabIndex = -1;
        const source = el("small", t.record + " ");
        source.append(el("code", check.record));
        li.append(source);
      }
      if (check.ref) {
        const link = el("a", t.item, "assessment-item");
        link.href = "/workspace?" + new URLSearchParams({item:check.ref}) + "#contributions";
        li.append(link);
      }
      if (check.delivery && check.delivery !== delivery.id) {
        const link = el("a", t.original, "assessment-origin");
        link.href = url(project, check.delivery) + "#assessment=" + check.record;
        li.append(link);
      }
      return li;
    }

    function criterion(c, token) {
      const section = el("section", null, "assessment-criterion");
      section.dataset.state = c.state;
      const label = delivery.criteria.find(item => item.id === c.id).text;
      const heading = el("h3", label);
      heading.tabIndex = -1;
      section.append(heading, el("strong", t[c.state]));
      if (c.human) section.append(el("small", x.human));
      if (c.observedAt) section.append(el("small", t.observed + " · " + time(c.observedAt)));
      if (c.checks.length) {
        const list = el("ul");
        for (const check of c.checks) list.append(checkLine(check));
        section.append(list);
      }
      if (c.history.length) {
        const list = el("ol", null, "assessment-history");
        const past = {accept:t.accepted, refuse:t.refused, withdraw:t.withdrawn};
        for (const entry of c.history)
          list.append(el("li", [past[entry.choice], "@" + entry.actor, time(entry.at)].join(" · ")));
        section.append(el("h4", t.history), list);
      }
      const actions = row();
      if (token && c.stamp) for (const choice of c.choices || []) {
        if (!["accept","refuse","withdraw"].includes(choice)) continue;
        const action = button(t[choice], () => action.isConnected && load({
          requestId:crypto.randomUUID(), criterion:c.id, stamp:c.stamp, choice
        }, token), "assessment-" + choice);
        action.setAttribute("aria-label", t[choice] + " · " + label);
        actions.append(action);
      }
      if (c.state === "unknown") section.append(el("p", t.check));
      if (c.state === "failed") section.append(el("p", t.fix));
      if (c.state === "pending") section.append(el("p", actions.childElementCount ? t.decide : t.wait));
      if (actions.childElementCount) section.append(actions);
      return section;
    }

    function render(data, selectedCriterion) {
      const overall = el("strong", data.complete ? t.complete : t.open, "assessment-overall");
      overall.dataset.state = data.complete ? "complete" : "open";
      if (data.synthetic) body.append(el("strong", t.synthetic, "assessment-synthetic"));
      body.append(row(overall, button(t.refresh, () => load(), "assessment-refresh")));
      if (data.observedAt) body.append(el("small", t.observed + " · " + time(data.observedAt)));
      const grid = el("dl", null, "assessment-facts");
      for (const key of ["progress","release","deployment","outcome"]) {
        const fact = el("div", null, "assessment-" + key);
        fact.dataset.state = data[key];
        fact.append(el("dt", t[key]), el("dd", t[data[key]]));
        grid.append(fact);
      }
      body.append(grid);
      let focus;
      for (const c of data.criteria) {
        const section = criterion(c, data.token);
        body.append(section);
        if (c.id === selectedCriterion) focus = section.querySelector("h3");
      }
      if (data.previous?.length) {
        const earlier = el("ol", null, "assessment-previous");
        for (const e of data.previous) earlier.append(el("li", [
          t.title + " " + e.assessment, e.complete ? t.complete : t.open, time(e.at),
        ].join(" · ")));
        body.append(el("h3", t.previous), earlier);
      }
      if (data.complete && canReopen && delivery.state !== "completed")
        body.append(el("p", x.again), button(x.reopen, () => save(delivery, fields(delivery), true), "assessment-reopen"));
      const original = /^#assessment=([a-f0-9]{64})$/.exec(location.hash)?.[1];
      if (original && !focus) {
        focus = [...body.querySelectorAll(".assessment-check")].find(check => check.dataset.record === original);
        const dest = new URL(location.href);
        dest.hash = "assessment";
        history.replaceState({scope}, "", dest);
      }
      if (focus) focus.focus();
      else if (document.activeElement === status) summary.focus();
    }

    async function load(change, token) {
      const seq = ++sequence;
      const live = () => panel.open && panel.isConnected && !sessionGuard.closed && seq === sequence;
      if (!live()) return;
      const fail = (message, label, retry) => {
        body.replaceChildren();
        status.replaceChildren(el("span", message, "assessment-error"), button(label, retry, "assessment-retry"));
        status.focus();
      };
      const hadFocus = body.contains(document.activeElement);
      body.replaceChildren();
      status.textContent = change ? t.saving : t.loading;
      if (hadFocus) status.focus();
      try {
        const params = new URLSearchParams({revision, project, delivery:delivery.id});
        const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(30000)};
        if (change) Object.assign(options, {method:"POST", body:JSON.stringify(change),
          headers:{"content-type":"application/json", "x-csrf-token":token}});
        const response = await fetch("/workspace/delivery-assessment?" + params, options);
        if (!live()) return;
        if (response.type === "opaqueredirect" || [401,403,409].includes(response.status)) return sessionGuard.restart();
        if ([400,404,412,422].includes(response.status))
          return fail(response.status === 404 ? x.missing : t.stale, t.reload, openDetail);
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!live()) return;
        if (data.login !== login || data.revision !== revision || data.project !== project ||
            data.delivery !== delivery.id) return sessionGuard.restart();
        if (!await currentWorkspaceScope(live)) return;
        if (data.planRevision !== delivery.revision || data.assessment !== delivery.assessment)
          return fail(t.stale, t.reload, openDetail);
        status.textContent = change ? (data.replayed ? t.replayed : t.saved) : "";
        render(data, change?.criterion);
      } catch {
        if (live()) fail(change ? t.uncertain : t.failedRead, t.retry, () => load(change, token));
      }
    }

    panel.addEventListener("toggle", () => {
      if (!panel.isConnected || sessionGuard.closed) return;
      if ((panel.open && !location.hash.startsWith("#assessment=")) || (!panel.open && location.hash.startsWith("#assessment"))) {
        const dest = new URL(location.href);
        dest.hash = panel.open ? "assessment" : "";
        history.replaceState({scope}, "", dest);
      }
      if (panel.open) load();
      else {
        ++sequence;
        body.replaceChildren();
        status.textContent = "";
      }
    });
    panel.open = /^#assessment(=[a-f0-9]{64})?$/.test(location.hash);
    return panel;
  }
`;

export const ASSESSMENT_CSS = `
#delivery:has(.delivery-assessment[open]) .delivery-evidence-hint { display:none }
.delivery-assessment { overflow-wrap:anywhere }
.delivery-assessment .delivery-row,.assessment-status:not(:empty) { display:flex; flex-wrap:wrap; align-items:center; gap:.5rem; margin-top:.8rem }
.delivery-assessment small { display:block; font-size:.875rem; color:var(--muted); margin-top:.25rem }
.delivery-assessment .assessment-synthetic { display:inline-block; margin-top:.8rem; padding:.3rem .65rem; background:var(--sel); color:var(--accent); border-radius:.5rem }
.delivery-assessment .assessment-facts { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr)); gap:.55rem; margin-block:1rem }
#delivery .assessment-facts div,.assessment-criterion { background:var(--soft); padding:.75rem; border-radius:.6rem }
#delivery .assessment-facts dt,#delivery .assessment-criterion h3 { margin:0 0 .35rem }
.assessment-criterion { margin-top:.7rem }
.assessment-criterion ul { list-style:none; margin:.5rem 0; padding:0 }
.assessment-check { border-top:1px solid var(--line); padding-top:.5rem }
.assessment-check a { display:block; width:fit-content; margin-top:.35rem }
.assessment-criterion h4 { margin:1rem 0 .25rem }
.assessment-history { font-size:.9rem }
`;
