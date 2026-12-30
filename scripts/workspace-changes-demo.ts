// Review the same OFF PR from two personal baselines. All inputs are local.
import { once } from "node:events";
import type { TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import { changesFixture, changesModes } from "../admin/workspace-changes-fixture.ts";
import { workspaceServer } from "./workspace-run-demo.ts";

if (import.meta.main) {
  const [port = "0", lang = "en", theme = "light", name = "current", extra] = process.argv.slice(2);
  const mode = changesModes.find(value => value === name);
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || (lang !== "en" && lang !== "de") ||
      (theme !== "light" && theme !== "navy") || !mode || extra !== undefined)
    throw Error("Expected [port] [en|de] [light|navy] [" + changesModes.join("|") + "]");

  const lifetime = { after(cleanup: () => void) { process.once("exit", cleanup); } } as TestContext;
  const { cfg, sources } = changesFixture(lifetime, lang, theme, mode);
  const handle = createHandler(() => cfg, undefined, async () => [], sources);
  const servers = ["owner", "contributor"].map(login =>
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
    console.log("Owner " + urls[0] + "\nContributor " + urls[1]);
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, close);
  } catch (error) {
    close();
    throw error;
  }
}
