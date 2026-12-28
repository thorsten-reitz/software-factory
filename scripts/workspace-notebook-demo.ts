// Private loopback example. Both the watch reader and proposal receiver are
// recording doubles. No environment credentials, GitHub calls or model.
import { notebookFixture } from "../admin/workspace-notebook-fixture.ts";
import { tickProposals } from "../runner/context-proposal.ts";
import { workspaceServer } from "./workspace-run-demo.ts";

if (import.meta.main) {
  const [port = "0", actor = "owner", extra] = process.argv.slice(2);
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || !["owner","partial","reader"].includes(actor) || extra)
    throw Error("Expected [port] [owner|partial|reader]");
  const f = notebookFixture();
  process.once("exit", f.cleanup);
  const server = workspaceServer(actor, f.cfg.admin!.domain, ["/workspace/notebook","/workspace/notebook-ask"], f.handler);
  server.listen(Number(port), "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string")
      console.log("Notebook (" + actor + ") http://127.0.0.1:" + address.port + "/workspace?view=context#notebook");
  });
  let stopped = false;
  async function tick() {
    await tickProposals(f.cfg, f.adapter, f.secret, async () => ({ status: "created", number: 17 }));
    if (!stopped) setTimeout(tick, 400).unref();
  }
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { stopped = true; server.close(); });
  await tick();
}
