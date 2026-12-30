// The server supplies a reviewed brief. The browser can request an action
// and download a release, but cannot launch a CLI or access local files.
export function localHtml(lang: "en" | "de") {
  const de = lang === "de";
  return `<div id="local">
    <div class="local-controls">
      <label>${de ? "Aufgabe" : "Work item"}<select id="local-item" autocomplete="off" disabled></select></label>
      <button type="button" id="local-refresh">${de ? "Status prüfen" : "Check status"}</button>
    </div>
    <p id="local-status" role="status" tabindex="-1">${de ? "Übergaben werden geladen." : "Loading handovers."}</p>
    <div id="local-detail"></div>
  </div>`;
}

export const LOCAL_CSS = `
#local :is(button,select,input) { font:inherit; max-width:100%; border-radius:.5rem; padding:.55rem .8rem }
#local :is(button,select,input[type=text]) { min-height:2.8rem; background:var(--tile); color:var(--fg); border:1px solid var(--muted) }
#local :is(select,input[type=text]) { display:block; font-weight:400; margin-top:.3rem; width:100%; min-width:0 }
#local :is(button,select) { cursor:pointer }
#local button { font-weight:600; line-height:1.35 }
#local button.primary { color:var(--accentFg); background:var(--accent); border-color:var(--accent) }
#local :disabled { opacity:.65; cursor:default }
#local :focus-visible { scroll-margin-block:1rem }
#local label { display:block; min-width:0; font-weight:600 }
#local [hidden] { display:none }
#local section { margin-top:1rem; background:var(--tile); border:1px solid var(--line); border-radius:.9rem; padding:clamp(.85rem,2vw,1.35rem) }
#local section > :first-child { margin-top:0 }
#local section > * + * { margin-block:1rem 0 }
#local dl { display:grid; gap:.85rem 1.5rem; grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr)); margin-bottom:0 }
#local dt { color:var(--muted); font-size:.9rem }
#local dd { margin:0; font-weight:600; white-space:pre-wrap }
#local :is(pre,code) { white-space:pre-wrap; overflow-wrap:anywhere; font-size:.95rem; color:var(--fg) }
#local pre { background:var(--soft); padding:.75rem; border-radius:.5rem }
#local ul,#local ol { padding-inline-start:1.3rem }
#local li { white-space:pre-wrap }
#local li + li { margin-top:.5rem }
#local .local-controls { display:flex; gap:.75rem; flex-wrap:wrap; align-items:end }
#local .local-controls label { flex:1 1 15rem }
#local .local-note,#local-status { padding:.75rem 1rem; background:var(--soft); border-radius:.5rem; margin-top:1rem; color:var(--fg) }
#local-status[data-state=held],#local-status[data-state=failed],#local-status[data-state=denied],#local-status[data-state=stale] {
  background:var(--urgent); border:1px solid var(--urgentLine); color:var(--warnText)
}
`;

