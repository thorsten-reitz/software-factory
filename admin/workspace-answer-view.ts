export const ANSWER_CSS = `
.reply-box { margin-top:.85rem; overflow-wrap:anywhere }
.reply-box fieldset { border:0; min-width:0; padding:0; margin:1rem 0 }
.reply-box legend,.reply-box label { font-size:.96rem; font-weight:600; padding:0 }
.reply-box label.choice { display:flex; gap:.5rem; padding:.7rem; font-weight:400; align-items:baseline;
  border-radius:.55rem; border:1px solid var(--line); background:var(--tile); margin-top:.45rem; cursor:pointer }
.reply-box .choice:has(:checked) { border-color:var(--accent); background:var(--sel) }
.reply-box input[type=radio] { accent-color:var(--accent); width:1rem; height:1rem; margin:0; flex:none }
.reply-box .choice strong { display:block; font-size:.85rem; color:var(--accent) }
.reply-box pre,.reply-box textarea { font:inherit; font-size:.95rem; line-height:1.5; white-space:pre-wrap;
  background:var(--tile); color:var(--fg); border:1px solid var(--line); border-radius:.55rem;
  box-sizing:border-box; margin:.5rem 0; width:100%; padding:.75rem; resize:vertical; overflow-wrap:anywhere }
.reply-box pre { font-family:ui-monospace,monospace }
.reply-box textarea { display:block; min-height:6rem }
.reply-box .reply-primary { background:var(--accent); color:var(--accentFg); border-color:var(--accent) }
.reply-box .reply-warning { color:var(--warnText); font-weight:600 }
.reply-box button:disabled { opacity:.7; cursor:progress }
.reply-buttons { display:flex; flex-wrap:wrap; gap:.4rem; margin-top:.7rem }
.reply-box [role=alert] { color:var(--failText) }
`;

const labels = {
  en: {
    audience: { PUBLIC: "Public on GitHub. Anyone can read your answer.", PRIVATE: "Private repository. People with repository access can read your answer.",
      INTERNAL: "Internal repository. Enterprise members and others with repository access can read your answer." },
    choose: "How would you like to answer?", recommended: "Factory recommendation", other: "Write my own answer",
    note: "Additional note (optional)", answer: "Your answer", limit: "characters", preview: "Preview answer",
    heading: "Exact GitHub comment", resume: "Posting this answer can resume factory work on this issue.",
    confirm: "Confirm and request posting", edit: "Edit", cancel: "Cancel", check: "Check status", link: "Open posted answer on GitHub",
    requested: "Requested. Waiting for the runner to verify and post your answer.",
    "requested:unsent": "Not sent yet. GitHub could not be reached or did not accept the comment. The runner keeps trying for a few hours.",
    unknown: "Unknown. The runner is checking GitHub for your answer and does not post it again.",
    "unknown:unconfirmed": "Unknown. The runner did not find your answer on GitHub and stopped looking. Ask an operator to check the issue and release the question.",
    posted: "Posted. The runner verified your comment on GitHub.",
    authority: "Refused. Access or runner trust changed, or the issue is on hold. Return to the item to check its status.",
    changed: "Refused. The question, options, target or audience changed. Return to the item and reopen it.",
    answered: "Refused. The runner already verified another answer to this question.",
    unsent: "Refused. Your answer could not be sent after several tries. Reopen the item to answer again, or ask an operator to check the GitHub access.",
    released: "Refused. An operator withdrew this answer and released the question. Reopen the item to see whether it is still open.",
    busy: "You already requested an answer for this question. Reopen the item to check its status.",
    blank: "Choose an option or enter an answer.", length: "Shorten the text to 2,000 characters or fewer.",
    option: "Select an available option.", failed: "Could not load the preview. Please try again.",
    uncertain: "Could not verify the request. Check its status before trying again.",
    sending: "Requesting publication…", loading: "Preparing preview…",
  },
  de: {
    audience: { PUBLIC: "Öffentlich auf GitHub. Alle können deine Antwort lesen.", PRIVATE: "Privates Repository. Personen mit Zugriff können deine Antwort lesen.",
      INTERNAL: "Internes Repository. Mitglieder des Unternehmens und weitere Zugriffsberechtigte können deine Antwort lesen." },
    choose: "Wie möchtest du antworten?", recommended: "Empfehlung der Factory", other: "Eigene Antwort schreiben",
    note: "Ergänzung (optional)", answer: "Deine Antwort", limit: "Zeichen", preview: "Antwort prüfen",
    heading: "Genauer GitHub-Kommentar", resume: "Diese Antwort kann die Arbeit der Factory am Issue fortsetzen.",
    confirm: "Bestätigen und Veröffentlichung anfordern", edit: "Bearbeiten", cancel: "Abbrechen", check: "Status prüfen", link: "Antwort auf GitHub öffnen",
    requested: "Angefordert. Der Runner prüft und veröffentlicht deine Antwort.",
    "requested:unsent": "Noch nicht gesendet. GitHub war nicht erreichbar oder hat den Kommentar nicht angenommen. Der Runner versucht es einige Stunden lang weiter.",
    unknown: "Unklar. Der Runner sucht deine Antwort auf GitHub und sendet sie nicht noch einmal.",
    "unknown:unconfirmed": "Unklar. Der Runner hat deine Antwort auf GitHub nicht gefunden und sucht nicht weiter. Bitte den Betrieb, das Issue zu prüfen und die Rückfrage wieder freizugeben.",
    posted: "Veröffentlicht. Der Runner hat deinen Kommentar auf GitHub geprüft.",
    authority: "Abgelehnt. Die Berechtigungen haben sich geändert oder das Issue wurde angehalten. Prüfe den Stand in der Aufgabe.",
    changed: "Abgelehnt. Rückfrage, Optionen, Ziel oder Leserkreis haben sich geändert. Öffne die Aufgabe erneut.",
    answered: "Abgelehnt. Der Runner hat bereits eine andere Antwort auf diese Rückfrage bestätigt.",
    unsent: "Abgelehnt. Deine Antwort ließ sich auch nach mehreren Versuchen nicht senden. Öffne die Aufgabe erneut und antworte noch einmal, oder bitte den Betrieb, den GitHub-Zugang zu prüfen.",
    released: "Abgelehnt. Der Betrieb hat diese Antwort zurückgezogen und die Rückfrage wieder freigegeben. Öffne die Aufgabe erneut und prüfe, ob sie noch offen ist.",
    busy: "Du hast bereits eine Antwort angefordert. Öffne die Aufgabe erneut, um den Stand zu prüfen.",
    blank: "Wähle eine Option oder gib eine Antwort ein.", length: "Kürze den Text auf höchstens 2.000 Zeichen.",
    option: "Wähle eine verfügbare Option.", failed: "Die Vorschau konnte nicht geladen werden. Versuche es erneut.",
    uncertain: "Die Anfrage ließ sich nicht prüfen. Prüfe den Status vor einem neuen Versuch.",
    sending: "Veröffentlichung wird angefordert…", loading: "Vorschau wird vorbereitet…",
  },
};

