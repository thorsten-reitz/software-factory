// A private controller, one recorded candidate and a fixed identity.
// No worker, production inventory, provider, credential or GitHub request.
import { controllerFixture } from "../admin/workspace-rehearsal-fixture.ts";
import { workspaceServer } from "./workspace-run-demo.ts";

if (import.meta.main) {
  const [port = "0",login = "owner",scenario = "normal",extra] = process.argv.slice(2);
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || extra ||
      !["owner","author","contributor","partial","auditor"].includes(login) ||
      !["normal","missing","changed","revoked","uncertain"].includes(scenario))
    throw Error("Expected [port] [owner|author|contributor|auditor|partial] [normal|missing|changed|revoked|uncertain]");
  const f = controllerFixture();
  process.once("exit",f.cleanup);
  if (scenario === "missing") delete f.source.observations.assistant;
  if (scenario === "changed") f.source.head = "c".repeat(40);
  if (scenario === "revoked") f.packet.access.readers = [];
  if (scenario !== "normal") f.save();
  const path = "/workspace/rehearsals", handle = f.handler();
  let lose = scenario === "uncertain";
  const server = workspaceServer(login,f.cfg.admin.domain,[path],async req => {
    const result = await handle(req);
    if (req.method === "POST" && result.ok && lose) {
      lose = false;
      return new Response(null,{status:503});
    }
    return result;
  });
  server.listen(Number(port),"127.0.0.1",() => {
    const a = server.address();
    if (a && typeof a !== "string")
      console.log("Release rehearsal (" + login + ") http://127.0.0.1:" + a.port + "/workspace?view=work#rehearsals");
  });
  for (const signal of ["SIGINT","SIGTERM"]) process.once(signal,() => server.close());
}
