// A v1 factory config is a reference for the operator, never input to loadConfig or a credential resolver.
import { isDeepStrictEqual } from "node:util";
import { requireValid } from "./archive-envelope.ts";
import { modelConfigErrors, REPO_NAME, type Config } from "./config.ts";
import { appFor } from "./github-app.ts";

type Check = (value: unknown) => boolean;
const matches = (pattern: RegExp): Check => value => typeof value === "string" && pattern.test(value);
const integer: Check = v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const positive: Check = v => integer(v) && v !== 0;
const bool: Check = v => typeof v === "boolean";
const repo = matches(REPO_NAME), login = matches(/^[a-z0-9][a-z0-9_-]{0,38}$/i);
const id = matches(/^[a-z0-9_-]+$/i);
const image = matches(/^[a-z0-9][a-z0-9._:/@-]*$/i);
const list = (check: Check): Check => v => Array.isArray(v) && v.every(check);
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;
}
function fields(schema: Record<string, Check>): Check {
  return v => record(v) && Object.entries(v).every(([k, x]) => Object.hasOwn(schema, k) && schema[k](x));
}
function map(key: Check, value: Check): Check {
  return v => record(v) && Object.entries(v).every(([k, x]) =>
    !["__proto__", "constructor", "prototype"].includes(k) && key(k) && value(x));
}
function https(value: unknown, origin = false) {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password &&
    (!origin || (url.pathname === "/" && !url.search && !url.hash));
}
const origin: Check = v => https(v, true);
const timestamp: Check = v => typeof v === "string" && Number.isFinite(Date.parse(v));
const references = map(id, fields({
  name: matches(/^[A-Za-z0-9_]+$/), path: matches(/^\/(?:[a-z0-9_-]+(?:\/[a-z0-9_-]+)*)?$/i),
}));
const infisical = fields({ url: origin, projectId: id, environment: id, references: fields({ github: references, backup: references }) });
const app = {
  appId: positive, installationId: positive, slug: matches(/^[a-z0-9-]+$/), keyRef: id,
  legacyLogin: login, legacyMarkersBefore: timestamp, reviewFallback: login,
};
const archivedFields: Record<string, Check> = {
  repos: list(repo), label: matches(/^[^\x00-\x1f\x7f]{1,100}$/), language: id, maxParallel: integer,
  model: v => typeof v === "string", models: record, workflow: matches(/^[a-z0-9][a-z0-9_.\/-]*$/i),
  pollSeconds: integer, jobTimeoutMinutes: integer, image, containerMemory: matches(/^\d+[bkmg]?$/i),
  maxReworks: integer, ciWaitMinutes: integer, allowedUsers: list(login),
  factoryRepo: v => v === "" || v === "AUTO" || repo(v), pipelinesRepo: v => v === "" || repo(v),
  releaseImage: v => v === "" || image(v), sessionLocalDays: map(repo, integer),
  backup: fields({ enabled: bool, endpoint: origin, bucket: matches(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
    region: matches(/^[a-z0-9-]+$/), intervalMinutes: integer, staleMinutes: integer, minFreeMiB: integer,
    factoryLocalDays: integer, factoryRemoteDays: integer }),
  project: fields({ owner: login, number: positive }),
  paused: map(repo, fields({ by: login, at: timestamp })),
  archives: map(repo, fields({ mode: matches(/^(off|metadata|history|recoverable)$/), native: bool,
    localHistoryDays: integer, localRecoveryDays: integer, remoteHistoryDays: integer, remoteRecoveryDays: integer })),
  githubApps: map(login, fields(app)), infisical,
};
const unique = (names: string[]) => new Set(names.map(n => n.toLowerCase())).size === names.length;

export function archivedConfig(value: unknown): Partial<Config> & { repos: string[] } {
  // Older configurations can emit null for optional sections. Drop only known nulls in the private copy.
  requireValid(record(value), "Missing archived config");
  const copy: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    requireValid(Object.hasOwn(archivedFields, key) && (field === null || archivedFields[key](field)),
      "Unexpected or invalid archived config field");
    if (field !== null) copy[key] = structuredClone(field);
  }
  const c = copy as Partial<Config>;
  requireValid(c.repos && unique(c.repos) && unique(Object.keys(c.githubApps ?? {})) &&
    !modelConfigErrors({ model: c.model ?? "opus", models: c.models }).length, "Invalid archived factory policy");
  return { ...c, repos: c.repos };
}

const domain = matches(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i);
const configured = (s?: string) => typeof s === "string" && !!s.trim() && s.trim() !== "AUTO";

/** Fresh setup is mandatory even when the archive and new policy match. Return names only, never secret values. */
export function setupReview(saved: ReturnType<typeof archivedConfig>, cfg: Config) {
  const required: string[] = [], changes: string[] = [];
  const need = (field: string, ok: unknown) => { if (!ok) required.push(field); };
  const { preview, admin, observability, incidents, heartbeatUrl, improve, githubApps, infisical: vault } = cfg;
  need("preview", domain(preview?.domain) && configured(preview?.password));
  need("admin", domain(admin?.domain) && admin?.domain?.toLowerCase() !== String(preview?.domain).toLowerCase() &&
    configured(admin?.oauthClientId) && list(login)(admin?.users) && admin?.users.length &&
    list(login)(admin.repoOwners ?? []));
  // Grafana can stay on the old server. Local loopback would silently target an absent instance after the move.
  const grafana = observability?.domain;
  need("observability", record(observability) && (grafana
    ? domain(grafana) && ![admin?.domain, preview?.domain].some(d => String(d).toLowerCase() === grafana.toLowerCase())
    : https(incidents?.grafana?.url)));
  need("incidents", bool(incidents?.enabled) && map(() => true, repo)(incidents?.projects ?? {}) &&
    (!incidents?.fallbackRepo || repo(incidents.fallbackRepo)));
  need("heartbeatUrl", heartbeatUrl === "" || https(heartbeatUrl));
  need("improve", integer(improve?.everyDays));
  need("repos", list(repo)(cfg.repos) && cfg.repos.length && unique(cfg.repos) && cfg.repos.every(r => saved.repos.includes(r)));
  need("allowedUsers", list(login)(cfg.allowedUsers ?? []));
  need("infisical", infisical(vault) && vault?.url && vault.projectId && vault.environment && vault.references);
  need("githubApps", record(githubApps) && unique(Object.keys(githubApps)));
  const repos = Array.isArray(cfg.repos) ? cfg.repos.filter(repo) : [];
  for (const owner of new Set(repos.map(r => r.split("/")[0]))) {
    const a = appFor(cfg, owner), ref = a?.keyRef, location = ref && vault?.references?.github?.[ref];
    need("githubApps." + owner, a && fields({ ...app, keyFile: matches(/^\/etc\/software-factory\/[\w./-]+$/) })(a) &&
      a.appId && a.installationId && a.slug && !!ref !== !!a.keyFile &&
      (ref ? location && location.path && location.name : !a.keyFile?.includes("..")));
  }
  for (const key of ["repos", "label", "allowedUsers", "paused", "githubApps", "infisical", "project", "factoryRepo",
    "pipelinesRepo", "archives", "workflow", "model", "models"] as const) {
    if (!isDeepStrictEqual(saved[key], cfg[key])) changes.push(key);
  }
  if (admin) changes.push("admin.users", "admin.repoOwners");
  return { required, changes };
}
