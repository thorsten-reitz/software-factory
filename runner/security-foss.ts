// Built-in policy for ordinary FOSS work. The OFF walkthrough remains an
// unapproved example and is never read to obtain operational requirements.
import type { Catalogue, Measure } from "./security-catalogue.ts";
import type { Plan } from "./security-catalogue/composition.ts";

function requirement(
  id: string, action: Measure["action"], inputs: string[], purpose: string,
  rule: Measure["rule"], expectedResult: string, evidenceSource: string, maxAgeMinutes?: number,
): Measure {
  return {
    id, revision: 1, action, inputs, purpose, rule, expectedResult, ownerRef: "project.owner",
    source: { id: "FACTORY-FOSS", revision: 1 }, applicability: { type: "general", levels: ["project"] },
    riskRefs: ["RISK-" + id], exceptionsPermitted: false,
    verification: {
      method: "Match the current record to the project, policy revision and exact inputs.",
      evidenceSource, validity: { boundTo: inputs, ...(maxAgeMinutes && { maxAgeMinutes }) },
    },
    enforcementPoint: "Before " + action,
  };
}

const review = (procedure: string): Measure["rule"] => ({ type: "manual-review", reviewerRole: "owner", procedure });

// Only the built-in profile supports this conditional disclosure path. A
// public repository or an assertion by the requester is never evidence.
export const publicCheck = requirement("FOSS-PUBLIC", "send",
  ["sourceRevision", "payloadDigest", "destination", "audience"],
  "Share previously published content with an approved destination.",
  { type: "machine-check", check: "Confirm the exact payload is public and free of restricted material." },
  "A trusted publication check matched this payload, audience and destination.", "public-content-check", 60);

const measures = [
  publicCheck,
  requirement("FOSS-DISCLOSURE", "send", ["sourceRevision", "payloadDigest", "destination", "audience"],
    "Prevent disclosure of private material, credentials and embargoed reports.",
    review("Check the exact content for secrets, private data and embargoes. Confirm the recipient and audience."),
    "The owner approved these bytes for this audience and destination.", "disclosure-review", 60),
  requirement("FOSS-ACCESS", "review-access", ["resource", "grantRevision"],
    "Keep maintainers and automation at the access level they need.",
    review("Check collaborator, bot and release permissions. Remove obsolete grants and record the resulting revision."),
    "The owner reviewed current access within the last 90 days.", "access-review", 90 * 24 * 60),
  requirement("FOSS-CHANGE", "verify-change", ["sourceRevision", "artefactDigest"],
    "Test the exact change before distributing its output.",
    { type: "machine-check", check: "Verify successful required CI checks for this commit and the digest of the tested build." },
    "The checks passed on the exact candidate.", "required-ci"),
  requirement("FOSS-RELEASE", "release", ["sourceRevision", "artefactDigest", "destination"],
    "Prevent substitution of an untested build or release destination.",
    review("An owner independent of the author checks the tested digest, release contents and intended destination."),
    "The independent reviewer approved this tested artefact for this destination.", "release-review", 24 * 60),
];

const catalogue: Catalogue = {
  format: "security-catalogue/v1", usage: "proposal", measures,
  profile: {
    id: "FOSS", revision: 1, name: "Open source development",
    description: "Review disclosures and access, verify builds and approve releases independently.",
    measures: measures.map(({ id, revision }) => ({ id, revision })),
  },
};

export function fossPolicy(organisation: string, id: string, offerings: string[], workItem?: string) {
  const plan: Plan = {
    profiles: [], organisation: { id: organisation, profiles: [] },
    offerings: offerings.map(id => ({ id, profiles: [] })),
    projects: [{
      id, ownerRef: "project.owner", offerings, profiles: [{ id: "FOSS", revision: 1 }],
      workItems: workItem === undefined ? [] : [{ id: workItem, profiles: [] }],
    }],
  };
  return { revision: "FOSS:1", catalogues: [structuredClone(catalogue)], plan };
}
