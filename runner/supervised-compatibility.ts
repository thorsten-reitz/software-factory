// Trusted host inventory. A release marker or a mutable tag cannot tell us
// which code is running or which image Docker would actually start.
import { legacyGate } from "./agent-gate.ts";
import { currentConfig, isPaused, type Config } from "./config.ts";
import { fingerprint } from "./security-action-storage.ts";

type Component = { version: string; commit: string; digest: string; protocol: string };
const roles = ["runner", "admin", "job"] as const;
export type ImageSet = Record<typeof roles[number], Component>;
export type SupervisedImages = { reviewed: ImageSet; installed: ImageSet };

function exact(value: object, keys: string[]) {
  return value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}

function matched(images: SupervisedImages | undefined) {
  if (!images || !exact(images, ["reviewed", "installed"])) return;
  const { reviewed, installed } = images;
  for (const set of [reviewed, installed]) {
    if (!exact(set, [...roles])) return;
    for (const role of roles) {
      const component = set[role];
      if (!exact(component, ["version", "commit", "digest", "protocol"])) return;
      const { version, commit, digest, protocol } = component;
      if (version !== reviewed.runner.version || commit !== reviewed.runner.commit ||
          typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit) ||
          typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(digest) ||
          digest !== reviewed[role].digest || protocol !== "1") return;
    }
  }
  return reviewed;
}

// Only the reviewed 0.7 reader family understands this supervised queue.
// A replacement of any component invalidates the previous activation.
export function supervisedImages(images: SupervisedImages | undefined): string | undefined {
  const set = matched(images);
  const version = set?.runner.version;
  if (typeof version === "string" && /^v0\.7\.(0|[1-9]\d*)$/.test(version))
    return fingerprint(["supervised-images/v1", set]);
}

// 0.6.0 cannot see the handover reservations. Before allowing unrelated
// Legacy polling, each protected repository must also be blocked by a
// restriction understood by the old reader, even on direct launch.
export function legacyDowngrade(snapshot: Config, repo: string, images: SupervisedImages | undefined) {
  try {
    const cfg = currentConfig(snapshot);
    return matched(images)?.runner.version === "v0.6.0" && cfg.repos.includes(repo) &&
      isPaused(cfg, repo) && legacyGate(cfg, repo).reason === "policy";
  } catch { return false; }
}
