import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { regular } from "../runner/archive-files.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { atomic } from "../runner/sessions.ts";
import type { WorkspaceMap } from "./workspace-map.ts";

export const preferenceChoices = {
  language: ["en", "de"],
  theme: ["light", "navy"],
  order: ["priority", "oldest", "newest", "project"],
  view: ["work", "context", "projects"],
} as const;
export type PreferenceKey = keyof typeof preferenceChoices;
export type PreferenceValues = { [K in PreferenceKey]: typeof preferenceChoices[K][number] };
export const preferenceKeys = Object.keys(preferenceChoices) as PreferenceKey[];
export const baseline: PreferenceValues = { language: "en", theme: "light", order: "priority", view: "work" };

export type AccountPreferences = Partial<Record<PreferenceKey, { value: string | null; version: string }>>;
type Source = { level: "organisation" | "offering" | "project" | "personal"; value: string; id?: string; name?: string };
export type ResolvedPreferences = {
  [K in PreferenceKey]: {
    value: PreferenceValues[K]; version: string; choices: readonly string[];
    sources: Source[]; ignored: boolean; saved: boolean;
  };
};

export function validChoice(key: PreferenceKey, value: unknown): boolean {
  const options: readonly string[] = preferenceChoices[key];
  return typeof value === "string" && options.includes(value);
}

// The caller checks membership and, for an item, all linked projects. Only
// the selected project and its primary offering can supply display defaults.
export function resolvePreferences(map: WorkspaceMap | null, projectId: string | undefined, account: AccountPreferences) {
  const project = projectId ? map?.projects.find(p => p.id === projectId) : undefined;
  return projectPreferences(map, project, account);
}

export function projectPreferences(map: WorkspaceMap | null, project: WorkspaceMap["projects"][number] | undefined,
    account: AccountPreferences): ResolvedPreferences {
  const org = map?.organisation;
  const offering = project?.primary ? map?.offerings.find(o => o.id === project.primary) : undefined;
  function field<K extends PreferenceKey>(key: K) {
    const choices: readonly string[] = org?.choices?.[key] ?? preferenceChoices[key];
    const initial = org?.defaults[key] ?? baseline[key];
    const sources: Source[] = [{ level: "organisation", value: initial, ...(org && { id: org.id, name: org.name }) }];
    let ignored = false;
    function consider(level: Source["level"], value?: string | null, source?: { id: string; name: string }) {
      if (value == null) return;
      if (!choices.includes(value)) { ignored = true; return; }
      sources.push({ level, value, ...(source && { id: source.id, name: source.name }) });
    }
    consider("offering", offering?.defaults?.[key], offering);
    consider("project", project?.defaults?.[key], project);
    const personal = account[key];
    consider("personal", personal?.value);
    return {
      value: sources.at(-1)!.value as PreferenceValues[K], version: personal?.version ?? "0",
      choices, sources, ignored, saved: personal?.value != null,
    };
  }
  return { language: field("language"), theme: field("theme"), order: field("order"), view: field("view") };
}

function accountPath(dir: string, login: string) {
  if (!GITHUB_LOGIN.test(login)) throw new Error("Invalid workspace login");
  const root = join(dir, "workspace-preferences");
  const folder = lstatSync(root, { throwIfNoEntry: false });
  if (folder && !folder.isDirectory()) throw new Error("Invalid workspace preferences directory");
  return join(root, "user-" + login.toLowerCase() + ".json");
}

export function readPreferences(dir: string, login: string): AccountPreferences {
  const path = accountPath(dir, login);
  if (!lstatSync(path, { throwIfNoEntry: false })) return {};
  const account: AccountPreferences = JSON.parse(regular(path, 4096).data.toString("utf8"));
  if (!account || typeof account !== "object" || Array.isArray(account) || Object.entries(account).some(([key, entry]) =>
    !Object.hasOwn(preferenceChoices, key) || !entry || typeof entry.version !== "string" ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(entry.version) ||
    (entry.value !== null && typeof entry.value !== "string") || Object.keys(entry).length !== 2)) {
    throw new Error("Invalid workspace preferences");
  }
  // Old string choices are resolved against today's policy before display.
  return account;
}

// The single admin service performs the whole read/compare/replace without
// yielding. Each request merges one field into a fresh snapshot, even after
// another device has edited other fields. A reset keeps only a version marker.
export function writePreference(dir: string, login: string, field: PreferenceKey, value: string | null, version: string) {
  if (!Object.hasOwn(preferenceChoices, field) || (value !== null && !validChoice(field, value))) {
    throw new Error("Unknown workspace preference");
  }
  const account = readPreferences(dir, login);
  if ((account[field]?.version ?? "0") !== version) return { account, conflict: true };
  account[field] = { value, version: randomUUID() };
  const path = accountPath(dir, login);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  atomic(path, JSON.stringify(account) + "\n");
  return { account, conflict: false };
}
