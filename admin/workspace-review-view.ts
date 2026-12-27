// The scoped item response is the only place the reviewer sees the
// proposal. No decision, content or confirmation token goes into history.
const copy = {
  en: {
    title: { exact: "Review one disclosure", session: "Review session permissions", redaction: "Review a redacted version" },
    effect: {
      exact: "Approval covers this exact content and audience once. A change requires another review.",
      session: "Prompts may change within this session. Each call must match the people, service, sources, operation and target below. Publications requiring exact confirmation stay separate.",
      redaction: "Approval changes the rules for this version only. Original restrictions remain in force. This decision does not authorise sending or publishing the content.",
    },
    state: {
      pending: "This project needs an owner decision.",
      submitted: "Decision submitted. The runner still needs to verify it.",
      approved: "Approval recorded. Execution requires a fresh check of all required decisions.",
      refused: "Refused. The work stays available locally. Nothing was sent.",
      expired: "Expired. Request a new review before proceeding.",
      stale: "The proposal changed. Review the current version in My Work.",
      blocked: "The current rules or permissions prevent this action.",
      unknown: "Outcome unknown. Check the destination before trying again.",
      confirmed: "The receiver confirmed this action.",
    },
    sending: "Submitting your decision…", checking: "Checking the recorded decision…", refresh: "Check status",
    uncertain: "No decision could be confirmed. Check the proposal again before submitting.",
    refusal: "Refusal stops this request and keeps local work available.",
    approve: "Approve", refuse: "Refuse", approveFinal: "Confirm approval", refuseFinal: "Confirm refusal",
    cancel: "Cancel", decision: "Decision for", projects: "Affected projects", reviewer: "Reviewing as", reviewers: "Reviewers",
    current: "Current rules", proposed: "Proposed rules for this version", audiences: "Audiences", destinations: "Destinations",
    preparer: "Prepared by", principal: "Requested by", service: "Acting service", operation: "Operation", provider: "Provider", model: "Model",
    tool: "Tool", session: "Session", parameters: "Exact parameters", sources: "Sources and revisions", none: "None",
    categories: "Classification", obligations: "Obligations", exclusions: "Excluded", destination: "Destination",
    audience: "Potential readers", visibility: "Visibility", expiry: "Expires", content: "Exact content",
    bytes: "UTF-8 bytes", showBytes: "Inspect bytes in hexadecimal", digest: "Content digest",
  },
  de: {
    title: { exact: "Einmalige Weitergabe prüfen", session: "Sitzungsrechte prüfen", redaction: "Bereinigte Fassung prüfen" },
    effect: {
      exact: "Die Freigabe gilt einmalig für genau diesen Inhalt und Leserkreis. Änderungen erfordern eine neue Prüfung.",
      session: "Die Eingaben dürfen sich in dieser Sitzung ändern. Bei jedem Aufruf müssen Beteiligte, Dienst, Quellen, Vorgang und Ziel übereinstimmen. Einzelne Veröffentlichungen können weiterhin eine eigene Bestätigung erfordern.",
      redaction: "Die Freigabe ändert die Regeln nur für diese Fassung. Die ursprünglichen Einschränkungen gelten weiter. Diese Entscheidung erlaubt weder den Versand noch die Veröffentlichung der Inhalte.",
    },
    state: {
      pending: "Für dieses Projekt muss eine verantwortliche Person entscheiden.",
      submitted: "Entscheidung eingereicht. Die Prüfung durch den Runner steht aus.",
      approved: "Freigabe erfasst. Vor der Ausführung werden alle erforderlichen Entscheidungen erneut geprüft.",
      refused: "Abgelehnt. Die Arbeit bleibt lokal verfügbar. Es wurde nichts gesendet.",
      expired: "Abgelaufen. Fordere eine neue Prüfung an.",
      stale: "Der Vorschlag hat sich geändert. Prüfe die aktuelle Fassung unter „Meine Arbeit“.",
      blocked: "Die aktuellen Regeln oder Berechtigungen verhindern diese Aktion.",
      unknown: "Ergebnis unbekannt. Prüfe das Ziel vor einem neuen Versuch.",
      confirmed: "Der Empfänger hat die Aktion bestätigt.",
    },
    sending: "Entscheidung wird eingereicht…", checking: "Erfasste Entscheidung wird geprüft…", refresh: "Status prüfen",
    uncertain: "Eine Entscheidung ließ sich nicht bestätigen. Prüfe den Vorschlag vor einem neuen Versuch.",
    refusal: "Eine Ablehnung stoppt diese Anfrage. Die lokale Arbeit bleibt verfügbar.",
    approve: "Freigeben", refuse: "Ablehnen", approveFinal: "Freigabe bestätigen", refuseFinal: "Ablehnung bestätigen",
    cancel: "Abbrechen", decision: "Entscheidung für", projects: "Betroffene Projekte", reviewer: "Prüfung als", reviewers: "Prüfende",
    current: "Aktuelle Regeln", proposed: "Vorgeschlagene Regeln für diese Fassung", audiences: "Leserkreise", destinations: "Ziele",
    preparer: "Erstellt von", principal: "Angefragt von", service: "Ausführender Dienst", operation: "Vorgang", provider: "Anbieter", model: "Modell",
    tool: "Werkzeug", session: "Sitzung", parameters: "Genaue Parameter", sources: "Quellen und Versionen", none: "Keine",
    categories: "Einstufung", obligations: "Auflagen", exclusions: "Ausgeschlossen", destination: "Ziel",
    audience: "Möglicher Leserkreis", visibility: "Sichtbarkeit", expiry: "Gültig bis", content: "Genauer Inhalt",
    bytes: "UTF-8-Bytes", showBytes: "Bytes hexadezimal anzeigen", digest: "Prüfsumme des Inhalts",
  },
};

