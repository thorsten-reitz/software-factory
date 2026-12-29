// Fixed identities on a synthetic, isolated controller.
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { rehearsalReceipt } from "./rehearsal-evidence.ts";
import { recordRehearsal } from "./rehearsal-record.ts";
import { stagingFixture } from "./staging-fixture.ts";

export function guidedFixture(t?:TestContext) {
  const f = stagingFixture(t,"v0.6.2",s => {
    s.guidance = {provider:"synthetic",model:"recording",maxCalls:16,maxCostCents:0,
      assistant:"recording-assistant",publisher:"recording-publisher",observer:"recording-observer"};
    delete s.specification;
    delete s.handover;
    delete s.legacyHead;
    delete s.head;
    delete s.pr;
    s.startedAt = Date.now();
    s.observations.ci!.at = s.startedAt;
  });
  const again = () => {
    const packet = structuredClone(f.packet), s = packet.source;
    s.run = randomUUID();
    s.startedAt = Date.now();
    packet.machineWaitMs = 0;
    const original = s.observations.ci!;
    const {pin,receipt} = rehearsalReceipt(s,"ci",s.startedAt,original.expiresAt,"observed",original.facts);
    s.pins.ci = pin;
    s.observations.ci = receipt;
    recordRehearsal(f.cfg,packet,0);
    return s.run;
  };
  return {...f,again};
}
