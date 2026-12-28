// The publication host owns the author, committer, timestamp and message.
// Compute their exact bytes before review. No Git defaults, clock or hooks.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { safe, scan } from "./archive-files.ts";
import { candidateTree, withCandidateGit, withCandidateTree } from "./candidate-git.ts";

export type CommitInput = {
  parent: string; tree: string; changes: Record<string, string>;
  metadata: { name: string; email: string; message: string; at: number };
};

const oid = (s: string) => typeof s === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);
function objectId(format: string, type: string, bytes: Buffer) {
  return createHash(format.length === 40 ? "sha1" : "sha256")
    .update(type + " " + bytes.length + "\0").update(bytes).digest("hex");
}

function content(input: CommitInput) {
  const { parent, tree, changes, metadata } = input;
  const { name, email, message, at } = metadata;
  safe(oid(parent) && oid(tree) && tree.length === parent.length && parent !== tree &&
    Object.getPrototypeOf(changes) === Object.prototype && Object.keys(changes).length > 0 &&
    Object.getPrototypeOf(metadata) === Object.prototype && Object.keys(metadata).length === 4 &&
    Number.isSafeInteger(at) && at > 0 && at <= 253402300799 &&
    typeof name === "string" && name === name.trim() && /^[\p{L}\p{M}\p{N} ._()\[\]-]{1,100}$/u.test(name) &&
    typeof email === "string" && email.length <= 254 && /^[a-zA-Z0-9._+-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*$/.test(email) &&
    typeof message === "string" && !!message && message.trim() === message && message.isWellFormed() &&
    Buffer.byteLength(message) <= 512 && !/[\x00-\x1f\x7f-\x9f\p{Cf}\u2028\u2029<>]/u.test(message));
  const identity = name + " <" + email + "> " + at + " +0000\n";
  const body = Buffer.from("tree " + tree + "\nparent " + parent + "\nauthor " + identity +
    "committer " + identity + "\n" + message + "\n");
  scan(body);
  return body;
}

export function plannedCommit(input: CommitInput) {
  try { return objectId(input.parent, "commit", content(input)); }
  catch { return; }
}

// Compare both sides of the boundary. A matching commit header alone would
// miss a missing tree or corrupt blob. The parent is the approved boundary.
export function observedCommit(repository: string, input: CommitInput): boolean {
  try {
    const body = content(input), { parent, tree, changes } = input;
    const commit = objectId(parent, "commit", body);
    if (candidateTree(repository, parent, changes, Object.keys(changes)) !== tree) return false;
    return withCandidateGit(repository, parent, git => {
      if (!git(["cat-file", "commit", commit]).equals(body) ||
          objectId(parent, "commit", git(["cat-file", "commit", parent])) !== parent) return false;
      const reachable = git(["rev-list", "--objects", "--no-object-names", commit, "^" + parent])
        .toString().trim().split("\n");
      const edits = new Set(Object.values(changes).map(s => objectId(parent, "blob", Buffer.from(s))));
      if (!reachable.includes(commit)) return false;
      for (const id of new Set([tree, ...reachable, ...edits])) {
        if (id === commit) continue;
        if (!oid(id) || id.length !== parent.length) return false;
        const type = edits.has(id) ? "blob" : "tree";
        if (objectId(parent, type, git(["cat-file", type, id])) !== id) return false;
      }
      return true;
    });
  } catch { return false; }
}

// Install only the verified delta and one deterministic commit in the
// local object database. The private index and the repository refs never
// move. Recovery reads the planned SHA without running this step again.
export function writeCommit(repository: string, input: CommitInput, guard: () => boolean) {
  try {
    const snapshot = structuredClone(input);
    const { parent, tree, changes } = snapshot, body = content(snapshot);
    const commit = objectId(parent, "commit", body);
    withCandidateTree(repository, parent, changes, Object.keys(changes), (actual, git, install) => {
      safe(actual === tree && objectId(parent, "commit", git(["cat-file", "commit", parent])) === parent);
      safe(git(["hash-object", "-t", "commit", "-w", "--stdin"], body.toString()).toString().trim() === commit);
      install(commit, () => guard() === true && isDeepStrictEqual(snapshot, input));
    });
    safe(observedCommit(repository, snapshot));
  } catch { throw Error("Local publication commit unavailable"); }
}
