import { digest } from "./security-manifest.ts";

// Stable across display projects, reissued bookmarks and delivery channels.
export function policyWorkItem(repo: string, type: string, key: string | number) {
  return type + ":" + digest(JSON.stringify([repo.toLowerCase(), type, key]));
}
