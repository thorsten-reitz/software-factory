import { RUN_CSS, RUN_JS } from "./workspace-run-view.ts";
import { CONTINUATION_CSS, CONTINUATION_JS } from "./workspace-continuation-view.ts";
import { ROUTE_JS } from "./workspace-route-view.ts";
import { conversationLabels, CONVERSATION_CSS, CONVERSATION_JS } from "./workspace-conversation-view.ts";
import { recoveryLabels, RECOVERY_JS } from "./workspace-recovery-view.ts";

// The Workbench owns the document and its save queue. This panel can only
// request changes to a confirmed version and inspect the host's projection.
const labels = {
  en: {
    empty: "Save the document to ask about a selection or suggest changes.",
    preview: "Local preview", locked: "Local preview unavailable",
    scope: "Authorised readers of this work item can see these messages. The preview calls no model.",
    full: "This conversation is full. You can still review existing changes and edit the document.",
    behaviour: "Choose “Ask” to quote the selection or “Suggest edits” to preview the first and last words in bold. You decide which changes to keep.",
    prompt: "Question or instruction", select: "Select up to 16,000 characters in the saved document.",
    selection: "Selected characters", ask: "Ask", edit: "Suggest edits", discard: "Discard message",
    loading: "Checking the conversation…", saving: "Checking your request…", refresh: "Refresh conversation",
    retry: "Try again", failed: "Could not check this conversation.", uncertain: "Request unconfirmed. Try again to check the same request.",
    saved: "Request confirmed.", replayed: "Already saved. Showing the latest conversation.", invalid: "Request declined. Check the selection and try again.",
    changed: "The document or context changed. Review the current version before continuing.",
    stale: "This proposal no longer matches the document or its sources.",
    staleSources: "Check the document and its pinned sources before continuing.",
    dirty: "Save the document and context or resolve pending changes before continuing.",
    readonly: "Read only. Changes are unavailable for this item.", none: "No messages yet.",
    history: "Conversation", refreshed: "Conversation updated.", version: "Version", range: "Original characters", citations: "Sources", author: "By",
    change: "Change", before: "Before", after: "Proposed", accept: "Accept", reject: "Reject",
    undo: "Undo", cancel: "Cancel remaining changes", pending: "Pending", accepted: "Accepted",
    rejected: "Rejected", undone: "Undone", cancelled: "Cancelled",
  },
  de: {
    empty: "Speichere das Dokument, um eine Frage zu einer Auswahl zu stellen oder Änderungen vorzuschlagen.",
    preview: "Lokale Vorschau", locked: "Lokale Vorschau nicht verfügbar",
    scope: "Wer diese Aufgabe lesen darf, kann die Nachrichten sehen. Die Vorschau ruft kein KI-Modell auf.",
    full: "Diese Unterhaltung ist voll. Du kannst vorhandene Vorschläge weiter prüfen und das Dokument bearbeiten.",
    behaviour: "Mit „Fragen“ erhältst du ein Zitat der Auswahl. „Änderungen vorschlagen“ zeigt das erste und letzte Wort in Fettschrift. Du entscheidest über jede Änderung.",
    prompt: "Frage oder Anweisung", select: "Markiere bis zu 16.000 Zeichen im gespeicherten Dokument.",
    selection: "Ausgewählte Zeichen", ask: "Fragen", edit: "Änderungen vorschlagen", discard: "Nachricht verwerfen",
    loading: "Unterhaltung wird geprüft…", saving: "Anfrage wird geprüft…", refresh: "Unterhaltung aktualisieren",
    retry: "Erneut versuchen", failed: "Unterhaltung konnte nicht geprüft werden.", uncertain: "Anfrage unbestätigt. Prüfe dieselbe Anfrage erneut.",
    saved: "Anfrage bestätigt.", replayed: "Bereits gespeichert. Die aktuelle Unterhaltung wird angezeigt.",
    invalid: "Anfrage abgelehnt. Prüfe die Auswahl und versuche es erneut.",
    changed: "Dokument oder Kontext geändert. Prüfe die aktuelle Version, bevor du fortfährst.",
    stale: "Dieser Vorschlag passt nicht mehr zum Dokument oder zu seinen Quellen.",
    staleSources: "Prüfe zuerst das Dokument und die gebundenen Quellen.",
    dirty: "Speichere Dokument und Kontext oder kläre ausstehende Änderungen, bevor du fortfährst.",
    readonly: "Schreibgeschützt. Änderungen sind für diese Aufgabe nicht verfügbar.", none: "Noch keine Nachrichten.",
    history: "Unterhaltung", refreshed: "Unterhaltung aktualisiert.", version: "Version", range: "Ursprüngliche Zeichen", citations: "Quellen", author: "Von",
    change: "Änderung", before: "Bisher", after: "Vorschlag", accept: "Annehmen", reject: "Ablehnen",
    undo: "Rückgängig", cancel: "Übrige Änderungen abbrechen", pending: "Offen", accepted: "Angenommen",
    rejected: "Abgelehnt", undone: "Rückgängig gemacht", cancelled: "Abgebrochen",
  },
};

