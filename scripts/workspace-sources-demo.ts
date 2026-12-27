// Isolated recording only. A citation button carries an opaque reference.
// The browser receives a passage only after a new, authorised host lookup.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { sourceWalkthrough } from "../runner/workbench-sources-fixture.ts";

const copy = {
  en: {
    demo: "Synthetic recording", question: "What do the road network checks cover?",
    complete: "The search covered all authorised sources.",
    partial: "The search covered only some authorised sources. Other matches may exist.",
    inspect: "Inspect passage", passage: "Cited passage", close: "Close", file: "File",
    revision: "Revision", range: "Byte range", checking: "Checking access and revision…",
    unavailable: "The source or your access may have changed. Refresh the answer before trying again.",
    light: "Light", navy: "Navy",
  },
  de: {
    demo: "Synthetische Aufzeichnung", question: "Was prüfen die Tests für das Straßennetz?",
    complete: "Die Suche umfasste alle freigegebenen Quellen.",
    partial: "Die Suche erfasste nur einen Teil der freigegebenen Quellen. Weitere Treffer sind möglich.",
    inspect: "Textstelle prüfen", passage: "Zitierte Textstelle", close: "Schließen", file: "Datei",
    revision: "Version", range: "Bytebereich", checking: "Zugriff und Version werden geprüft…",
    unavailable: "Quelle oder Zugriffsrechte können sich geändert haben. Aktualisiere zunächst die Antwort.",
    light: "Hell", navy: "Dunkelblau",
  },
};
type Answer = ReturnType<Awaited<ReturnType<typeof sourceWalkthrough>>["answer"]>;
const token = /^[a-f0-9]{64}$/;

