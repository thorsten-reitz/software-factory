// Three fixed loopback identities sharing one disposable controller.
// Only the recording uses an in-process scheduler. HTTP never drives work.
import { once } from "node:events";
import { guidedFixture } from "../runner/guided-fixture.ts";
import { guidedEffortScope } from "../runner/guided-state.ts";
import { guidedCycle } from "../runner/guided-worker.ts";
import { stagingLocal } from "../runner/staging-local.ts";
import { stagingCycle } from "../runner/staging-worker.ts";
import { demoOptions, workspaceServer } from "./workspace-run-demo.ts";

if (import.meta.main) {
  const {port,mode} = demoOptions(["normal","lost"]);
  const f = guidedFixture(), handle = f.handler();
  process.once("exit",f.cleanup);
  let lose = mode === "lost", second = false;
  const servers = ["owner","author","contributor"].map(login =>
    workspaceServer(login,f.cfg.admin.domain,["/workspace/rehearsals"],async req => {
      const res = await handle(req);
      if (lose && req.method === "POST" && res.ok) {
        lose = false;
        return new Response(null,{status:503});
      }
      return res;
    }));
  const urls = await Promise.all(servers.map(async (server,i) => {
    server.listen(i ? 0 : port,"127.0.0.1");
    await once(server,"listening");
    const a = server.address();
    if (!a || typeof a === "string") throw Error("Loopback unavailable");
    return "http://127.0.0.1:"+a.port+"/workspace?view=work#rehearsals";
  }));
  console.log("Operator "+urls[0]+"\nIndependent reviewer "+urls[1]+"\nConsultant "+urls[2]);
  const load = () => f.cfg;
  async function cycle() {
    await guidedCycle(load);
    await stagingCycle(load,() => stagingLocal(f.root));
    if (!second && guidedEffortScope(f.cfg,f.source.run)?.complete) {
      second = true;
      f.again();
    }
    if (servers[0].listening) setTimeout(cycle,350).unref();
  }
  void cycle();
  for (const signal of ["SIGINT","SIGTERM"]) process.once(signal,() => servers.forEach(s => s.close()));
}
