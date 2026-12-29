// Read-only projection on the existing GitHub row and detail dialog.
// No additional fetch, transition, or copy of evidence in history state.
export const PR_EVIDENCE_CSS = `
.pr-proof { font-weight:650; color:var(--muted) }
.pr-proof[data-status=tested],.pr-check[data-result=success] { color:var(--okText) }
.pr-proof[data-status=incomplete],.pr-check { color:var(--warnText) }
.pr-check[data-result=failure] { color:var(--failText) }
.pr-evidence { background:var(--soft); border-radius:.75rem; padding:1rem; margin:1rem 0; overflow-wrap:anywhere }
.pr-evidence h2,.pr-evidence h3,.pr-evidence ul { margin:0; padding:0 }
.pr-evidence h3 { font-size:1rem; margin-top:1rem }
.pr-evidence header,.pr-evidence .pr-links,.pr-evidence .pr-check-title { display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:.25rem 1rem }
.pr-evidence header { background:transparent; border:0 }
.pr-evidence .pr-links { justify-content:flex-start; font-weight:600 }
.pr-evidence a { display:inline-block; max-width:100%; padding-inline:0 }
.pr-evidence p,.pr-evidence li,.pr-evidence .pr-proof { font-size:.925rem }
.pr-evidence p { margin:.35rem 0 }
.pr-evidence li { list-style:none; border-top:1px solid var(--line); padding:.6rem 0 }
.pr-evidence .pr-check-title { font-weight:600 }
.pr-evidence .pr-note { color:var(--muted); font-size:.875rem }
.pr-evidence details { padding:.25rem 0 }
.pr-evidence summary { cursor:pointer; font-weight:600; padding:.4rem 0 }
.pr-digests { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr)); gap:.5rem; margin:.5rem 0 }
.pr-digests div { min-width:0; background:var(--tile); padding:.65rem; border-radius:.5rem }
.pr-digests dt { font-weight:600; font-size:.925rem }
.pr-digests dd { margin:.3rem 0 0; font-size:.875rem; overflow-wrap:anywhere }
.pr-artefacts h4 { margin:.85rem 0 .25rem }
.pr-artefacts .pr-hold { color:var(--warnText) }
`;

