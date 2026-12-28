// Disposable project setup rehearsal. Only the host tick consumes requests.
// These two loopback ports fix the identity independently of visitor headers.
import { setupFixture } from "../admin/workspace-setup-fixture.ts";
import { demoOptions, workspaceServer } from "./workspace-run-demo.ts";

if (import.meta.main) {
  const { port, mode } = demoOptions(["normal","existing","lost","admission","owner","collision","timeout"]);
  const f = setupFixture(mode !== "normal");
  process.once("exit", f.cleanup);
  if (mode === "owner" || mode === "collision" || mode === "timeout" || mode === "admission") f.faults[mode] = true;
  let lose = mode === "lost", closed = false;
  const path = "/workspace/setup";
  const lead = workspaceServer("lead", f.cfg.admin!.domain, [path], async request => {
    const submission = request.method === "POST" ? await request.clone().json() : undefined;
    const response = await f.handler(request);
    if (submission?.action === "preview" && submission.draft?.create) f.faults.owner = f.faults.collision = false;
    if (lose && submission?.action === "confirm" && response.ok) {
      lose = false;
      return new Response(null, {status:503});
    }
    return response;
  });
  const consultant = workspaceServer("consultant", f.cfg.admin!.domain, [], f.handler);
  const url = (server: typeof lead) => {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing loopback address");
    return "http://127.0.0.1:" + address.port + "/workspace?view=projects";
  };
  lead.listen(port, "127.0.0.1", () => consultant.listen(0, "127.0.0.1", () =>
    console.log("Project lead " + url(lead) + "\nConsultant " + url(consultant))));
  for (const signal of ["SIGINT","SIGTERM"]) process.once(signal, () => {
    closed = true;
    lead.close();
    consultant.close();
  });
  async function cycle() {
    await f.tick();
    if (f.counts.created) f.faults.timeout = false;
    if (f.counts.refresh) f.faults.admission = false;
    if (!closed) setTimeout(cycle, 350).unref();
  }
  await cycle();
}
