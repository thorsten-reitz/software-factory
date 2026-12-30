// Shared wire format. A ref is a selector for the factory's registered
// reader. It is never resolved as a path, URL, Git revision or command.
import { credentialFree } from "./workbench-credential-check.ts";

export type LocalReturn = { ref: string; commit: string; evidence?: string };

function branch(name: string) {
  return name.length <= 128 && name !== "HEAD" && !name.startsWith("refs/") && !name.includes("..") &&
    name.split("/").every(part => /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/.test(part) &&
      !part.endsWith(".") && !part.endsWith(".lock"));
}

export function validLocalReturn(value: unknown): value is LocalReturn {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const { ref, commit, evidence } = value as LocalReturn;
  if (!Object.hasOwn(value, "ref") || !Object.hasOwn(value, "commit") ||
      Object.keys(value).some(k => !["ref", "commit", "evidence"].includes(k)) ||
      typeof commit !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) ||
      Object.hasOwn(value, "evidence") && (typeof evidence !== "string" || !/^[a-f0-9]{64}$/.test(evidence)) ||
      typeof ref !== "string" || ref.length > 135 || !credentialFree(Buffer.from(ref))) return false;
  return ref === "commit:" + commit ||
    ref.startsWith("branch:") && branch(ref.slice(7)) ||
    /^pr:[1-9]\d{0,9}$/.test(ref) && Number(ref.slice(3)) <= 2147483647;
}