const copy = {
  en: {
    title: "PR verification", supervised: "Supervised", tested: "Tested", incomplete: "Verification incomplete", recording: "Simulation", legacy: "Legacy",
    ready: "Available for review", held: "Review on hold", issue: "Issue", spec: "Reviewed specification",
    head: "Current head", verified: "Tested commit", base: "Base", merge: "Synthetic merge for CI", delivery: "Delivery",
    merged:"Merged", closed:"Closed without merge", prior:"Earlier head", recorded:"Recorded head",
    scope:"Review scope changed", policy:"Policy changed", expired:"Evidence expired", rounds:"Build and acceptance history",
    build:"Build", rework:"Rework", outcome:{ built:"Built", accepted:"Accepted", rework:"Rework requested", failed:"Failed", unresolved:"Unresolved" },
    formal:"GitHub reviews", specialist:"Specialist assessments are tracked separately from GitHub approvals.",
    renew:"Review needed", empty:"No formal decision recorded.", unavailable:"Review history unavailable",
    approved:"Approved", changes_requested:"Changes requested", unknown:"Unknown",
    state:{ current:"Current", ineligible:"Ineligible", stale:"Out of date", superseded:"Superseded", withdrawn:"Withdrawn", dismissed:"Dismissed", unknown:"Unconfirmed" },
    why:{ head:"Head changed", base:"Base changed", ineligible:"Reviewer ineligible", after_merge:"After merge", missing:"No decision", unavailable:"Source unavailable" },
    actual:"Resulting commit", linear:"Linear history", branch:"Target branch", noMerge:"Merge status unavailable",
    retained:"Showing the verified merge recorded before the source became unavailable.",
    noChecks:"No check results available.", prPublished:"PR publication",
    stages:["Packaging","Publication","Deployment"],
    artefact:{
      title:"Release and deployment", built:"Built digest", tested:"Tested", published:"Published", running:"Running",
      staging:"Staging", production:"Production", last:"Last observed", history:"Deployment and rollback history",
      approval:"Approved by", until:"Valid until", replaces:"Replaces deployment from", evidenceMismatch:"Release evidence mismatch",
      state:{ verified:"Verified",held:"On hold",unknown:"Unknown" },
      attempt:{ failed:"Failed",partial:"Partial rollout",pending:"Pending",succeeded:"Succeeded" },
      reason:{ build:"Build unverified",test:"Tests unverified",inventory:"Inventory unverified",
        vulnerability:"Vulnerability check unverified",provenance:"Provenance unverified",gate:"Required check unmet",
        publication:"Release unverified",mismatch:"Digest mismatch",approval:"Valid approval required",
        attempt:"Deployment attempt unconfirmed",runtime:"Running version unconfirmed",stale:"Evidence expired",
        unknown:"Source unavailable",rollback:"Rollback unverified",engineering:"Engineering checks incomplete" },
    },
    checks: "Checks", none: "No evidence available.", restricted: "Some evidence has restricted access.",
    required: "Required for tested status", optional: "Optional for tested status", revisions: "Revision details", decisions: "Human decisions",
    exempt: "Excluded from tested status", ciRevision: "CI commit", run: "Run", attempt: "Attempt",
    started: "Started", observed: "Observed",
    mergeOpen: "Merge checks met", mergeHeld: "Merge blocked", releaseOpen: "Release checks met", releaseHeld: "Release blocked",
    coverage: "Revision and enforcement details", boundaries: "Enforcement by operation", monitored: "Monitored only",
    reviewUnknown: "Review eligibility unconfirmed",
    unverified: "The factory cannot confirm that GitHub or the release pipeline will block an action.",
    boundary: { publish:"PR publication", review:"Review eligibility", tested:"Tested status", merge:"Merge",
      package:"Packaging", release:"Release publication", deploy:"Deployment", rollback:"Rollback" },
    human: "Review the change before deciding whether to merge or release it. Deployment requires separate approval.",
    next: { reviewer: "Reviewer", ci: "CI", builder: "Developer", operator: "Operator", owner: "Owner", acceptance: "Independent verifier" },
    kind: { test: "Build test", "secret-scan": "Secret scan", check: "CI", acceptance: "Independent acceptance", review: "Review", effect: "Publication" },
    result: { success: "Passed", failure: "Failed", skipped: "Skipped", neutral: "Neutral", cancelled: "Cancelled",
      pending: "Pending", missing: "Missing", unknown: "Unavailable", stale: "Out of date" },
    excluded: { "outside-change": "Outside this change", "outside-transition": "Outside this step", "outside-profile": "Outside this profile" },
  },
  de: {
    title: "PR-Prüfung", supervised: "Begleitet", tested: "Getestet", incomplete: "Prüfung unvollständig", recording: "Simulation", legacy: "Legacy",
    ready: "Bereit für das Review", held: "Review zurückgestellt", issue: "Issue", spec: "Geprüfte Spezifikation",
    head: "Aktueller Commit", verified: "Getesteter Commit", base: "Basis", merge: "Synthetischer Merge für CI", delivery: "Lieferung",
    merged:"Zusammengeführt", closed:"Ohne Merge geschlossen", prior:"Früherer Stand", recorded:"Erfasster Stand",
    scope:"Prüfumfang geändert", policy:"Richtlinie geändert", expired:"Nachweis abgelaufen", rounds:"Build- und Abnahmeverlauf",
    build:"Build", rework:"Nacharbeit", outcome:{ built:"Erstellt", accepted:"Abgenommen", rework:"Nacharbeit angefordert", failed:"Fehlgeschlagen", unresolved:"Ungeklärt" },
    formal:"GitHub-Reviews", specialist:"Fachliche Bewertungen werden getrennt von GitHub-Freigaben erfasst.",
    renew:"Review erforderlich", empty:"Keine formale Entscheidung erfasst.", unavailable:"Review-Verlauf nicht verfügbar",
    approved:"Freigegeben", changes_requested:"Änderungen angefordert", unknown:"Unbekannt",
    state:{ current:"Aktuell", ineligible:"Nicht berechtigt", stale:"Veraltet", superseded:"Ersetzt", withdrawn:"Zurückgezogen", dismissed:"Verworfen", unknown:"Unbestätigt" },
    why:{ head:"Commit geändert", base:"Basis geändert", ineligible:"Reviewer nicht berechtigt", after_merge:"Nach dem Merge", missing:"Keine Entscheidung", unavailable:"Quelle nicht verfügbar" },
    actual:"Resultierender Commit", linear:"Linearer Verlauf", branch:"Zielbranch", noMerge:"Merge-Status nicht verfügbar",
    retained:"Die Quelle ist nicht verfügbar. Angezeigt wird der zuvor bestätigte Merge.",
    noChecks:"Keine Prüfergebnisse verfügbar.", prPublished:"PR-Veröffentlichung",
    stages:["Paketierung","Veröffentlichung","Deployment"],
    artefact:{
      title:"Release und Deployment", built:"Prüfsumme des Builds", tested:"Getestet", published:"Veröffentlicht", running:"In Betrieb",
      staging:"Staging", production:"Produktion", last:"Zuletzt beobachtet", history:"Verlauf von Deployments und Rollbacks",
      approval:"Freigegeben von", until:"Gültig bis", replaces:"Ersetzt Deployment vom", evidenceMismatch:"Release-Nachweise widersprüchlich",
      state:{ verified:"Bestätigt",held:"Zurückgestellt",unknown:"Unbekannt" },
      attempt:{ failed:"Fehlgeschlagen",partial:"Teilweise ausgerollt",pending:"Ausstehend",succeeded:"Erfolgreich" },
      reason:{ build:"Build unbestätigt",test:"Tests unbestätigt",inventory:"Inventar unbestätigt",
        vulnerability:"Schwachstellenprüfung unbestätigt",provenance:"Herkunft unbestätigt",gate:"Pflichtprüfung nicht erfüllt",
        publication:"Release unbestätigt",mismatch:"Abweichende Prüfsummen",approval:"Gültige Freigabe erforderlich",
        attempt:"Deployment-Versuch unbestätigt",runtime:"Laufende Version unbestätigt",stale:"Nachweis abgelaufen",
        unknown:"Quelle nicht verfügbar",rollback:"Rollback unbestätigt",engineering:"Technische Prüfungen unvollständig" },
    },
    checks: "Prüfungen", none: "Keine Nachweise verfügbar.", restricted: "Einige Nachweise sind zugriffsbeschränkt.",
    required: "Für „Getestet“ erforderlich", optional: "Für „Getestet“ optional", revisions: "Versionsdetails", decisions: "Menschliche Entscheidungen",
    exempt: "Für „Getestet“ ausgenommen", ciRevision: "CI-Commit", run: "Lauf", attempt: "Versuch",
    started: "Beginn", observed: "Erfasst",
    mergeOpen: "Merge-Kriterien erfüllt", mergeHeld: "Merge blockiert", releaseOpen: "Release-Kriterien erfüllt", releaseHeld: "Release blockiert",
    coverage: "Versionsdetails und Durchsetzung", boundaries: "Durchsetzung je Vorgang", monitored: "Nur überwacht",
    reviewUnknown: "Review-Bereitschaft unbestätigt",
    unverified: "Die Factory kann nicht bestätigen, dass GitHub oder die Release-Pipeline einen Vorgang blockiert.",
    boundary: { publish:"PR-Veröffentlichung", review:"Review-Bereitschaft", tested:"Teststatus", merge:"Merge",
      package:"Paketierung", release:"Release-Veröffentlichung", deploy:"Deployment", rollback:"Rollback" },
    human: "Prüfe die Änderung vor der Entscheidung über Merge oder Release. Das Deployment erfordert eine eigene Freigabe.",
    next: { reviewer: "Reviewer", ci: "CI", builder: "Entwicklung", operator: "Betreiber", owner: "Verantwortliche Person", acceptance: "Unabhängige Prüfung" },
    kind: { test: "Build-Test", "secret-scan": "Geheimnissuche", check: "CI", acceptance: "Unabhängige Abnahme", review: "Review", effect: "Veröffentlichung" },
    result: { success: "Bestanden", failure: "Fehlgeschlagen", skipped: "Übersprungen", neutral: "Neutral", cancelled: "Abgebrochen",
      pending: "Ausstehend", missing: "Fehlt", unknown: "Nicht verfügbar", stale: "Veraltet" },
    excluded: { "outside-change": "Betrifft diese Änderung nicht", "outside-transition": "Betrifft diesen Schritt nicht", "outside-profile": "Gilt für dieses Profil nicht" },
  },
};

