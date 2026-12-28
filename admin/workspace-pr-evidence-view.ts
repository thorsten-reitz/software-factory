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
`;

const copy = {
  en: {
    title: "PR verification", supervised: "Supervised", tested: "Tested", incomplete: "Verification incomplete", recording: "Simulation", legacy: "Legacy",
    ready: "Available for review", held: "Review on hold", issue: "Issue", spec: "Reviewed specification",
    head: "Current head", verified: "Tested commit", base: "Base", merge: "Merge commit", delivery: "Delivery",
    checks: "Checks", none: "No evidence available.", restricted: "Some evidence has restricted access.",
    required: "Required for tested status", optional: "Optional for tested status", revisions: "Revision details", decisions: "Human decisions",
    exempt: "Excluded from tested status", ciRevision: "CI commit", run: "Run", attempt: "Attempt",
    started: "Started", observed: "Observed",
    mergeOpen: "Merge checks met", mergeHeld: "Merge blocked", releaseOpen: "Release checks met", releaseHeld: "Release blocked",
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
    head: "Aktueller Commit", verified: "Getesteter Commit", base: "Basis", merge: "Merge-Commit", delivery: "Lieferung",
    checks: "Prüfungen", none: "Keine Nachweise verfügbar.", restricted: "Einige Nachweise sind zugriffsbeschränkt.",
    required: "Für „Getestet“ erforderlich", optional: "Für „Getestet“ optional", revisions: "Versionsdetails", decisions: "Menschliche Entscheidungen",
    exempt: "Für „Getestet“ ausgenommen", ciRevision: "CI-Commit", run: "Lauf", attempt: "Versuch",
    started: "Beginn", observed: "Erfasst",
    mergeOpen: "Merge-Kriterien erfüllt", mergeHeld: "Merge blockiert", releaseOpen: "Release-Kriterien erfüllt", releaseHeld: "Release blockiert",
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
    if (!e || item.type !== "pr" || item.group === "history" || e.pr !== item.number ||
        !item.projects.includes(e.project) || project && e.project !== project ||
        e.head !== item.sourceRevision || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(e.head) ||
        !["legacy","recording","supervised"].includes(e.route) ||
        e.prUrl !== item.url || e.prUrl !== "https://github.com/" + item.repo + "/pull/" + item.number) return;
    const x = prLabels[lang];
    const status = e.route === "supervised" ? e.tested ? "tested" : "incomplete" : e.route;
    const badge = el("span", x[status], "pr-proof");
    badge.dataset.status = status;
    return { e, x, badge, next: x.next[e.next] };
  }
  function showPrEvidence(card, item, proof, previous) {
    const { e, x, badge } = proof;
    const section = el("section", null, "pr-evidence");
    const heading = el("header");
    heading.append(el("h2", x.title), badge);
    const review = e.review ? x.ready : x.held;
    section.append(heading, el("p", e.route === "supervised" ? x.supervised + " · " + review : review));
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
    section.append(refs, revision(badge.dataset.status === "tested" ? x.verified : x.head, e.head));
    const revisions = el("details"), summary = el("summary", x.revisions);
    revisions.dataset.head = e.head;
    if (previous?.dataset.head === e.head) revisions.open = previous.open;
    summary.dataset.action = "proof-revisions";
    revisions.append(summary, revision(x.base, e.base));
    if (e.merge) revisions.append(revision(x.merge, e.merge));
    if (e.delivery) revisions.append(revision(x.delivery, e.delivery.id + " · " + e.delivery.revision));
    section.append(revisions, el("h3", x.checks));
    if (e.restricted) section.append(el("p", x.restricted, "pr-note"));
    if (!e.restricted && !e.checks.length) section.append(el("p", x.none));
    const list = el("ul");
    for (const check of e.checks) {
      const row = el("li"), label = el("div", null, "pr-check-title");
      const url = check.url;
      const permitted = url?.startsWith(repo) &&
        /^(?:runs\\/[1-9]\\d*|actions\\/runs\\/[1-9]\\d*(?:\\/(?:attempts|job)\\/[1-9]\\d*)?)$/.test(url.slice(repo.length));
      const title = x.kind[check.kind] + " · " + (check.name || check.control);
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
    section.append(list, el("h3", x.decisions), el("p", [e.gates.merge ? x.mergeOpen : x.mergeHeld,
      e.gates.release ? x.releaseOpen : x.releaseHeld].join(" · ")), el("p", x.human));
    card.append(section);
  }
`;
