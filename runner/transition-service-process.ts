// Disposable #283 installation only. The private pipe belongs to one
// authenticated test client. Only the service selects the operation,
// resolves originals or writes the fixed local release destination.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import type { Context, EngineeringHost } from "./engineering-contract.ts";
import { engineeringDecision } from "./engineering-gates.ts";
import { digest } from "./security-manifest.ts";
import { performTransition, transitionSubject } from "./transition-boundary.ts";
import { transitionHost, type TransitionPlan } from "./transition-policy.ts";

const [root] = process.argv.slice(2);
const load = () => loadConfig(join(root,"config.json"));
const candidate = join(root,"candidate.json"), released = join(root,"target","release.json");
if (!process.send || load().dataDir !== root || load().agentExecution?.deployment !== "test")
  throw Error("Test installation required");

// The trusted check receiver updates the source independently of the
// request pipe. Reread it for each resolution, including after preview.
function resolve() {
  const { context, originals, plan }: {
    context: Context; originals: Record<string, ReturnType<EngineeringHost["original"]>>; plan: TransitionPlan;
  } = JSON.parse(readFileSync(join(root,"receiver.json"),"utf8"));
  const cfg = load();
  if (cfg.dataDir !== root || cfg.agentExecution?.deployment !== "test" ||
      context.effect !== digest(readFileSync(candidate)) || context.change.artefact !== "sha256:" + context.effect) return;
  return transitionHost({
    actor:"owner", load, current:() => context, original:check => originals[check.control] ?? "missing",
    visible:login => login === "owner", decide:() => undefined,
  }, () => plan);
}

function receive(message: unknown) {
  const host = resolve(), context = host?.current();
  if (!host || !context) return "held";
  if (message === "preview") {
    const decision = engineeringDecision(host,"release");
    return { subject:transitionSubject(context,"release"), outcome:decision?.outcome, reasons:decision?.reasons };
  }
  if (!message || typeof message !== "object" || Object.keys(message).length !== 2 ||
      !("id" in message) || !("subject" in message)) return "held";
  const { id, subject } = message;
  if (typeof id !== "string" || typeof subject !== "string") return "held";
  return performTransition(resolve,"release",{ id,subject },{
    observe:() => existsSync(released) ? digest(readFileSync(released)) : undefined,
    apply() {
      const bytes = readFileSync(candidate);
      if (subject !== transitionSubject(context,"release") || digest(bytes) !== context.effect)
        throw Error("Candidate changed");
      writeFileSync(released,bytes,{ flag:"wx", mode:0o600, flush:true });
    },
  });
}

process.on("message", message => {
  try { process.send!(receive(message)); }
  catch { process.send!("unavailable"); }
});
