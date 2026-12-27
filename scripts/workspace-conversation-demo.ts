// Local OFF test only. The scheduler consumes the same request files as a
// separately hosted worker. HTTP has no dispatch or adoption callback.
import { conversationFixture } from "../runner/workbench-conversation-fixture.ts";
import { demoOptions, serveWorkbench } from "./workspace-run-demo.ts";

if (import.meta.main) {
  const { port, mode } = demoOptions(["normal", "owner", "review", "lost", "disabled", "interrupt", "queued"]);
  const { f, worker, handler } = conversationFixture(undefined, mode === "interrupt");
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
