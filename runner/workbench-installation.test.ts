import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { offlineHost } from "../scripts/workbench-backup.ts";
import { witnessPath } from "./action-history.ts";
import { loopbackKey } from "./anthropic-model.ts";
import { openEnvelope } from "./archive-envelope.ts";
import { captureSupervisedBackup, restoreSupervisedBackup } from "./supervised-backup.ts";
import { installation } from "./workbench-service-fixture.ts";
import { installedUsage } from "./workbench-session-store.ts";

test("#292 opt-in service is independent of install, restart, engineering secrets and backup jobs", () => {
  const read = (file: string) => readFileSync(file, "utf8");
  const assistant = read("deploy/software-factory-assistant.service");
  assert.match(assistant, /^LoadCredentialEncrypted=workbench-api-key$/m);
  assert.match(assistant, /^RuntimeDirectoryMode=0700$/m);
  assert.match(assistant, /^InaccessiblePaths=.*run-tokens$/m);
  const dropIn = read("deploy/workbench-issue-reader.conf");
  assert.match(dropIn, /^RuntimeDirectory=software-factory-admin$/m);
  assert.match(dropIn, /^RuntimeDirectoryMode=0700$/m);
  assert.doesNotMatch(dropIn, /Credential|Environment|ExecStart/);
  assert.match(assistant, /^ExecStart=.*workbench-service.ts$/m);
  assert.doesNotMatch(assistant, /^(EnvironmentFile|Requires|PartOf|WantedBy)=/m);
  for (const path of ["software-factory", "software-factory-admin", "software-factory-backup"])
    assert.doesNotMatch(read("deploy/" + path + ".service"), /workbench-api-key|workbench-service|software-factory-assistant/);
  for (const path of ["setup.sh", "ops/rollout.sh", "runner/main.ts", "admin/main.ts", "runner/jobs.ts"])
    assert.doesNotMatch(read(path), /workbench-api-key|workbench-service|software-factory-assistant/);
  for (const path of ["runner/workbench-service.ts", "runner/workbench-installed-host.ts", "runner/workbench-installed-approval.ts"])
    assert.doesNotMatch(read(path), /-fixture|process\.env|child_process|console\.log/);
  assert.equal(JSON.parse(read("factory.config.example.json")).workbenchAssistant?.enabled ?? false, false);
});

test("#292 the fenced encrypted recovery point contains sessions and witness, never the credential", { timeout: 120000 }, async t => {
  const x = await installation(t);
  await x.ask(await x.page(), "A question for the offline recovery exercise");
  await x.chat().call();
  const status = await x.status();
  assert.equal(status.usage[0].output, 24);
  await x.chat().stop();
  const registry = join(x.dir, "registry");
  mkdirSync(registry, { mode: 0o700 });
  for (const file of ["models.json", "profiles.json", "owners.json"])
    writeFileSync(join(registry, file), file === "owners.json" ? "[]" : readFileSync(join(x.dir, file)), { mode: 0o600 });
  const cfg = { ...x.cfg, workbenchAssistant: { enabled: false } };
  let stopped = false;
  const host = offlineHost(() => cfg, registry, () => stopped);
  assert.equal(host.inspect(), undefined);
  stopped = true;
  const rsa = generateKeyPairSync("rsa", { modulusLength: 3072 }), ed = generateKeyPairSync("ed25519");
  const write = { recipient: Buffer.from(rsa.publicKey.export({ format: "pem", type: "spki" })),
    signing: Buffer.from(ed.privateKey.export({ format: "pem", type: "pkcs8" })) };
  const read = { verifier: Buffer.from(ed.publicKey.export({ format: "pem", type: "spki" })),
    identity: Buffer.from(rsa.privateKey.export({ format: "pem", type: "pkcs8" })) };
  const point = captureSupervisedBackup(host, write);
  const { snapshot } = openEnvelope(point.archive, read) as any;
  assert.ok(snapshot.data.dirs.includes("workbench-sessions"));
  assert.equal(snapshot.witness.files.length, readdirSync(witnessPath(cfg)).length);
  for (const tree of [snapshot.registry, snapshot.witness, snapshot.data])
    for (const file of tree.files) assert.ok(!Buffer.from(file.data, "base64").includes(loopbackKey));
  const stage = join(x.dir, "verification");
  assert.equal(restoreSupervisedBackup(host, point.archive, read, point.reference, stage).status, "held");
  assert.deepEqual(installedUsage({ ...cfg, dataDir: join(stage, "data") }), status.usage);
  writeFileSync(join(registry, "model-presets.json"), "[]", { mode: 0o600 });
  const withPresets = captureSupervisedBackup(host, write);
  const restored = openEnvelope(withPresets.archive, read) as any;
  assert.ok(restored.snapshot.registry.files.some((f: { path: string }) => f.path === "model-presets.json"));
  const accounts = join(registry, "inference-accounts.json");
  writeFileSync(accounts, JSON.stringify({ version: 1, accounts: [], personalKeysAllowed: [] }), { mode: 0o600 });
  const withAccounts = captureSupervisedBackup(host, write);
  assert.notEqual(withAccounts.reference, withPresets.reference);
  writeFileSync(accounts, JSON.stringify({ secret: "unexpected" }));
  assert.throws(() => captureSupervisedBackup(host, write));
  writeFileSync(accounts, JSON.stringify({ version: 1, accounts: [], personalKeysAllowed: [] }));
  assert.throws(() => restoreSupervisedBackup(host, point.archive, read, point.reference, stage));
  writeFileSync(join(registry, "workbench-api-key"), "unexpected");
  assert.throws(() => captureSupervisedBackup(host, write));
});