export const ANSWER_JS = `
  let replyDraft;
  const forgetReply = () => { replyDraft = undefined; };
  window.addEventListener("session-ended", forgetReply);
  window.addEventListener("session-unavailable", forgetReply);
  window.addEventListener("popstate", forgetReply);

  function replyPanel(root, selection, result) {
    const x = ${JSON.stringify(labels)}[lang];
    const { answer, action } = result, { item } = selection;
    const current = generation;
    const active = () => current === generation && !sessionGuard.closed;
    const box = el("div", null, "reply-box");
    root.append(box);
    const button = (label, fn, primary = false) => {
      const b = el("button", label, primary ? "reply-primary" : "");
      b.type = "button";
      b.addEventListener("click", () => { if (active() && !b.disabled) fn(); });
      return b;
    };
    const show = message => {
      const p = el("p", message);
      p.tabIndex = -1;
      box.replaceChildren(p);
      p.focus();
    };
    const status = async (receipt, poll = true) => {
      if (!active()) return;
      const {id, slot} = receipt;
      const state = receipt.status;
      const message = state === "refused" ? x[receipt.reason] : x[state + ":" + receipt.reason] || x[state];
      box.replaceChildren(el("p", message || x.uncertain), el("code", id));
      if (state === "refused") return;
      if (state === "posted") {
        const prefix = "https://github.com/" + item.repo + "/issues/" + item.number + "#issuecomment-";
        const url = receipt.url;
        if (typeof url !== "string" || !url.toLowerCase().startsWith(prefix.toLowerCase()) ||
            !/^[1-9][0-9]*$/.test(url.slice(prefix.length))) return show(x.uncertain);
        const a = el("a", x.link);
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        box.append(a);
        return;
      }
      let timer;
      const check = button(x.check, refresh);
      box.append(check);
      if (poll) timer = setTimeout(refresh, state === "requested" ? 5000 : 30000);
      async function refresh() {
        if (!active() || check.disabled) return;
        clearTimeout(timer);
        check.disabled = true;
        try {
          const query = new URLSearchParams({id, slot, revision, scope});
          const res = await fetch("/workspace/answer/status?" + query, {
            cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(15000)
          });
          if (!active()) return;
          if (res.type === "opaqueredirect" || [401,403].includes(res.status)) return sessionGuard.restart();
          if (!res.ok) throw new Error();
          const data = await res.json();
          if (!active()) return;
          if (data.login !== login || data.revision !== revision) return sessionGuard.restart();
          if (data.receipt.id !== id || data.receipt.slot !== slot) throw new Error();
          status(data.receipt);
        } catch { if (active()) status({id, slot}, false); }
      }
    };
    if (answer.busy) return box.append(el("p", x.busy));
    if (answer.receipt) return status(answer.receipt);
    const target = () => el("p", ref(item) + " · " + x.audience[answer.visibility]);
    if (replyDraft?.ticket !== answer.ticket || replyDraft?.ref !== selection.ref)
      replyDraft = { ticket:answer.ticket, ref:selection.ref, option:"", text:"" };
    const draft = replyDraft;
    let busy = false;
    function edit(focus = false) {
      const fields = el("fieldset"), legend = el("legend", x.choose);
      const note = el("label", draft.option ? x.note : x.answer);
      const input = el("textarea"), count = el("span"), error = el("p");
      error.setAttribute("role", "alert");
      input.id = "workspace-answer";
      input.autocomplete = "off";
      input.setAttribute("aria-describedby", "reply-count");
      input.value = draft.text;
      count.id = "reply-count";
      note.setAttribute("for", input.id);
      fields.append(legend);
      const update = () => {
        error.textContent = "";
        draft.text = input.value;
        count.textContent = draft.text.trim().length + " / " + (lang === "de" ? "2.000" : "2,000") + " " + x.limit;
        note.textContent = draft.option ? x.note : x.answer;
      };
      if (answer.options.length) {
        for (const [i, text] of [...answer.options, x.other].entries()) {
          const letter = i < answer.options.length ? "ABCD"[i] : "";
          const label = el("label", null, "choice"), radio = el("input");
          radio.type = "radio";
          radio.name = "answer-choice";
          radio.value = letter;
          radio.checked = draft.option === letter;
          radio.addEventListener("change", () => { draft.option = letter; update(); });
          const name = el("span", letter ? letter + " · " + text : text);
          if (answer.recommend === i + 1) name.append(el("strong", x.recommended));
          label.append(radio, name);
          fields.append(label);
        }
      }
      input.addEventListener("input", update);
      update();
      const preview = button(x.preview, async () => {
        if (draft.text.trim().length > 2000 || (!draft.option && !draft.text.trim())) {
          error.textContent = draft.text.trim().length > 2000 ? x.length : x.blank;
          input.focus();
          return;
        }
        fields.disabled = input.disabled = preview.disabled = true;
        preview.textContent = x.loading;
        const response = await send();
        if (response?.body) return review(response);
        if (!active()) return;
        error.textContent = x[response?.error] || x.failed;
        fields.disabled = input.disabled = preview.disabled = false;
        preview.textContent = x.preview;
      }, true);
      const buttons = el("div", null, "reply-buttons");
      buttons.append(preview);
      box.replaceChildren(target());
      if (answer.options.length) box.append(fields);
      box.append(note, input, count, error, buttons);
      if (focus) input.focus();
    }
    function review(response) {
      const heading = el("h3", x.heading);
      heading.tabIndex = -1;
      const controls = el("div", null, "reply-buttons");
      const confirm = button(x.confirm, async () => {
        if (busy) return;
        for (const child of controls.children) child.disabled = true;
        confirm.textContent = x.sending;
        const sent = await send(response);
        if (!active()) return;
        forgetReply();
        if (sent?.error) return show(x[sent.error] || x.changed);
        status(sent?.receipt || {id:response.id, slot:response.slot});
      }, true);
      controls.append(confirm, button(x.edit, () => edit(true)), button(x.cancel, () => {
        forgetReply();
        cancelInspection();
      }));
      box.replaceChildren(heading, target(), el("pre", response.body), el("p", x.resume, "reply-warning"), controls);
      heading.focus();
    }
    async function send(preview) {
      if (busy || !active()) return;
      busy = true;
      const body = { ...draft, stamp:action.stamp, revision, scope };
      if (preview) Object.assign(body, { id:preview.id, proof:preview.proof });
      try {
        const res = await fetch("/workspace/answer/" + (preview ? "confirm" : "preview"), {
          method:"POST", headers:{"content-type":"application/json", "x-csrf-token":answer.token},
          body:JSON.stringify(body), cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(30000)
        });
        if (!active()) return;
        if (res.type === "opaqueredirect" || res.status === 401) return sessionGuard.restart();
        if ([403,404,412].includes(res.status)) return actionChanged();
        const data = await res.json();
        if (!active()) return;
        if ([400,409].includes(res.status)) {
          if (res.status === 409 && data.error !== "busy") return actionChanged();
          return {error:data.error};
        }
        if (!res.ok) return;
        if (data.login !== login || data.revision !== revision) return sessionGuard.restart();
        if (preview && (data.receipt?.id !== preview.id || data.receipt.slot !== preview.slot)) return;
        return data;
      } catch { return; }
      finally { busy = false; }
    }
    edit();
  }
`;