export const REVIEW_CSS = `
.item-review { margin-block:1rem; overflow-wrap:anywhere }
.item-review p { margin:.55rem 0 }
.review-state { padding:.7rem .9rem; background:var(--sel); color:var(--fg); border-left:.2rem solid var(--accent) }
.item-review .item-facts { grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr)); gap:.85rem }
.item-review .item-facts dd { white-space:pre-wrap; font-weight:500; unicode-bidi:plaintext }
.item-review pre { white-space:break-spaces; unicode-bidi:plaintext; padding:.75rem; background:var(--soft);
  font: .9rem/1.5 ui-monospace,monospace; border:1px solid var(--line); border-radius:.5rem; margin:.5rem 0 }
.item-review summary { cursor:pointer; color:var(--accent); font-size:.9rem; padding-block:.5rem }
.item-review .item-actions { margin:.6rem 0 1.2rem }
.item-review button { overflow-wrap:anywhere }
.item-review button[data-action=approve],.item-review button[data-action=approve-final] {
  background:var(--accent); color:var(--accentFg)
}
.item-review button[data-action=refuse-final] { color:var(--failText) }
`;

export const REVIEW_JS = `
  const reviewText = ${JSON.stringify(copy)};
  const itemTitle = item => reviewText[lang].title[item.approval] || item.title || ref(item);
  const reviewing = new Set(), reviewDeadlines = new WeakMap();
  let refreshReview, reviewTimer;
  function clearReview() {
    clearTimeout(reviewTimer);
    refreshReview = undefined;
  }
  function showReview(card, selection, field) {
    const { review: r, item, project, ref: link } = selection;
    if (!r || r.project !== project || r.kind !== item.approval ||
        r.repo !== item.repo || r.issue !== item.number) throw Error("Invalid review");
    const x = reviewText[lang], box = el("section", null, "item-review");
    const state = el("p", null, "review-state"), actions = el("div", null, "item-actions");
    state.tabIndex = -1;
    state.setAttribute("role", "status");
    const active = () => !sessionGuard.closed && itemRef === link && box.isConnected;
    const until = reviewDeadlines.get(r) ?? performance.now() + (r.expiresAt - r.evaluatedAt);
    reviewDeadlines.set(r, until);
    function status(value, text) {
      box.dataset.status = value;
      state.textContent = text || x.state[value] || x.state.blocked;
    }
    const fresh = refreshReview === link;
    status(r.status, reviewing.has(link) ? x.sending : fresh && r.status === "pending" ? x.uncertain : undefined);
    box.append(state);
    card.append(box);
    const facts = el("dl", null, "item-facts");
    const show = (label, value, list = facts) => field(list, label, Array.isArray(value) ? value.join("\\n") || x.none : value);
    show(x.decision, projects.get(project));
    show(x.reviewer, login);
    if (r.projects?.length) show(x.projects, r.projects.map(id => projects.get(id) || id));
    if (r.reviewers?.length) show(x.reviewers, r.reviewers);
    for (const name of ["principal","preparer","service","session","operation","provider","model","tool","destination","visibility","audience"])
      if (r[name]) show(x[name], r[name]);
    if (r.sources?.length) show(x.sources, r.sources.map(s => s.id + " · " + s.revision));
    if (r.status === "pending" || r.sources?.length) {
      if (r.kind !== "redaction") {
        show(x.categories, r.categories || []);
        show(x.obligations, r.obligations || []);
      }
      show(x.exclusions, r.exclusions || []);
    }
    if (r.expiresAt) show(x.expiry, new Date(r.expiresAt).toLocaleString(lang, {dateStyle:"medium",timeStyle:"long"}));
    if (r.digest) show(x.digest, r.digest);
    box.append(facts);
    const fields = ["categories","obligations","audiences","destinations"];
    const redactionReady = r.kind === "redaction" && fields.every(k => Array.isArray(r.redaction?.[k])) &&
      Array.isArray(r.categories) && Array.isArray(r.obligations);
    if (redactionReady) {
      const before = el("dl", null, "item-facts"), after = el("dl", null, "item-facts");
      for (const name of fields) {
        if (Array.isArray(r[name])) show(x[name], r[name], before);
        show(x[name], r.redaction[name], after);
      }
      box.append(el("h2", x.current), before, el("h2", x.proposed), after, el("p", x.effect.redaction));
    }
    function exact(label, text, encoding) {
      // The hex view also reveals trailing spaces, newlines and invisible characters.
      const binary = encoding === "base64";
      const bytes = binary ? Uint8Array.from(atob(text), c => c.charCodeAt(0)) : new TextEncoder().encode(text);
      const unit = binary ? "Bytes · Base64" : x.bytes;
      const detail = el("details");
      detail.append(el("summary", x.showBytes));
      detail.addEventListener("toggle", () => {
        if (detail.open && !detail.querySelector("pre"))
          detail.append(el("pre", Array.from(bytes, b => b.toString(16).padStart(2,"0")).join(" ")));
      });
      box.append(el("h2", label + " · " + bytes.length + " " + unit), el("pre", text, "review-content"), detail);
    }
    if (r.payload !== undefined) exact(x.content, r.payload, r.payloadEncoding);
    if (r.parameters !== undefined) exact(x.parameters, r.parameters, r.parametersEncoding);
    function button(name, title, handler) {
      const control = el("button", title);
      control.type = "button";
      control.dataset.action = name;
      control.addEventListener("click", handler);
      return control;
    }
    function readAgain() {
      refreshReview = link;
      actions.replaceChildren();
      status("checking", x.checking);
      state.focus();
      load();
    }
    const check = button("review-status", x.refresh, readAgain);
    async function submit(choice) {
      if (!active() || reviewing.has(link) || box.dataset.status !== "pending") return;
      if (performance.now() >= until) return readAgain();
      reviewing.add(link);
      actions.replaceChildren();
      status("submitting", x.sending);
      state.focus();
      try {
        const res = await fetch("/workspace/review?" + new URLSearchParams({ revision, ref:link, scope }), {
          method:"POST", redirect:"manual", cache:"no-store", signal:AbortSignal.timeout(15000),
          headers:{"Content-Type":"application/json", "X-CSRF-Token":r[choice]},
          body: JSON.stringify({choice}),
        });
        if (sessionGuard.closed || itemRef !== link) return;
        if (res.type === "opaqueredirect" || [401,403,409].includes(res.status)) return sessionGuard.restart();
      } catch {
        // An interrupted response can follow a committed decision. Only a new
        // host read can establish its status or provide fresh confirmation.
      } finally { reviewing.delete(link); }
      if (!sessionGuard.closed && itemRef === link) readAgain();
    }
    function choose(choice) {
      const confirm = button(choice + "-final", x[choice + "Final"], () => submit(choice));
      const cancel = () => {
        actions.onkeydown = null;
        actions.replaceChildren(approve, refuse);
        (choice === "approve" ? approve : refuse).focus();
      };
      actions.onkeydown = event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      };
      const summary = el("p", x.decision + " " + projects.get(project) + " · " + ref(item) + ". " +
        (choice === "approve" ? x.effect[r.kind] : x.refusal));
      summary.id = "review-consequence";
      confirm.setAttribute("aria-describedby", summary.id);
      actions.replaceChildren(summary, confirm, button("cancel-review", x.cancel, cancel));
      confirm.focus();
    }
    const approve = button("approve", x.approve, () => choose("approve"));
    const refuse = button("refuse", x.refuse, () => choose("refuse"));
    if (!reviewing.has(link)) {
      if (r.status === "pending" && r.approve && r.refuse && Number.isFinite(until) &&
          (r.kind !== "redaction" || redactionReady) && (r.kind === "session" || typeof r.payload === "string")) {
        if (r.kind !== "redaction") box.append(el("p", x.effect[r.kind]));
        box.append(el("p", x.refusal));
        actions.append(approve, refuse);
      } else actions.append(check);
    }
    box.append(actions);
    return () => {
      clearTimeout(reviewTimer);
      if (r.status === "pending" && !reviewing.has(link) && Number.isFinite(until)) {
        function expire() {
          if (!active() || reviewing.has(link)) return;
          const remaining = until - performance.now();
          if (remaining > 0) { reviewTimer = setTimeout(expire, Math.min(2147483647, remaining)); return; }
          const focused = actions.contains(document.activeElement);
          actions.onkeydown = null;
          actions.replaceChildren(check);
          status("expired");
          if (focused) state.focus();
        }
        expire();
      }
      if (fresh) { refreshReview = undefined; state.focus(); }
    };
  }
`;
