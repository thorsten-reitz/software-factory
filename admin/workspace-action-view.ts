import { ANSWER_JS, ANSWER_CSS } from "./workspace-answer-view.ts";
export const ACTION_CSS = `
${ANSWER_CSS}
.work-hint { font-size:.9rem; margin:-.35rem 0 1.2rem }
.item-actions,.action-head { display:flex; align-items:center; gap:.45rem; flex-wrap:wrap }
.item-actions { margin:1rem 0 1.25rem }
.item-actions button,.action-preview button {
  display:inline-flex; align-items:center; justify-content:center; gap:.45rem; cursor:pointer;
  border:1px solid var(--line); border-radius:.5rem; background:var(--soft); color:var(--fg);
  font:600 .92rem/1.3 system-ui,sans-serif; padding:.55rem .8rem; min-height:2.55rem; max-width:100%;
}
.item-actions button[data-available=false]::after {
  content:"i"; display:inline-grid; place-content:center; width:1.15em; height:1.15em; border:1px solid;
  font:600 .75rem/1 system-ui,sans-serif; border-radius:50%; color:var(--muted)
}
.item-actions button:hover,.item-actions button[aria-expanded=true],.action-preview button:hover {
  border-color:var(--accent); color:var(--accent); background:var(--sel)
}
.item-actions button[data-action=continue][data-available=true] {
  background:var(--accent); color:var(--accentFg); border-color:var(--accent)
}
.item-actions button[data-action=continue]:hover { text-decoration:underline; text-underline-offset:.22em }
.action-preview { border-left:.22rem solid var(--accent); border-radius:.35rem .65rem .65rem .35rem; background:var(--soft);
  padding:.85rem 1rem; margin:-.25rem 0 1.25rem; scroll-margin-block:1rem }
.action-head { justify-content:space-between }
.action-head h2 { margin:0 }
.action-head button { color:var(--accent); background:var(--tile) }
.action-preview p { font-size:.92rem; margin-top:.5rem }
.action-preview .action-question { font-size:1.1rem; font-weight:600; color:var(--fg); margin-top:.85rem }
.action-preview a { display:inline-block; font-weight:600; padding-inline:0 }
.action-preview code { display:block; margin:.35rem 0; font-size:.85rem }
`;

