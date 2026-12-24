// Host-only setup. Until the operator reviews the signed configuration, only local endpoints may receive credentials.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Refusal, requireValid } from "./archive-envelope.ts";
import { directory, regular } from "./archive-files.ts";
import { target } from "./backup-storage.ts";
import { CONFIG_PATH, loadConfig, type Config } from "./config.ts";
import { archivedConfig, setupReview } from "./factory-policy.ts";
import { atomic } from "./sessions.ts";

export function ask(label: string, hidden = false): string {
  // Use the controlling terminal even with redirected output. The answer is never a command argument.
  try {
    return execFileSync("/bin/bash", ["-c",
      'exec </dev/tty || exit 1; printf "%s " "$1" >/dev/tty; IFS= read -r $2 value || exit 1; ' +
      'if [ "$2" = -s ]; then printf "\\n" >/dev/tty; fi; printf "%s" "$value"', "prompt", label, hidden ? "-s" : ""], {
      encoding: "utf8", env: {}, stdio: ["ignore", "pipe", "inherit"],
    }).trim();
  } catch { throw new Refusal("Migration requires an interactive terminal"); }
}

export async function confirm(question: string, prompt = ask) {
  return /^(y|yes)$/i.test(prompt(question + " [y/N]"));
}

const cli = { path: CONFIG_PATH, ask, show: (message: string) => writeFileSync("/dev/tty", message, { flag: "a" }) };
type UI = typeof cli;
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
const json = (o: unknown) => JSON.stringify(o, null, 2) + "\n";
const required = (ui: UI, field: string, hidden = false) => {
  const value = ui.ask(field, hidden);
  requireValid(value && !/[\x00-\x1f\x7f]/.test(value), "Missing or invalid " + field);
  return value;
};

function identity(ui: UI, service: "github" | "backup", otherId?: string) {
  const dir = join(dirname(ui.path), "credentials");
  if (!present(dir)) mkdirSync(dir, { mode: 0o700 });
  const path = join(directory(dir), "infisical-" + service + ".json");
  if (!present(path)) {
    const clientId = required(ui, "Infisical " + service + " client ID");
    requireValid(clientId !== otherId, "Use separate GitHub and backup machine identities");
    const clientSecret = required(ui, "Infisical " + service + " client secret", true);
    writeFileSync(path, json({ clientId, clientSecret }), { mode: 0o600, flag: "wx", flush: true });
  }
  try {
    const v = JSON.parse(regular(path, 16_384, true).data.toString());
    if (typeof v.clientId === "string" && v.clientId.trim() && typeof v.clientSecret === "string" && v.clientSecret.trim()) return v.clientId;
  } catch { /* A syntax error may include part of the secret. */ }
  throw new Refusal("Invalid Infisical " + service + " credential file");
}

/** Before discovery the operator must supply trusted destination endpoints independently of the archive. */
export async function bootstrap(ui = cli): Promise<Config> {
  regular(ui.path, 1024 * 1024);
  let cfg: Config;
  try { cfg = loadConfig(ui.path); }
  catch { throw new Refusal("Invalid destination configuration"); }
  const vault = cfg.infisical;
  cfg.infisical = {
    url: vault?.url || required(ui, "Trusted Infisical HTTPS origin"),
    projectId: vault?.projectId || required(ui, "Infisical project ID"),
    environment: vault?.environment || ui.ask("Infisical environment [prod]") || "prod",
    references: { ...vault?.references, backup: {
      "r2-access-key-id": { name: "R2_ACCESS_KEY_ID", path: "/backup" },
      "r2-secret-access-key": { name: "R2_SECRET_ACCESS_KEY", path: "/backup" },
      ...vault?.references?.backup,
    } },
  };
  cfg.backup = { enabled: false, ...cfg.backup, endpoint: cfg.backup?.endpoint || required(ui, "Trusted R2 HTTPS endpoint"),
    bucket: cfg.backup?.bucket || required(ui, "R2 bucket"), region: cfg.backup?.region || "auto" };
  target(cfg.backup);
  archivedConfig({ repos: [], infisical: cfg.infisical });
  identity(ui, "backup");
  return cfg;
}

const names = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ADMIN_OAUTH_CLIENT_SECRET", "ADMIN_COOKIE_SECRET"];
const validSecret = (value: string) => /^[a-zA-Z0-9._+\/~=-]+$/.test(value);

