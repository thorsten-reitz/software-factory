// Embedded only in a project delivery. A fragment remembers a scoped
// selection, never the underlying runner ID or any rows from a response.
const labels = {
  en: {
    title: "Session history", loading: "Checking session history.", loadingDetail: "Checking attempts.",
    refresh: "Refresh", unavailable: "Could not check session history.", retry: "Try again",
    stale: "The delivery changed. Reload its current plan.", missing: "This selection is unavailable.",
    partial: "Some history could not be verified. Only confirmed records are shown.",
    unknown: "Totals unconfirmed", empty: "No retained sessions for the linked issues.",
    open: "Open issue", session: "Session", sessions: ["session", "sessions"], attempts: ["attempt", "attempts"],
    retryOf: "Retry of session", view: "View original", resume: "Resume", first: "Initial attempt",
    check: "Check", build: "Build", accept: "Acceptance", completed: "Completed", interrupted: "Interrupted",
    active: "Active", paused: "Paused", failed: "Failed", stopped: "Stopped", running: "Running",
  },
  de: {
    title: "Sitzungsverlauf", loading: "Sitzungsverlauf wird geprüft.", loadingDetail: "Versuche werden geprüft.",
    refresh: "Aktualisieren", unavailable: "Der Sitzungsverlauf konnte nicht geprüft werden.", retry: "Erneut versuchen",
    stale: "Die Lieferung hat sich geändert. Lade den aktuellen Plan.", missing: "Diese Auswahl ist nicht verfügbar.",
    partial: "Ein Teil des Verlaufs konnte nicht geprüft werden. Nur bestätigte Einträge sind sichtbar.",
    unknown: "Gesamtzahlen unbestätigt", empty: "Für die verknüpften Issues sind keine Sitzungen gespeichert.",
    open: "Issue öffnen", session: "Sitzung", sessions: ["Sitzung", "Sitzungen"], attempts: ["Versuch", "Versuche"],
    retryOf: "Retry von Sitzung", view: "Original anzeigen", resume: "Resume", first: "Erster Versuch",
    check: "Prüfung", build: "Build", accept: "Abnahme", completed: "Abgeschlossen", interrupted: "Unterbrochen",
    active: "Aktiv", paused: "Pausiert", failed: "Fehlgeschlagen", stopped: "Gestoppt", running: "Läuft",
  },
};