export const ASSISTANT_CSS = `
${RUN_CSS}
${CONTINUATION_CSS}
${CONVERSATION_CSS}
.workbench-assistant { overflow-wrap:anywhere }
.workbench-assistant .assistant-routes p { color:var(--fg); margin:.5rem 0 }
.workbench-assistant :is(label,h2,h3,h4) { display:block; margin:.85rem 0 .35rem; font-size:.95rem; line-height:1.45; font-weight:650 }
.workbench-assistant .assistant-prompt { height:6.5rem; padding:.6rem; font:inherit; margin-bottom:.3rem }
.workbench-assistant .assistant-actions { display:flex; flex-wrap:wrap; gap:.45rem; margin-top:.55rem }
.workbench-assistant .workbench-button { font-size:.875rem; padding:.5rem .65rem }
.workbench-assistant :is(.assistant-ask,.assistant-accept):enabled { background:var(--accent); color:var(--accentFg) }
.workbench-assistant .assistant-turn { padding:.7rem; margin:.65rem 0 0; background:var(--tile); border:1px solid var(--line); border-radius:.6rem }
.workbench-assistant .assistant-turn h3 { margin-top:0 }
.workbench-assistant :is(.assistant-message,.assistant-answer,ins,del) { display:block; white-space:pre-wrap; color:var(--fg); margin-top:.5rem; font-size:.9375rem }
.workbench-assistant :is(.assistant-answer,ins,del) { padding-inline-start:.5rem; border-inline-start:.2rem solid var(--accent) }
.workbench-assistant :is(ins,del) { background:var(--soft); padding:.5rem; margin:.25rem 0 .5rem; font:.875rem/1.5 ui-monospace,monospace }
.workbench-assistant del { border-color:var(--muted) }
.workbench-assistant .assistant-hunk { border-top:1px solid var(--line); margin-top:.75rem }
.workbench-assistant :is(small,dt,dd,.assistant-status) { display:block; margin-top:.4rem; color:var(--muted); font-size:.875rem }
.workbench-assistant :is(.assistant-warning,.assistant-status[data-state=error],.assistant-status[data-state=stale]) { color:var(--warnText); font-weight:600 }
.workbench-assistant .assistant-status:empty { margin:0 }
`;

