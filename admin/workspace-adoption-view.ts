// This view collects a decision for one project. Only the host selects a
// candidate, computes changes, checks the review and activates a revision.
const labels = {
  en: {
    title: "Security policy review", close: "Close", check: "Check status", cancel: "Cancel",
    loading: "Checking the latest review…", saving: "Submitting decision…",
    checking: "Response unavailable. Checking the recorded decision…",
    error: "Could not verify the review. Check the status before trying again.",
    stale: "The review changed. Read the updated comparison before deciding.",
    reconciled: "Response unavailable. The host reports the following status.",
    status: {
      none: "No verified policy is available for review.",
      review: "The ISMS has independently approved this revision. This project allows the change author to sign as owner.",
      "identity-required": "You cannot sign until the factory can verify that the owner and author are different people.",
      pending: "The owner approved this revision. Activation by the host is pending.",
      active: "This revision is active for this project. Shared repositories may still be on hold.",
      refused: "The owner refused this revision. Approval requires a new release.",
      ineligible: "This account cannot sign this revision.",
      incomplete: "The host cannot verify the full impact. A decision is unavailable.",
      invalidated: "The earlier decision no longer applies. A fresh review is required.",
    },
    initial: "First adoption for this project", previous: "Previous revision", candidate: "Policy revision", effectiveAt: "Effective from", expiresAt: "Expires",
    correlation: "Decision reference", impact: "Impact by action", projectOnly: "Project requirements",
    hidden: "Some shared details are outside your access. The comparison includes this project's requirements. Shared actions need compatible policies in every linked project.",
    hint: "Compare both policies for the same inputs. The proposed outcome assumes adoption. No action will run.",
    before: "Before", after: "If adopted", item: "Work item",
    change: { blocked: "Newly blocked", permitted: "Newly permitted", changed: "Changed", unchanged: "Unchanged" },
    recheck: "Queued approval needs a new check", rules: "Requirements changed", revision: "Revision changed",
    approve: "Approve for this project", refuse: "Refuse for this project",
    confirm: { approve: "Confirm approval", refuse: "Confirm refusal" },
    consequence: { approve: "The host will recheck this decision before activation.",
      refuse: "This refusal stands until the ISMS issues a new release. The previous policy applies only while valid." },
  },
  de: {
    title: "Sicherheitsrichtlinie prüfen", close: "Schließen", check: "Status prüfen", cancel: "Abbrechen",
    loading: "Aktueller Stand wird geprüft…", saving: "Entscheidung wird übermittelt…",
    checking: "Antwort ausgeblieben. Die gespeicherte Entscheidung wird geprüft…",
    error: "Die Prüfung ist fehlgeschlagen. Prüfe vor einem erneuten Versuch den Status.",
    stale: "Die Prüfung hat sich geändert. Lies vor deiner Entscheidung den aktualisierten Vergleich.",
    reconciled: "Die Antwort ist ausgeblieben. Der Host meldet folgenden Status.",
    status: {
      none: "Es liegt keine verifizierte Richtlinie zur Prüfung vor.",
      review: "Das ISMS hat diese Revision unabhängig freigegeben. Wer die Änderung verfasst hat, darf sie in diesem Projekt als Projektleitung freigeben.",
      "identity-required": "Eine Freigabe ist erst möglich, wenn die Factory prüfen kann, dass die Projektleitung die Änderung nicht selbst verfasst hat.",
      pending: "Die Projektleitung hat diese Revision freigegeben. Die Aktivierung durch den Host steht aus.",
      active: "Diese Revision ist für dieses Projekt aktiv. Gemeinsame Repositorys können weiterhin gesperrt sein.",
      refused: "Die Projektleitung hat diese Revision abgelehnt. Eine Freigabe erfordert eine neue Version.",
      ineligible: "Dieses Konto kann über diese Revision nicht entscheiden.",
      incomplete: "Die Auswirkungen lassen sich nicht vollständig prüfen. Eine Entscheidung ist derzeit nicht möglich.",
      invalidated: "Die frühere Entscheidung gilt nicht mehr. Eine erneute Prüfung ist erforderlich.",
    },
    initial: "Erste Übernahme für dieses Projekt", previous: "Bisherige Revision", candidate: "Revision der Richtlinie", effectiveAt: "Wirksam ab", expiresAt: "Gültig bis",
    correlation: "Entscheidungsreferenz", impact: "Auswirkungen je Aktion", projectOnly: "Projektanforderungen",
    hidden: "Für einige gemeinsame Ressourcen fehlen dir die Zugriffsrechte. Der Vergleich enthält die Anforderungen dieses Projekts. Gemeinsame Aktionen erfordern kompatible Richtlinien aller verknüpften Projekte.",
    hint: "Vergleiche beide Richtlinien bei gleichen Eingaben. Das vorgeschlagene Ergebnis setzt die Übernahme voraus. Es wird keine Aktion ausgeführt.",
    before: "Bisher", after: "Bei Übernahme", item: "Arbeitseintrag",
    change: { blocked: "Neu gesperrt", permitted: "Neu zulässig", changed: "Geändert", unchanged: "Unverändert" },
    recheck: "Ausstehende Freigabe erneut prüfen", rules: "Anforderungen geändert", revision: "Revision geändert",
    approve: "Für dieses Projekt freigeben", refuse: "Für dieses Projekt ablehnen",
    confirm: { approve: "Freigabe bestätigen", refuse: "Ablehnung bestätigen" },
    consequence: { approve: "Der Host prüft die Entscheidung vor der Aktivierung erneut.",
      refuse: "Die Ablehnung gilt bis zur nächsten ISMS-Version. Die bisherige Richtlinie bleibt in Kraft, solange sie gültig ist." },
  },
};

