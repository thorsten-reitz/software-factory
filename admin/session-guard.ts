// Both private surfaces must revalidate even when the browser restores a page
// without an HTTP request. Never restore private HTML from the page cache.
export const SESSION_JS = `
const sessionGuard = (() => {
  // Older consoles remembered repository names across accounts.
  try { localStorage.removeItem("sf-folded"); } catch {}
  const root = document.documentElement;
  const app = document.getElementById("app");
  const warning = document.createElement("p");
  warning.setAttribute("role", "status");
  warning.hidden = true;
  warning.textContent = root.lang === "de" ? "Verbindung unterbrochen. Sitzung wird erneut geprüft." : "Connection lost. Retrying the session check.";
  document.body.append(warning);
  const { login, session, operator, revision } = document.body.dataset;
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("sf-session") : null;
  let closed = false, generation = 0, retry;
  function clear(keepView = false) {
    if (closed) return;
    try {
      if (!keepView && revision && window.history.state?.scope) window.history.replaceState(null, "");
    } catch { /* A blocked History API must never prevent sign-out. */ }
    closed = true;
    root.hidden = true;
    channel?.close();
    document.body.replaceChildren();
    document.querySelector('meta[name="csrf"]')?.remove();
    delete document.body.dataset.login;
    window.dispatchEvent(new Event("session-ended"));
  }
  function restart() {
    if (closed) return;
    clear();
    location.replace("/");
  }
  document.querySelector('a[href="/oauth2/sign_out"]').addEventListener("click", () => {
    channel?.postMessage("sign-out");
    clear();
  });
  channel?.addEventListener("message", event => {
    if (event.data !== "sign-out") return;
    clear();
    // Do not immediately sign in again in a different tab.
    const link = document.createElement("a");
    link.href = "/";
    link.textContent = root.lang === "de" ? "Erneut anmelden" : "Sign in again";
    document.body.append(link);
    root.hidden = false;
  });
  window.addEventListener("pagehide", () => {
    // Give the active view a synchronous chance to start a keepalive save
    // before session-ended removes the private UI. Never do this at sign-out.
    if (!closed) window.dispatchEvent(new Event("session-leaving"));
    clear(true);
  });
  window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    if (revision) location.reload();
    else location.replace("/");
  });
  async function check() {
    if (closed || document.hidden) return;
    const current = ++generation;
    try {
      const res = await fetch(session, { cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(10000) });
      if (closed || current !== generation) return;
      // 404: after a rollback the server is older than this page and has no session check. Load its own page.
      if (res.type === "opaqueredirect" || [401, 403, 404].includes(res.status)) return restart();
      if (!res.ok) throw new Error("Session check unavailable");
      if (!res.headers.get("content-type")?.startsWith("application/json")) return restart();
      const identity = await res.json();
      if (closed || current !== generation) return;
      if (identity.login !== login || String(identity.operator) !== operator) return restart();
      // A still-authorised member may have lost part of their scope. Rebuild
      // the current view from the new revision before showing it again.
      if (revision && identity.revision !== revision) {
        clear();
        location.reload();
        return;
      }
      warning.hidden = true;
      app.hidden = false;
      window.dispatchEvent(new Event("session-validated"));
    } catch {
      if (closed || current !== generation) return;
      // A rollout can briefly interrupt the proxy. Retain drafts behind a
      // neutral message until the same account is verified again.
      app.hidden = true;
      window.dispatchEvent(new Event("session-unavailable"));
      warning.hidden = false;
      // A restart takes seconds. Do not leave the page empty until the next regular check.
      clearTimeout(retry);
      retry = setTimeout(check, 3000);
    }
    root.hidden = false;
  }
  document.addEventListener("visibilitychange", () => {
    if (closed) return;
    if (document.hidden) { ++generation; root.hidden = true; }
    else check();
  });
  window.addEventListener("focus", check);
  const timer = setInterval(check, 30000);
  window.addEventListener("session-ended", () => { clearInterval(timer); clearTimeout(retry); });
  return { restart, get closed() { return closed; } };
})();
`;