const labels = {
  en: {
    loading: "Loading handovers.", empty: "No local handovers are available.",
    failed: "Handover unavailable. Check the status again before continuing.",
    pending: "Request pending. Check the status before taking another action.",
    unknown: "No acknowledgement received. Check the status to reconcile this request.",
    denied: "Access denied. Check your project membership with an owner.",
    stale: "The handover changed. Check the status and review the latest brief before continuing.",
    available: "Review the brief and where the work will run before claiming it.",
    claimed: "You have the claim. Download the approved brief or review your return.",
    abandoned: "Claim abandoned. A new claim requires a fresh review.",
    held: "Handover on hold.", revoked: "Access revoked. Stop local work and follow the deletion policy.",
    returned: "The factory verified the returned candidate. Independent checks and acceptance remain separate.",
    guidance: {
      access: "Ask an owner to check access across all linked projects.",
      policy: "A mandatory restriction cannot be enforced. Ask for an approved alternative.",
      source: "The approved content changed or is unavailable. Request a new review.",
      busy: "Another claim or factory job is active. Wait for it to finish or arrange a handover.",
      device: "The local device is not approved. Request a review of the device.",
      service: "The external service is not approved. Request a review of the destination.",
      paused: "Processing is paused. Check with the operator.",
      capacity: "The handover log is full. Contact the operator. You can still close an existing claim.",
      expired: "Approval expired. Request a new review.",
      base: "The base changed. Compare the revisions and request a new review.",
      candidate: "The candidate does not match. Compare the current head with your local commit and review again.",
      evidence: "The evidence could not be verified. Check the approved evidence reference.",
      return: "Return refused. Verify the repository, base, commit and evidence before reviewing again.",
    },
    owner: "Claimed by", attempts: "Attempts", expires: "Approval expires", claimRef: "Claim",
    brief: "Reviewed brief", format: "Format", repository: "Repository", objective: "Objective", branch: "Branch",
    spec: "Specification", base: "Expected base", submitted: "Submitted commit", current: "Current revision", digest: "Brief SHA-256",
    context: "Approved context", acceptance: "Acceptance criteria", decisions: "Open decisions",
    verification: "Verification instructions", exclusions: "Exclusions", edits: "Allowed edits", none: "None",
    route: "Device and external processing", device: "Device", runtime: "Runtime", model: "Model",
    provider: "Provider", account: "Account", deployment: "Deployment", destinations: "Known destinations",
    personal: "Your personal subscription", external: "Claude Code runs on your device and sends content to the model service. Review all destinations.",
    privacy: "Withdrawing access stops future downloads. It cannot recall copies or data already sent.",
    changed: "A different device, runtime, model, deployment or account requires a new reviewed handover.",
    confirm: "I reviewed this brief, the device and external destinations. I authorise release of this exact brief and agree to use my personal subscription.",
    claim: "Claim this work", resume: "Resume this claim", download: "Download approved brief",
    manual: "Resuming records another attempt under this claim. Only you can start the CLI on your device.",
    downloaded: "Verified the file and requested a download. Compare its SHA-256 with the brief.",
    start: "Start on your device", steps: [
      "On the approved device, use a clean checkout at the exact base. Check the branch and exclusions.",
      "Start claude interactively and sign in directly in Claude Code. Keep credentials, login state and transcripts on your device.",
      "Verify the model and destinations. Use only the approved material in local-brief.json and run the listed checks.",
    ],
    giveUp: "I stopped work and understand the claim will be released.", abandon: "Abandon claim",
    review: "Review return", reference: "Reference", pr: "Pull request number", commit: "Candidate commit",
    evidence: "Optional evidence SHA-256", return: "Submit candidate for verification",
    invalid: "Enter a full commit hash and check the reference and any evidence digest.",
    candidate: "Return a candidate", proof: "Verification reference", history: "Claim history",
    records: { claimed: "Claimed", abandoned: "Abandoned", revoked: "Revoked", returned: "Returned" },
    finish: "I stopped local work and reviewed the exact candidate. Release my claim once the factory verifies the return.",
    missing: "No request was found. Review the current status before trying again.",
    signIn: "Sign in directly in Claude Code on your own device. Never send credentials to the factory.",
    guard: "Send only references. Local reports cannot pass protected checks, approve, merge, publish or deploy.",
    compare: "Compare this candidate with your local work before submitting.", recorded: "Recorded",
  },
  de: {
    loading: "Übergaben werden geladen.", empty: "Keine lokalen Übergaben verfügbar.",
    failed: "Übergabe derzeit nicht verfügbar. Prüfe den Status, bevor du fortfährst.",
    pending: "Anfrage offen. Prüfe den Status vor der nächsten Aktion.",
    unknown: "Keine Bestätigung erhalten. Prüfe den Status, um das Ergebnis der Anfrage abzurufen.",
    denied: "Zugriff verweigert. Prüfe deine Mitgliedschaft mit der Projektleitung.",
    stale: "Die Übergabe hat sich geändert. Prüfe den Status und lies den neuen Auftrag, bevor du fortfährst.",
    available: "Prüfe den Auftrag und die Verarbeitungsorte, bevor du die Aufgabe übernimmst.",
    claimed: "Du hast die Aufgabe übernommen. Lade den Auftrag herunter oder prüfe deine Rückgabe.",
    abandoned: "Aufgabe freigegeben. Eine neue Übernahme erfordert eine erneute Prüfung.",
    held: "Übergabe angehalten.", revoked: "Zugriff entzogen. Beende die lokale Arbeit und befolge die Löschvorgaben.",
    returned: "Die Factory hat die Rückgabe verifiziert. Unabhängige Prüfungen und Abnahme bleiben gesonderte Schritte.",
    guidance: {
      access: "Bitte die Projektleitung, die Rechte in allen verknüpften Projekten zu prüfen.",
      policy: "Eine Pflichtvorgabe lässt sich nicht durchsetzen. Bitte um eine zulässige Alternative.",
      source: "Der freigegebene Inhalt hat sich geändert oder ist nicht verfügbar. Bitte um eine neue Prüfung.",
      busy: "Eine andere Person oder die Factory arbeitet daran. Warte auf den Abschluss oder vereinbare eine Übergabe.",
      device: "Das lokale Gerät ist nicht freigegeben. Bitte um Prüfung des Geräts.",
      service: "Der externe Dienst ist nicht freigegeben. Bitte um Prüfung des Ziels.",
      paused: "Die Verarbeitung pausiert. Wende dich an den Betrieb.",
      capacity: "Das Übergabeprotokoll ist voll. Wende dich an den Betrieb. Du kannst eine offene Übernahme noch abschließen.",
      expired: "Freigabe abgelaufen. Bitte um eine neue Prüfung.",
      base: "Die Basis hat sich geändert. Vergleiche die Revisionen und bitte um eine neue Prüfung.",
      candidate: "Die Rückgabe stimmt nicht überein. Vergleiche den aktuellen Stand mit deinem lokalen Commit und prüfe erneut.",
      evidence: "Der Nachweis konnte nicht verifiziert werden. Prüfe die freigegebene Referenz.",
      return: "Rückgabe abgelehnt. Prüfe Repository, Basis, Commit und Nachweis vor der erneuten Prüfung.",
    },
    owner: "Übernommen von", attempts: "Versuche", expires: "Freigabe bis", claimRef: "Übernahme",
    brief: "Geprüfter Auftrag", format: "Format", repository: "Repository", objective: "Ziel", branch: "Branch",
    spec: "Spezifikation", base: "Erwartete Basis", submitted: "Eingereichter Commit", current: "Aktueller Stand", digest: "Auftrag SHA-256",
    context: "Freigegebener Kontext", acceptance: "Abnahmekriterien", decisions: "Offene Entscheidungen",
    verification: "Prüfanweisungen", exclusions: "Ausschlüsse", edits: "Zulässige Änderungen", none: "Keine",
    route: "Gerät und externe Verarbeitung", device: "Gerät", runtime: "Laufzeitumgebung", model: "Modell",
    provider: "Anbieter", account: "Konto", deployment: "Bereitstellung", destinations: "Bekannte Ziele",
    personal: "Dein persönliches Abo", external: "Claude Code läuft auf deinem Gerät und sendet Inhalte an den Modelldienst. Prüfe alle Ziele.",
    privacy: "Ein Widerruf sperrt weitere Downloads. Bereits übertragene Daten und Kopien lassen sich nicht zurückholen.",
    changed: "Ein Wechsel von Gerät, Laufzeitumgebung, Modell, Bereitstellung oder Konto erfordert eine neu geprüfte Übergabe.",
    confirm: "Ich habe Auftrag, Gerät und externe Ziele geprüft und erlaube die Freigabe dieses Auftrags sowie die Nutzung meines persönlichen Abos.",
    claim: "Aufgabe übernehmen", resume: "Übernahme fortsetzen", download: "Freigegebenen Auftrag herunterladen",
    manual: "Beim Fortsetzen wird ein weiterer Versuch erfasst. Nur du selbst kannst die CLI auf deinem Gerät starten.",
    downloaded: "Datei geprüft und Download angefordert. Vergleiche ihren SHA-256-Wert mit dem Auftrag.",
    start: "Auf deinem Gerät starten", steps: [
      "Nutze auf dem freigegebenen Gerät eine saubere Arbeitskopie mit der exakten Basis. Prüfe Branch und Ausschlüsse.",
      "Starte claude interaktiv und melde dich direkt in Claude Code an. Lass Zugangsdaten, Anmeldestatus und Gesprächsverläufe auf deinem Gerät.",
      "Prüfe Modell und Ziele. Verwende nur das freigegebene Material in local-brief.json und führe die angegebenen Prüfungen durch.",
    ],
    giveUp: "Ich habe die Arbeit beendet und möchte die Aufgabe wieder freigeben.", abandon: "Übernahme aufgeben",
    review: "Rückgabe prüfen", reference: "Referenz", pr: "Nummer des Pull Requests", commit: "Commit der Rückgabe",
    evidence: "Optionaler Nachweis SHA-256", return: "Zur Verifizierung einreichen",
    invalid: "Gib den vollständigen Commit-Hash ein und prüfe Referenz und gegebenenfalls den Hash des Nachweises.",
    candidate: "Änderung zurückgeben", proof: "Prüfreferenz", history: "Verlauf der Übernahmen",
    records: { claimed: "Übernommen", abandoned: "Aufgegeben", revoked: "Entzogen", returned: "Zurückgegeben" },
    finish: "Ich habe die lokale Arbeit beendet und die genaue Rückgabe geprüft. Gib die Aufgabe nach der Verifizierung wieder frei.",
    missing: "Keine Anfrage gefunden. Prüfe den aktuellen Status vor einem neuen Versuch.",
    signIn: "Melde dich direkt in Claude Code auf deinem eigenen Gerät an. Sende keine Zugangsdaten an die Factory.",
    guard: "Sende nur Referenzen. Lokale Berichte können weder geschützte Prüfungen bestätigen noch Abnahme, Merge, Veröffentlichung oder Deployment auslösen.",
    compare: "Vergleiche die Rückgabe vor dem Einreichen mit deiner lokalen Arbeit.", recorded: "Erfasst",
  },
};

