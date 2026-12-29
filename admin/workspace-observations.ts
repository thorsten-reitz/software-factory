// A private observation is never a decision. The caller reopens the current
// PR, checks write access and supplies every scope field from trusted sources.
import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { regular } from "../runner/archive-files.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { validReviewSubject, type ReviewSubject } from "../runner/review-contract.ts";
import { fingerprint, syncDirectory } from "../runner/security-action-storage.ts";
import { canonicalJSON } from "../runner/security-catalogue.ts";
import { atomic } from "../runner/sessions.ts";
import { credentialFree } from "../runner/workbench-credential-check.ts";
import { uuid } from "./workspace-contribution-store.ts";

export type ObservationScope = {
  actor:string; project:string; generation:string; revision:string; policyRevision:string; subject:ReviewSubject;
  scenario:string; criterion:string; versions:{ input:string; expected:string; previous:string; proposed:string };
  evidence:string[]; records:string[]; binding:string;
};
type Answer = { result:"matched"|"mismatch"|"blocked"; record:string; note:string };
type Entry = Answer & { actor:string; at:number };
type Input = Answer & { version:string };

const limit = 1024 * 1024;
const digest = (s:unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const id = (s:unknown) => typeof s === "string" && /^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(s);

function fields(value:unknown,names:string) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const keys = names.split(" ");
  return Reflect.ownKeys(value).length === keys.length && keys.every(k => {
    const field = Object.getOwnPropertyDescriptor(value,k);
    return field?.enumerable && "value" in field;
  });
}

function validScope(s:ObservationScope) {
  return fields(s,"actor project generation revision policyRevision subject scenario criterion versions evidence records binding") &&
    typeof s.actor === "string" && GITHUB_LOGIN.test(s.actor) && id(s.project) && uuid(s.generation) &&
    uuid(s.revision) && digest(s.policyRevision) && validReviewSubject(s.subject) && digest(s.binding) &&
    id(s.scenario) && id(s.criterion) && fields(s.versions,"input expected previous proposed") &&
    Object.values(s.versions).every(id) && Array.isArray(s.evidence) && s.evidence.length <= 128 &&
    [...s.evidence].every(digest) && Array.isArray(s.records) && s.records.length > 0 && s.records.length <= 128 &&
    [...s.records].every(id) && new Set(s.records).size === s.records.length;
}

function answer({ result,record,note }:Answer,scope:ObservationScope) {
  return ["matched","mismatch","blocked"].includes(result) && scope.records.includes(record) &&
    typeof note === "string" && note.length <= 500 && !!note.trim() && note.isWellFormed() &&
    !/[\x00-\x09\x0b-\x1f\x7f-\x9f\p{Cf}]/u.test(note) &&
    !/@|\/\/|www\.|\b(?:https?|ftp|file|javascript|mailto):/i.test(note.normalize("NFKC")) &&
    credentialFree(Buffer.from(note.normalize("NFKC")));
}

export function validObservation(input:unknown,scope:ObservationScope):input is Input {
  return validScope(scope) && fields(input,"version result record note") &&
    digest((input as Input).version) && answer(input as Input,scope);
}

// Keep prior edits with their exact source versions. A changed grant, actor,
// build, example or policy gets a different file and initial edit version.
function snapshot(dir:string,scope:ObservationScope) {
  if (!validScope(scope)) throw Error("Invalid observation scope");
  scope = { ...scope,actor:scope.actor.toLowerCase() };
  const key = fingerprint(["workspace-observations/v1",scope]);
  const root = join(dir,"workspace-observations"), path = join(root,key + ".json");
  const folder = lstatSync(root,{ throwIfNoEntry:false });
  if (folder && !folder.isDirectory()) throw Error("Invalid observation store");
  const history:Entry[] = [];
  const version = () => fingerprint([key,history]);
  const encode = () => canonicalJSON({ scope,history,version:version() }) + "\n";
  if (lstatSync(path,{ throwIfNoEntry:false })) {
    const raw = regular(path,limit,true).data.toString("utf8");
    const rows:Entry[] = JSON.parse(raw)?.history;
    if (!Array.isArray(rows) || !rows.length || !rows.every(row =>
      fields(row,"actor at result record note") && row.actor === scope.actor &&
      Number.isSafeInteger(row.at) && row.at > 0 && answer(row,scope))) throw Error("Invalid observation history");
    for (const row of rows) history.push(row);
    if (raw !== encode()) throw Error("Observation history mismatch");
  }
  const state = () => ({ version:version(),observation:history.at(-1) });
  return { root,path,scope,history,state,encode };
}

export function readObservation(dir:string,scope:ObservationScope) {
  return snapshot(dir,scope).state();
}

// Like workspace preferences, one synchronous operation in the single admin
// service. Check for a lost response before rejecting an older version.
export function writeObservation(dir:string,scope:ObservationScope,input:unknown) {
  if (!validObservation(input,scope)) throw Error("Invalid observation");
  const store = snapshot(dir,scope), before = store.state(), last = before.observation;
  const { result,record } = input, note = input.note.trim();
  if (last && last.result === result && last.record === record && last.note === note)
    return { ...before,conflict:false };
  if (before.version !== input.version) return { ...before,conflict:true };
  store.history.push({ actor:store.scope.actor,at:Date.now(),result,record,note });
  const data = store.encode();
  if (Buffer.byteLength(data) > limit) throw Error("Observation history full");
  mkdirSync(store.root,{ recursive:true,mode:0o700 });
  atomic(store.path,data);
  syncDirectory(store.root);
  return { ...store.state(),conflict:false };
}
