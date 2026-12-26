import { execFile } from "node:child_process";
import { join } from "node:path";
import { CONFIG_PATH, FACTORY_DIR, type Config } from "./config.ts";
import { BUMP_CHECK_MS } from "./pipelines.ts";

// Reuse the factory's release check interval, without occupying an agent slot
// or delaying the next runner heartbeat. Manual and scheduled pulls share a lock.
export function releasePoll(start = (done: (failed: boolean) => void) => {
  execFile(join(FACTORY_DIR, "ops/admin/admin.sh"), ["policy", "refresh"], {
    timeout: 5 * 60_000, maxBuffer: 4096,
    env: {
      PATH: "/usr/bin:/bin", HOME: "/root", FACTORY_CONFIG: CONFIG_PATH,
      CREDENTIALS_DIRECTORY: process.env.CREDENTIALS_DIRECTORY,
    },
  }, error => done(!!error));
}) {
  let running = false;
  let next = 0;
  return (cfg: Config, failed: () => void, now = Date.now()) => {
    if (!Object.keys(cfg.policySources ?? {}).length || running || now < next) return;
    running = true;
    next = now + BUMP_CHECK_MS;
    const done = (error: boolean) => {
      running = false;
      if (error) failed();
    };
    try { start(done); } catch { done(true); }
  };
}

export const pollPolicy = releasePoll();