export const PR_EVIDENCE_JS = `
  const prLabels = ${JSON.stringify(copy)};
  function prProof(item, project) {
    const e = item.evidence;
    if (!e || item.type !== "pr" || e.pr !== item.number ||
        !item.projects.includes(e.project) || project && e.project !== project ||
        e.head !== item.sourceRevision || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(e.head) ||
        !["legacy","recording","supervised"].includes(e.route) ||
        e.prUrl !== item.url || e.prUrl !== "https://github.com/" + item.repo + "/pull/" + item.number) return;
    const h = e.history, last = h?.revisions?.at(-1), landed = h?.landed;
    if (h && (e.restricted || last?.head !== e.head || last.base !== e.base ||
        h.state === "merged" && !landed || landed && !["merged","unavailable"].includes(h.state) ||
        ![h.attempts,h.reviews,h.renewals].every(Array.isArray) ||
        landed && (landed.head !== e.head || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(landed.commit) ||
          !Number.isSafeInteger(landed.mergedAt) || !landed.branch || h.conflict))) return;
    const terminal = landed ? "merged" : h?.state === "closed" ? "closed" : undefined;
    if (item.group === "history" && (!terminal || item.reason !== terminal)) return;
    const x = prLabels[lang];
    const status = e.route === "supervised" ? terminal ?? (e.tested ? "tested" : "incomplete") : e.route;
    const badge = el("span", x[status], "pr-proof");
    badge.dataset.status = status;
    return { e, x, badge, terminal, next: terminal ? undefined : x.next[e.next] };
  }
  function showPrEvidence(card, item, proof, previous) {
    const { e, x, badge, terminal } = proof, h = e.history;
    const section = el("section", null, "pr-evidence");
    const heading = el("header");
    heading.append(el("h2", x.title), badge);
    const review = e.review ? x.ready : e.coverage ? x.reviewUnknown : x.held;
    section.append(heading);
    if (!terminal) section.append(el("p", e.route === "supervised" ? x.supervised + " · " + review : review));
    else if (e.route !== "supervised") section.append(el("p",x[terminal]));
    const repo = "https://github.com/" + item.repo + "/";
    function link(label, url, action) {
      const a = el("a", label);
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.dataset.action = "proof-" + action;
      return a;
    }
    function revision(label, sha) {
      const line = el("p");
      line.append(el("span", label + " "), el("code", sha));
      return line;
    }
    const refs = el("div", null, "pr-links");
    if (Number.isSafeInteger(e.issue) && e.issue > 0 && e.issueUrl === repo + "issues/" + e.issue)
      refs.append(link(x.issue + " #" + e.issue, e.issueUrl, "issue"));
    const spec = e.specificationUrl;
    if (spec?.startsWith(repo) && /^blob\\/(?:[a-f0-9]{40}|[a-f0-9]{64})\\/features\\/[a-zA-Z0-9][a-zA-Z0-9._-]*\\/spec\\.md$/.test(spec.slice(repo.length)))
      refs.append(link(x.spec, spec, "spec"));
    const when = at => new Date(at).toLocaleString(lang);
    const note = (...parts) => el("p",parts.filter(Boolean).join(" · "),"pr-note");
    section.append(refs, revision(terminal || h?.state === "stale" ? x.recorded :
      badge.dataset.status === "tested" ? x.verified : x.head, e.head));
    if (h?.currentHead) section.append(revision(x.head,h.currentHead),revision(x.base,h.currentBase));
    if (h?.state === "unavailable") section.append(el("p",h.landed ? x.retained : x.noMerge));
    const artefacts = h?.landed && !e.restricted && e.artefacts?.commit === h.landed.commit &&
      Array.isArray(e.artefacts.environments) && e.artefacts;
    if (h?.landed) {
      const m = h.landed;
      section.append(note(x.branch,m.branch,m.strategy === "linear" ? x.linear : m.strategy,when(m.mergedAt)),
        revision(x.actual,m.commit));
      if (!artefacts) section.append(note(...x.stages.map(stage => stage + " · " + x.unknown)));
    }
    const coverage = !e.restricted && e.coverage;
    if (coverage) section.append(el("p",x.unverified));
    const revisions = el("details"), summary = el("summary", coverage ? x.coverage : x.revisions);
    revisions.dataset.head = e.head;
    if (previous?.dataset.head === e.head) revisions.open = previous.open;
    summary.dataset.action = "proof-revisions";
    revisions.append(summary, revision(x.base, e.base));
    if (e.merge) revisions.append(revision(x.merge, e.merge));
    if (e.delivery) revisions.append(revision(x.delivery, e.delivery.id + " · " + e.delivery.revision));
    if (h) {
      h.revisions.slice(0,-1).forEach((r,i) => {
        const next = h.revisions[i+1];
        revisions.append(revision(x.prior,r.head),revision(x.base,r.base));
        if (r.testedMerge) revisions.append(revision(x.merge,r.testedMerge));
        if (r.policy !== next.policy || r.scope !== next.scope)
          revisions.append(note(r.policy !== next.policy && x.policy,r.scope !== next.scope && x.scope));
      });
    }
    if (coverage) {
      const points = el("ul",null,"pr-coverage");
      for (const [key,label] of Object.entries(x.boundary)) {
        const mode = coverage[key] === "observation-only" ? x.monitored : x.result.unknown;
        points.append(el("li",label + " · " + mode));
      }
      revisions.append(el("h3",x.boundaries),points);
    }
    if (artefacts) {
      const a = artefacts, labels = x.artefact;
      const block = el("div",null,"pr-artefacts"), events = el("ul",null,"pr-rollouts");
      const lookup = (terms,key) => Object.hasOwn(terms,key) ? terms[key] : x.unknown;
      const digest = value => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
      const last = at => Number.isSafeInteger(at) && labels.last + " " + when(at);
      const reasons = (list,running,sources) => {
        if (!Array.isArray(list) || !list.length) return;
        // A time or release identity conflict can also produce a mismatch.
        const different = new Set([a.built,a.tested,a.published,running].filter(digest)).size > 1;
        for (const key of list) {
          const reason = key === "mismatch" && !different ? labels.evidenceMismatch : lookup(labels.reason,key);
          // Never substitute the latest pipeline observation for a missing source.
          const at = ["build","test","inventory","vulnerability","provenance","gate","publication"].includes(key) && sources?.[key];
          block.append(el("p",[reason,at > 0 && last(at)].filter(Boolean).join(" · "),"pr-hold"));
        }
      };
      block.append(el("h3",labels.title + " · " + a.tag),
        el("p",[x.boundary.package,lookup(labels.state,a.packaging)].join(" · ")),
        el("p",[x.boundary.release,lookup(labels.state,a.publication)].join(" · ")));
      if (a.at) block.append(note(last(a.at)));
      reasons(a.reasons,undefined,a.last);
      if (digest(a.built)) revisions.append(revision(labels.built,a.built));
      function compare(running) {
        const list = el("dl",null,"pr-digests");
        for (const [label,value] of [[labels.tested,a.tested],[labels.published,a.published],[labels.running,running]]) {
          const box = el("div"), dd = el("dd");
          dd.append(digest(value) ? el("code",value) : el("span",x.unknown));
          box.append(el("dt",label),dd);
          list.append(box);
        }
        block.append(list);
      }
      if (!a.environments.length) compare();
      for (const env of a.environments) {
        const name = [lookup(labels,env.environment),env.target].join(" · ");
        block.append(el("h4",[name,lookup(labels.state,env.state)].join(" · ")));
        if (env.at) block.append(note(last(env.at)));
        reasons(env.reasons,env.running);
        compare(env.running);
        const approval = env.approval;
        if (approval) block.append(note(labels.approval + " " + approval.actor,when(approval.at),
          labels.until + " " + when(approval.expiresAt)));
        for (const attempt of env.attempts) {
          const row = el("li");
          row.append(el("strong",[name,lookup(x.boundary,attempt.operation),lookup(labels.attempt,attempt.status)].join(" · ")),
            note(when(attempt.at),attempt.previous && labels.replaces + " " + when(attempt.previous)));
          if (digest(attempt.digest)) row.append(el("code",attempt.digest));
          events.append(row);
        }
      }
      section.append(block);
      if (events.children.length) {
        summary.textContent += " · " + labels.history;
        revisions.append(el("h3",labels.history),events);
      }
    }
    section.append(revisions);
    if (h) {
      const why = reason => x.why[reason] || x.state[reason] || x[reason];
      section.append(el("h3",x.formal),note(x.specialist));
      if (h.status !== "current") section.append(el("p",h.status === "stale" ? x.state.stale : x.unavailable));
      else if (!h.reviews.length) section.append(note(x.empty));
      if (!terminal) for (const r of h.renewals)
        section.append(el("p",[x.renew,r.login,why(r.reason)].join(" · "),"pr-renew"));
      const reviews = el("ul",null,"pr-reviews");
      for (const r of h.reviews) {
        const row = el("li");
        row.append(el("strong",[r.login,x[r.verdict],x.state[r.state]].join(" · ")),
          note(when(r.at),r.reason !== r.state && why(r.reason),r.endedBy,r.endedAt && when(r.endedAt)),
          revision(x.recorded,r.head));
        if (r.base) row.append(revision(x.base,r.base));
        reviews.append(row);
      }
      section.append(reviews,el("h3",x.rounds));
      const attempts = el("ul",null,"pr-attempts");
      for (const a of h.attempts) {
        const row = el("li");
        row.append(el("strong",[a.phase === "build" ? x.build : x.kind.acceptance,a.actor,x.outcome[a.result]].join(" · ")),
          note(a.rework && x.rework + " " + a.rework,when(a.at),a.expiresAt <= Date.now() && x.expired),
          revision(x.recorded,a.head));
        attempts.append(row);
      }
      section.append(attempts);
    }
    section.append(el("h3", x.checks));
    if (e.restricted) section.append(el("p", x.restricted, "pr-note"));
    if (!e.restricted && !e.checks.length) section.append(el("p", h || coverage ? x.noChecks : x.none));
    const list = el("ul");
    for (const check of e.checks) {
      const row = el("li"), label = el("div", null, "pr-check-title");
      const url = check.url;
      const permitted = url?.startsWith(repo) &&
        /^(?:runs\\/[1-9]\\d*|actions\\/runs\\/[1-9]\\d*(?:\\/(?:attempts|job)\\/[1-9]\\d*)?)$/.test(url.slice(repo.length));
      const title = check.kind === "effect" && check.control === "publication" ? x.prPublished :
        x.kind[check.kind] + " · " + (check.name || check.control);
      const result = el("span", x.result[check.result], "pr-check");
      result.dataset.result = check.result;
      label.append(permitted ? link(title, url, "check-" + check.control) : el("span", title), result);
      const applicability = check.excluded ? x.exempt + " · " + x.excluded[check.excluded] : check.required ? x.required : x.optional;
      const note = [applicability, check.producer, check.raw];
      if (check.run) note.push(x.run + " " + check.run);
      if (check.attempt) note.push(x.attempt + " " + check.attempt);
      if (check.startedAt) note.push(x.started + " " + new Date(check.startedAt).toLocaleString(lang));
      if (check.observedAt) note.push(x.observed + " " + new Date(check.observedAt).toLocaleString(lang));
      row.append(label, el("div", note.filter(Boolean).join(" · "), "pr-note"));
      if (check.revision) row.append(revision(x.ciRevision, check.revision));
      list.append(row);
    }
    section.append(list);
    if (!terminal) {
      section.append(el("h3", x.decisions));
      if (!e.coverage) section.append(el("p", [e.gates.merge ? x.mergeOpen : x.mergeHeld,
        e.gates.release ? x.releaseOpen : x.releaseHeld].join(" · ")));
      section.append(el("p", x.human));
    }
    card.append(section);
  }
`;
