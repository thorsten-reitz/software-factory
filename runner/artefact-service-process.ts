// Independent test process. The private request pipe can name an exact
// reviewed request, never an environment, approval, command or file path.
import { readdirSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { regular } from "./archive-files.ts";
import { performRollout } from "./artefact-boundary.ts";
import type { RolloutInput } from "./artefact-contract.ts";
import { hash } from "./artefact-policy.ts";
import { loadConfig } from "./config.ts";
import type { Change } from "./engineering-contract.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { sessionStore } from "./workbench-session-store.ts";

const [root] = process.argv.slice(2);
const target = join(root,"staging"), candidate = join(root,"published.bin");
const load = () => loadConfig(join(root,"config.json"));
if (!process.send || load().dataDir !== root || load().agentExecution?.deployment !== "test")
  throw Error("Disposable installation required");

function resolve() {
  const cfg = load();
  if (cfg.dataDir !== root) return;
  const reviewed = sessionStore<{ change:Change; input:RolloutInput }>(cfg,"staging-approval").read()?.value;
  if (!reviewed) return;
  const { input,change } = reviewed;
  if (input.actor !== "owner" || input.target !== "off-east" || input.environment !== "staging") return;
  // Verify the actual release bytes independently of their proposed digest.
  const bytes = regular(candidate,65536,true).data;
  const actual = "sha256:" + digest(bytes);
  const eligible = input.digest === actual && input.evidence === fingerprint([input.subject,actual]) &&
    JSON.parse(bytes.toString("utf8")).ready === true;
  return { cfg,change,input:{ ...input,eligible } };
}

// Each generation stores the event identity and the exact package bytes.
// Reopen the newest immutable generation to observe the running digest.
const generation = (n:number) => join(target,n + ".bin");
const count = () => readdirSync(target).length;
function observe() {
  const n = count();
  if (!n) return;
  const bytes = regular(generation(n),65600,true).data;
  const event = bytes.subarray(0,64).toString("utf8");
  if (!hash(event)) throw Error("Unknown generation");
  return { event,digest:"sha256:" + digest(bytes.subarray(64)) };
}

process.on("message", message => {
  const start = count();
  const result = performRollout(resolve,message as Parameters<typeof performRollout>[1],{
    observe,
    apply(event,expected) {
      const bytes = regular(candidate,65536,true).data;
      if (expected !== "sha256:" + digest(bytes)) throw Error("Changed package");
      writeFileSync(generation(start+1),Buffer.concat([Buffer.from(event),bytes]),{ flag:"wx",mode:0o600,flush:true });
    },
  });
  process.send!(result);
});
