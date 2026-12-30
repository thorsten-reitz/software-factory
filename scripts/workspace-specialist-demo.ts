// Two loopback identities share a synthetic PR. No requests go to GitHub.
import { once } from "node:events";
import type { TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import { specialistFixture } from "../admin/workspace-specialist-fixture.ts";
import { workspaceServer } from "./workspace-run-demo.ts";

if (import.meta.main) {
  const [port = "0", lang = "en", theme = "light", mode = "required", extra] = process.argv.slice(2);
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || (lang !== "en" && lang !== "de") ||
      (theme !== "light" && theme !== "navy") ||
      (mode !== "required" && mode !== "optional") || extra !== undefined)
    throw Error("Expected [port] [en|de] [light|navy] [required|optional]");

  // Register the shared fixture's teardown for the lifetime of this process.
  const lifetime = { after(cleanup: () => void) { process.once("exit", cleanup); } } as TestContext;
  const { cfg, sources } = specialistFixture(lifetime, lang, theme, mode);
  const handle = createHandler(() => cfg, undefined, async () => [], sources);
  const servers = ["owner", "author"].map(login =>
    workspaceServer(login, cfg.admin!.domain, ["/workspace/perspectives", "/workspace/specialists"], handle));
  const close = () => servers.forEach(server => server.close());
  try {
    const urls = await Promise.all(servers.map(async (server, i) => {
      server.listen(i ? 0 : Number(port), "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string" || address.address !== "127.0.0.1") throw Error("Loopback unavailable");
      return "http://127.0.0.1:" + address.port + "/workspace?view=work&project=off-engine";
    }));
    console.log("Owner " + urls[0] + "\nAuthor " + urls[1]);
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, close);
  } catch (error) {
    close();
    throw error;
  }
}
