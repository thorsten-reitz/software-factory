// Personal display settings only. The caller rechecks the live work link
// and supplies the authenticated account and stable repository/PR identity.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { regular } from "../runner/archive-files.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { perspectives, validPerspective, type Perspective } from "../runner/review-contract.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { atomic } from "../runner/sessions.ts";
import { uuid } from "./workspace-contribution-store.ts";

const choices = Object.keys(perspectives) as Perspective[];
const digest = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
type Change = { field: "defaults" | "override" | "dismissed"; value: Perspective[] | null };
type Entry = { key: string; version: string; selection: Perspective[] | null; dismissed: Perspective[] };

function list(value: unknown, empty = false): value is Perspective[] {
  return Array.isArray(value) && (empty || value.length > 0) && value.length <= choices.length &&
    Reflect.ownKeys(value).length === value.length + 1 && [...value].every(validPerspective) &&
    new Set(value).size === value.length;
}

export function validPerspectiveChange(value: unknown): value is Change {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype || Reflect.ownKeys(value).length !== 2 ||
      !Object.hasOwn(value,"field") || !Object.hasOwn(value,"value")) return false;
  const change = value as Change;
  return ["defaults","override","dismissed"].includes(change.field) &&
    (change.value === null || list(change.value,change.field === "dismissed"));
}

// Keep a bounded account file and one bounded file per customised PR.
// A reset retains its version so an older tab cannot restore a lost edit.
function snapshot(dir: string, login: string, identity: string) {
  if (typeof login !== "string" || !GITHUB_LOGIN.test(login) || !digest(identity))
    throw Error("Invalid perspective scope");
  const root = join(dir,"workspace-perspectives");
  const folder = lstatSync(root,{ throwIfNoEntry:false });
  if (folder && !folder.isDirectory()) throw Error("Invalid perspective store");
  const path = (key: string) => join(root,key + ".json");
  function read(subject: string | null): Entry {
    const key = fingerprint(["workspace-perspectives/v1",login.toLowerCase(),subject]);
    const file = path(key);
    if (!lstatSync(file,{ throwIfNoEntry:false })) return { key,version:"0",selection:null,dismissed:[] };
    const row: Entry = JSON.parse(regular(file,4096,true).data.toString("utf8"));
    if (!row || row.key !== key || Object.keys(row).length !== 4 || !uuid(row.version) ||
        !(row.selection === null || list(row.selection)) || !list(row.dismissed,true) ||
        (subject === null && row.dismissed.length)) throw Error("Invalid perspective settings");
    return row;
  }
  const account = read(null), pull = read(identity);
  function state() {
    const defaults = account.selection, override = pull.selection;
    return { defaults,override,dismissed:pull.dismissed,selected:override ?? defaults ?? [...choices],
      version:fingerprint([account,pull]) };
  }
  return { root,path,account,pull,state };
}

export function readPerspectives(dir: string, login: string, identity: string) {
  return snapshot(dir,login,identity).state();
}

// Like #152, the single admin service reads, compares and atomically
// replaces one private file without yielding. A lost reply is safe to retry.
export function writePerspectives(dir: string, login: string, identity: string, change: unknown, version: string) {
  if (!validPerspectiveChange(change) || !digest(version)) throw Error("Invalid perspective change");
  const { root,path,account,pull,state } = snapshot(dir,login,identity);
  const before = state();
  const { field,value } = change;
  const next = field === "dismissed" ? value ?? [] : value;
  const current = before[field];
  if (current === next || current && next && current.length === next.length && current.every(id => next.includes(id)))
    return { value:before,conflict:false };
  if (version !== before.version) return { value:before,conflict:true };
  const row = field === "defaults" ? account : pull;
  if (field === "dismissed") row.dismissed = value ?? [];
  else row.selection = value;
  row.version = randomUUID();
  mkdirSync(root,{ recursive:true,mode:0o700 });
  atomic(path(row.key),JSON.stringify(row) + "\n");
  return { value:state(),conflict:false };
}
