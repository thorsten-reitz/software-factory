// Wire the actual #246, #248 and #249 recording journals to the common
// reader. A test/staging observation never changes route, even with green CI.
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import type { Change, Execution } from "./engineering-contract.ts";
import { readFossAccess } from "./foss-access.ts";
import type { PickupHost } from "./pickup-scope.ts";
import type { PrSnapshot, PrSource } from "./pr-source.ts";
import { pendingImplementation } from "./publication-observation.ts";
import { readPublication } from "./publication-receiver.ts";
import { fingerprint } from "./security-action-storage.ts";
import { issueScope } from "./security-work-item.ts";
import { publishedChecks } from "./supervised-build.ts";
import { currentAcceptance, publishedBuild } from "./supervised-pickup.ts";

type Reader = Pick<PrSource, "decide" | "visible" | "permitted"> & {
  inventory(change: Change, execution: Execution): Pick<PrSnapshot, "requirements" | "ci" | "rows">;
};

export function recordingPrSource(host: PickupHost, reader: Reader): PrSource {
  const { actor } = host.handover;
  return {
    load: () => host.handover.load(), actor, decide: input => reader.decide(input),
    permitted: (login, change, control) => host.visible(login) && reader.permitted(login, change, control),
    visible: (login, ref) => reader.visible(login, ref),
    read() {
      const build = publishedBuild(host), plan = host.handover.resolve();
      if (!build || !host.implementation || !plan || build.origin.route !== "recording") return;
      const { cfg, origin, publication } = build;
      const { map, revision } = activeWorkspace(cfg), { issue } = origin;
      const scope = issueScope(map, revision, issue.repo, issue.number);
      const access = readFossAccess(cfg, scope, plan.grantRevision, Date.now());
      if (!origin.projects.every(p => access.some(e => e.project === p))) return;
      const head = pendingImplementation({ cfg, actor, origin }, publication, readPublication(host.implementation));
      const tests = publishedChecks(build, publication);
      if (!head || !tests?.length) return;
      const acceptance = currentAcceptance(host);
      if (acceptance && fingerprint(acceptance.pr) !== fingerprint(head.pr)) return;
      const delivery = plan.delivery && deliveryStore(cfg.dataDir, origin.project, origin.generation).detail(plan.delivery);
      if (plan.delivery && !delivery) return;
      const change: Change = { ...head.observation.change,
        ...(delivery && { delivery: { id: delivery.id, revision: delivery.revision } }) };
      const execution = acceptance?.execution ?? head.execution;
      const observations = [head.observation, ...tests, ...acceptance?.observations ?? []];
      const { requirements, ci, rows } = reader.inventory(structuredClone(change), structuredClone(execution));
      const checks = [...observations.map(o => o.check), ...ci.map(c => c.check)];
      return { requirements, ci, rows, originals: new Map(observations.map(o => [o.check.control, o])),
        context: { change, execution, checks, actor: origin.actor, builder: publication.target.identity,
          policy: origin.policy, effect: fingerprint([head.reference, acceptance?.reference]) } };
    },
  };
}
