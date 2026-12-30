const labels = {
  en: {
    scope: "Show", mine: "My requests", project: "Project", offering: "Offering", month: "Month (UTC)", refresh: "Refresh",
    loading: "Loading usage.", denied: "You no longer have access to this report. Refresh to check your own usage.",
    failed: "Usage is temporarily unavailable. Refresh to try again.", changed: "Refresh to show the selected month.",
    empty: "No requests recorded for this month.", complete: "Report loaded.",
    incomplete: "Partial report. Coverage is limited or some usage, charges or offering allocations remain open.",
    private: "Only your own sessions appear here.", aggregate: "Totals only. Project and offering totals overlap. Do not add them together.",
    requests: "Requests", observed: "Measured usage", unavailable: "Unavailable", pending: "Pending",
    units: "Measured units", input: "Input tokens", cacheRead: "Cache reads (tokens)", cacheWrite: "Cache writes (tokens)",
    output: "Output tokens", searches: "Searches", images: "Images", seconds: "Seconds",
    money: "Direct API costs", confirmed: "Provider charges", credit: "Provider credits", net: "After credits",
    estimate: "Estimate", tariff: "Tariff", missing: "Missing charges", pendingCosts: "Pending charges",
    excluded: "Outside API costs", unallocated: "No offering allocation", noAmounts: "No direct API amounts reported.",
    separate: "Estimates are separate. Subscriptions, local hardware and Legacy CLI estimates are excluded from direct costs.",
    sessions: "My sessions", session: "Session", request: "Request", attempt: "Attempt", revision: "Deployment revision",
    linked: "Linked offerings", deployment: "Deployment", payer: "Paying account", organisation: "Organisation",
    personal: "Personal", unknown: "Unknown", runtime: "Runtime", api: "API", local: "Local", subscription: "Subscription",
    ask: "Ask", edit: "Edit", model: "Model call", received: "Received", failedRequest: "Failed", charge: "Direct cost",
  },
  de: {
    scope: "Anzeigen", mine: "Meine Anfragen", project: "Projekt", offering: "Angebot", month: "Monat (UTC)", refresh: "Aktualisieren",
    loading: "Nutzung wird geladen.", denied: "Du hast keinen Zugriff mehr auf diesen Bericht. Aktualisiere die Ansicht für deine eigene Nutzung.",
    failed: "Nutzung derzeit nicht verfügbar. Aktualisiere die Ansicht für einen neuen Versuch.", changed: "Aktualisiere die Ansicht für den gewählten Monat.",
    empty: "Für diesen Monat sind keine Anfragen erfasst.", complete: "Bericht geladen.",
    incomplete: "Unvollständiger Bericht. Der Zugriff ist eingeschränkt oder Angaben zu Nutzung, Kosten oder Angebotszuordnung stehen aus.",
    private: "Hier siehst du nur deine eigenen Sitzungen.", aggregate: "Nur Summen. Projekt- und Angebotssummen überschneiden sich. Zähle sie nicht zusammen.",
    requests: "Anfragen", observed: "Gemessene Nutzung", unavailable: "Nicht verfügbar", pending: "Ausstehend",
    units: "Gemessene Einheiten", input: "Eingabe-Token", cacheRead: "Cache-Lesezugriffe (Token)", cacheWrite: "Cache-Schreibzugriffe (Token)",
    output: "Ausgabe-Token", searches: "Suchen", images: "Bilder", seconds: "Sekunden",
    money: "Direkte API-Kosten", confirmed: "Bestätigte Kosten", credit: "Gutschriften des Anbieters", net: "Nach Gutschriften",
    estimate: "Schätzung", tariff: "Tarif", missing: "Fehlende Kostenangaben", pendingCosts: "Ausstehende Kostenangaben",
    excluded: "Außerhalb der API-Kosten", unallocated: "Keinem Angebot zugeordnet", noAmounts: "Keine direkten API-Beträge gemeldet.",
    separate: "Schätzungen stehen separat. Abos, lokale Hardware und Schätzungen der Legacy CLI zählen nicht zu den direkten Kosten.",
    sessions: "Meine Sitzungen", session: "Sitzung", request: "Anfrage", attempt: "Versuch", revision: "Deployment-Revision",
    linked: "Verknüpfte Angebote", deployment: "Deployment", payer: "Zahlendes Konto", organisation: "Organisation",
    personal: "Persönlich", unknown: "Unbekannt", runtime: "Laufzeitumgebung", api: "API", local: "Lokal", subscription: "Abo",
    ask: "Frage", edit: "Bearbeitung", model: "Modellaufruf", received: "Empfangen", failedRequest: "Fehlgeschlagen", charge: "Direkte Kosten",
  },
};

export function usageHtml(language: keyof typeof labels) {
  const t = labels[language];
  return `<div id="usage">
    <form id="usage-form">
      <label>${t.scope}<select id="usage-scope" autocomplete="off"><option value="mine">${t.mine}</option></select></label>
      <label>${t.month}<input type="month" id="usage-month" autocomplete="off" min="1000-01" required pattern="[1-9][0-9]{3}-(0[1-9]|1[0-2])" placeholder="${language === "de" ? "JJJJ-MM" : "YYYY-MM"}"></label>
      <button type="submit">${t.refresh}</button>
    </form>
    <p id="usage-status" role="status">${t.loading}</p>
    <div id="usage-result"></div>
  </div>`;
}