export const ADOPTION_JS = `
(() => {
  const lang = document.documentElement.lang;
  const t = ${JSON.stringify(labels)}[lang];
  const { login, revision, history:scope } = document.body.dataset;
  const { actionLabel, comparison, baseline } = window.workspaceSecurity;
  const baselineStates = new Set(["automatic", "automatic-pending", "automatic-blocked", "owner-required"]);
  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function button(text, handler, cls) {
    const node = el("button", text, cls);
    node.type = "button";
    node.addEventListener("click", handler);
    return node;
  }

  function impactRows({project, rows, hidden}) {
    const section = el("section");
    section.append(el("h3", t.impact), el("p", t.hint));
    if (hidden) section.append(el("p", t.hidden, "sec-note"));
    let previous;
    for (const row of rows) {
      const {repo, workItem, itemNumber, action, change, before, proposed} = row;
      const resource = (repo || t.projectOnly) + (workItem ? " · " + t.item + " " + itemNumber : "");
      if (previous !== resource) section.append(el("h4", resource));
      previous = resource;
      if (!Object.hasOwn(t.change, change)) throw new Error();
      const details = el("details"), summary = el("summary", actionLabel(lang, action));
      const effect = change !== "changed" ? t.change[change] :
        row.requirementsChanged ? t.rules : row.revisionChanged ? t.revision : t.change[change];
      summary.append(el("span", effect, "adoption-" + change));
      if (row.recheck) summary.append(el("span", t.recheck, "adoption-recheck"));
      const pair = el("div", null, "adoption-pair");
      for (const after of [false,true]) {
        const side = el("div");
        side.append(el("h5", after ? t.after : t.before),
          comparison(project, lang, action, after ? proposed : before, after));
        pair.append(side);
      }
      details.append(summary);
      if (change !== "changed" && (row.requirementsChanged || row.revisionChanged))
        details.append(el("p", row.requirementsChanged ? t.rules : t.revision));
      details.append(pair);
      section.append(details);
    }
    return section;
  }

  function open(trigger) {
    const project = trigger.closest("article").dataset.project;
    const url = "/workspace/adoption?" + new URLSearchParams({project, revision, scope});
    const dialog = el("dialog", null, "adoption");
    const title = el("h2", t.title + " · " + project);
    title.id = "adoption-title";
    title.tabIndex = -1;
    dialog.setAttribute("aria-labelledby", title.id);
    const controls = el("div", null, "adoption-row");
    const refresh = button(t.check, () => request(), "adoption-refresh");
    const close = button(t.close, () => dialog.close());
    controls.append(title, refresh, close);
    const status = el("div"), content = el("div");
    status.setAttribute("role", "status");
    dialog.append(controls, status, content);
    document.getElementById("app").append(dialog);
    const abort = new AbortController();
    const live = () => dialog.open && !sessionGuard.closed && !abort.signal.aborted;
    let cancel;
    for (const event of ["session-ended", "session-unavailable"])
      window.addEventListener(event, () => dialog.close(), {signal:abort.signal});
    dialog.addEventListener("cancel", event => {
      if (close.disabled || cancel) event.preventDefault();
      if (cancel) cancel();
    });
    dialog.addEventListener("close", () => {
      abort.abort();
      dialog.remove();
      if (!sessionGuard.closed) trigger.focus();
    });
    dialog.showModal();
    title.focus();
    request();

    function decision(data) {
      const box = el("div", null, "adoption-decision");
      const choices = el("div", null, "adoption-row");
      for (const choice of ["approve", "refuse"]) {
        const select = button(t[choice], () => {
          cancel = () => {
            cancel = null;
            box.replaceChildren(choices);
            select.focus();
          };
          const heading = el("h3", t[choice] + " · " + project);
          heading.tabIndex = -1;
          const final = el("div", null, "adoption-row");
          final.append(button(t.cancel, cancel),
            button(t.confirm[choice], () => request({decision:choice, review:data.review}, data.token), "adoption-confirm"));
          box.replaceChildren(heading, el("code", data.candidate), el("p", t.consequence[choice]), final);
          heading.focus();
        }, "adoption-" + choice);
        choices.append(select);
      }
      box.append(choices);
      return box;
    }

    function render(data) {
      if ((!Object.hasOwn(t.status, data.status) && !baselineStates.has(data.status)) ||
          data.project !== project || (data.impact && data.impact.project !== project))
        throw new Error();
      const part = el("div");
      const facts = el("dl");
      const fields = baselineStates.has(data.status) ? ["previous","candidate","correlation"] :
        ["previous","candidate","effectiveAt","expiresAt","correlation"];
      for (const field of fields) {
        if (field === "previous" && !data.previous && data.candidate) {
          facts.append(el("dt", t.previous), el("dd", t.initial));
          continue;
        }
        if (data[field] == null) continue;
        const time = field === "effectiveAt" || field === "expiresAt";
        const value = time ? new Date(data[field]).toLocaleString(lang, {dateStyle:"medium",timeStyle:"medium"}) : data[field];
        const cell = el("dd");
        cell.append(el(time ? "span" : "code", value));
        facts.append(el("dt", t[field]), cell);
      }
      part.append(facts);
      if (data.impact) part.append(impactRows(data.impact));
      if (data.status === "review") {
        if (!data.impact?.complete || !(data.impact.rows.length || data.impact.hidden) ||
            !/^[a-f0-9]{40}$/.test(data.candidate) || !data.review || !data.token) throw new Error();
        part.append(decision(data));
      }
      content.replaceChildren(part);
      dialog.dataset.status = data.status;
    }

    async function request(change, token, message) {
      if (!live()) return;
      cancel = null;
      refresh.disabled = true;
      close.disabled = !!change;
      delete dialog.dataset.status;
      status.textContent = change ? t.saving : message || t.loading;
      content.replaceChildren();
      dialog.scrollTop = 0;
      title.focus();
      try {
        const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.any([abort.signal, AbortSignal.timeout(20000)])};
        if (change) Object.assign(options, {
          method:"POST", headers:{"content-type":"application/json", "x-csrf-token":token},
          body:JSON.stringify(change)
        });
        const res = await fetch(url, options);
        if (!live()) return;
        if (res.type === "opaqueredirect" || [401,403,404,409].includes(res.status)) return sessionGuard.restart();
        if (change && res.status === 412) return await request(null, null, t.stale);
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!live()) return;
        if (data.login !== login || data.revision !== revision) return sessionGuard.restart();
        render(data);
        status.replaceChildren(baselineStates.has(data.status) ? baseline(data, lang) : el("strong", t.status[data.status]));
        if (message) status.prepend(el("span", message === t.checking ? t.reconciled : message));
      } catch {
        if (!live()) return;
        // Never resubmit after an uncertain outcome. Reconcile with an
        // authenticated read before offering a decision again.
        if (change) return await request(null, null, t.checking);
        status.textContent = t.error;
      } finally {
        if (live()) refresh.disabled = close.disabled = false;
      }
    }
  }
  for (const trigger of document.querySelectorAll(".adoption-open"))
    trigger.addEventListener("click", () => open(trigger));
})();
`;

