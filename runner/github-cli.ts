// Host-only entry point for scripts/add-repo.sh. Installation credentials stay in this process tree.
import { loadConfig, REPO_NAME } from "./config.ts";
import { appFor } from "./github-app.ts";
import { configureGitHub, gh } from "./shell.ts";

const [repo, ...args] = process.argv.slice(2);
try {
  const cfg = loadConfig();
  if (!repo || !REPO_NAME.test(repo) || !appFor(cfg, repo)) throw new Error("No GitHub App configured for this repository");
  configureGitHub(cfg);
  const check = ["api", `repos/${repo}`, "--jq", ".full_name"];
  const labels = args[0] === "label" && ["create", "delete"].includes(args[1]) && args[args.indexOf("-R") + 1] === repo;
  if (args.length && !labels) throw new Error("Expected a repository check or a label command for this repository");
  const output = await gh(labels ? args : check, undefined, repo);
  process.stdout.write(output);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
