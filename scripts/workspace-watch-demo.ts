// Loopback walkthrough. All GitHub reads, audiences and repositories belong
// to the disposable fixture. The workspace can only request watch operations.
import { watchFixture } from "../admin/workspace-watch-fixture.ts";
import { workspaceServer } from "./workspace-run-demo.ts";

if (import.meta.main) {
  const [port = "0", login = "keeper", scenario = "normal", extra] = process.argv.slice(2);
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || !["keeper","reader"].includes(login) ||
      !["normal","lost","advance"].includes(scenario) || extra !== undefined)
    throw Error("Expected [port] [keeper|reader] [normal|lost|advance]");

  const f = await watchFixture();
  const domain = f.cfg.admin!.domain;
  const path = "/workspace/watches";
  process.once("exit", f.cleanup);

  // The reader has no setup rights. Register the example as the maintainer
  // before serving the reader's first request.
  if (login === "reader") {
    const origin = "https://" + domain;
    const call = async (body?: object, token = "") => {
      const response = await f.handler(new Request(origin + path, {
        method: body ? "POST" : "GET", body: JSON.stringify(body),
        headers: { "x-forwarded-user": "keeper", origin, "content-type": "application/json", "x-csrf-token": token },
      }));
      if (!response.ok) throw Error("Could not prepare the synthetic OFF example");
      return response.json();
    };
    const { revision, token, scopes } = await call();
    const { id, version } = scopes.find(s => s.id === "off").sources.find(s => s.id === "handbook");
    const change = { revision, id, version, action: "add", branch: "main", root: "" };
    const { confirmation } = await call(change, token);
    await call({ ...change, confirmation }, token);
    await f.tick();
  }

  let drop = scenario === "lost", advance = false, closed = false;
  const server = workspaceServer(login, domain, [path], async request => {
    const submitted = request.method === "POST" && scenario === "advance" ? await request.clone().json() : null;
    const response = await f.handler(request);
    if (response.status === 202) {
      if (submitted?.action === "add") advance = true;
      if (drop) {
        drop = false;
        return new Response(null, { status: 503 });
      }
    }
    return response;
  });
  async function step() {
    await f.tick();
    if (advance) {
      advance = false;
      f.advance();
    }
    if (!closed) setTimeout(step, 350).unref();
  }
  server.listen(Number(port), "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string")
      console.log("OFF context (" + login + ") http://127.0.0.1:" + address.port + "/workspace?view=context");
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { closed = true; server.close(); });
  await step();
}
