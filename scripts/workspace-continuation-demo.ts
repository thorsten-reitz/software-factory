// One interrupted OFF session per launch, with an isolated test receiver.
import { unlinkSync, writeFileSync } from "node:fs";
import { workbenchContinuation } from "../runner/workbench-continuation.ts";
import { continuationRecording } from "../runner/workbench-continuation-recording.ts";
import { workbenchHandler } from "../runner/workbench-recording.ts";
import { demoOptions, serveWorkbench } from "./workspace-run-demo.ts";

if (import.meta.main) {
  const { port, mode } = demoOptions(["normal", "lost", "source", "corrupt", "missing", "denied"]);
  const f = await continuationRecording();
  process.once("exit", f.cleanup);
  const broker = workbenchContinuation(f.host, f.key, f.target, f.adapter);
  if (mode === "source") f.source.sourceRevision = "2026-12-11T15:00:00.000Z";
  if (mode === "corrupt") writeFileSync(f.checkpoint, "{");
  if (mode === "missing") unlinkSync(f.checkpoint);
  if (mode === "denied") f.records[0].resourceAccess = false;
  await serveWorkbench({
    port, mode, domain: f.cfg.admin!.domain, endpoint: "/workspace/continuation",
    handle: workbenchHandler(f, undefined, broker.catalogue),
    async step() { await broker.tick(); },
  });
}
