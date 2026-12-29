// Worker only. The browser can approve a scoped rehearsal and decide two
// edits, never select a model, send a prompt, publish an issue or choose a SHA.
import { join } from "node:path";
import { completeResponse, decide } from "../admin/workspace-assistant.ts";
import type { AnthropicSettings } from "./anthropic-model.ts";
import { legacyExercise, type LegacyHost } from "./guided-turns-legacy.ts";
import { readRehearsal, rehearsalBinding, reviewDetails, type RehearsalFacts,
  type RehearsalSource } from "./rehearsal-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";
import { roadDraft } from "./workbench-conversation-fixture.ts";
import { installedRevision, requireRelease as check, stagingHost, verifiedDraftCalls } from "./workbench-release.ts";
import { prompts, releasePilot } from "./workbench-release-pilot.ts";

type Draft = Omit<RehearsalFacts["assistant"],"accepted"|"rejected">;
export type GuidedTurns = {assistant:Draft; legacy:RehearsalFacts["legacy"]; issue:number; pin:string};

function authority(source:RehearsalSource, current:()=>boolean) {
  const g = source.guidance;
  check(g && new Set([g.assistant,g.publisher,g.observer].map(v => v.toLowerCase())).size === 3 &&
    Number.isSafeInteger(g.maxCalls) && g.maxCalls > 0 && g.maxCalls <= 16 &&
    Number.isSafeInteger(g.maxCostCents) && g.maxCostCents >= 0 && current() &&
    readRehearsal(source).steps.some(row => row.id === "grants" && row.state === "verified"));
  const until = Math.min(...source.grants.map(g => g.expiresAt),source.observations.grants!.expiresAt);
  return () => Date.now() < until && current();
}

async function exercise(source:RehearsalSource, current:()=>boolean, pilot:ReturnType<typeof releasePilot>, host:LegacyHost) {
  const legacy = legacyExercise(source,host,current);
  const reviews:Draft["reviews"] = [];
  let issue:Awaited<ReturnType<typeof legacy.start>>|undefined;
  const proof = await pilot.exercise(async (step, turn) => {
    check(current() && step === reviews.length && turn.instruction === prompts[step]);
    const {answer,citations,edits,receipt} = turn;
    reviews.push({answer,citations,edits,reference:receipt});
    if (!step) issue = await legacy.start();
  },true);
  const calls = verifiedDraftCalls(pilot.dataDir,proof);
  check(issue && proof.mode === (source.recording ? "test" : "live") &&
    calls.filter(c => c.operation === "model").length <= source.guidance!.maxCalls &&
    calls.every(c => c.at >= source.startedAt) && current());
  const assistant = {live:proof.mode === "live",calls,reviews,writes:proof.writes,disabled:proof.disabled};
  reviewDetails(assistant);
  const result = {assistant,issue:issue.issue,legacy:await legacy.finish(issue,calls)};
  return {...result,pin:fingerprint(result)};
}

export async function recordTurns(source:RehearsalSource,current:()=>boolean):Promise<GuidedTurns> {
  const s = structuredClone(source), g = s.guidance;
  check(s.recording && g?.provider === "synthetic" && g.model === "recording" && g.assistant === "recording-assistant" &&
    g.maxCostCents === 0 && g.maxCalls >= 8);
  const valid = authority(s,current);
  const {recordingModel,recordingLegacy} = await import("./guided-turns-recording.ts");
  const pilot = releasePilot(recordingModel(s.target),valid,g.maxCalls);
  try { return await exercise(s,valid,pilot,recordingLegacy(s,join(pilot.dataDir,"legacy"))); }
  finally { pilot.cleanup(); }
}

// A separately installed staging integration reserves the operation and
// enforces the grant's spend ceiling before dispatch. It keeps the original
// journal and witness, including if interrupted. No live default or fallback.
export type GuidedHost = LegacyHost & {
  assistant:{identity:string; settings:()=>AnthropicSettings};
  reserved:(scope:string)=>boolean;
  retain:(item:string,dataDir:string)=>void;
};

export function guidedTurnScope(s:RehearsalSource, host:GuidedHost) {
  return fingerprint(["guided-turns/v1",rehearsalBinding(s),s.guidance,s.actors,s.grants,s.pins.grants,s.policy,
    s.legacyHead,host.repo,host.repoId,host.runnerId,host.publisher.actorId,host.publisher.content,
    host.publisher.identity,host.observer.identity,host.assistant.identity,host.assistant.settings()]);
}

export async function guidedTurns(source:RehearsalSource,current:()=>boolean,host?:GuidedHost) {
  if (source.recording) return recordTurns(source,current);
  if (!host) return;
  check(process.platform === "linux" && !process.env.CI && !process.env.GITHUB_ACTIONS &&
    !process.env.SF_WORKBENCH_LEGACY_READ_TOKEN);
  const s = structuredClone(source), authorised = authority(s,current), g = s.guidance!;
  check(g.legacyRepo && g.legacyRepo === host.repo && g.legacyRepo.toLowerCase() !== s.repo.toLowerCase());
  const installation = stagingHost(host.snapshot,host.repo);
  const scope = guidedTurnScope(s,host);
  const valid = () => authorised() && host.reserved(scope) && guidedTurnScope(s,host) === scope &&
    stagingHost(host.snapshot,host.repo).host === installation.host && installedRevision() === s.candidate;
  check(g.assistant === host.assistant.identity && installation.target === s.target && g.maxCalls >= 8 && valid());
  const settings = () => {
    const a = host.assistant.settings();
    check(a.deployment === "staging" && a.target === s.target && a.provider === g.provider && a.model === g.model &&
      a.audience === "engine-team" && a.tools.includes("search") && a.tools.includes("read") && valid());
    return a;
  };
  const pilot = releasePilot(settings,valid,g.maxCalls);
  host.retain(pilot.item,pilot.dataDir);
  return exercise(s,valid,pilot,host);
}

// Apply the actual reviewer choices on the original isolated document using
// Workbench hunk semantics. This pure replay is safe after a restart and
// cannot reach either the provider or the publication receiver.
export function finishTurns(turns:GuidedTurns, choices:("accept"|"reject")[]):RehearsalFacts["assistant"] {
  const {pin,...result} = turns;
  check(pin === fingerprint(result) && result.assistant.disabled === true && Array.isArray(choices) &&
    choices.length === 2 && [...choices].every(c => c === "accept" || c === "reject"));
  const {assistant} = result, edit = reviewDetails(assistant)[3];
  const hunks = completeResponse({action:"edit",selection:roadDraft,start:0,end:roadDraft.length,prompt:prompts[3],lang:"en"},
    {complete:true,answer:edit.answer,hunks:edit.edits.map((e,i) => ({...e,start:i ? 17 : 0,end:i ? 36 : 16}))});
  const doc = {text:roadDraft,version:1};
  const review:Parameters<typeof decide>[1] = {id:edit.reference,head:1,action:"edit",
    hunks:hunks.map(h => ({...h,state:"pending"}))};
  for (const [hunk,action] of choices.entries()) {
    doc.text = decide(doc,review,{turn:edit.reference,hunk,action});
    review.hunks[hunk].state = action === "accept" ? "accepted" : "rejected";
    if (action === "accept") review.head = ++doc.version;
  }
  check(doc.text === edit.edits.map((e,i) => choices[i] === "accept" ? e.after : e.before).join(" "));
  const accepted = doc.version - 1;
  return {...assistant,accepted,rejected:choices.length-accepted};
}