export const ADOPTION_CSS = `
.adoption-open,.adoption button {
  font:inherit; padding:.5rem .75rem; min-height:2.6rem; max-width:100%; border-radius:.5rem;
  background:var(--tile); color:var(--accent); border:1px solid var(--line); cursor:pointer; overflow-wrap:anywhere
}
.adoption-open { margin-block:1rem; font-weight:600 }
.adoption-open:hover,.adoption button:enabled:hover { border-color:var(--accent) }
.adoption button:disabled { color:var(--muted); cursor:progress }
.adoption button.adoption-confirm { background:var(--accent); color:var(--accentFg); border-color:var(--accent) }
.adoption {
  width:min(66rem,96%); max-height:94dvh; max-width:100%; padding:clamp(.75rem,3vw,1.5rem);
  background:var(--tile); color:var(--fg); border:1px solid var(--line); border-radius:1rem;
  overflow:auto; overscroll-behavior:contain; scroll-padding-block:1rem
}
.adoption::backdrop { background:#06142b88 }
.adoption h2,.adoption h3,.adoption h4,.adoption h5 { margin:0; line-height:1.35 }
.adoption h2 { margin-right:auto }
.adoption h3 { font-size:1.1rem; margin-block:.85rem .35rem }
.adoption h4 { font-size:1rem; margin:1.2rem 0 .5rem }
.adoption h5 { font-size:.95rem }
.adoption [role=status] { background:var(--sel); padding:.7rem .9rem; border-radius:.6rem; margin-top:1rem; color:var(--fg) }
.adoption [role=status] span { display:block; margin-bottom:.4rem }
.adoption-row { display:flex; flex-wrap:wrap; align-items:center; gap:.6rem }
.adoption dl {
  display:grid; grid-template-columns:minmax(0,1fr) minmax(0,3fr);
  gap:.2rem .85rem; font-size:.93rem; margin-block:1rem
}
.adoption dt { grid-column:1; color:var(--muted) }
.adoption dd { grid-column:2 / -1; margin:0 }
.adoption details { border-top:1px solid var(--line); font-size:.94rem }
.adoption summary { padding:.6rem .25rem; font-weight:650; cursor:pointer }
.adoption summary:hover { color:var(--accent) }
.adoption summary span { color:var(--muted); font-size:.875rem; margin-inline-start:.6rem }
.adoption span.adoption-blocked,.adoption span.adoption-recheck { color:var(--warnText) }
.adoption span.adoption-permitted { color:var(--accent) }
.adoption-pair { display:grid; gap:.65rem; grid-template-columns:repeat(auto-fit,minmax(min(100%,24rem),1fr)); margin:.5rem 0 .85rem }
.adoption-pair > div { border:1px solid var(--line); border-radius:.55rem; padding:.65rem; container-type:inline-size }
.adoption-pair > div:last-child { border-color:var(--selLine) }
.adoption .sec-actions { margin:.4rem 0 0 }
.adoption .sec-action,.adoption .sec-body { padding:0; border:0 }
.adoption .sec-badge { width:fit-content; margin-bottom:.5rem }
.adoption-decision { border-top:1px solid var(--line); padding-top:1rem; margin-top:.8rem }
.adoption-decision p { margin:.4rem 0 .8rem }
@media (max-width:36rem) {
  .adoption dl { grid-template-columns:minmax(0,1fr) }
  .adoption dt,.adoption dd { grid-column:1 }
  .adoption dd { margin-bottom:.35rem }
}
`;
