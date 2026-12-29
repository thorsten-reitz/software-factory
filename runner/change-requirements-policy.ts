// Resolve the same active pins as publication review, once per assessment.
// No evidence, proposed reviewer or model output participates in selection.
import { activeWorkspace } from "../admin/workspace-store.ts";
import type { Context } from "../admin/workspace-feature-scope.ts";
import { policyCopy, say, type Control, type Text } from "./change-requirements-rules.ts";
import { inspectResolved } from "./security-inspection.ts";
import { localPolicy } from "./security-local.ts";
import { resolvePolicy } from "./security-policy.ts";
import { issueScope, policyWorkItem } from "./security-work-item.ts";
import { fingerprint } from "./security-action-storage.ts";

const transitions = [
  ["send","publish"], ["review-access","publish"], ["verify-change","tested"], ["release","release"],
] as const;
const unavailable = say("Ask the project owner to restore the current policy.",
  "Bitte die Projektverantwortlichen, die aktuelle Richtlinie wiederherzustellen.");
const conflict = say("Ask the project owners to resolve incompatible requirements.",
  "Bitte die Projektverantwortlichen, widersprüchliche Anforderungen zu klären.");

function explanation(reason: Text, limits: ReturnType<typeof resolvePolicy>["constraints"]) {
  const { allowedDestinations, maxApprovalMinutes } = limits;
  const count = allowedDestinations?.length;
  const age = maxApprovalMinutes;
  return say(reason.en + (count === undefined ? "" : " Permitted destinations: " + count + ".") +
    (age === undefined ? "" : " Approval valid for at most " + age + " min."),
  reason.de + (count === undefined ? "" : " Erlaubte Ziele: " + count + ".") +
    (age === undefined ? "" : " Zustimmung höchstens " + age + " Min. gültig."));
}

export function changePolicy(c: Context, id: string, seal: (key: unknown) => string) {
  const { cfg, revision, target: { repo } } = c;
  const holds: Text[] = [], controls: Control[] = [];
  const revisions: string[] = [];
  let off = false;
  if (!/^PROJ-[1-9]\d{0,8}$/.test(id)) {
    holds.push(say("Supply a feature ID for the scope.", "Gib eine Feature-ID für den Geltungsbereich an."));
  } else try {
    const current = activeWorkspace(cfg);
    const work = Number(id.slice(5));
    const scope = issueScope(current.map, revision, repo, work);
    if (current.revision !== revision || scope.projects.length !== c.scope.peers.length ||
        scope.projects.some(p => !c.scope.peers.some(([peer]) => peer === p.id))) throw Error("Scope changed");
    scope.workItem = policyWorkItem(repo, "specification", work);
    const data = localPolicy(cfg)(scope,"send");
    for (const [action,operation] of transitions) {
      const result = resolvePolicy(scope, action, data, cfg.securityProfiles);
      revisions.push(result.policyRevision);
      if (result.mode === "off" && !result.reasons.length) {
        off = true;
        continue;
      }
      if (!result.policyReady) {
        const reason = result.conflicts.length || result.reasons.includes("conflicting-notices") ? conflict : unavailable;
        if (!holds.includes(reason)) holds.push(reason);
      }
      const safe = inspectResolved(scope, data, result, false);
      for (const [i,check] of safe.checks.entries()) {
        const pin = result.checks[i].measure;
        const name = check.measure.id === pin.id ? pin.id : "TOM-" + seal(["measure",pin]).slice(0,16);
        const copy = policyCopy[check.action];
        const sources = check.origins.map(({ project,level }) => project + "/" + level);
        const pins = result.projects.filter(p => check.origins.some(o => o.project === p.id));
        controls.push({
          control: seal(["profile",operation,check.action,pin]), operation, classification: "required",
          source: [name, ...sources].join(" · "),
          revision: [String(pin.revision), ...pins.map(p => p.id + "@" + p.revision)].join(" · "),
          requirement: check.display ?? copy.requirement, reason: explanation(copy.reason,result.constraints),
          role: check.kind === "machine-check" ? say("Engineering", "Entwicklung") :
            say("Project owner", "Projektverantwortliche"),
          next: copy.next,
        });
      }
    }
  } catch {
    if (!holds.includes(unavailable)) holds.push(unavailable);
  }
  // Include readiness so expiry and withdrawal invalidate old decisions
  // even if the signed revision that triggered the hold has not changed.
  const binding = ["policy",revisions,holds];
  return { controls, holds, off, policy: seal(binding), stamp: fingerprint(binding) };
}