const copy = {
  en: {
    group: "Item actions", back: "Back to item", loading: "Checking the current item and destination…",
    stale: "This item or its available actions changed. Reopen the item to check the latest version.",
    failed: "Could not check this action. You can try again or return to the item.",
    label: { ask: "Ask", new: "New", continue: "Continue", handover: "Hand over" },
    missing: {
      ask: "The assistant is not connected. Nothing has been sent.",
      new: "No creation tool is connected for this project. No issue or repository has been created.",
      continue: "To continue this draft, connect a provider that can open it.",
      handover: "Handover to the factory requires a reviewed specification and a confirmation step. This workspace cannot submit it yet.",
    },
    reason: {
      "read-only": "This action requires a contributor or owner role in every linked project.",
      "missing-revision": "The source has no verifiable revision. Reopen it when a revision is available.",
      "runner-trust": "The runner must trust your account before you can hand work over.",
      "history": "Hand over is unavailable for completed work.",
      "hold": "The factory has put this item on hold.",
      "incompatible": "The destination cannot open this kind of item.",
      "question-unavailable": "The current factory question could not be verified. Check the issue on GitHub.",
    },
    reference: "Source", destination: "Destination", factory: "Factory", comment: "Open question on GitHub",
    readOnly: "The factory could not verify the answer options or audience. Check the question on GitHub.", ready: "The destination accepts this reference.",
    detail: "The current details are shown below.", revision: "Revision", unavailable: "Show why this action is unavailable",
  },
  de: {
    group: "Aktionen zur Aufgabe", back: "Zurück zur Aufgabe", loading: "Aufgabe und Ziel werden geprüft…",
    stale: "Die Aufgabe oder die verfügbaren Aktionen haben sich geändert. Öffne die Aufgabe erneut, um den aktuellen Stand zu prüfen.",
    failed: "Die Aktion konnte nicht geprüft werden. Versuche es erneut oder kehre zur Aufgabe zurück.",
    label: { ask: "Fragen", new: "Neu", continue: "Fortsetzen", handover: "Übergeben" },
    missing: {
      ask: "Der Assistent ist nicht angebunden. Es wurden keine Daten gesendet.",
      new: "Für dieses Projekt ist kein Werkzeug zum Erstellen angebunden. Es wurde kein Issue oder Repository angelegt.",
      continue: "Zum Fortsetzen muss ein Dienst angebunden sein, der diesen Entwurf öffnen kann.",
      handover: "Die Übergabe an die Factory erfordert eine geprüfte Spezifikation und eine Bestätigung. In diesem Arbeitsbereich ist sie noch nicht möglich.",
    },
    reason: {
      "read-only": "Für diese Aktion benötigst du in jedem verknüpften Projekt die Rolle Mitwirkende oder Projektleitung.",
      "missing-revision": "Die Version der Quelle ist nicht prüfbar. Öffne die Aufgabe erneut, sobald eine Version vorliegt.",
      "runner-trust": "Für die Übergabe muss der Runner deinem Konto vertrauen.",
      "history": "Abgeschlossene Aufgaben können nicht übergeben werden.",
      "hold": "Die Factory hat diese Aufgabe angehalten.",
      "incompatible": "Das Ziel unterstützt diese Art von Aufgabe nicht.",
      "question-unavailable": "Die aktuelle Rückfrage ließ sich nicht verifizieren. Prüfe das Issue auf GitHub.",
    },
    reference: "Quelle", destination: "Ziel", factory: "Factory", comment: "Rückfrage auf GitHub öffnen",
    readOnly: "Die Factory konnte Optionen oder Leserkreis nicht prüfen. Sieh dir die Rückfrage auf GitHub an.", ready: "Das Ziel unterstützt diese Referenz.",
    detail: "Unten siehst du den aktuellen Stand.", revision: "Version", unavailable: "Grund für die fehlende Verfügbarkeit anzeigen",
  },
};

