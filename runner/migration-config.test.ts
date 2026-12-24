import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { archivedConfig, setupReview } from "./factory-policy.ts";
import { bootstrap, configure, loadSecrets } from "./migration-config.ts";

const saved = archivedConfig({
  repos: ["one/project"], allowedUsers: ["dev"], model: "sonnet", image: "old:latest", releaseImage: "old:release",
  archives: { "one/project": { mode: "recoverable", native: true } },
  githubApps: { one: { appId: 1, installationId: 2, slug: "one-bot", keyRef: "one" } },
  infisical: { url: "https://old.example.org", projectId: "old", environment: "prod",
    references: { github: { one: { path: "/github_one", name: "APP_PRIVATE_KEY" } } } },
  backup: { endpoint: "https://old.example.org", bucket: "old", enabled: true, factoryRemoteDays: 30 },
});
const approve = "Trust these mappings and save destination settings? [y/N]";
const grafana = "Remote Grafana HTTPS URL or local Grafana domain";
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "migration-config-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "config.json"), file = join(root, "secrets.env");
  const template = JSON.parse(readFileSync(new URL("../factory.config.example.json", import.meta.url), "utf8"));
  writeFileSync(path, JSON.stringify({ ...template, dataDir: join(root, "data") }), { mode: 0o600 });
  const answers: Record<string, string> = {
    "Trusted Infisical HTTPS origin": "https://vault.example.org", "Infisical project ID": "new", "Infisical environment [prod]": "",
    "Trusted R2 HTTPS endpoint": "https://backup.example.org", "R2 bucket": "private",
    "Infisical backup client ID": "backup", "Infisical backup client secret": "backup-secret",
    "New preview domain": "preview.example.org", "New admin domain": "admin.example.org",
    "Admin GitHub logins (comma-separated)": "alex, kim", "GitHub OAuth client ID for https://admin.example.org/oauth2/callback": "new-client",
    [grafana]: "https://grafana.example.org", "New runner heartbeat HTTPS URL (blank to disable)": "https://ping.example.org/private-ping",
    "Improvement interval in days [0 disables]": "", "Fallback repo for incident intake (blank to disable)": "",
    [approve]: "yes", "Infisical github client ID": "github", "Infisical github client secret": "gh-secret",
    "Claude OAuth token (blank for Anthropic API key)": "provider-token", "Admin OAuth client secret": "admin-secret",
  };
  const prompts: string[] = [], log: string[] = [];
  const ui = { path, show: (s: string) => { log.push(s); }, ask: (label: string, hidden = false) => {
    assert.ok(Object.hasOwn(answers, label), label);
    if (/secret|token|heartbeat|API key/i.test(label)) assert.ok(hidden, label);
    prompts.push(label);
    return answers[label];
  } };
  return { root, file, ui, prompts, answers, log };
}

test("reviewed destination uses local endpoints, fresh credentials and selected archive policy", async t => {
  const { root, file, ui, prompts, log } = fixture(t);
  const cfg = await bootstrap(ui);
  assert.equal(cfg.infisical?.references.github, undefined);
  const next = await configure(cfg, saved, ui);
  assert.deepEqual(setupReview(saved, next).required, []);
  assert.deepEqual(next.repos, saved.repos);
  assert.deepEqual(next.archives, saved.archives);
  assert.equal(next.backup?.enabled, true);
  assert.equal(next.backup?.factoryRemoteDays, 30);
  assert.equal(next.backup?.endpoint, "https://backup.example.org");
  assert.equal(next.infisical?.url, "https://vault.example.org");
  assert.equal(next.dataDir, join(root, "data"));
  assert.equal(next.image, cfg.image);
  assert.equal(Reflect.get(next, "releaseImage"), "");
  assert.equal(next.model, "sonnet");
  assert.equal(next.preview?.host, "preview.example.org");
  assert.match(next.preview!.password, /^[a-f0-9]{36}$/);
  assert.deepEqual(next.admin?.users, ["alex", "kim"]);
  assert.equal(next.incidents?.grafana?.url, "https://grafana.example.org");
  assert.ok(prompts.indexOf(approve) < prompts.indexOf("Infisical github client secret"));
  assert.match(log.join(""), /APP_PRIVATE_KEY/);
  assert.doesNotMatch(log.join(""), /private-ping|backup-secret|gh-secret|admin-secret|provider-token|old\.example/);
  const env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: "unrelated" };
  loadSecrets(ui.path, env);
  assert.deepEqual(env, { CLAUDE_CODE_OAUTH_TOKEN: "provider-token", ADMIN_OAUTH_CLIENT_SECRET: "admin-secret",
    ADMIN_COOKIE_SECRET: env.ADMIN_COOKIE_SECRET });
  assert.match(env.ADMIN_COOKIE_SECRET!, /^[a-f0-9]{32}$/);
  const before = readFileSync(file);
  if (process.platform !== "win32") {
    for (const path of [file, ui.path, ...["backup", "github"].map(k => join(root, "credentials", "infisical-" + k + ".json"))])
      assert.equal(statSync(path).mode & 0o777, 0o600);
  }
  prompts.length = 0;
  assert.deepEqual(await configure(await bootstrap(ui), saved, ui), next);
  assert.deepEqual(prompts, [approve]);
  assert.deepEqual(readFileSync(file), before);
});

