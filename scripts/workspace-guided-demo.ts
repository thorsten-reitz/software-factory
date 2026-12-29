// Three fixed loopback identities sharing one disposable controller.
// Only the recording uses an in-process scheduler. HTTP never drives work.
import { once } from "node:events";
import { effortPending } from "../runner/guided-effort.ts";
import { guidedFixture } from "../runner/guided-fixture.ts";
import { guidedEffortScope, guidedStores } from "../runner/guided-state.ts";
import { guidedCycle } from "../runner/guided-worker.ts";
import { visibleRehearsal } from "../runner/rehearsal-record.ts";
import { stagingLocal } from "../runner/staging-local.ts";
import { stagingStores } from "../runner/staging-requests.ts";
import { stagingCycle } from "../runner/staging-worker.ts";
import { demoOptions, workspaceServer } from "./workspace-run-demo.ts";

type Fixture = ReturnType<typeof guidedFixture>;
export async function guidedViews(f:Fixture,port:number,mode:string) {
  const handle = f.handler();
  let lose = mode === "lost";
  const path = "/workspace/rehearsals";
  const logins = ["owner","author","contributor"] as const;
  let demoPorts:Record<typeof logins[number],number> | undefined;
  const servers = logins.map(login =>
    workspaceServer(login,f.cfg.admin.domain,[path],async req => {
      // Drop the saved request's response, never an automatic time update.
      const drop = lose && req.method === "POST" && (await req.clone().json().catch(() => null))?.operation === "request";
      const res = await handle(req);
      if (drop && res.ok) {
        lose = false;
        return new Response(null,{status:503});
      }
      // Only the loopback walkthrough knows about the other demo views.
      // Each link opens the same record under its destination's fixed login.
      const url = new URL(req.url);
      if (!res.ok || !demoPorts || url.pathname !== path || !url.searchParams.has("run")) return res;
      const body = await res.json();
      if (!body.record?.recording || !body.guided) throw Error("Expected a guided recording");
      // Offer only outstanding time handoffs, never another person's entries.
      const demoPending = body.effort.finished ? logins.filter(person => {
        const view = visibleRehearsal(f.cfg,person,body.record.run);
        return view && effortPending(f.cfg,view);
      }) : undefined;
      return Response.json({...body,demoPorts,demoPending},{status:res.status,headers:res.headers});
    }));
  try {
    const ports = await Promise.all(servers.map(async (server,i) => {
      server.listen(i ? 0 : port,"127.0.0.1");
      await once(server,"listening");
      const a = server.address();
      if (!a || typeof a === "string" || a.address !== "127.0.0.1") throw Error("Loopback unavailable");
      return a.port;
    }));
    demoPorts = {owner:ports[0],author:ports[1],contributor:ports[2]};
    return {servers,ports};
  } catch (error) {
    servers.forEach(s => s.close());
    throw error;
  }
}

if (import.meta.main) {
  const {port,mode} = demoOptions(["normal","lost"]);
  const f = guidedFixture();
  process.once("exit",f.cleanup);
  const {servers,ports} = await guidedViews(f,port,mode);
  const urls = ports.map(p => "http://127.0.0.1:"+p+"/workspace?view=work#rehearsals");
  console.log("Start here · Operator + project owner "+urls[0]+
    "\nIndependent reviewer "+urls[1]+"\nConsultant (time only) "+urls[2]);
  const load = () => f.cfg;
  let second = false;
  function nextRecordingAvailable() {
    const run = f.source.run, work = guidedStores(f.cfg,run).work.read()?.value;
    if (!work?.finishedAt) return false;
    if (!work.stopped) return guidedEffortScope(f.cfg,run)?.complete;
    // A failed exercise may offer a fresh, unapproved attempt after
    // verified removal. Never resume, replace or replay uncertain work.
    if (work.stopped !== "failed" || !work.seal?.failed || work.uncertain) return false;
    const stage = stagingStores(f.cfg,run).observations.read()?.value;
    return stage?.stoppedAt && !stage.reason && stage.receipts.at(-1)?.removed;
  }
  async function cycle() {
    await guidedCycle(load);
    await stagingCycle(load,() => stagingLocal(f.root));
    if (!second && nextRecordingAvailable()) {
      second = true;
      f.again();
    }
    if (servers[0].listening) setTimeout(cycle,350).unref();
  }
  void cycle();
  for (const signal of ["SIGINT","SIGTERM"]) process.once(signal,() => servers.forEach(s => s.close()));
}
