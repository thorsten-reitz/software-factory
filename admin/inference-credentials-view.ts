// Served exclusively by the inference credential service. This page has no
// workspace scripts, third-party resources, form submission or web storage.
const labels = {
  en: {
    withdrawn: "Use of this key is blocked. Retry revocation to remove it from Infisical.",
    title: "My Anthropic API key", owner: "GitHub account", version: "Version for account setup",
    intro: "Only you can use this key. Storing it does not authorise a charge. Choose it for each approved submission.",
    loading: "Checking your key…", saving: "Waiting for confirmation…",
    empty: "No key stored.", active: "Key stored.", exhausted: "Allowance exhausted. Replace your key to resume.",
    held: "Key on hold. Check again or contact the operator.", revoked: "Key revoked in Software Factory.",
    unavailable: "Key service unavailable. Check again before retrying.",
    added: "Key added.", rotated: "Key replaced. Previous approvals no longer apply.",
    validated: "The stored key has the expected format and version.",
    invalid: "Invalid API key. Use an Anthropic API key only.",
    stale: "Your key changed. Review the current version before continuing.",
    pending: "Still waiting for confirmation. Check again before retrying.",
    uncertain: "Change unconfirmed. Check the current version before trying again.",
    denied: "Session or access changed. Sign in again through the workspace.",
    label: "New API key", hint: "Never enter a subscription token. Saved keys cannot be displayed.",
    add: "Add key", rotate: "Replace key", validate: "Validate key",
    validation: "Validation checks the stored key and version in Infisical. It makes no model call.",
    revoke: "Revoke key", warn: "Remove this key from Software Factory and stop further use? Revoke it at Anthropic separately.",
    confirm: "Yes, revoke key", cancel: "Cancel", refresh: "Check again",
  },
  de: {
    withdrawn: "Der Schlüssel ist gesperrt. Wiederhole den Widerruf, um ihn aus Infisical zu entfernen.",
    title: "Mein Anthropic-API-Schlüssel", owner: "GitHub-Konto", version: "Version für die Kontoeinrichtung",
    intro: "Nur du kannst diesen Schlüssel verwenden. Speichern gibt keine Kosten frei. Wähle ihn für jeden genehmigten Auftrag einzeln aus.",
    loading: "Schlüssel wird geprüft…", saving: "Warte auf Bestätigung…",
    empty: "Kein Schlüssel gespeichert.", active: "Schlüssel gespeichert.", exhausted: "Kontingent erschöpft. Ersetze den Schlüssel, um fortzufahren.",
    held: "Schlüssel gesperrt. Prüfe erneut oder wende dich an den Betrieb.", revoked: "Schlüssel in der Software Factory widerrufen.",
    unavailable: "Schlüsseldienst nicht verfügbar. Prüfe den Stand vor dem nächsten Versuch.",
    added: "Schlüssel hinzugefügt.", rotated: "Schlüssel ersetzt. Bisherige Freigaben gelten nicht mehr.",
    validated: "Format und Version des gespeicherten Schlüssels stimmen.",
    invalid: "Ungültiger API-Schlüssel. Verwende nur einen API-Schlüssel von Anthropic.",
    stale: "Der Schlüssel hat sich geändert. Prüfe die aktuelle Version, bevor du fortfährst.",
    pending: "Bestätigung steht aus. Prüfe den Stand vor dem nächsten Versuch.",
    uncertain: "Änderung nicht bestätigt. Prüfe die aktuelle Version vor dem nächsten Versuch.",
    denied: "Sitzung oder Zugriff geändert. Melde dich erneut im Arbeitsbereich an.",
    label: "Neuer API-Schlüssel", hint: "Gib nie ein Abo-Token ein. Gespeicherte Schlüssel können nicht angezeigt werden.",
    add: "Schlüssel hinzufügen", rotate: "Schlüssel ersetzen", validate: "Schlüssel prüfen",
    validation: "Die Prüfung kontrolliert Schlüssel und Version in Infisical. Sie ruft kein Modell auf.",
    revoke: "Schlüssel widerrufen", warn: "Schlüssel aus der Software Factory entfernen und weitere Nutzung sperren? Widerrufe ihn bei Anthropic separat.",
    confirm: "Ja, Schlüssel widerrufen", cancel: "Abbrechen", refresh: "Erneut prüfen",
  },
};

