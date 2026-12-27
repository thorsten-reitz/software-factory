// Local OFF test only. The scheduler consumes the same request files as a
// separately hosted worker. HTTP has no dispatch or adoption callback.
import { setTimeout as delay } from "node:timers/promises";
import { conversationFixture } from "../runner/workbench-conversation-fixture.ts";
import { demoOptions, serveWorkbench } from "./workspace-run-demo.ts";

if (import.meta.main) {
  const { port, mode } = demoOptions(["normal", "owner", "review", "lost", "disabled", "interrupt", "queued"]);
  const { f, worker, handler, respond } = conversationFixture(undefined, mode === "interrupt");
  // This demo shares its event loop with HTTP. Yield like a network
  // provider so a chain of recording replies cannot starve session checks.
  const reply = respond.next;
  respond.next = async (...args) => {
    await delay(0);
    return reply(...args);
  };
  process.once("exit", f.cleanup);
  if (mode === "disabled") f.cfg.workbenchAssistant = { enabled: false };
  if (mode === "review") f.rule.require = "exact";
  await serveWorkbench({
    port, mode, domain: f.cfg.admin!.domain, endpoint: "/workspace/conversation", handle: handler(),
    async step() {
      if (mode !== "queued") await worker.tick();
      if (mode === "review" && worker.reviews.list("author", f.repo).some(r => r.status === "submitted"))
        await worker.processReview();
    },
  });
}
