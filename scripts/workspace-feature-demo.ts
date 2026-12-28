// Only this disposable loopback host supplies a simulated reviewer. Neither
// reviewer actions nor the recording receiver are routes in the admin server.
import { featureFixture } from "../admin/workspace-feature-fixture.ts";
import { demoOptions, workspaceServer } from "./workspace-run-demo.ts";

const reviewer = `
(() => {
  const root = document.getElementById("feature"), de = document.documentElement.lang === "de";
  const url = "/workspace/feature-demo-review";
  new MutationObserver(async () => {
    const state = root.querySelector("[data-review=created], [data-handover=confirmed]");
    if (!state || state.dataset.demo) return;
    state.dataset.demo = "loading";
    const clarify = !!state.dataset.handover;
    const control = document.createElement("button");
    control.type = "button";
    let id;
    if (!clarify) {
      const data = await (await fetch(url)).json();
      if (!state.isConnected || !data.id) return;
      id = data.id;
      const proposal = document.createElement("pre");
      proposal.textContent = data.path + "\\n" + data.spec + "\\nfeatures/INDEX.md\\n" + data.index;
      state.append(proposal);
    }
    control.dataset.demo = clarify ? "clarify" : "merge";
    control.textContent = clarify ? (de ? "Test · Rückfrage stellen" : "Test · Ask for clarification")
      : (de ? "Test · PR prüfen und übernehmen" : "Test · Approve and merge PR");
    control.onclick = async () => {
      control.disabled = true;
      const result = await fetch(url,{method:"POST",body:JSON.stringify({id,clarify})});
      if (result.ok && state.isConnected) root.querySelector("[data-feature=refresh]").click();
    };
    state.append(control);
  }).observe(root,{subtree:true,childList:true});
})();
`;

if (import.meta.main) {
  const { port, mode } = demoOptions(["normal","lost"]);
  const { cfg, f, handler, recorded, tick, h, queue } = await featureFixture();
  // Once the simulated reviewer has merged the specification, the recorded
  // implementation adds an unexpected file beyond the documentation brief.
  if (mode === "normal") queue.features!.changeDiff = (_,snapshot,path) =>
    snapshot.specs[path] ? { base:snapshot.head, head:"d".repeat(40), complete:true,
      paths:["docs/guide.md","src/auth/login.ts"] } : undefined;
  process.once("exit", f.cleanup);
  let lose = mode === "lost";
  h.controls.lost = lose;
  const review = "/workspace/feature-demo-review", endpoint = "/workspace/features";
  const writes = [review,endpoint,"/workspace/notebook","/workspace/notebook-ask"];
  const server = workspaceServer("owner",cfg.admin!.domain,writes,async req => {
    const path = new URL(req.url).pathname;
    if (path === review) {
      const proposal = [...recorded.changes].find(([,r]) => !r.commit && !r.rejected);
      if (req.method === "GET") return Response.json(proposal ? { id:proposal[0], ...proposal[1] } : {},
        { headers:{"cache-control":"no-store"} });
      const {id,clarify} = await req.json();
      if (clarify && h.events.length) h.controls.clarification = true;
      else if (!proposal || proposal[0] !== id || !recorded.merge()) return new Response(null,{status:409});
      await tick();
      return new Response(null,{status:204});
    }
    const action = path === endpoint && req.method === "POST" ? (await req.clone().json()).action : undefined;
    if (action === "open") await tick();
    const response = await handler(req);
    if (path === endpoint + ".js" && response.ok)
      return new Response(await response.text() + "\n" + reviewer, { headers: response.headers });
    if (response.ok && (action === "publish" || action === "confirm")) {
      await tick();
      if (action === "confirm" && lose) {
        lose = false;
        return new Response(null,{status:503});
      }
    }
    return response;
  });
  server.listen(port,"127.0.0.1",() => {
    const address = server.address();
    if (address && typeof address !== "string")
      console.log("Specifications (" + mode + ") http://127.0.0.1:" + address.port + "/workspace?view=context#notebook");
  });
  for (const signal of ["SIGINT","SIGTERM"]) process.once(signal,() => server.close());
}
