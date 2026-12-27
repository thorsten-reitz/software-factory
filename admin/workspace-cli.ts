// Private, host-only inspection and publication. No HTTP routes call this module.
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { loadConfig, type Config } from "../runner/config.ts";
import { openAnswers, releaseAnswer } from "../runner/answer-request.ts";
import { inspectMap, validateMap } from "./workspace-map.ts";
import { activateWorkspace, inspectWorkspace, previewWorkspace } from "./workspace-store.ts";

const usage = `Usage: factory-admin workspace
  validate DRAFT.json
  preview DRAFT.json
  activate DRAFT.json --approve DIGEST --review REFERENCE
  inspect [ARCHIVED_REVISION]
  preview-rollback ARCHIVED_REVISION
  rollback ARCHIVED_REVISION --approve DIGEST --review REFERENCE
  answers
  release-answer ID    only after looking for the answer on GitHub`;

export function workspaceCommand(cfg: Config, args: string[], actor: string) {
  const [command, target, approveFlag, approval, reviewFlag, review] = args;
  if (command === "inspect" && args.length <= 2) return inspectWorkspace(cfg, target);
  if (command === "answers" && args.length === 1) return openAnswers(cfg);
  if (command === "release-answer" && args.length === 2) return releaseAnswer(cfg, target, actor);
  const write = command === "activate" || command === "rollback";
  if (!target || (write ? args.length !== 6 || approveFlag !== "--approve" || reviewFlag !== "--review"
    : args.length !== 2 || !["validate", "preview", "preview-rollback"].includes(command))) {
    throw new Error(usage);
  }
  const source = command === "rollback" || command === "preview-rollback"
    ? { rollback: target } : { draft: JSON.parse(readFileSync(target, "utf8")) };
  if (command === "validate") return { valid: true, ...inspectMap(validateMap(source.draft, cfg.repos), cfg.repos) };
  if (write) return activateWorkspace(cfg, source, approval, review, actor);
  return previewWorkspace(cfg, source);
}

if (import.meta.main) {
  try {
    const result = workspaceCommand(loadConfig(), process.argv.slice(2), process.env.SUDO_USER || userInfo().username);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Workspace command failed");
    process.exitCode = 1;
  }
}