export const USAGE_CSS = `
#usage { font-variant-numeric:tabular-nums }
#usage-form { display:flex; flex-wrap:wrap; align-items:end; gap:1rem }
#usage-form label { flex:1 1 11rem; min-width:0; font-weight:600 }
#usage-form label:first-child { flex-grow:2 }
#usage-form :is(select,input,button) { font:inherit; font-weight:400; padding:.55rem .75rem; border-radius:.5rem; min-height:2.8rem; max-width:100% }
#usage-form :is(select,input) { display:block; margin-top:.25rem; width:100%; min-width:0; color:var(--fg); background:var(--tile); border:1px solid var(--muted) }
#usage-form button { cursor:pointer; color:var(--accentFg); background:var(--accent); border:0 }
#usage-status { margin-block:1rem .35rem }
#usage-status:is([data-state=denied],[data-state=failed],[data-state=incomplete]) { padding:.75rem; background:var(--urgent); color:var(--warnText); border-radius:.5rem }
#usage :is(section,details) { margin-top:1rem; padding:clamp(.875rem,2vw,1.35rem); background:var(--tile); border:1px solid var(--line); border-radius:.85rem }
#usage section h2 { margin:0 }
#usage dl { display:grid; gap:.85rem; grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr)); margin:.85rem 0 0 }
#usage dt { color:var(--muted); font-size:.9rem }
#usage dd { margin:0; font-weight:600 }
#usage section p { margin-top:.8rem; font-size:.92rem }
#usage summary { cursor:pointer; color:var(--accent); font-weight:600 }
#usage article { border-top:1px solid var(--line); margin-top:1rem }
#usage article h3 { font-size:1rem; margin:.8rem 0 0 }
#usage .usage-refs { grid-template-columns:1fr; font-size:.9rem }
#usage .usage-refs dd { font-family:ui-monospace,monospace; font-weight:400 }
`;

