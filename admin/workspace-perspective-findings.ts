// The selectors operate on already authorised, grouped findings. Keep
// producer assertions separate from the results of original checks.
export const PERSPECTIVE_FINDINGS = String.raw`
    const phases = {
      specification:say("Specification","Spezifikation"),clarification:say("Clarification","Klärung"),
      build:x.build,acceptance:x.kind.acceptance,ci:"CI",review:"Review"
    };
    const claims = {
      passed:x.result.success,failed:x.result.failure,inconclusive:say("Inconclusive","Uneindeutig"),
      "not-checked":say("Not checked","Nicht geprüft"),unknown:t.unknown,
      conflicting:say("Conflicting reports","Widersprüchliche Berichte")
    };
    const kinds = {
      fact:say("Reported fact","Berichtete Tatsache"),estimate:say("Estimate","Schätzung"),
      assumption:say("Assumption","Annahme"),judgement:say("Judgement","Einschätzung")
    };
    const states = {
      verified:say("Original confirmed","Original bestätigt"),missing:say("Original missing","Original fehlt"),
      stale:x.result.stale,unavailable:x.result.unknown,conflict:claims.conflicting
    };
    const verification = {
      verified:say("Build claim confirmed","Build-Aussage bestätigt"),
      contradicted:say("Build claim contradicted","Build-Aussage widerlegt"),
      untested:say("No independent confirmation","Unabhängige Bestätigung fehlt"),
      conflicting:claims.conflicting
    };
    const request = say("Your decision","Prüffrage");
    const risk = say("Uncertainty","Unsicherheit");
    const failed = row => row.accounts.some(a => a.evidence.some(e => e.state === "verified" && e.result === "failure"));
    const priority = row => failed(row) || row.conflict ? 0 : row.verification === "verified" ? 2 : 1;
    function observation(parent,e) {
      const label = [x.kind[e.kind],e.control].filter(Boolean).join(" · ");
      const result = e.state === "verified" ? x.result[e.result] : states[e.state];
      const info = line();
      info.append(el("strong",[label,result].filter(Boolean).join(" · "),e.result === "failure" ? "pv-fail" : ""));
      if (e.url?.startsWith(repo) && /^(?:runs\/[1-9]\d*|actions\/runs\/[1-9]\d*(?:\/(?:attempts|job)\/[1-9]\d*)?)$/.test(e.url.slice(repo.length)))
        info.append(link(t.source,e.url));
      parent.append(info);
    }
    function findingCard(row) {
      const box = el("section",null,"perspective-finding");
      box.dataset.failed = String(failed(row) || row.conflict);
      const labels = line();
      for (const id of row.perspectives) labels.append(tag(names[id]));
      box.append(labels);
      const accounts = row.accounts;
      const builder = accounts.find(a => a.phase === "build") || accounts[0];
      const unique = field => [...new Set(accounts.map(a => a[field]))].join(" ");
      box.append(el("h3",unique("request")),el("p",builder.change));
      fact(box,say("Why it matters","Bedeutung"),unique("relevance"));
      const evidence = el("div",null,"pv-evidence");
      const status = row.stale ? x.result.stale : verification[row.verification];
      evidence.append(el("strong",status,priority(row) === 0 ? "pv-fail" : ""));
      if (row.conflict && row.verification !== "conflicting") evidence.append(note(claims.conflicting));
      if (row.claim !== "unknown") evidence.append(note(x.build + " · " + claims[row.claim]));
      for (const a of accounts) {
        for (const e of a.evidence) observation(evidence,e);
        if (a.phase === "acceptance") evidence.append(el("p",phases.acceptance + " · " + a.checked));
      }
      box.append(evidence);
      fact(box,risk,unique("uncertainty"));
      const actions = line();
      actions.classList.add("pv-foot");
      const topics = specialistTopics(row);
      if (topics) {
        for (const topic of topics) box.append(note([names[topic.perspective],specialistState[topic.state],
          topic.due && say("Waiting for you","Du bist gefragt")].filter(Boolean).join(" · ")));
        actions.append(button(say("Specialist review","Fachprüfung"),"specialists-" + row.id,
          () => controls.perspectives("specialists/" + row.id),topics.some(t => t.due) ? "primary" : ""));
      }
      const guided = review.guided && !row.stale &&
        row.perspectives.some(id => id === "ui-ux" || id === "product-delivery-domain") &&
        accounts.some(a => a.phase === "acceptance" && a.examples.length && a.criteria.length &&
          a.evidence.some(e => e.kind === "acceptance" && e.state === "verified"));
      if (guided) actions.append(button(say("Walk through scenario","Prüfbeispiel öffnen"),"scenario-" + row.id,
        () => controls.perspectives("scenario/" + row.id),"primary"));
      const compare = review.measurable && !row.stale && row.perspectives.some(id =>
        id === "security-data-protection" || id === "architecture-engineering-operations");
      if (compare) actions.append(button(say("Compare evidence","Nachweise vergleichen"),"measurements-" + row.id,
        () => controls.perspectives("measurements/" + row.id),"primary"));
      actions.append(button(say("Examine evidence","Nachweise ansehen"),"finding-" + row.id,
        () => controls.perspectives(row.id),guided || compare ? "" : "primary"),diff(row.base,row.head));
      box.append(actions);
      main.append(box);
    }
    function originals(row) {
      const section = el("div",null,"perspective-originals");
      if (row.stale) section.append(el("strong",messages.stale,"pv-caution"));
      const versions = line();
      versions.append(commit(x.base,row.base),commit(x.head,row.head),diff(row.base,row.head));
      section.append(el("h2",say("Sources and examples","Quellen und Beispiele")),versions,
        note(row.perspectives.map(id => names[id]).join(" · ")));
      if (row.conflict) section.append(el("p",claims.conflicting,"pv-fail"));
      for (const a of row.accounts) {
        const source = el("section");
        source.append(el("h3",phases[a.phase] + " · " + a.producer),note(new Date(a.observedAt).toLocaleString(lang)),
          el("p",a.change),el("p",a.relevance));
        fact(source,say("Reported result","Gemeldetes Ergebnis"),claims[a.reported]);
        source.append(el("p",a.checked));
        for (const claim of a.claims) fact(source,kinds[claim.kind],claim.text);
        for (const c of a.criteria) fact(source,say("Criterion","Kriterium"),c);
        for (const example of a.examples) fact(source,say("Example","Beispiel"),example);
        const originals = el("div",null,"pv-evidence");
        originals.append(el("strong",states[a.evidenceState]));
        for (const e of a.evidence) {
          observation(originals,e);
          if (e.revision) originals.append(commit(say("Revision","Version"),e.revision));
          if (e.observedAt) originals.append(note(x.observed + " · " + new Date(e.observedAt).toLocaleString(lang)));
        }
        source.append(originals);
        const files = line();
        for (const path of a.files) {
          const parts = path.split("/");
          if (valid(row.head) && parts.every(p => p && p !== "." && p !== ".."))
            files.append(link(path,repo + "blob/" + row.head + "/" + parts.map(encodeURIComponent).join("/")));
        }
        if (files.children.length) source.append(files);
        fact(source,risk,a.uncertainty);
        fact(source,request,a.request);
        section.append(source);
      }
      main.append(section);
    }
`;
