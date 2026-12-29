// One opaque value for an actual, actor-scoped offer. A project preference
// never becomes part of the authority for a queued or resumed session.
import { fingerprint } from "./security-action-storage.ts";
import type { Offer, Subject } from "./workbench-conversation.ts";

export function offerId(subject: Subject, offer: Offer, decision?: string) {
  return fingerprint(["workbench-choice/v1", subject, offer.authority, offer.pickup,
    offer.recovery.routes[0].id, offer.actions, offer.billing, decision]);
}

export type Placement = { deployment: string; operator: string; locations: string[] };
export type ProjectChoices = {
  project: string; expected: string; choice?: string;
  owner?: { options: { id: string; label: string }[]; selected?: string };
  result?: import("./workbench-defaults-inbox.ts").DefaultView["result"];
};
