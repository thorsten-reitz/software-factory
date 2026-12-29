// An explicit offline recovery point for the isolated installation. Keep
// session contents out of ordinary job archives and all credential stores
// outside the recovery roots. Restore never activates a copy.
import { execFileSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { readKeys, writeKeys } from "../runner/archive-cli.ts";
import { maxArchive } from "../runner/archive-envelope.ts";
import { directory, regular } from "../runner/archive-files.ts";
import { loadConfig, type Config } from "../runner/config.ts";
import { readAccounts } from "../runner/inference-accounts.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { digest } from "../runner/security-manifest.ts";
import { captureSupervisedBackup, restoreSupervisedBackup } from "../runner/supervised-backup.ts";
import { assistanceStatus } from "../runner/workbench-routing.ts";

function writersStopped() {
  const units = ["software-factory", "software-factory-admin", "software-factory-assistant",
    "software-factory-backup", "software-factory-backup.timer"];
  return units.every(unit => execFileSync("/usr/bin/systemctl", ["show", "-p", "ActiveState", "--value", unit],
    { encoding: "utf8" }).trim() === "inactive");
}

export function offlineHost(load: () => Config, registry: string, stopped: () => boolean) {
  return { load, registry, inspect() {
    const cfg = load();
    if (cfg.agentExecution?.deployment !== "staging" || assistanceStatus(cfg).reason !== "off" || !stopped()) return;
    const names = readdirSync(directory(registry));
    if (names.some(name => !["models.json", "profiles.json", "owners.json", "candidate.json", "model-presets.json",
      "inference-accounts.json"].includes(name))) return;
    const bind = (name: string) => digest(regular(join(registry, name), 4 * 1024 * 1024, true).data);
    // These bind public credential versions and reviewed metadata. A
    // recovered model still needs the independently provisioned credential.
    const models = bind("models.json");
    if (names.includes("inference-accounts.json")) readAccounts(join(registry, "inference-accounts.json"));
    const presets = names.includes("model-presets.json") ? fingerprint([models, bind("model-presets.json")]) : models;
    const credentials = names.includes("inference-accounts.json") ? fingerprint([presets, bind("inference-accounts.json")]) : presets;
    return { fenced: true, credentials, grants: bind("profiles.json"),
      policy: fingerprint([cfg.securityProfiles, bind("owners.json")]) };
  } };
}

if (import.meta.main) {
  try {
    const [mode, path, reference, stage, ...extra] = process.argv.slice(2);
    const host = offlineHost(loadConfig, "/etc/software-factory/assistant", writersStopped);
    if (!isAbsolute(path) || extra.length) throw Error();
    if (mode === "capture" && !reference && !stage) {
      const point = captureSupervisedBackup(host, writeKeys());
      writeFileSync(path, point.archive, { mode: 0o600, flag: "wx", flush: true });
      console.log(JSON.stringify({ reference: point.reference, sequence: point.sequence }));
    } else if (mode === "verify" && /^[0-9a-f]{64}$/.test(reference) && isAbsolute(stage)) {
      console.log(JSON.stringify(restoreSupervisedBackup(host, regular(path, maxArchive, true).data,
        readKeys(), reference, stage)));
    } else throw Error();
  } catch {
    console.error("Workbench backup held. Verify the offline installation, private paths, witness and archive keys.");
    process.exitCode = 1;
  }
}
