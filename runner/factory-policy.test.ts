import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { archiveFactory } from "./archive-capture.ts";
import { verifyArchive } from "./archive-restore.ts";
import { loadConfig } from "./config.ts";
import { archivedConfig, setupReview } from "./factory-policy.ts";

const repo = "one/example";
function config() {
  const cfg = loadConfig(join(import.meta.dirname, "../factory.config.example.json"));
  cfg.repos = [repo];
  cfg.factoryRepo = "one/factory";
  cfg.githubApps = { one: { appId: 1, installationId: 2, slug: "sf", keyRef: "org-one",
    legacyLogin: "previous", legacyMarkersBefore: "2026-12-02T00:00:00Z", reviewFallback: "alice" } };
  cfg.infisical = { url: "https://infisical.example.com", projectId: "project", environment: "prod", references: {
    github: { "org-one": { name: "PEM", path: "/github_one" } },
    backup: { "r2-access-key-id": { name: "R2_ACCESS_KEY_ID", path: "/backup" },
      "r2-secret-access-key": { name: "R2_SECRET_ACCESS_KEY", path: "/backup" } },
  } };
  cfg.allowedUsers = ["alice"];
  cfg.preview = { host: "host", domain: "preview.example.com", password: "PRIVATE" };
  cfg.admin = { domain: "admin.example.com", users: ["alice"], oauthClientId: "new-app" };
  cfg.observability = { domain: "grafana.example.com" };
  cfg.incidents = { enabled: false };
  cfg.heartbeatUrl = "https://ping.example.com/PRIVATE";
  cfg.paused = { [repo]: { by: "alice", at: "2026-12-02T01:00:00Z" } };
  cfg.backup = { enabled: true, endpoint: "https://s3.example.com", bucket: "private", heartbeatUrl: cfg.heartbeatUrl };
  cfg.archives = { [repo]: { mode: "recoverable", native: true } };
  return cfg;
}

test("#114 the archived config accepts the factory writer's projection without host secrets", t => {
  const cfg = config();
  cfg.dataDir = mkdtempSync(join(tmpdir(), "sf-policy-"));
  t.after(() => rmSync(cfg.dataDir, { recursive: true, force: true }));
  const rsa = generateKeyPairSync("rsa", { modulusLength: 3072 }), ed = generateKeyPairSync("ed25519");
  const file = archiveFactory(cfg, "v1", {
    recipient: Buffer.from(rsa.publicKey.export({ format: "pem", type: "spki" })),
    signing: Buffer.from(ed.privateKey.export({ format: "pem", type: "pkcs8" })),
  });
  const { snapshot } = verifyArchive(file, {
    verifier: Buffer.from(ed.publicKey.export({ format: "pem", type: "spki" })),
    identity: Buffer.from(rsa.privateKey.export({ format: "pem", type: "pkcs8" })),
  });
  const entry = snapshot.entries.find(e => e.path === "factory/config.json")!;
  const saved = archivedConfig(JSON.parse(Buffer.from(entry.data, "base64").toString()));
  assert.deepEqual(saved.githubApps, cfg.githubApps);
  assert.deepEqual(saved.infisical, cfg.infisical);
  assert.deepEqual(saved.paused, cfg.paused);
  assert.doesNotMatch(JSON.stringify(saved), /PRIVATE|admin\.example|dataDir|heartbeatUrl/);
  assert.deepEqual(setupReview(saved, cfg).required, []);
});

test("#114 reject unexpected fields, invalid repository identities and hidden credential material", () => {
  const old = { repos: [repo], project: null, githubApps: {}, backup: null };
  assert.deepEqual(archivedConfig(old), { repos: [repo], githubApps: {} });
  for (const change of [
    { repos: [repo, repo.toUpperCase()] }, { repos: ["one/.."] }, { dataDir: "/live" }, { admin: null },
    { githubApps: { one: { keyFile: "/private" } } }, { models: { build: { run: "something" } } },
    { archives: { [repo]: { mode: "unknown" } } }, { backup: { endpoint: "https://user:pass@example.org" } },
    { infisical: { references: { github: { app: { name: "PEM", path: "/../bad" } } } } },
    { infisical: { clientSecret: "hidden" } }, { paused: JSON.parse('{"__proto__":{}}') },
  ]) assert.throws(() => archivedConfig({ ...old, ...change }), /archived/);
});

test("#114 fresh host setup, remote Grafana, owner mappings and explicit trust review", () => {
  const cfg = config();
  const saved = archivedConfig({ repos: [repo, "one/retired"], githubApps: cfg.githubApps, allowedUsers: ["previous"] });
  cfg.githubApps!.one.installationId++;
  cfg.observability = {};
  cfg.incidents = { enabled: true, grafana: { url: "https://old.example.com" } };
  cfg.heartbeatUrl = "";
  const result = setupReview(saved, cfg);
  assert.deepEqual(result.required, []);
  for (const key of ["repos", "allowedUsers", "githubApps", "admin.users"]) assert.ok(result.changes.includes(key));
  assert.doesNotMatch(JSON.stringify(result), /alice|PRIVATE|old\.example/);
  assert.equal(saved.githubApps!.one.installationId, 2);
  cfg.incidents.grafana!.url = "http://127.0.0.1:3300";
  assert.ok(setupReview(saved, cfg).required.includes("observability"));
  cfg.repos.push("one/extra");
  delete cfg.infisical!.references.github!["org-one"];
  for (const key of ["repos", "githubApps.one"]) assert.ok(setupReview(saved, cfg).required.includes(key));
  const { required } = setupReview(saved, { repos: [repo] } as typeof cfg);
  for (const name of ["preview", "admin", "observability", "incidents", "heartbeatUrl", "improve", "infisical", "githubApps"])
    assert.ok(required.includes(name), name);
});