export const LOCAL_JS = String.raw`
(() => {
  const { login, revision, history:scope } = document.body.dataset;
  const t = ${JSON.stringify(labels)}[document.documentElement.lang];
  const get = id => document.getElementById("local-" + id);
  const status = get("status"), area = get("detail"), selector = get("item"), refresh = get("refresh");
  const endpoint = "/workspace/local";
  const options = () => ({ cache:"no-store", redirect:"manual", signal:AbortSignal.timeout(12000) });
  const saved = history.state?.scope === scope ? history.state.local : undefined;
  let selected = saved?.id, requestId = saved?.requestId;
  let turn = 0, suspended = false, items = [], token;
  // No package, confirmation, commit, evidence or CLI state in browser history.
  const drafts = new Map();
  function remember() {
    try { history.replaceState({ scope, local:{ id:selected, requestId } }, ""); } catch {}
  }
  function el(tag, text, id) {
    const node = document.createElement(tag);
    if (id) node.id = "local-" + id;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function action(id, f, primary = false) {
    const button = el("button",t[id],id);
    button.type = "button";
    if (primary) button.className = "primary";
    button.addEventListener("click", f);
    return button;
  }
  function approval(container, key, button) {
    const input = el("input",undefined,key);
    input.type = "checkbox";
    input.autocomplete = "off";
    const label = el("label");
    label.append(input, el("span"," " + t[key]));
    button.disabled = true;
    input.addEventListener("change", () => { button.disabled = !input.checked; });
    container.append(label,button);
  }
  function section(title) {
    const panel = el("section");
    panel.append(el("h2",title));
    area.append(panel);
    return panel;
  }
  function facts(parent, entries) {
    const list = el("dl");
    for (const [key,value] of entries) {
      if (value == null) continue;
      const field = el("div");
      field.append(el("dt",t[key]), el("dd",value));
      list.append(field);
    }
    parent.append(list);
  }
  function points(parent, title, values, ordered = false) {
    const list = el(ordered ? "ol" : "ul");
    for (const value of values) list.append(el("li",value));
    parent.append(el("h3",t[title]), values.length ? list : el("p",t.none));
  }
  function show(state, message = t[state]) {
    status.textContent = message;
    status.dataset.state = state;
  }
  const active = n => turn === n && !suspended && !sessionGuard.closed;
  function clear(state) {
    turn++;
    items = [];
    token = undefined;
    area.replaceChildren();
    selector.replaceChildren();
    selector.disabled = true;
    refresh.disabled = state === "loading";
    show(state);
    return turn;
  }
  function denied() {
    clear("denied");
    drafts.clear();
    selected = requestId = undefined;
    remember();
  }
  async function checked(response, n) {
    if (!active(n)) return;
    if (response.type === "opaqueredirect" || response.status === 401) return sessionGuard.restart();
    if (response.status === 403) return denied();
    if (response.status === 409) {
      requestId = undefined;
      remember();
      clear("stale");
      return;
    }
    if (!response.ok) throw Error();
    const data = await response.json();
    if (!active(n)) return;
    if (data.login !== login || data.revision !== revision) return sessionGuard.restart();
    return data;
  }
  function candidateForm(item) {
    const panel = section(t.candidate);
    panel.append(el("p",t.guard));
    const draft = drafts.get(item.claim) ?? { kind:"branch", pr:"", commit:"", evidence:"" };
    const review = el("div",undefined,"comparison");
    function field(name, tag = "input") {
      const label = el("label",t[name]);
      const input = el(tag,undefined,name);
      if (tag === "input") {
        input.type = "text";
        input.maxLength = name === "pr" ? 10 : 64;
        input.value = draft[name];
      }
      input.spellcheck = false;
      input.autocomplete = "off";
      label.append(input);
      panel.append(label);
      return input;
    }
    const kind = field("reference","select");
    for (const value of ["branch","commit","pr"]) {
      const option = el("option",value === "branch" ? t.branch + " · " + item.brief.branch : t[value]);
      option.value = value;
      kind.append(option);
    }
    kind.value = draft.kind;
    const pr = field("pr"), commit = field("commit"), evidence = field("evidence");
    const change = () => {
      pr.parentElement.hidden = kind.value !== "pr";
      review.replaceChildren();
      drafts.set(item.claim,{ kind:kind.value, pr:pr.value, commit:commit.value, evidence:evidence.value });
    };
    kind.addEventListener("change",change);
    for (const field of [pr,commit,evidence]) field.addEventListener("input",change);
    change();
    panel.append(action("review",() => {
      review.replaceChildren();
      const hash = commit.value.trim(), proof = evidence.value.trim();
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash) || proof && !/^[a-f0-9]{64}$/.test(proof) ||
          kind.value === "pr" && (!/^[1-9][0-9]{0,9}$/.test(pr.value) || Number(pr.value) > 2147483647)) {
        review.append(el("p",t.invalid));
      } else {
        const ref = kind.value + ":" + (kind.value === "pr" ? pr.value : kind.value === "branch" ? item.brief.branch : hash);
        const candidate = { ref, commit:hash, ...(proof && { evidence:proof }) };
        review.append(el("p",t.compare));
        facts(review,[["repository",item.repo],["base",item.brief.base],["reference",ref],["commit",hash],["evidence",proof || undefined]]);
        approval(review,"finish",action("return",() => send(item,"return",candidate),true));
      }
      review.tabIndex = -1;
      review.focus();
    }),review);
  }
  const when = at => at && new Date(at).toISOString();
  function render(result) {
    area.replaceChildren();
    const item = items.find(i => i.id === selected);
    if (!item) return show("empty");
    const { state, reason, brief, route, claim, confirmation } = item;
    const warning = key => t.guidance[key] ?? t[key] ?? t.failed;
    show(state, [t[state], reason && reason !== state && warning(reason)].filter(Boolean).join(" "));
    if (result?.status === "denied") show("held", warning(result.reason ?? "return"));
    if (result?.status === "missing") show("stale",t.missing);
    const identity = section(item.repo + " #" + item.issue);
    facts(identity,[["owner",item.owner],["claimRef",claim],["attempts",item.attempts],["expires",when(item.expires)],
      ["commit",item.returned?.commit],["proof",item.returned?.proof],
      [result?.reason === "candidate" ? "submitted" : "base",result?.expected],["current",result?.current]]);
    const activeClaim = state === "claimed" && claim;
    if (brief && route && item.digest && (state === "available" || activeClaim)) {
      const review = section(t.brief);
      facts(review,[["repository",brief.repo],["base",brief.base],["branch",brief.branch],["spec",brief.spec],
        ["format",brief.format],["digest",item.digest]]);
      review.append(el("h3",t.objective),el("pre",brief.objective));
      for (const name of ["context","acceptance","decisions","edits","verification","exclusions"])
        points(review,name,brief[name]);
      const service = section(t.route);
      facts(service,[["device",route.device],["runtime",route.runtime],["provider",route.provider],
        ["model",route.model],["deployment",route.deployment],["account",t.personal]]);
      points(service,"destinations",route.destinations);
      const note = el("p",t.external + " " + t.signIn + " " + t.privacy);
      note.className = "local-note";
      service.append(note, el("p",t.changed));
      if (confirmation && state === "available")
        approval(service,"confirm",action("claim",() => send(item,"claim"),true));
      if (activeClaim && confirmation) {
        const start = section(t.start);
        const actions = el("div");
        actions.className = "local-controls";
        actions.append(action("download",() => download(item),true),action("resume",() => send(item,"resume")));
        start.append(actions,el("p",t.manual));
        const list = el("ol");
        for (const line of t.steps) list.append(el("li",line));
        start.append(list);
        candidateForm(item);
      }
    }
    if (claim && confirmation && ["claimed","held","revoked"].includes(state)) {
      const close = section(t.abandon);
      close.append(el("p",t.privacy));
      approval(close,"giveUp",action("abandon",() => send(item,"abandon")));
    } else if (state === "revoked" || state === "abandoned") identity.append(el("p",t.privacy));
    if (item.history.length) {
      const history = section(t.history);
      for (const row of item.history) {
        history.append(el("h3",t.records[row.state]));
        facts(history,[["claimRef",row.claim],["attempts",row.attempts],["recorded",when(row.at)]]);
      }
    }
  }
  // A pending or unknown write only offers reconciliation, including on reload.
  async function read() {
    const n = clear("loading");
    try {
      const suffix = requestId ? "?" + new URLSearchParams({requestId}) : "";
      const page = await checked(await fetch(endpoint + suffix,options()),n);
      if (!page || !active(n)) return;
      const result = requestId ? page.result ?? {status:"missing"} : undefined;
      if (result && result.status !== "missing" && result.requestId !== requestId) throw Error();
      refresh.disabled = false;
      if (result?.status === "pending") return show("pending");
      if (result && !["confirmed","denied","missing"].includes(result.status)) throw Error();
      requestId = undefined;
      items = page.items;
      token = page.token;
      for (const claim of drafts.keys()) if (!items.some(i => i.state === "claimed" && i.claim === claim)) drafts.delete(claim);
      for (const item of items) {
        const option = el("option",item.repo + " #" + item.issue);
        option.value = item.id;
        selector.append(option);
      }
      const previous = selected;
      selected = items.find(i => i.id === selected)?.id ?? items[0]?.id;
      selector.value = selected ?? "";
      selector.disabled = items.length < 2;
      remember();
      render(previous === selected ? result : undefined);
    } catch { if (active(n)) clear(requestId ? "unknown" : "failed"); }
  }
  async function send(item,action,candidate) {
    if (requestId || suspended || sessionGuard.closed || !items.includes(item)) return;
    requestId = crypto.randomUUID();
    const body = { id:item.id, requestId, confirmation:item.confirmation, action,
      ...(action !== "claim" && {claim:item.claim}), ...(candidate && {candidate}) };
    const headers = { "content-type":"application/json", "x-csrf-token":token };
    remember();
    const n = clear("loading");
    status.focus();
    try {
      const response = await fetch(endpoint,{ ...options(), method:"POST", headers, body:JSON.stringify(body) });
      if (!active(n)) return;
      if (response.type === "opaqueredirect" || response.status === 401) return sessionGuard.restart();
      if (response.status === 403) return denied();
      if (response.status === 409 || response.status === 400) {
        requestId = undefined;
        remember();
        return clear("stale");
      }
      if (response.status !== 202 || (await response.json()).requestId !== requestId) throw Error();
      if (active(n)) await read();
    } catch { if (active(n)) clear("unknown"); }
  }
  async function download(item) {
    if (requestId || suspended || sessionGuard.closed || !items.includes(item)) return;
    const n = clear("loading");
    status.focus();
    try {
      const query = new URLSearchParams({ id:item.id, claim:item.claim });
      const data = await checked(await fetch(endpoint + "?" + query,options()),n);
      if (!data || !active(n)) return;
      const bytes = new TextEncoder().encode(data.content);
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
      if (!active(n)) return;
      const actual = Array.from(digest,b => b.toString(16).padStart(2,"0")).join("");
      if (actual !== item.digest || data.digest !== item.digest) return clear("stale");
      const link = el("a");
      link.download = "local-brief.json";
      link.href = URL.createObjectURL(new Blob([bytes],{ type:"application/json" }));
      try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(link.href),1000); }
      await read();
      if (items.some(i => i.id === item.id && i.claim === item.claim && i.state === "claimed")) show("downloaded");
    } catch { if (active(n)) clear("failed"); }
  }
  refresh.addEventListener("click",() => { status.focus(); read(); });
  selector.addEventListener("change",() => { selected = selector.value; remember(); render(); });
  window.addEventListener("session-ended",() => { clear("denied"); drafts.clear(); });
  window.addEventListener("session-unavailable",() => { suspended = true; clear("failed"); });
  window.addEventListener("session-validated",() => { if (suspended) { suspended = false; read(); } });
  read();
})();
`;