export const USAGE_JS = `
(() => {
  const lang = document.documentElement.lang;
  const t = ${JSON.stringify(labels)}[lang];
  const { login, revision, history: scope } = document.body.dataset;
  const get = id => document.getElementById("usage-" + id);
  const form = get("form"), selector = get("scope"), month = get("month");
  const result = get("result"), status = get("status");
  const el = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const numbers = new Intl.NumberFormat(lang);
  // Keep all six fractional places when needed, even at the safe integer limit.
  function money(currency, micros) {
    const digits = Math.abs(micros).toString().padStart(7,"0");
    const whole = numbers.format(Number(digits.slice(0,-6)));
    const cents = digits.slice(-6).replace(/0+$/, "").padEnd(2,"0");
    return currency + " " + (micros < 0 ? "−" : "") + whole + (lang === "de" ? "," : ".") + cents;
  }
  const tariff = id => t.estimate + " · " + t.tariff + " " + id;
  function list(parent, rows, className = "") {
    const dl = el("dl");
    dl.className = className;
    for (const [key, value] of rows) {
      if (value === undefined) continue;
      const pair = el("div");
      pair.append(el("dt", key), el("dd", typeof value === "number" ? numbers.format(value) : value));
      dl.append(pair);
    }
    parent.append(dl);
  }
  function units(parent, u) {
    list(parent, [[t.input,u.input], [t.cacheRead,u.cacheRead], [t.cacheWrite,u.cacheWrite], [t.output,u.output],
      ...(u.other ?? []).map(o => [t[o.unit],o.count])]);
  }
  function amounts(parent, totals) {
    if (!totals.amounts.length) parent.append(el("p", t.noAmounts));
    for (const { currency, confirmed, credits, estimates } of totals.amounts) {
      const rows = [];
      if (confirmed !== undefined) rows.push([t.confirmed, money(currency, confirmed)]);
      if (credits !== undefined) rows.push([t.credit, money(currency, credits)]);
      if (confirmed !== undefined && credits !== undefined) rows.push([t.net, money(currency, confirmed - credits)]);
      for (const e of estimates) rows.push([tariff(e.tariff), money(currency, e.micros)]);
      list(parent, rows);
    }
    parent.append(el("p", t.separate));
  }
  function personal(rows, expanded) {
    const sessions = new Map();
    for (const row of rows) {
      const { session, at, repo, issue, project, operation, outcome, payer, runtime, charge } = row;
      const when = new Date(at).toISOString().slice(0,19).replace("T"," ") + " UTC";
      let group = sessions.get(session);
      if (!group) {
        group = el("details");
        group.open = expanded.has(session);
        group.append(el("summary", repo + " #" + issue + " · " + when + " · " + t.session + " " + session.slice(0,12)));
        list(group, [[t.session,session]], "usage-refs");
        sessions.set(session, group);
      }
      const item = el("article");
      item.append(el("h3", [t[operation],outcome === "failed" ? t.failedRequest : t[outcome],when].join(" · ")));
      const unknown = outcome === "pending" ? t.pending : t.unavailable;
      const cost = charge ? (charge.kind === "estimate" ? tariff(charge.tariff) : t[charge.kind]) +
        " · " + money(charge.currency,charge.micros) : runtime === "api" ? unknown : t.excluded;
      list(item, [[t.project,project],[t.offering,row.offering ?? t.unallocated],
        [t.linked,row.offerings.some(id => id !== row.offering) ? row.offerings.join(", ") : undefined],
        [t.deployment,row.deployment],[t.payer,t[payer]],[t.runtime,runtime === "legacy" ? "Legacy CLI" : t[runtime]],
        [t.charge,cost],[t.units,row.units ? undefined : unknown]]);
      if (row.units) units(item, row.units);
      list(item, [[t.revision,row.revision],[t.attempt,row.attempt],[t.request,row.request]], "usage-refs");
      group.append(item);
    }
    return sessions;
  }
  const key = entry => entry.scope === "mine" ? "mine" : entry.scope + ":" + entry.id;
  function options(scopes) {
    return scopes.map(entry => {
      const option = el("option", entry.scope === "mine" ? t.mine :
        t[entry.scope] + " · " + (entry.name ? entry.name + " (" + entry.id + ")" : entry.id));
      option.value = key(entry);
      return option;
    });
  }
  function show(state) {
    status.dataset.state = state;
    status.textContent = t[state];
  }
  let sessions = new Map(), generation = 0, suspended = false;
  function clear(state) {
    generation++;
    result.replaceChildren();
    sessions.clear();
    show(state);
  }
  function render(report, expanded) {
    const { totals, incomplete } = report;
    const own = report.scope === "mine";
    const nodes = [el("p", own ? t.private : t.aggregate)];
    function section(title) {
      const card = el("section");
      card.append(el("h2",title));
      nodes.push(card);
      return card;
    }
    if (totals.requests) {
      const usage = section(t.requests + " · " + numbers.format(totals.requests));
      list(usage, [[t.observed,totals.observed],[t.pending,totals.pending],[t.unavailable,totals.unavailable],
        [t.missing,totals.missingCharges],[t.pendingCosts,totals.pendingCharges],[t.excluded,totals.excluded],
        [t.unallocated,totals.unallocated || undefined]]);
      if (totals.observed) units(section(t.units), totals.units);
      amounts(section(t.money), totals);
      if (own && report.details?.length) {
        sessions = personal(report.details, expanded);
        nodes.push(el("h2",t.sessions), ...sessions.values());
      }
    }
    result.replaceChildren(...nodes);
    show(incomplete ? "incomplete" : totals.requests ? "complete" : "empty");
  }
  const current = new Date().toISOString().slice(0,7);
  month.max = month.value = current;
  function remember(selection) {
    // Only the selector, scoped to this account and access revision. No
    // statement, amount, member, session or request goes into browser history.
    try { history.replaceState({scope, usage:selection}, ""); } catch {}
  }
  async function refresh(selection) {
    const expanded = new Set([...sessions].filter(([,group]) => group.open).map(([id]) => id));
    clear("loading");
    const turn = generation;
    const live = () => !suspended && !sessionGuard.closed && turn === generation;
    try {
      const query = new URLSearchParams();
      if (selection) {
        const [kind,id] = selection.key.split(":");
        query.set("scope", kind);
        if (kind !== "mine") query.set("id", id);
        query.set("month", selection.month);
      }
      const response = await fetch("/workspace/usage" + (selection ? "?" + query : ""),
        { cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(12000) });
      if (!live()) return;
      if (response.type === "opaqueredirect" || response.status === 401) return sessionGuard.restart();
      if (response.status === 403) {
        selector.replaceChildren(...options([{scope:"mine"}]));
        remember(null);
        return show("denied");
      }
      if (!response.ok) throw Error();
      const report = await response.json();
      if (!live()) return;
      if (report.login !== login || report.revision !== revision) return sessionGuard.restart();
      const selected = key(report);
      if (selected !== (selection?.key ?? "mine") || (selection && report.month !== selection.month) ||
          !report.scopes.some(s => key(s) === selected)) throw Error();
      selector.replaceChildren(...options(report.scopes));
      selector.value = selected;
      month.value = report.month;
      remember({key:selected, month:report.month});
      render(report, expanded);
    } catch {
      if (live()) clear("failed");
    }
  }
  const load = () => refresh({key:selector.value, month:month.value});
  form.addEventListener("submit", event => { event.preventDefault(); load(); });
  selector.addEventListener("change", () => { if (month.checkValidity()) load(); else clear("changed"); });
  month.addEventListener("input", () => clear("changed"));
  window.addEventListener("session-ended", () => clear("denied"));
  window.addEventListener("session-unavailable", () => { suspended = true; clear("failed"); });
  window.addEventListener("session-validated", () => {
    if (suspended) { suspended = false; if (month.checkValidity()) load(); else clear("changed"); }
  });
  refresh(history.state?.scope === scope ? history.state.usage : undefined);
})();
`;
