// Two fixed loopback identities. The fixture owns an isolated, synthetic
// repository and a recording of a contribution. No external sign-in or CLI.
import type { TestContext } from "node:test";
import { localFixture } from "../runner/local-handover-fixture.ts";
import { workspaceServer } from "./workspace-run-demo.ts";

const cleanup: (() => void)[] = [];
process.once("exit", () => { for (const fn of cleanup.reverse()) fn(); });
const demo = await localFixture({ after(fn: () => void) { cleanup.push(fn); } } as unknown as TestContext);
const servers = ["owner", "contributor"].map(login => {
  const server = workspaceServer(login, demo.cfg.admin!.domain, ["/workspace/local"], demo.handle);
  return server.listen(0, "127.0.0.1", () => {
    const addr = server.address();
    if (addr && typeof addr !== "string")
      console.log(login + " http://127.0.0.1:" + addr.port + "/workspace?view=local");
  });
});
console.log("Synthetic branch road-review\nCommit " + demo.candidate.commit + "\nOptional evidence " + demo.candidate.evidence);
const timer = setInterval(() => {
  demo.local.tick();
  demo.record();
}, 500);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  clearInterval(timer);
  for (const server of servers) server.close();
});