// Read exactly the simple NAME=value format consumed by the installed services. Never source secrets.env.
function secrets(path: string) {
  const file = join(dirname(path), "secrets.env");
  const raw = present(file) ? regular(file, 1024 * 1024, true).data.toString() : "";
  const values: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const name = line.split("=", 1)[0].trim();
    if (!names.includes(name)) continue;
    const value = line.slice(name.length + 1);
    requireValid(line.startsWith(name + "=") && !Object.hasOwn(values, name) && validSecret(value), "Use one literal value for " + name + " in secrets.env");
    values[name] = value;
  }
  return { file, raw, values };
}

function provisionSecrets(ui: UI) {
  const { file, raw, values } = secrets(ui.path);
  const add: Record<string, string> = {};
  if (!values.CLAUDE_CODE_OAUTH_TOKEN && !values.ANTHROPIC_API_KEY) {
    const token = ui.ask("Claude OAuth token (blank for Anthropic API key)", true);
    if (token) add.CLAUDE_CODE_OAUTH_TOKEN = token;
    else add.ANTHROPIC_API_KEY = required(ui, "Anthropic API key", true);
  }
  if (!values.ADMIN_OAUTH_CLIENT_SECRET) add.ADMIN_OAUTH_CLIENT_SECRET = required(ui, "Admin OAuth client secret", true);
  if (!values.ADMIN_COOKIE_SECRET) add.ADMIN_COOKIE_SECRET = randomBytes(16).toString("hex");
  requireValid(Object.values(add).every(validSecret), "Invalid credential format");
  if (!Object.keys(add).length) return;
  requireValid(secrets(ui.path).raw === raw, "secrets.env changed during preparation");
  const additions = Object.entries(add).map(([name, value]) => name + "=" + value + "\n").join("");
  atomic(file, raw + (raw && !raw.endsWith("\n") ? "\n" : "") + additions);
}

export function loadSecrets(path = CONFIG_PATH, env = process.env) {
  const { values } = secrets(path);
  requireValid((values.CLAUDE_CODE_OAUTH_TOKEN || values.ANTHROPIC_API_KEY) &&
    values.ADMIN_OAUTH_CLIENT_SECRET && values.ADMIN_COOKIE_SECRET, "Provision provider and admin secrets first");
  for (const name of names) {
    if (values[name]) env[name] = values[name];
    else delete env[name]; // The login in the shell must not override the service's login.
  }
}

