// Synthetic producer for the OFF demo and the receiving contract. Controls
// alter the recording outside a request. The consumer only gets read methods.
import type { Receipt } from "../runner/action-history.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { sourceRecord, sourceRef } from "../runner/security-provenance.ts";
import type { ContributionSource } from "./workspace-contribution-sources.ts";
import {
  handoverBinding, specificationPin, type Handover, type HandoverProvider, type SpecificationRef,
} from "./workspace-handover.ts";

export function recordingHandover(project: string, generation: string, shared: string, sources: ContributionSource[]) {
  const r4 = sources.find(i => i.type === "issue" && i.number === 4);
  const r7 = sources.find(i => i.type === "issue" && i.repo === r4?.repo && i.number === 7);
  const s7 = sources.find(i => i.type === "issue" && i.repo !== r4?.repo && i.number === 7);
  if (!r4 || !r7 || !s7) throw new Error("Expected synthetic R#4, R#7 and S#7");
  const allow = (_login: string, _repo: string, _revision: string) => true;
  const access = { source: allow, decision: allow };

  function example(issue: ContributionSource, work: number, revision: string, title: string, sequence: number) {
    const { repo, repoId, number, sourceId } = issue;
    const projects = issue === s7 ? [project, shared].sort() : [project];
    const source = sourceRecord({
      id: "HANDOVER-" + work, revision, content: "OFF_HANDOVER_SENTINEL " + work + " " + revision,
      handling: { categories: ["synthetic"], audiences: ["workspace"], destinations: ["delivery"], obligations: [] },
      scope: { repo, issue: work, projects }, authority: "off-recording",
    });
    const ref: SpecificationRef = {
      format: "factory-spec/v1", project, generation, work, repo, repoId, title, source: sourceRef(source),
      commit: String(sequence).repeat(40), path: "features/PROJ-" + work + "-check/spec.md",
    };
    const pin = specificationPin(ref);
    const record: Handover = {
      format: "factory-handover/v1", pin, request: fingerprint(["off-request", pin]), status: "confirmed",
      issue: { repo, repoId, type: "issue", number, sourceId },
    };
    const receipt: Receipt = {
      ...handoverBinding(ref, record, projects), sequence, at: Date.parse("2026-11-09T09:00:00Z") + sequence,
      operation: "handover", kind: "observed", reason: "observed", actor: fingerprint("demo-owner"),
      service: fingerprint("off-recording"), policy: fingerprint("off-policy"),
      evidence: fingerprint(["off-evidence", pin]), correlation: fingerprint(["off-correlation", pin]),
      attempt: fingerprint(["off-attempt", pin]),
    };
    return { source, ref, pin, record, receipt };
  }

  const first = example(r7, 101, "v1", "Road check", 1);
  const second = example(r4, 101, "v2", "Road check", 3);
  const topology = example(s7, 102, "v1", "Topology check", 2);
  const examples = [first, second, topology];
  const records: Handover[] = [first.record, topology.record, {
    format: "factory-handover/v1", pin: second.pin, request: second.record.request, status: "pending",
  }];
  const observed = [first, topology];

  const provider: HandoverProvider = {
    list(scope, pins) {
      return examples.filter(({ ref, pin }) => ref.project === scope.project && ref.generation === scope.generation &&
        ref.repo === scope.repo && (!pins || pins.includes(pin))).map(({ ref }) => structuredClone(ref));
    },
    provenance({ login }) {
      return {
        lookup: ref => examples.find(row => row.ref.source.recordDigest === ref.recordDigest)?.source,
        current: ({ authority, fingerprint, revision, handling, scope }) =>
          ({ authority, fingerprint, revision, handling, access: access.source(login, scope.repo, revision) }),
      };
    },
    records(_, pin) {
      const requests = new Set(records.filter(row => row.pin === pin).map(row => row.request));
      return structuredClone(records.filter(row => requests.has(row.request)));
    },
    history({ login }, item) {
      const rows = observed.filter(({ receipt, ref }) => receipt.item === item &&
        access.decision(login, ref.repo, ref.source.revision)).map(row => row.receipt);
      return rows.length ? { status: "verified", rows: structuredClone(rows) } : undefined;
    },
  };
  return {
    provider, access, refs: examples.map(row => row.ref),
    confirm() {
      const pending = records.findIndex(row => row.status === "pending");
      if (pending < 0) return;
      records[pending] = second.record;
      observed.push(second);
    },
    replay() { records.push(structuredClone(first.record)); },
  };
}