export const SESSION_VIEW_JS = `
  function clearSessionSelection() {
    if (!location.hash.startsWith("#sessions")) return;
    const url = new URL(location.href);
    url.hash = "";
    history.replaceState(null, "", url);
  }

  function sessionPanel(project, delivery) {
    const t = ${JSON.stringify(labels)}[lang];
    const panel = el("details", null, "delivery-sessions");
    panel.name = "delivery-work";
    const summary = el("summary", t.title);
    const status = el("div", null, "session-status"), body = el("div");
    status.setAttribute("role", "status");
    status.tabIndex = -1;
    panel.append(summary, status, body);
    const amount = (count, words) => count + " " + words[count === 1 ? 0 : 1];
    function totals({sessionCount, attemptCount}) {
      if (sessionCount == null || attemptCount == null) return t.unknown;
      return amount(sessionCount, t.sessions) + " · " + amount(attemptCount, t.attempts);
    }
    const bookmark = id => {
      const url = new URL(location.href);
      url.hash = id ? "sessions=" + id : panel.open ? "sessions" : "";
      history.replaceState(history.state?.scope === scope ? history.state : {scope}, "", url);
    };
    function detail(item, attempts) {
      const list = el("ol", null, "session-attempts");
      for (const a of attempts) {
        const entry = el("li");
        entry.append(el("strong", (a.sequence === 1 ? t.first : t.resume) + " · " + t[a.outcome]),
          el("small", time(a.startedAt) + (a.endedAt ? " – " + time(a.endedAt) : "")));
        list.append(entry);
      }
      const link = el("a", t.open + " " + item.repo + "#" + item.number, "session-issue");
      link.href = "/workspace?" + new URLSearchParams({item:item.ref}) + "#contributions";
      return [list, link];
    }

    function render(data, id, restore) {
      const counts = row(el("strong", totals(data), "session-totals"),
        button(t.refresh, () => load(id), "session-refresh"));
      body.append(counts);
      if (data.incomplete) body.append(el("p", t.partial, "session-partial"));
      else if (data.sessionCount === 0) body.append(el("p", t.empty, "session-empty"));
      let focus;
      for (const item of data.items) {
        const group = el("section", null, "session-item");
        group.dataset.repo = item.repo;
        group.dataset.number = item.number;
        const label = item.repo + "#" + item.number;
        group.append(el("h3", label + " · " + item.title), el("small", totals(item)));
        const numbers = new Map(item.sessions.map((s, i) => [s.id, i + 1]));
        const sessions = el("ul");
        for (const s of item.sessions) {
          const selected = s.id === id;
          const entry = el("li", null, "session-row");
          const title = [t.session + " " + numbers.get(s.id), t[s.phase], t[s.status]].join(" · ");
          const info = time(s.createdAt) + " · " + amount(s.attemptCount, t.attempts);
          const select = button(title, () => load(selected ? undefined : s.id, s.id), "session-select");
          select.append(el("small", info));
          select.setAttribute("aria-label", [title, info, label].join(" · "));
          select.setAttribute("aria-expanded", String(selected));
          entry.append(select);
          const parent = numbers.get(s.retryOf);
          if (parent) entry.append(button(t.retryOf + " " + parent + " · " + t.view,
            () => load(s.retryOf), "session-parent"));
          if (selected) entry.append(...detail(item, data.selection.attempts));
          if (s.id === restore) focus = select;
          sessions.append(entry);
        }
        if (sessions.children.length) group.append(sessions);
        body.append(group);
      }
      if (id && !focus) throw new Error();
      if (focus) focus.focus();
      else if (document.activeElement === status) summary.focus();
    }

    let sequence = 0;
    async function load(id, restore = id) {
      const seq = ++sequence;
      const live = () => seq === sequence && panel.isConnected && panel.open && !sessionGuard.closed;
      if (!live()) return;
      const message = (text, action) => {
        body.replaceChildren();
        status.replaceChildren(el("span", text, "session-error"), button(t.retry, action, "session-reload"));
        status.focus();
      };
      const unavailable = () => {
        bookmark();
        message(t.missing, () => load());
      };
      const hadFocus = body.contains(document.activeElement);
      body.replaceChildren();
      status.textContent = id ? t.loadingDetail : t.loading;
      if (hadFocus) status.focus();
      bookmark(id);
      try {
        const query = new URLSearchParams({revision, project, delivery:delivery.id});
        if (id) query.set("session", id);
        const response = await fetch("/workspace/delivery-sessions?" + query, {
          cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(30000)
        });
        if (!live()) return;
        if (response.type === "opaqueredirect" || [401,403,409].includes(response.status)) return sessionGuard.restart();
        if ([400,404].includes(response.status)) return unavailable();
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!live()) return;
        if (data.login !== login || data.revision !== revision || data.project !== project ||
            data.delivery !== delivery.id) return sessionGuard.restart();
        if (!await currentWorkspaceScope(live)) return;
        if (data.planRevision !== delivery.revision) {
          clearSessionSelection();
          return message(t.stale, openDetail);
        }
        if (data.selection?.id !== id) return unavailable();
        status.textContent = "";
        render(data, id, restore);
      } catch {
        if (live()) message(t.unavailable, () => load(id));
      }
    }
    panel.addEventListener("toggle", () => {
      if (!panel.isConnected || sessionGuard.closed) return;
      if (panel.open) load(/^#sessions=([0-9a-f]{64})$/.exec(location.hash)?.[1]);
      else {
        ++sequence;
        body.replaceChildren();
        status.textContent = "";
        if (location.hash.startsWith("#sessions")) bookmark();
      }
    });
    panel.open = location.hash.startsWith("#sessions");
    return panel;
  }
`;

export const SESSION_VIEW_CSS = `
.delivery-sessions { overflow-wrap:anywhere }
.delivery-sessions .delivery-row { margin-top:.7rem }
.delivery-sessions .session-status:not(:empty) { display:flex; align-items:center; flex-wrap:wrap; gap:.5rem; margin-top:1rem }
.delivery-sessions ul { list-style:none; padding:0 }
.delivery-sessions small { display:block; color:var(--muted); font-size:.875rem; font-weight:400 }
.delivery-sessions .session-row { background:var(--soft); padding:.7rem; border-radius:.6rem }
#delivery .session-select { width:100%; text-align:start; font-weight:600 }
#delivery .session-select[aria-expanded=true] { border-color:var(--accent); background:var(--sel) }
#delivery .session-parent { margin-top:.5rem }
#delivery .session-issue { padding-inline:0; font-weight:600 }
`;