export async function configure(cfg: Config, saved: ReturnType<typeof archivedConfig>, ui = cli): Promise<Config> {
  const original = regular(ui.path, 1024 * 1024).data;
  const fresh = !cfg.repos?.length || (cfg.repos.length === 1 && cfg.repos[0] === "DEIN-GITHUB-NAME/dein-repo");
  const { backup, infisical, githubApps, ...policy } = archivedConfig(saved);
  // Keep the installer's job and release images. A checkpoint describes the old host.
  delete policy.image;
  Reflect.deleteProperty(policy, "releaseImage");
  requireValid(cfg.backup && cfg.infisical, "Configure the trusted backup destination first");
  const next: Config = { ...cfg, ...(fresh ? policy : {}),
    backup: { ...backup, ...cfg.backup, enabled: true },
    githubApps: Object.keys(cfg.githubApps ?? {}).length ? structuredClone(cfg.githubApps) : githubApps,
    infisical: { ...cfg.infisical, references: { ...cfg.infisical.references,
      github: cfg.infisical.references.github ?? infisical?.references.github ?? {} } },
  };
  // setupReview checks the selected repositories. Validate additional owner mappings too, before displaying them.
  const apps = Object.entries(next.githubApps ?? {});
  archivedConfig({ repos: [], githubApps: Object.fromEntries(apps.map(([owner, { keyFile, ...app }]) => [owner, app])) });
  for (const [owner, app] of apps) {
    if (!app.keyRef && !app.keyFile) app.keyFile = required(ui, "Provisioned local PEM path for " + owner);
    if (app.keyFile) requireValid(!app.keyRef && /^\/etc\/software-factory\/[\w./-]+$/.test(app.keyFile) &&
      !app.keyFile.includes(".."), "Invalid local PEM path or ambiguous key for " + owner);
    if (app.legacyLogin && !next.allowedUsers?.includes(app.legacyLogin))
      next.allowedUsers = [...next.allowedUsers ?? [], app.legacyLogin];
  }

  const domain = cfg.preview?.domain || required(ui, "New preview domain");
  next.preview = { ...cfg.preview, domain, host: cfg.preview?.host && cfg.preview.host !== "AUTO" ? cfg.preview.host : domain,
    password: cfg.preview?.password && cfg.preview.password !== "AUTO" ? cfg.preview.password : randomBytes(18).toString("hex") };
  const admin = cfg.admin?.domain || required(ui, "New admin domain");
  const users = cfg.admin?.users?.length ? cfg.admin.users : required(ui, "Admin GitHub logins (comma-separated)").split(",").map(x => x.trim());
  // Match factory-admin install before publication.
  requireValid(users.every(user => /^[a-z0-9-]+$/i.test(user)), "Invalid admin login for the installed OAuth proxy");
  next.admin = { ...cfg.admin, domain: admin, users,
    oauthClientId: cfg.admin?.oauthClientId || required(ui, "GitHub OAuth client ID for https://" + admin + "/oauth2/callback") };
  next.observability ??= {};
  if (!cfg.observability?.domain && !cfg.incidents?.grafana?.url?.startsWith("https://")) {
    const grafana = required(ui, "Remote Grafana HTTPS URL or local Grafana domain");
    const remote = grafana.startsWith("https://");
    next.observability = remote ? {} : { domain: grafana };
    next.incidents = { ...cfg.incidents, grafana: { url: remote ? grafana : "http://127.0.0.1:3300" } };
  }
  if (fresh) {
    next.incidents = { ...next.incidents, enabled: cfg.incidents?.enabled ?? false };
    if (next.incidents.projects?.["dein-projekt"] === "DEIN-GITHUB-NAME/dein-repo") next.incidents.projects = {};
    next.heartbeatUrl = cfg.heartbeatUrl || ui.ask("New runner heartbeat HTTPS URL (blank to disable)", true);
    if (!cfg.improve?.everyDays) next.improve = { everyDays: Number(ui.ask("Improvement interval in days [0 disables]")) };
    if (!next.incidents.enabled) {
      const repo = ui.ask("Fallback repo for incident intake (blank to disable)");
      requireValid(!repo || next.repos.includes(repo), "Choose an incident fallback from the reviewed repositories");
      if (repo) next.incidents = { ...next.incidents, enabled: true, fallbackRepo: repo };
    }
  }
  const review = setupReview(saved, next);
  requireValid(!review.required.length, "Finish host settings before migration: " + review.required.join(", "));
  // Explicit projection for terminal output. Neither the full host config nor credentials are printed.
  ui.show(json({
    changesFromArchive: review.changes, repos: next.repos, githubApps: next.githubApps, infisical: next.infisical,
    allowedUsers: next.allowedUsers ?? [], adminUsers: users, adminOwners: next.admin.repoOwners ?? [],
    preview: domain, admin, oauthClientId: next.admin.oauthClientId,
    backup: target(next.backup!), retentionDays: next.backup?.factoryRemoteDays, archives: next.archives,
    label: next.label, paused: next.paused, workflow: next.workflow, model: next.model, models: next.models,
    factoryRepo: next.factoryRepo, pipelinesRepo: next.pipelinesRepo, project: next.project,
    grafana: next.observability?.domain || new URL(next.incidents!.grafana!.url!).origin,
    incidents: next.incidents?.enabled, fallbackRepo: next.incidents?.fallbackRepo,
    heartbeat: !!next.heartbeatUrl, improve: next.improve?.everyDays,
  }));
  requireValid(await confirm("Trust these mappings and save destination settings?", ui.ask), "Destination policy not approved");
  if (Object.values(next.githubApps ?? {}).some(a => a.keyRef)) {
    const backupId = identity(ui, "backup");
    requireValid(identity(ui, "github", backupId) !== backupId, "Use separate GitHub and backup machine identities");
  }
  provisionSecrets(ui);
  requireValid(regular(ui.path, 1024 * 1024).data.equals(original), "Configuration changed during preparation");
  atomic(ui.path, json(next));
  return loadConfig(ui.path);
}