test("declining review keeps local config intact and skips GitHub and runtime secrets", async t => {
  const { root, file, ui, answers } = fixture(t);
  const before = readFileSync(ui.path);
  answers[approve] = "";
  await assert.rejects(configure(await bootstrap(ui), saved, ui), /not approved/);
  assert.deepEqual(readFileSync(ui.path), before);
  assert.equal(existsSync(file), false);
  assert.equal(existsSync(join(root, "credentials", "infisical-github.json")), false);
});

test("local Grafana, pre-provisioned secrets and no shell evaluation", async t => {
  const { file, ui, answers, prompts } = fixture(t);
  answers[grafana] = "grafana.example.org";
  answers["Improvement interval in days [0 disables]"] = "7";
  answers["Fallback repo for incident intake (blank to disable)"] = "one/project";
  const existing = "# machine-local\nOTHER=$(echo forbidden)\nANTHROPIC_API_KEY=existing\nADMIN_COOKIE_SECRET=already-set";
  writeFileSync(file, existing, { mode: 0o600 });
  const next = await configure(await bootstrap(ui), saved, ui);
  assert.equal(next.observability?.domain, "grafana.example.org");
  assert.equal(next.incidents?.enabled, true);
  assert.equal(next.incidents?.fallbackRepo, "one/project");
  assert.equal(next.improve?.everyDays, 7);
  assert.equal(next.incidents?.grafana?.url, "http://127.0.0.1:3300");
  assert.equal(prompts.some(p => p.startsWith("Claude")), false);
  assert.equal(readFileSync(file, "utf8"), existing + "\nADMIN_OAUTH_CLIENT_SECRET=admin-secret\n");
  const env = {};
  loadSecrets(ui.path, env);
  assert.deepEqual(env, { ANTHROPIC_API_KEY: "existing", ADMIN_COOKIE_SECRET: "already-set", ADMIN_OAUTH_CLIENT_SECRET: "admin-secret" });
  writeFileSync(file, "ADMIN_COOKIE_SECRET=$(echo forbidden)\n");
  assert.throws(() => loadSecrets(ui.path, env), /literal value/);
});

test("reject unsafe archive, ambiguous machine identities and missing secrets before activation", async t => {
  const { root, ui, answers, prompts } = fixture(t);
  const cfg = await bootstrap(ui);
  await assert.rejects(configure(cfg, { ...saved, dataDir: "/host/path" }, ui), /archived config/);
  assert.ok(!prompts.includes(approve));
  answers["Admin GitHub logins (comma-separated)"] = "alex_org";
  await assert.rejects(configure(cfg, saved, ui), /admin login/);
  answers["Admin GitHub logins (comma-separated)"] = "alex";
  answers["Infisical github client ID"] = "backup";
  await assert.rejects(configure(cfg, saved, ui), /separate/);
  assert.equal(existsSync(join(root, "credentials", "infisical-github.json")), false);
  assert.throws(() => loadSecrets(ui.path, {}), /Provision/);
});