export const ACTION_JS = `
  const actionLabels = ${JSON.stringify(copy)};
  let actionText = actionLabels[lang];

  function actionResult(root, selection, result) {
    const { item } = selection;
    const { action, question } = result;
    const x = actionText;
    const toFactory = action.kind === "handover" && (action.eligible || action.reason === "unregistered");
    root.append(el("p", [x.reference, projects.get(action.project), ref(item)].join(" · ")));
    if (toFactory) root.append(el("p", [x.destination, x.factory, item.repo].join(" · ")));
    if (action.sourceRevision) root.append(el("code", x.revision + " · " + action.sourceRevision));
    if (!action.eligible) {
      root.append(el("p", x.reason[action.reason] || x.missing[action.kind]));
    } else if (action.target === "clarification") {
      const prefix = "https://github.com/" + item.repo + "/issues/" + item.number + "#issuecomment-";
      if (!question?.text || !question.comment.toLowerCase().startsWith(prefix.toLowerCase()) ||
          !/^[1-9][0-9]*$/.test(question.comment.slice(prefix.length))) {
        root.append(el("p", x.reason["question-unavailable"]));
        return;
      }
      const link = el("a", x.comment);
      link.href = question.comment;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      root.append(el("p", question.text, "action-question"), link);
      if (result.answer) replyPanel(root, selection, result);
      else root.append(el("p", item.actions.includes("answer") ? x.readOnly : t.cannotAnswer));
    } else if (action.target === "detail") {
      root.append(el("p", x.detail));
    } else if (action.target === "draft") {
      appendSource(root, item, true);
    } else {
      root.append(el("p", x.ready));
    }
  }

  ${ANSWER_JS}
  function cancelInspection() {
    forgetReply();
    ++generation;
    history.back();
  }

  function actionChanged() {
    history.replaceState({ scope, list:history.state?.list }, "");
    purge();
    detailMessage(actionText.stale, true);
  }

  function actionBar(card, selection, offers) {
    if (!offers?.length) return;
    if (!history.state?.inspect || replyDraft?.ref !== selection.ref) forgetReply();
    const bar = el("div", null, "item-actions"), preview = el("section", null, "action-preview");
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", actionText.group);
    preview.hidden = true;
    preview.id = "item-action";
    const buttons = new Map();
    for (const kind of ["continue", "ask", "new", "handover"]) {
      const offer = offers.find(a => a.kind === kind);
      if (!offer) continue;
      const button = el("button", actionText.label[kind]);
      button.type = "button";
      button.dataset.action = kind;
      button.dataset.available = String(offer.eligible);
      button.setAttribute("aria-label", actionText.label[kind]);
      button.setAttribute("aria-expanded", "false");
      button.setAttribute("aria-controls", preview.id);
      if (!offer.eligible) {
        button.title = actionText.unavailable;
        button.setAttribute("aria-description", actionText.unavailable);
      }
      button.addEventListener("click", () => {
        // Browser Back and Escape return to the item. The bookmark URL stays unchanged.
        const previous = history.state;
        const base = {scope, list:previous?.list};
        if (!previous?.inspect) {
          history.replaceState({...base, focus:kind, scroll:page.scrollTop}, "");
          history.pushState({...base, inspect:{kind, stamp:offer.stamp}}, "");
        } else history.replaceState({...base, inspect:{kind, stamp:offer.stamp}}, "");
        inspect(offer);
      });
      buttons.set(kind, button);
      bar.append(button);
    }
    card.append(bar, preview);

    async function inspect(offer) {
      const current = ++generation;
      const {kind, stamp} = offer;
      const x = actionText;
      for (const [key, button] of buttons) button.setAttribute("aria-expanded", String(key === kind));
      const heading = el("h2", x.label[kind]), cancel = el("button", x.back);
      heading.tabIndex = -1;
      cancel.type = "button";
      cancel.addEventListener("click", cancelInspection);
      const head = el("div", null, "action-head");
      head.append(heading, cancel);
      const body = el("div");
      body.setAttribute("role", "status");
      body.append(el("p", x.loading));
      preview.replaceChildren(head, body);
      preview.hidden = false;
      heading.focus({preventScroll:true});
      preview.scrollIntoView({block:"nearest"});
      try {
        const query = new URLSearchParams({revision, ref:selection.ref, kind, stamp, scope});
        const res = await fetch("/workspace/action?" + query, {
          cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(30000)
        });
        if (current !== generation) return;
        if (res.type === "opaqueredirect" || [401,403].includes(res.status)) return sessionGuard.restart();
        if (res.status === 409) { purge(); return location.reload(); }
        if (res.status === 404) { purge(); return detailMessage(t.gone, false); }
        if (res.status === 412) return actionChanged();
        if (!res.ok) throw new Error("Action unavailable");
        const result = await res.json();
        if (current !== generation) return;
        if (result.login !== login || result.revision !== revision) return sessionGuard.restart();
        const action = result.action;
        if (action?.principal !== login || action.kind !== kind || action.stamp !== stamp ||
            action.ref !== selection.ref || action.project !== selection.project ||
            action.sourceRevision !== selection.item.sourceRevision || (action.eligible && action.target !== offer.target))
          return actionChanged();
        body.replaceChildren();
        actionResult(body, selection, result);
        if (document.activeElement === heading) preview.scrollIntoView({block:"nearest"});
      } catch {
        if (current !== generation) return;
        const retry = el("button", t.retry);
        retry.type = "button";
        retry.addEventListener("click", () => inspect(offer));
        body.replaceChildren(el("p", x.failed), retry);
      }
    }
    return () => {
      const state = history.state;
      if (state?.inspect) {
        const offered = offers.find(a => a.kind === state.inspect.kind && a.stamp === state.inspect.stamp);
        if (offered) inspect(offered);
        else actionChanged();
      } else if (state?.focus && buttons.has(state.focus)) {
        page.scrollTop = state.scroll;
        buttons.get(state.focus).focus({preventScroll:true});
        history.replaceState({scope, list:state.list}, "");
      }
    };
  }
`;
