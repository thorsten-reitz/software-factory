// Consume the already observed #247 report. Nothing in this adapter can
// authorise or repeat a GitHub effect, dispatch, or phase transition.
import { buildChecks } from "./check-build.ts";
import { checkoutAuthority } from "./checkout-scope.ts";
import type { Lease } from "./pickup-scope.ts";
import { publicationStore } from "./publication-store.ts";
import { reviewedAcceptance } from "./review-acceptance.ts";
import { recordImpacts, type ImpactAttempt } from "./review-reports.ts";
import { fingerprint } from "./security-action-storage.ts";
import { publishedPaths } from "./supervised-build.ts";
import { reportStore } from "./supervised-report-store.ts";
import type { ReportHost } from "./supervised-reports.ts";
import { reviewExpectations } from "./supervised-specification.ts";

export function supervisedImpacts(host:ReportHost,lease:Lease,input:unknown,proposal:unknown) {
  const { impacts:archive,implementation } = host;
  if (!archive || !implementation) return "unavailable";
  function resolve():ImpactAttempt | undefined {
    const a = checkoutAuthority(host.checkout,lease), request = host.resolve();
    const { execution } = lease;
    if (!archive || !implementation || !a || !request || archive.host.load().dataDir !== a.cfg.dataDir ||
        host.implementation !== implementation || implementation !== host.checkout.pickup.implementation) return;
    const { plan,target } = request, { pr,origin,stage } = plan;
    const record = reportStore(a.cfg,execution).read()?.value;
    if (!pr || !record || record.state !== "published" || record.progress || record.stage !== stage ||
        record.binding !== fingerprint([request,input]) || record.pull !== fingerprint(pr) ||
        fingerprint(origin) !== fingerprint(a.origin) || fingerprint(execution) !== fingerprint(plan.execution)) return;
    const { phase,attempt,session } = execution;
    const build = phase === "build" ? execution : a.prior.at(-1)?.execution;
    if (!build || build.phase !== "build") return;
    const publication = publicationStore(a.cfg,build).read()?.value;
    const approved = reviewExpectations(a);
    if (!publication?.pull || !approved || approved.checked !== publication.checked ||
        publication.target.identity !== target.identities.build || publication.assessor !== target.identities.accept ||
        publication.pull.sourceId !== pr.sourceId || publication.head !== pr.head) return;
    const files = publishedPaths(a,publication);
    if (!files) return;
    const { project,generation } = origin;
    const { repo,repoId,number,sourceId,base,head } = pr;
    const shared = { target:{ project,generation,revision:a.revision,subject:{ repo,repoId,pr:number,sourceId,base,head } },
      issue:origin.issue.number,login:a.actor,session,attempt,stage,mode:plan.mode ?? "new",files,
      observedAt:Math.max(...record.effects.map(e => e.observed!.at)),
      plan:{ ...approved,producer:target.identities.check } };
    if (phase === "build") {
      const originals = buildChecks(a.cfg,origin,publication);
      if (!originals) return;
      const tests = originals.filter(o => o.check.kind === "test").map(o =>
        ({ control:o.check.control,revision:o.check.revision,reference:fingerprint(o) }));
      return { ...shared,phase,producer:publication.target.identity,tests };
    }
    const acceptance = reviewedAcceptance(a.cfg,plan,implementation);
    if (phase === "accept" && acceptance?.producer === target.identities.accept)
      return { ...shared,phase,...acceptance };
  }
  return recordImpacts({ archive,resolve },{ ...input as object,review:proposal });
}
