// Per-account work, never a search index or an access grant. The single
// admin process performs each compare and replace without yielding.
import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { regular } from "../runner/archive-files.ts";
import type { PassageRef } from "../runner/context-watch-passage.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { atomic } from "../runner/sessions.ts";

type Conflict = { author: string; assignee: string; at: number; left: PassageRef; right: PassageRef };
type Draft = { text: string; reason: string };
type Edit = { version: string; draft?: Draft };

export function notebookStore(dir: string, login: string) {
  const root = join(dir, "context-notebooks");
  const folder = lstatSync(root, { throwIfNoEntry: false });
  if (folder && !folder.isDirectory()) throw Error("Invalid notebook folder");
  const path = (key: string, actor = login) => join(root, fingerprint([actor.toLowerCase(), key]) + ".json");
  function read<T>(file: string, empty: T): T {
    if (!lstatSync(file, { throwIfNoEntry: false })) return empty;
    return JSON.parse(regular(file, 2 * 1024 * 1024, true).data.toString("utf8"));
  }
  function save(file: string, data: object) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const json = JSON.stringify(data);
    if (Buffer.byteLength(json) > 2 * 1024 * 1024) throw Error("Notebook full");
    atomic(file, json);
  }
  const draft = (ref: PassageRef) => read<Edit>(path(ref.seal), { version: "0" });
  const pins = () => read<PassageRef[]>(path("pins"), []);
  const conflicts = (actor = login) => read<Conflict[]>(path("conflicts", actor), []);
  return {
    draft, pins, conflicts,
    edit(ref: PassageRef, version: string, value?: Draft) {
      const previous = draft(ref);
      if (fingerprint([previous.draft]) === fingerprint([value])) return previous;
      if (previous.version !== version) return;
      const next = { version: randomUUID(), draft: value };
      save(path(ref.seal), next);
      return next;
    },
    pin(ref: PassageRef) {
      const saved = pins();
      if (!saved.some(p => p.seal === ref.seal)) save(path("pins"), [ref, ...saved]);
    },
    flag(left: PassageRef, right: PassageRef, assignee: string) {
      const flag = { author: login.toLowerCase(), assignee, at: Date.now(), left, right };
      // Identical retries complete either copy without duplicating the task.
      for (const who of new Set([assignee, flag.author])) {
        const tasks = conflicts(who);
        if (!tasks.some(f => f.author === flag.author && f.assignee === assignee &&
            f.left.seal === left.seal && f.right.seal === right.seal)) save(path("conflicts", who), [flag, ...tasks]);
      }
    },
  };
}
