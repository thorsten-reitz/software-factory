// Scoped to the open delivery. The browser receives displayable facts and
// explicit decision choices. The host alone determines completion.
const labels = {
  en: {
    title: "Assessment", loading: "Checking evidence.", saving: "Recording decision.",
    synthetic: "Synthetic evidence", complete: "Completed", open: "Open",
    progress: "Work progress", release: "Release publication", deployment: "Deployment",
    review: "Review eligibility", tested: "Tested", merge: "Merge",
    hold: "On hold", responsible: "Responsible", inspect: "Review criterion",
    absent: "The selected evidence is unavailable. Check the current assessment.",
    details: "Evidence details", subject: "Subject", raw: "Source status", reason: "Reason",
    policy: "Policy revision", coverage: "Enforcement", route: "Source", revision: "Revision",
    commit: "Resulting commit", artifact: "Artefact digest", issue: "Open issue", spec: "Open reviewed specification",
    roles: { reviewer:"Reviewer", builder:"Developer", operator:"Operator",
      acceptance:"Independent verifier", ci:"CI operator" },
    modes: { enforced:"Enforced", "observation-only":"Monitored only", unavailable:"Unavailable" },
    routes: { recording:"Recording", legacy:"Legacy", supervised:"Supervised" },
    why: {
      missing:"Required evidence is missing.", failed:"A required check failed.",
      stale:"The evidence is out of date.", unavailable:"Current evidence could not be verified.",
      conflict:"The source records disagree.", approval:"A current approval is required.",
      policy:"The applicable policy could not be confirmed.", gate:"A required check is still open.",
      mismatch:"The evidence does not match this delivery.", skipped:"A required check was skipped.",
      cancelled:"A required check was cancelled.", draft:"The release is still a draft.",
      refused:"The criterion was refused.", pending:"A human decision is required."
    },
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
    review: "Review-Bereitschaft", tested: "Getestet", merge: "Merge",
    hold: "Zurückgestellt", responsible: "Zuständig", inspect: "Kriterium prüfen",
    absent: "Der gewählte Nachweis ist nicht verfügbar. Prüfe die aktuelle Bewertung.",
    details: "Details zum Nachweis", subject: "Gegenstand", raw: "Quellstatus", reason: "Grund",
    policy: "Richtlinienversion", coverage: "Durchsetzung", route: "Quelle", revision: "Revision",
    commit: "Ergebnis-Commit", artifact: "Prüfsumme des Artefakts", issue: "Issue öffnen", spec: "Geprüfte Spezifikation öffnen",
    roles: { reviewer:"Reviewer", builder:"Entwicklung", operator:"Betrieb",
      acceptance:"Unabhängige Prüfung", ci:"CI-Betrieb" },
    modes: { enforced:"Durchgesetzt", "observation-only":"Nur überwacht", unavailable:"Nicht verfügbar" },
    routes: { recording:"Aufzeichnung", legacy:"Legacy", supervised:"Beaufsichtigt" },
    why: {
      missing:"Ein erforderlicher Nachweis fehlt.", failed:"Eine erforderliche Prüfung ist fehlgeschlagen.",
      stale:"Der Nachweis ist veraltet.", unavailable:"Aktuelle Nachweise ließen sich nicht bestätigen.",
      conflict:"Die Quelldaten widersprechen sich.", approval:"Eine aktuelle Freigabe ist erforderlich.",
      policy:"Die geltende Richtlinie ließ sich nicht bestätigen.", gate:"Eine erforderliche Prüfung ist noch offen.",
      mismatch:"Der Nachweis passt nicht zu dieser Lieferung.", skipped:"Eine erforderliche Prüfung wurde übersprungen.",
      cancelled:"Eine erforderliche Prüfung wurde abgebrochen.", draft:"Das Release ist noch ein Entwurf.",
      refused:"Das Kriterium wurde abgelehnt.", pending:"Eine Person muss noch entscheiden."
    },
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

    const returnState = () => history.state?.scope === scope ? history.state : {scope};
    const term = (labels, key, fallback = t.unknown) => Object.hasOwn(labels, key) ? labels[key] : fallback;
    const criterionLabel = c => delivery.criteria.find(item => item.id === c.id).text;
    const role = check => check?.role && check.role !== "owner" ? term(t.roles, check.role) :
      [x.owner, delivery.owner && "@" + delivery.owner].filter(Boolean).join(" · ");
    function reason(check) {
      const key = ["skipped","cancelled","draft"].includes(check.raw) &&
        ["failed","missing","gate",undefined].includes(check.reason) ? check.raw : check.reason;
      return term(t.why, key, check.state === "failed" ? t.why.failed : t.why.unavailable);
    }

    function itemLink(check, lead = false) {
      const link = el("a", t.item, lead ? "assessment-item assessment-next" : "assessment-item");
      link.href = assessmentItemUrl(check);
      if (check.subject) link.setAttribute("aria-label", t.item + " · " + check.subject);
      return link;
    }
    function releaseLink(check, lead = false) {
      const link = el("a", t.original, lead ? "assessment-next" : "assessment-origin");
      link.href = url(project, check.delivery) + "#assessment=" + check.record;
      return link;
    }

    // The first action goes to an authorised original or to a decision
    // already offered by the host. It never submits that decision.
    function firstHold(data, refresh) {
      const c = ["failed","unknown","pending"].map(state => data.criteria.find(r => r.state === state)).find(Boolean);
      const check = c?.checks.find(r => r.kind !== "progress" && r.state === c.state);
      const box = el("section", null, "assessment-hold");
      const waiting = c?.state === "pending";
      const title = waiting ? t.pending : t.hold;
      const why = check ? reason(check) : waiting ? t.why.pending :
        c?.state === "failed" && c.human ? t.why.refused : t.why.unavailable;
      box.append(el("h3", [title, c && criterionLabel(c)].filter(Boolean).join(" · ")),
        el("p", [check?.subject, why].filter(Boolean).join(" · ")),
        el("p", t.responsible + " · " + (waiting ? t.roles.reviewer : role(check)), "assessment-role"));
      if (check?.ref) box.append(itemLink(check, true));
      else if (check?.record && check.delivery && check.delivery !== delivery.id) box.append(releaseLink(check, true));
      else if (c?.stamp && data.token && c.choices?.some(v => ["accept","refuse","withdraw"].includes(v))) {
        box.append(button(t.inspect, () => {
          const sections = body.querySelectorAll(".assessment-criterion");
          sections[data.criteria.indexOf(c)]?.querySelector("h3").focus();
        }, "assessment-next"));
      } else {
        refresh.classList.add("assessment-next");
        box.append(refresh);
      }
      return box;
    }

    function evidenceDetails(check) {
      const details = el("details", null, "assessment-details"), entries = el("dl");
      const add = (name, value, code = false) => {
        if (!value) return;
        const dd = el("dd");
        dd.append(el(code ? "code" : "span", value));
        entries.append(el("dt", name), dd);
      };
      add(t.subject, check.subject);
      add(t.route, check.route && term(t.routes, check.route));
      for (const key of ["review","tested","merge"]) {
        if (check[key]) add(t[key], t[check[key]]);
      }
      if (check.raw) add(t.raw, ["published","deployed","merged","passed","failed","pending","draft",
        "success","failure","skipped","neutral","cancelled","missing","stale","unknown","observed","approved",
        "accepted","dismissed","withdrawn","changes_requested","unavailable","open","closed","rejected"].includes(check.raw)
        ? check.raw : "unknown", true);
      add(t.observed, check.observedAt && time(check.observedAt));
      add(t.reason, check.reason && reason(check));
      add(t.responsible, check.role && role(check));
      add(t.coverage, check.coverage && term(t.modes, check.coverage, t.modes.unavailable));
      add(t.policy, check.policy, true);
      add(t.revision, check.revision, true);
      add(t.commit, check.commit, true);
      add(t.artifact, check.artifact, true);
      add(t.record, check.record, true);
      const summary = el("summary", t.details);
      if (check.subject) summary.setAttribute("aria-label", t.details + " · " + check.subject);
      details.append(summary, entries);
      const root = "https://github.com/" + check.repo + "/";
      function source(label, href, path) {
        if (typeof href !== "string" || !href.startsWith(root) || !path.test(href.slice(root.length))) return;
        const link = el("a", label);
        link.href = href;
        link.rel = "noopener noreferrer";
        link.target = "_blank";
        details.append(link);
      }
      if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,38}\\/(?!\\.\\.?$)[A-Za-z0-9._-]{1,100}$/.test(check.repo)) {
        source(t.issue, check.issueUrl, /^issues\\/[1-9]\\d*$/);
        source(t.spec, check.specificationUrl, /^blob\\/(?:[a-f0-9]{40}|[a-f0-9]{64})\\/features\\/[a-zA-Z0-9][a-zA-Z0-9._-]*\\/spec\\.md$/);
      }
      return details;
    }

    function checkLine(check) {
      const li = el("li", null, "assessment-check");
      li.dataset.state = check.state;
      li.append(el("strong", [t[check.kind], check.subject, t[check.state]].filter(Boolean).join(" · ")));
      if (check.observedAt) li.append(el("small", time(check.observedAt)));
      if (check.record) {
        li.dataset.record = check.record;
        li.tabIndex = -1;
      }
      if (check.ref) li.append(itemLink(check));
      if (check.record && check.delivery && check.delivery !== delivery.id) li.append(releaseLink(check));
      if (check.record || check.raw || check.reason || check.policy || check.route || check.coverage)
        li.append(evidenceDetails(check));
      return li;
    }

    function criterion(c, token) {
      const section = el("section", null, "assessment-criterion");
      section.dataset.state = c.state;
      const label = criterionLabel(c);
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

    function render(data, selectedCriterion, expanded) {
      const overall = el("strong", data.complete ? t.complete : t.open, "assessment-overall");
      overall.dataset.state = data.complete ? "complete" : "open";
      if (data.synthetic) body.append(el("strong", t.synthetic, "assessment-synthetic"));
      const refresh = button(t.refresh, () => load(), "assessment-refresh");
      if (!data.complete) body.append(firstHold(data, refresh));
      body.append(refresh.parentElement ? row(overall) : row(overall, refresh));
      if (data.observedAt) body.append(el("small", t.observed + " · " + time(data.observedAt)));
      const grid = el("dl", null, "assessment-facts");
      for (const key of ["progress","review","tested","merge","release","deployment","outcome"]) {
        if (!Object.hasOwn(data, key)) continue;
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
      for (const entry of body.querySelectorAll(".assessment-check")) {
        if (expanded.has(entry.dataset.record)) entry.querySelector(".assessment-details").open = true;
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
        if (!focus) {
          status.textContent = t.absent;
          focus = status;
        }
        const dest = new URL(location.href);
        dest.hash = "assessment";
        history.replaceState(returnState(), "", dest);
      }
      if (focus) focus.focus();
      else if (document.activeElement === status) refresh.focus();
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
      // Preserve disclosures only for the exact, newly authorised records.
      const expanded = new Set([...body.querySelectorAll(".assessment-check")]
        .filter(entry => entry.dataset.record && entry.querySelector(".assessment-details")?.open)
        .map(entry => entry.dataset.record));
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
        render(data, change?.criterion, expanded);
      } catch {
        if (live()) fail(change ? t.uncertain : t.failedRead, t.retry, () => load(change, token));
      }
    }

    panel.addEventListener("toggle", () => {
      if (!panel.isConnected || sessionGuard.closed) return;
      if ((panel.open && !location.hash.startsWith("#assessment=")) || (!panel.open && location.hash.startsWith("#assessment"))) {
        const dest = new URL(location.href);
        dest.hash = panel.open ? "assessment" : "";
        history.replaceState(returnState(), "", dest);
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
.assessment-facts div,.assessment-criterion,.assessment-check,.assessment-hold { min-width:0 }
.assessment-hold { margin-top:.8rem; background:var(--sel); border-inline-start:.25rem solid var(--accent); border-radius:.5rem; padding:.75rem }
#delivery .assessment-hold h3 { margin:0 }
.assessment-hold .assessment-role { font-weight:600 }
.assessment-hold a { display:inline-block; font-weight:600 }
#delivery .assessment-check .assessment-details { margin:.4rem 0; padding:.2rem 0; border:0; font-size:.9rem }
.assessment-details summary { color:var(--accent); width:fit-content }
.assessment-details code { white-space:pre-wrap; overflow-wrap:anywhere }
.delivery-assessment :is(summary, a, button, [tabindex]):focus-visible { outline:2px solid var(--accent); outline-offset:2px }
.assessment-criterion { margin-top:.7rem }
.assessment-criterion ul { list-style:none; margin:.5rem 0; padding:0 }
.assessment-check { border-top:1px solid var(--line); padding-top:.5rem }
.assessment-check a { display:block; width:fit-content; margin-top:.35rem }
.assessment-criterion h4 { margin:1rem 0 .25rem }
.assessment-history { font-size:.9rem }
`;