export function credentialPage({ actor, lang, theme, nonce, token }: {
  actor: string; lang: "de" | "en"; theme: "light" | "navy"; nonce: string; token: string;
}) {
  // All interpolated values are fixed labels, checked enums or host-generated
  // values. The actor must have passed the GitHub login grammar.
  const t = labels[lang];
  return `<!doctype html>
<html lang="${lang}" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="csrf-token" content="${token}">
<title>${t.title} · Software Factory</title>
<style nonce="${nonce}">
:root { --bg:#f3f6fb; --tile:white; --fg:#142744; --accent:#164ca1; --edge:#697891 }
:root[data-theme=navy] { --bg:#0a162b; --tile:#162740; --fg:#f1f6ff; --accent:#9bcaff; --edge:#91a4c0; color-scheme:dark }
body { font:1rem/1.5 system-ui,sans-serif; color:var(--fg); background:var(--bg); overflow-wrap:anywhere; margin:0 }
main { margin:3vh auto; max-width:34rem; background:var(--tile); border-radius:1rem; padding:clamp(1rem,4vw,2rem) }
h1 { margin:0; line-height:1.2; font-size:1.6rem }
label,#message { font-weight:700 }
#message { border-inline-start:.25rem solid var(--accent); padding-inline-start:.7rem }
code { display:block; user-select:all }
button,input { border:1px solid var(--edge); border-radius:.5rem; padding:.6rem; background:var(--tile);
  color:var(--fg); font:inherit; margin:.25rem 0; max-width:100%; box-sizing:border-box }
input { width:100% }
button { cursor:pointer; color:var(--accent); overflow-wrap:anywhere }
#submit,#confirm { color:var(--tile); background:var(--accent) }
:focus-visible { outline:.2rem solid var(--accent); outline-offset:.15rem }
</style>
</head>
<body>
<main>
<h1>${t.title}</h1>
<p>${t.owner} · <strong>@${actor}</strong></p>
<p>${t.intro}</p>
<p id="message" tabindex="-1" role="status">${t.loading}</p>
<p id="reference" hidden>${t.version}<code id="version"></code></p>
<div id="entry" hidden>
  <label for="key">${t.label}</label>
  <input id="key" type="password" autocomplete="off" spellcheck="false" autocapitalize="off" aria-describedby="hint">
  <div id="hint">${t.hint}</div>
  <button id="submit"></button>
</div>
<div id="existing" hidden>
  <p>${t.validation}</p>
  <button id="validate">${t.validate}</button>
  <button id="revoke">${t.revoke}</button>
</div>
<div id="confirmation" hidden>
  <p id="warning">${t.warn}</p>
  <button id="cancel">${t.cancel}</button>
  <button id="confirm" aria-describedby="warning">${t.confirm}</button>
</div>
<button id="refresh" hidden>${t.refresh}</button>
</main>
<script nonce="${nonce}">
"use strict";
const t = ${JSON.stringify(t)}, el = id => document.getElementById(id);
const field = el("key"), message = el("message");
let version, action, pending, busy = false;
function hide() {
  field.value = "";
  el("version").textContent = "";
  for (const id of ["entry", "existing", "confirmation", "reference", "refresh"]) el(id).hidden = true;
}
function notify(state, detail) {
  message.dataset.state = state;
  message.textContent = t[state] + (detail && state !== detail ? " " + t[detail] : "");
}
function paint(data) {
  const state = data.status;
  const result = data.outcome || (pending ? "uncertain" : state);
  // A recorded rejection is final. An unreachable store cannot settle it.
  if (data.outcome && result !== "pending" && state !== "unavailable") pending = undefined;
  notify(result, state);
  el("refresh").hidden = false;
  if (state === "held" || state === "unavailable" || result === "pending") return;
  version = data.version || "new";
  const withdrawn = state === "withdrawn";
  const existing = state === "active" || state === "exhausted" || withdrawn;
  action = existing ? "rotate" : "add";
  el("submit").textContent = t[action];
  el("entry").hidden = withdrawn;
  el("validate").hidden = withdrawn;
  el("existing").hidden = el("reference").hidden = !existing;
  if (existing) el("version").textContent = version;
}
function post(route, body) {
  return fetch("/credentials/" + route, {
    method:"POST", headers:{"content-type":"application/json","x-csrf-token":document.querySelector('meta[name=csrf-token]').content},
    cache:"no-store", credentials:"same-origin", redirect:"manual", signal:AbortSignal.timeout(20000),
    body:JSON.stringify(body)
  }).then(response => {
    if (response.type === "opaqueredirect" || [401,403,404].includes(response.status)) throw "denied";
    if (!response.ok) throw "unavailable";
    return response.json();
  });
}
function check() {
  return post("status", pending ? { requestId:pending.requestId } : {});
}
async function request(change, initial = false) {
  if (busy) return;
  const writeKey = change === "add" || change === "rotate";
  if (writeKey && !/^sk-ant-api03-[A-Za-z0-9_-]{16,480}$/.test(field.value)) {
    field.value = "";
    notify("invalid");
    field.focus();
    return;
  }
  busy = true;
  notify(change ? "saving" : "loading");
  try {
    if (change && (pending?.action !== change || pending.expected !== version)) {
      pending = {action:change, expected:version, requestId:crypto.randomUUID()};
    }
    const response = change ? post("manage", writeKey ? {...pending, key:field.value} : pending) : check();
    hide();
    // Never automatically resend a key. Recover a missing reply with just
    // the operation ID. An explicit retry can reuse that ID and old version.
    const data = await response.catch(error => {
      if (!change || error === "denied") throw error;
      return check();
    });
    paint(data);
  } catch (error) {
    hide();
    const denied = error === "denied";
    notify(denied ? "denied" : pending ? "uncertain" : "unavailable");
    el("refresh").hidden = denied;
  } finally {
    busy = false;
    if (!initial) message.focus();
  }
}
el("submit").onclick = () => request(action);
el("validate").onclick = () => request("validate");
el("revoke").onclick = () => {
  hide();
  el("confirmation").hidden = false;
  el("cancel").focus();
};
el("cancel").onclick = () => request();
el("confirm").onclick = () => request("revoke");
el("refresh").onclick = () => request();
window.addEventListener("pagehide", hide);
window.addEventListener("pageshow", e => { if (e.persisted) request(); });
request(undefined, true);
</script>
</body></html>`;
}