export const ASSISTANT_JS = `
  ${ROUTE_JS}
  ${RUN_JS}
  ${CONTINUATION_JS}
  function assistantPanel({panel, selection, editor, connections, live, draft, documentState, clean, reconcile}) {
    const x = {...${JSON.stringify(labels)}[lang], ...${JSON.stringify(conversationLabels)}[lang],
      ...${JSON.stringify(recoveryLabels)}[lang]};
    const {ref, project} = selection;
    // Unconfirmed prompts and exact retry requests live in this tab only.
    const local = draft.assistantInput ??= {};
    local.prompts ??= {};
    local.replies ??= {};
    draft.dirtyAssistant = () => !!(local.pending || Object.values(local.prompts).some(Boolean) ||
      Object.values(local.replies).some(Boolean));
    const first = el("p", x.empty), content = el("div");
    const status = el("div", null, "assistant-status");
    status.tabIndex = -1;
    status.setAttribute("role", "status");
    const thread = el("div");
    const progress = el("div", null, "assistant-progress");
    progress.setAttribute("role", "status");
    const recovery = el("div", null, "assistant-recovery");
    let recoveryKey, updateRecovery;
    const routes = el("div", null, "assistant-routes");
    routes.setAttribute("role", "status");
    panel.append(routes);
    const shared = {panel, selection, editor, connections, documentState, live, clean:() => clean() && !local.pending};
    const syncContinuation = continuationPanel(shared);
    const syncRun = runPanel({
      ...shared,
      onProposal(focus) {
        // Fetch the confirmed proposal through the conversation boundary.
        // Never replace a pending conversation write with a background read.
        if (busy) refreshNeeded = true;
        else if (!local.pending) request(null, focus);
      }
    });
    panel.append(first, content, status, progress, recovery, thread);
    let sequence = 0, busy = false, version, data, updateControls, refreshNeeded = false, timer, submitted, inFlight, picked;
    const visible = () => live() && panel.open && documentState()?.assistant;
    const current = () => data && data.version === documentState()?.document.version &&
      data.sourceRevision === documentState()?.sourceRevision;
    const permitted = () => visible() && !busy && !local.pending && current() && data.editable &&
      data.token && !data.stale && documentState().editable && clean();
    function button(key, action, label) {
      const node = el("button", x[key], "workbench-button assistant-" + key);
      node.type = "button";
      if (label) node.setAttribute("aria-label", x[key] + " · " + label);
      node.addEventListener("click", action);
      return node;
    }
    function row(...buttons) {
      const controls = el("div", null, "assistant-actions");
      controls.append(...buttons);
      return controls;
    }
    function state(mode, text = "") {
      status.dataset.state = mode;
      status.textContent = text;
      if (document.activeElement === status) status.scrollIntoView({block:"nearest"});
    }
    function reset() {
      clearTimeout(timer);
      data = updateControls = undefined;
      routes.replaceChildren();
      content.replaceChildren();
      thread.replaceChildren();
      status.replaceChildren();
      progress.replaceChildren();
      recovery.replaceChildren();
      recoveryKey = updateRecovery = undefined;
    }
    ${RECOVERY_JS}
    ${CONVERSATION_JS}
    function send(command, conversation = false, offer, personal = false) {
      if (!permitted()) return;
      const body = {...command, requestId:crypto.randomUUID(), base:data.base, version:data.version};
      if (conversation) {
        submitted = body.requestId;
        clearModelChoice();
      }
      local.pending = {conversation, offer, mode:local.mode, token:conversation ? data.live.token : data.token, body};
      syncContinuation();
      syncRun();
      request(personal ? {...local.pending, personal:true} : local.pending, true);
    }
    function collectAnswer(source) {
      request({conversation:true, token:source.token, body:{action:"collect",requestId:source.pending.requestId}});
    }
    function show(inspect) {
      const view = data, decisions = [], updates = [];
      const writable = data.editable && data.token && !data.stale && documentState().editable && current();
      const collect = progressView(data.live,inspect);
      if (collect) decisions.push(collect);
      if (data.routes) {
        for (const service of ["assistance", "engineering"])
          routes.append(el("p", routeText(lang, service, data.routes[service]), "assistant-" + service));
      }
      const preview = el("strong", data.routes?.local === false ? x.locked : x.preview, "assistant-preview");
      const audience = el("p", x.scope);
      preview.id = "assistant-preview";
      audience.id = "assistant-audience";
      const behaviour = el("p", x.behaviour, "assistant-behaviour");
      behaviour.id = "assistant-behaviour";
      const prompt = el("textarea", null, "assistant-prompt");
      const mode = modeControls(data.live, preview, audience, behaviour, prompt);
      if (!mode) {
        local.mode = "local";
        content.append(preview, audience);
      }
      const blocked = el("p", x.dirty, "assistant-warning");
      content.append(blocked);
      const label = el("label", x.prompt);
      prompt.id = label.htmlFor = "assistant-prompt";
      prompt.maxLength = 4000;
      prompt.spellcheck = false;
      prompt.autocomplete = "off";
      prompt.value = local.prompts[local.mode] || "";
      const range = el("small", null, "assistant-selection");
      range.id = "assistant-selection";
      prompt.setAttribute("aria-describedby", [preview.id, audience.id, behaviour.id, range.id].join(" "));
      const submit = action => {
        if (data !== view) return;
        const start = editor.selectionStart, end = editor.selectionEnd;
        const selection = editor.value.slice(start, end);
        if (!prompt.value.trim() || !selection.trim() || end - start > 16000) return;
        if (mode?.enabled() && mode.blocked(action)) return updateControls();
        const conversation = mode?.enabled();
        send({action, prompt:prompt.value, start, end, selection, lang}, conversation, conversation && mode.offer(),
          conversation && mode.personal());
      };
      const ask = button("ask", () => submit("ask")), edit = button("edit", () => submit("edit"));
      const discard = button("discard", () => {
        prompt.value = local.prompts[local.mode] = "";
        updateControls();
        prompt.focus();
      });
      const required = el("small", x.promptRequired);
      if (data.full) content.append(el("p", x.full));
      if (writable && !data.full || Object.values(local.prompts).some(Boolean)) {
        prompt.readOnly = !writable || data.full;
        content.append(behaviour, label, prompt, range, required);
        if (mode) content.append(mode.permission);
        content.append(row(ask, edit, discard));
        prompt.addEventListener("input", () => {
          local.prompts[local.mode] = prompt.value;
          updateControls();
        });
        otherDrafts(updates);
      }
      if (!writable && !data.stale && current()) content.append(el("p", x.readonly));
      projectDefaultControls(updates);
      content.append(row(button("refresh", () => request(null, true))));
      thread.append(el("h2", x.history));
      if (!data.turns.length) thread.append(el("p", x.none));
      const by = item => x.author + " @" + item.author + " · " + new Date(item.at).toLocaleString(lang);
      for (const turn of [...data.turns].reverse()) {
        const article = el("article", null, "assistant-turn");
        const stale = turn.stale || !current() || data.stale;
        article.dataset.state = stale ? "stale" : turn.cancelled ? "cancelled" : "current";
        const original = x.range + " " + (turn.start + 1) + "–" + turn.end;
        article.append(el("h3", x[turn.action] + " · " + x.version + " " + turn.version),
          el("small", by(turn)), el("small", original, "assistant-range"), el("p", turn.prompt, "assistant-message"),
          el("p", turn.answer, "assistant-answer"));
        if (turn.live) reviewLiveTurn(article, turn, by, stale, writable, inspect, updates);
        const citations = el("dl");
        citations.append(el("dt", x.citations), el("dd", turn.sourceRevision));
        for (const source of turn.citations)
          citations.append(el("dd", source.repo + "#" + source.number + " · " + source.sourceRevision));
        article.append(citations);
        if (stale && turn.action === "edit") article.append(el("p", x.stale, "assistant-warning"));
        const action = (name, hunk, label) => {
          const control = button(name, () => {
            if (data === view) send({action:name, turn:turn.id, hunk});
          }, [label, original].filter(Boolean).join(" · "));
          decisions.push(control);
          return control;
        };
        for (const [index, h] of turn.hunks.entries()) {
          const change = el("section", null, "assistant-hunk");
          change.dataset.state = h.state;
          const title = x.change + " " + (index + 1);
          change.append(el("h4", title + " · " + x[h.state]));
          if (turn.live) change.append(el("small", x.attribution + " · " + provider(turn.live)));
          if (h.author) change.append(el("small", by(h) + " · " + x.version + " " + h.version));
          if (!stale) {
            change.append(el("small", x.before), el("del", h.before, "assistant-before"),
              el("small", x.after), el("ins", h.after, "assistant-after"));
            if (writable && h.state === "pending")
              change.append(row(action("accept", index, title), action("reject", index, title)));
            if (writable && h.state === "accepted") change.append(row(action("undo", index, title)));
          }
          article.append(change);
        }
        if (writable && !stale && turn.hunks.some(h => h.state === "pending"))
          article.append(row(action("cancel")));
        thread.append(article);
      }
      updateControls = () => {
        const allowed = permitted();
        const length = editor.selectionEnd - editor.selectionStart;
        const selection = length > 0 && length <= 16000 && editor.value.slice(editor.selectionStart, editor.selectionEnd);
        const selected = selection && selection.trim();
        mode?.update(selected && selection);
        const hint = selected ? x.selection + " · " + length : x.select;
        if (range.textContent !== hint) range.textContent = hint;
        blocked.hidden = !writable || clean();
        required.hidden = !!prompt.value.trim();
        const disabled = !!data.full || !allowed || !selected || !prompt.value.trim();
        ask.disabled = disabled || !!(mode?.enabled() && mode.blocked("ask"));
        edit.disabled = disabled || !!(mode?.enabled() && mode.blocked("edit"));
        edit.hidden = !!mode?.hideEdits();
        discard.hidden = !prompt.value;
        for (const control of decisions) control.disabled = !allowed;
        for (const update of updates) update();
        updateRecovery?.();
      };
      updateControls();
      inspect?.target?.focus();
    }

    async function request(change, interacted = false, notice, inspect, poll = false, saved = false) {
      if (!visible()) return;
      const serial = ++sequence;
      const active = () => serial === sequence && visible();
      // An autosave of the document refreshes this panel while the reader may
      // already be typing here. Keep the fields until the reply can replace them.
      // Changed sources or access still clear the panel at once.
      const background = poll || saved && !!data;
      let restore;
      clearTimeout(timer);
      if (background && !poll) {
        busy = true;
        version = documentState().document.version;
        updateControls?.();
      }
      if (!background) {
        if (!interacted) restore = preserveControl();
        busy = true;
        version = documentState().document.version;
        reset();
        state(change ? "saving" : "loading", change?.control ? x.checkingControl : change?.conversation && change.body.action !== "collect"
          ? x.connecting : change ? x.saving : x.loading);
        if (interacted) status.focus();
      }
      try {
        const options = {cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(30000)};
        if (change) Object.assign(options, {method:"POST", body:JSON.stringify(change.body),
          headers:{"content-type":"application/json", "x-csrf-token":change.token,
            ...(change.offer && {"x-workbench-offer":change.offer}),
            ...(change.personal && {"x-workbench-personal":change.body.requestId})}});
        const path = change?.conversation ? "/workspace/conversation?" : "/workspace/assistant?";
        const params = new URLSearchParams({revision, ref, scope});
        if (poll) params.set("progress", String(data?.live?.pending?.cursor || 0));
        const response = await fetch(path + params, options);
        if (!active()) return;
        if (response.type === "opaqueredirect" || [401,403,409].includes(response.status)) {
          reset();
          return sessionGuard.restart();
        }
        if (response.status === 404) {
          // A missing source can make the conversation unavailable without
          // revoking access to the draft. Only the document check can tell.
          local.pending = submitted = inFlight = undefined;
          local.prompts = {};
          local.replies = {};
          await reconcile(active);
          throw new Error();
        }
        if (change && [400,422].includes(response.status)) {
          const code = response.status === 422 ? (await response.json().catch(() => ({})))?.error : undefined;
          if (!active()) return;
          local.pending = submitted = undefined;
          return request(null, true, ["credential-content","scanner"].includes(code) ? explain(code) : x.invalid);
        }
        if (!response.ok && response.status !== 412) throw new Error();
        const next = await response.json();
        if (!active()) return;
        if (!Array.isArray(next.turns) || (response.status === 412 && !next.conflict)) throw new Error();
        if (next.login !== login || next.revision !== revision || next.project !== project || next.ref !== ref) {
          reset();
          return sessionGuard.restart();
        }
        if (!await currentWorkspaceScope(active)) {
          if (active()) reset();
          return;
        }
        if (!active()) return;
        const pending = next.live?.pending;
        // Confirm the exact prompt even after a lost POST reply. Refusal
        // keeps it editable and a newly typed follow-up is never cleared.
        const sent = local.pending;
        if (sent?.conversation && !next.conflict && pending?.requestId === sent.body.requestId &&
            ["queued","running","review","ready"].includes(pending.status) && sent.body.prompt === local.prompts[sent.mode]) {
          inFlight = sent;
          delete local.prompts[sent.mode];
        }
        if (inFlight) {
          const {mode, body} = inFlight;
          // A queued send can fail later. Restore only its own words into
          // the private field, never over an edited or discarded follow-up.
          const same = pending?.requestId === body.requestId && next.base === body.base && next.live.mode === mode;
          if (same && pending.status === "refused" && !Object.hasOwn(local.prompts, mode))
            local.prompts[mode] = body.prompt;
          if (!same || !["queued","running","review"].includes(pending.status)) inFlight = undefined;
        }
        // A progress read can only finish a request explicitly made in this
        // instance. A restored tab can inspect it and choose to collect.
        if (pending?.status === "ready" && next.live.token && submitted && submitted === pending.requestId &&
            !next.conflict && !next.stale && clean() && documentState().document.version === next.version) {
          local.pending = submitted = undefined;
          return collectAnswer(next.live);
        }
        // Leave keyboard focus, selections and draft replies alone while the
        // same scoped request is in flight. Replace any revoked view in full.
        const watch = () => {
          if (watching(pending?.status))
            timer = setTimeout(() => { if (active()) request(null, false, null, null, true); }, pending.cursor ? 0 : 1000);
        };
        if (poll && data && watching(pending?.status) && data.live?.pending?.requestId === pending.requestId &&
            next.base === data.base && next.editable === data.editable && !next.stale && current() &&
            next.live.token === data.live.token && next.turns.length === data.turns.length &&
            JSON.stringify(next.live.sources) === JSON.stringify(data.live.sources)) {
          if (JSON.stringify(pending) !== JSON.stringify(data.live.pending) ||
              JSON.stringify(next.live.remaining) !== JSON.stringify(data.live.remaining)) {
            data.live.pending = pending;
            data.live.remaining = next.live.remaining;
            progressView(data.live);
            updateControls();
          }
          watch();
          return;
        }
        if (background) {
          restore = preserveControl();
          busy = true;
          reset();
        }
        if (next.version !== documentState().document.version) {
          const turn = change && !next.conflict && next.turns.find(turn => turn.id === change.body.turn);
          await reconcile(active, turn);
          if (!active()) return;
        }
        // Repainting a tab must never trigger another write. Retry only the
        // exact request, including after a successful but lost acceptance.
        if (!change && local.pending && !local.pending.conversation) throw new Error();
        if (change && !change.conversation && !next.conflict && change.body.prompt &&
            change.body.prompt === local.prompts[change.mode]) delete local.prompts[change.mode];
        local.pending = undefined;
        if (!watching(pending?.status)) submitted = undefined;
        for (const id of Object.keys(local.replies))
          if (!next.turns.some(turn => turn.id === id && turn.live?.question && !turn.live.decision))
            delete local.replies[id];
        busy = false;
        version = documentState().document.version;
        data = next;
        syncContinuation();
        syncRun();
        if (refreshNeeded) {
          refreshNeeded = false;
          return request();
        }
        show(inspect);
        restore?.();
        watch();
        if (next.conflict || !current()) state("stale", x.changed);
        else if (next.stale) state("stale", x.staleSources);
        else if (notice) state("error", notice);
        else if (change?.conversation && pending) state(pending.status);
        else if (change?.body.action === "collect") state("saved", x.collected);
        else if (change) state("saved", next.replayed ? x.replayed : x.saved);
        else state("ready", interacted ? x.refreshed : "");
      } catch {
        if (!active()) return;
        busy = false;
        reset();
        submitted = undefined;
        // A transport failure is not permission to repeat a provider send.
        // Recheck the journal through a read, even if the POST reply was lost.
        const readOnly = local.pending?.conversation || change?.conversation || poll;
        state("error", readOnly ? x.uncertainLive : local.pending ? x.uncertain : x.failed);
        status.append(row(button("retry", () => request(readOnly ? null : local.pending, true))));
      }
    }

    function sync() {
      first.hidden = !documentState() || !!documentState().assistant;
      syncContinuation();
      syncRun();
      if (!visible()) return;
      if (!busy && version !== documentState().document.version) return request(null, false, null, null, false, true);
      updateControls?.();
    }
    for (const event of ["select", "selectionchange"]) editor.addEventListener(event, () => updateControls?.());
    for (const event of ["input", "click"]) connections.addEventListener(event, () => updateControls?.());
    connections.addEventListener("workbench-layout", () => {
      if (!visible()) return;
      if (busy) refreshNeeded = true;
      else request();
    });
    panel.addEventListener("toggle", () => {
      if (panel.open) sync();
      else {
        ++sequence;
        submitted = undefined;
        busy = refreshNeeded = false;
        version = undefined;
        reset();
      }
    });
    return sync;
  }
`;