function page(url: URL, answer: Answer, nonce: string) {
  const lang = url.searchParams.get("lang") === "de" ? "de" : "en", t = copy[lang];
  const theme = url.searchParams.get("theme") === "navy" ? "navy" : "light";
  const other = theme === "light" ? "navy" : "light";
  const result = answer && answer.citations.every(id => token.test(id))
    ? `<p lang="en">${answer.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</p>
       <p class="coverage">${t[answer.coverage]}</p>
       ${answer.citations.map((id, i) =>
         `<button aria-haspopup="dialog" data-ref="${id}">${t.inspect} ${i + 1}</button>`).join(" ")}`
    : `<p role="status">${t.unavailable}</p>`;
  return `<!doctype html><html lang="${lang}" data-theme="${theme}">
<meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>OFF · ${t.demo}</title>
<style nonce="${nonce}">
  :root { --bg:#f1f6fa; --panel:#fff; --ink:#132d42; --accent:#005e66; }
  [data-theme=navy] { color-scheme:dark; --bg:#07182b; --panel:#112942; --ink:#edf6ff; --accent:#78e4d4; }
  * { box-sizing:border-box; overflow-wrap:anywhere; }
  body { background:var(--bg); color:var(--ink); font:1rem/1.5 system-ui,sans-serif; margin:5vh auto; width:min(92%,46rem); }
  header,nav { display:flex; flex-wrap:wrap; gap:1em; }
  header { justify-content:space-between; margin-bottom:1em; }
  a,.coverage,dt { color:var(--accent); }
  main,dialog { border:0; border-radius:.65rem; padding:clamp(1rem,4vw,2rem); background:var(--panel); color:var(--ink); }
  h1,h2 { margin:0; line-height:1.2; font-size:1.5rem; }
  button { font:inherit; cursor:pointer; color:var(--panel); background:var(--accent); padding:.45em .85em; border:0; border-radius:.4rem; margin:.3em 0; }
  :focus-visible { outline:.14rem solid var(--accent); outline-offset:.12rem; }
  dialog { width:min(92%,40rem); max-height:90vh; }
  dialog::backdrop { background:#061a31b8; }
  blockquote { white-space:pre-wrap; margin:1em 0; border-inline-start:.18em solid var(--accent); padding-inline-start:.8em; }
  dl { font-size:.85rem; } dd { margin:0 0 .5em; }
</style>
<header><strong>OFF · ${t.demo}</strong><nav>
  <a href="?lang=${lang === "de" ? "en" : "de"}&amp;theme=${theme}">${lang === "de" ? "English" : "Deutsch"}</a>
  <a href="?lang=${lang}&amp;theme=${other}">${t[other]}</a>
</nav></header>
<main><h1>${t.question}</h1>${result}</main>
<dialog aria-labelledby="title">
  <h2 id="title">${t.passage}</h2>
  <p role="status"></p>
  <section hidden>
    <blockquote lang="en"></blockquote>
    <dl><dt>${t.file}</dt><dd></dd><dt>${t.revision}</dt><dd></dd><dt>${t.range}</dt><dd></dd></dl>
  </section>
  <button autofocus>${t.close}</button>
</dialog>
<script nonce="${nonce}">
  const dialog = document.querySelector("dialog"), detail = dialog.querySelector("section");
  const notice = dialog.querySelector('[role="status"]');
  let current;
  dialog.querySelector("button").onclick = () => dialog.close();
  function clearPassage() {
    current?.abort();
    detail.hidden = true;
    for (const el of detail.querySelectorAll("blockquote,dd")) el.textContent = "";
  }
  dialog.onclose = () => { if (!dialog.open) clearPassage(); };
  window.onpagehide = () => { clearPassage(); dialog.close(); };
  for (const button of document.querySelectorAll("[data-ref]")) button.onclick = async () => {
    clearPassage();
    const request = current = new AbortController();
    notice.dataset.state = "checking";
    notice.textContent = "${t.checking}";
    dialog.showModal();
    try {
      const res = await fetch("/workspace/citation/" + encodeURIComponent(button.dataset.ref),
        { cache:"no-store", signal:request.signal });
      if (!res.ok) throw Error();
      const source = await res.json();
      if (!dialog.open || request !== current) return;
      const data = [source.text, source.path, source.revision, "[" + source.start + ", " + source.end + ")"];
      detail.querySelectorAll("blockquote,dd").forEach((el, i) => el.textContent = data[i]);
      detail.hidden = false;
      notice.dataset.state = "ready";
      notice.textContent = "";
    } catch {
      if (dialog.open && current === request) {
        notice.dataset.state = "denied";
        notice.textContent = "${t.unavailable}";
      }
    }
  };
</script></html>`;
}

if (import.meta.main) {
  const [port = "0", extra] = process.argv.slice(2);
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || extra !== undefined) throw Error("Expected [port]");
  const fixture = await sourceWalkthrough();
  process.on("exit", fixture.cleanup);
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    const address = server.address();
    if (req.method !== "GET" || !address || typeof address === "string" || req.headers.host !== "127.0.0.1:" + address.port ||
        !["none", "same-origin"].includes(req.headers["sec-fetch-site"]?.toString() ?? "none")) return res.writeHead(403).end();
    try {
      const origin = "http://" + req.headers.host, url = new URL(req.url!, origin);
      if (url.origin !== origin) return res.writeHead(404).end();
      if (url.pathname === "/workspace") {
        const nonce = randomBytes(16).toString("base64");
        const html = page(url, await fixture.answer(), nonce);
        res.setHeader("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; " +
          "connect-src 'self'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'");
        return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
      }
      const id = /^\/workspace\/citation\/([0-9a-f]{64})$/.exec(url.pathname)?.[1];
      if (id && !url.search && (await fixture.answer())?.citations.includes(id)) {
        const source = await fixture.open(id);
        if (source) {
          const { path, revision, start, end, text } = source;
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ path, revision, start, end, text }));
        }
      }
    } catch { /* Denied, stale and invented citations have the same empty response. */ }
    res.writeHead(404).end();
  });
  server.listen(Number(port), "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string") console.log("OFF http://127.0.0.1:" + address.port + "/workspace");
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}
