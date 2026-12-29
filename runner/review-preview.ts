// Read a current, independently authorised lease for an existing preview.
// No Docker access, network probes or preview lifecycle operations here.
import type { Config } from "./config.ts";
import { previewLink, type Preview } from "./previews.ts";
import type { ReviewSubject } from "./review-contract.ts";
import type { ReviewTarget } from "./review-policy.ts";
import { fingerprint } from "./security-action-storage.ts";

export type PreviewHost = {
  current(login:string,target:ReviewTarget,scenario:string):{
    subject:ReviewSubject; preview:Preview; permitted:boolean; expiresAt:number;
  } | undefined;
  // Reserved for the isolated synthetic demo with no external proxy.
  loopback?:true;
};

export function reviewPreview(cfg:Config,host:PreviewHost | undefined,actor:string,target:ReviewTarget,
                              issue:number,scenario:string,binding:string) {
  const unavailable = { state:"unavailable" as const };
  try {
    const site = cfg.preview;
    if (!site || !host) return unavailable;
    const lease = host.current(actor,structuredClone(target),scenario);
    if (lease?.permitted !== true) return unavailable;
    const { subject,preview,expiresAt } = lease;
    if (!preview || preview.repo !== target.subject.repo || preview.issue !== issue ||
        !Number.isSafeInteger(expiresAt)) return unavailable;
    if (fingerprint(subject) !== fingerprint(target.subject) || preview.sha !== subject.head)
      return { state:"stale" as const };
    if (expiresAt <= Date.now()) return { state:"expired" as const };
    const { slot,running } = preview;
    const local = host.loopback === true && !site.domain && site.host === "127.0.0.1";
    if (running !== true || !Number.isInteger(slot) || slot < 1 || slot > 61535 ||
        !local && (slot > (site.max ?? 1) || !site.domain || !/^[a-z0-9.-]+$/i.test(site.domain) ||
          site.domain.toLowerCase() === cfg.admin?.domain.toLowerCase())) return unavailable;
    const url = previewLink(cfg,slot);
    if (new URL(url).origin !== url) return unavailable;
    const ticket = fingerprint(["review-preview/v1",actor.toLowerCase(),target,scenario,binding,preview,expiresAt,url]);
    // Keep the URL private until the explicit launch request re-resolves
    // this identical slot, head, authorisation and deadline.
    return { state:"available" as const,expiresAt,ticket,url };
  } catch { return unavailable; }
}
