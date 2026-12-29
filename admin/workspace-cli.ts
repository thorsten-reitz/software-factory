// Private, host-only inspection and publication. No HTTP routes call this module.
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { loadConfig, REPO_NAME, type Config } from "../runner/config.ts";
import { openAnswers, releaseAnswer } from "../runner/answer-request.ts";
import { assistanceStatus, engineeringStatus, type AssistantCatalogue } from "../runner/workbench-routing.ts";
import { inspectMap, validateMap } from "./workspace-map.ts";
import { activateWorkspace, inspectWorkspace, previewWorkspace } from "./workspace-store.ts";

const usage = `Usage: factory-admin workspace
  validate DRAFT.json
  preview DRAFT.json
  activate DRAFT.json --approve DIGEST --review REFERENCE
  inspect [ARCHIVED_REVISION]
  routes
  preview-rollback ARCHIVED_REVISION
  rollback ARCHIVED_REVISION --approve DIGEST --review REFERENCE
  answers
  release-answer ID    only after looking for the answer on GitHub`;

// Report the host capability and the gate for new repository work, even on
// an installation with no map. Neither is authority to run a particular job.
function routes(cfg: Config, catalogue?: AssistantCatalogue) {
  if (!Array.isArray(cfg.repos) || !cfg.repos.every(repo => typeof repo === "string" && REPO_NAME.test(repo)))
    throw new Error("Invalid repository inventory");
  const engineering = cfg.repos.map(repo => {
    const { mode, reason } = engineeringStatus(cfg, repo);
    return { repo, mode, reason };
  });
  const { mode, reason } = assistanceStatus(cfg, catalogue);
  return {
    assistance: { mode, reason }, engineering,
    heldIfPoliciesEnforced: engineering.filter(row => row.reason === "observed").map(row => row.repo),
    guidance: [
      "Check member and document access in the Workbench. Assistant settings do not change engineering eligibility.",
      "Test deployment holds Legacy across the host. Use a separate test installation for recordings.",
      "Review policy sources, linked projects and enforcePolicies before changing them. Drain affected jobs first.",
      "Session limits and supervised attempts remain separate holds. Check individual runs before recovery.",
    ],
  };
}

export function workspaceCommand(cfg: Config, args: string[], actor: string, catalogue?: AssistantCatalogue) {
  const [command, target, approveFlag, approval, reviewFlag, review] = args;
  if (command === "routes" && args.length === 1) return routes(cfg, catalogue);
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
    const cfg = loadConfig();
    const result = workspaceCommand(cfg, process.argv.slice(2), process.env.SUDO_USER || userInfo().username);
    if (process.argv[2] === "routes" && assistanceStatus(cfg).reason === "provider") {
      const { assistantStatus } = await import("./workspace-installed.ts");
      const status = await assistantStatus(cfg);
      Object.assign(result, { assistance: status.enabled ? { mode: "live", reason: "live" } :
        { mode: "unavailable", reason: status.reason } });
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    // A malformed config can put private JSON excerpts in parse errors.
    console.error(process.argv[2] === "routes" ? "Routes unavailable. Check the host configuration."
      : error instanceof Error ? error.message : "Workspace command failed");
    process.exitCode = 1;
  }
}
