// Software Factory – Runner: Incident-Intake (healthchecks.io, Grafana) und Heartbeat

import { legacyEffects, legacyGate } from "./agent-gate.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IncidentInfo } from "./strings.ts";
import type { Config } from "./config.ts";
import { log, gh } from "./shell.ts";
import { redact } from "./jobfiles.ts";
import { type HealthcheckState, readRunnerState, updateRunnerState } from "./control.ts";
import { texts, projectLanguage } from "./language.ts";
import { MARK, factoryLoginFor, sameLogin, stageOf } from "./issues.ts";

// ---------- Incident-Intake und Heartbeat ----------
// Bei jedem Durchlauf: aktive Alarme von healthchecks.io (Checks mit Status "down") und Grafana (Alertmanager-API)
// holen und je Alarm genau ein offenes Issue mit Label "incident" im Repo des Projekts halten. Ist der Alarm vorbei,
// kommentiert und schließt der Runner das Issue. Der Intake setzt nie das Label "factory": Ob die Factory einen
// Incident bearbeitet, entscheidet der Mensch, indem er das Label setzt. Solange sie daran arbeitet, kommentiert der
// Intake die Erholung nur einmal und lässt das Issue offen; Labels fasst er nie an.
// Nur lesend: kein Webhook, kein GitHub-Token bei einem Dritten.

export type IncidentSource = IncidentInfo["source"];
export type Alert = IncidentInfo & { key: string };
type IncidentIssue = { number: number; body: string; author: { login: string } | null; createdAt: string; labels?: { name: string }[] };
/** Vom Menschen an die Factory übergeben und noch nicht fertig */
const handedToFactory = (cfg: Config, i: { labels?: { name: string }[] }) =>
  (i.labels ?? []).some((l) => l.name === cfg.label) && stageOf({ labels: i.labels ?? [] }) !== "done";

const INCIDENT_LABEL = "incident";
const INCIDENT_MARK = /<!-- software-factory:incident:([A-Za-z0-9_-]+) -->/;
const KEY_PREFIX: Record<IncidentSource, string> = { healthchecks: "hc-", grafana: "gf-" };
const sourceOfKey = (key: string) => (Object.keys(KEY_PREFIX) as IncidentSource[]).find((s) => key.startsWith(KEY_PREFIX[s]));
const safeKey = (s: unknown) => String(s ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
const incidentLabelReady = new Set<string>();
const unmappedLogged = new Set<string>();

async function getJson(url: string, headers: Record<string, string>): Promise<any> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  return res.json();
}

/** Projekt eines Checks: Tag mit dem Projektnamen, sonst Slug bzw. Name = Projekt oder beginnt mit "<projekt>-" (längster Treffer). */
export function projectForCheck(check: { tags?: string; slug?: string; name?: string }, projects: Record<string, string> = {}): string {
  const names = Object.keys(projects);
  const tag = (check.tags ?? "").split(/\s+/).find((t) => names.includes(t));
  if (tag) return tag;
  const candidates = [check.slug, check.name].filter(Boolean).map((s) => String(s).toLowerCase());
  return names.filter((p) => candidates.some((c) => c === p.toLowerCase() || c.startsWith(`${p.toLowerCase()}-`)))
    .sort((a, b) => b.length - a.length)[0] ?? "";
}

/** Checks von healthchecks.io mit Status "down". null: Quelle aus oder nicht erreichbar (dann schließt der Runner nichts). */
export async function fetchHealthchecks(cfg: Config): Promise<Alert[] | null> {
  const key = process.env.HEALTHCHECKS_API_KEY;
  // Ohne Schlüssel: auch kein alter Stand für die Admin-Seite
  if (!key) { if (readRunnerState(cfg).healthchecks) updateRunnerState(cfg, { healthchecks: undefined }); return null; }
  const base = cfg.incidents?.healthchecks?.apiUrl || "https://healthchecks.io/api/v3/";
  try {
    const data = await getJson(new URL("checks/", base.endsWith("/") ? base : `${base}/`).toString(), { "X-Api-Key": key });
    if (!Array.isArray(data?.checks)) throw new Error("Antwort ohne checks");
    // Zustand aller Checks für die Admin-Seite (#51): nur diese Felder, keine Ping-URL
    const str = (v: unknown, max = 200) => String(v ?? "").slice(0, max);
    updateRunnerState(cfg, { healthchecks: { at: new Date().toISOString(), checks: data.checks.slice(0, 500).map((c: any): HealthcheckState => ({
      name: str(c?.name), slug: str(c?.slug), tags: str(c?.tags, 500), status: str(c?.status, 20),
      lastPing: typeof c?.last_ping === "string" ? c.last_ping : null,
    })) } });
    return data.checks.filter((c: any) => c?.status === "down").map((c: any): Alert => {
      // Nur-lesende Schlüssel liefern unique_key statt der Ping-URL
      const id = safeKey(c.unique_key ?? String(c.ping_url ?? "").split("/").pop() ?? c.slug);
      return {
        key: `${KEY_PREFIX.healthchecks}${id || safeKey(c.name)}`, source: "healthchecks",
        project: projectForCheck(c, cfg.incidents?.projects), title: String(c.name || c.slug || id),
        since: c.next_ping ?? undefined,
        details: [
          `Check: \`${c.slug || c.name}\``,
          ...(c.tags ? [`Tags: \`${c.tags}\``] : []),
          `last_ping: ${c.last_ping ?? "–"}`,
          ...(c.grace ? [`grace: ${c.grace} s`] : []),
        ],
      };
    });
  } catch (e) {
    log("incident:source-error", { source: "healthchecks", error: String(e) });
    // Letzten Stand behalten, aber als nicht erreichbar markieren
    const prev = readRunnerState(cfg).healthchecks;
    updateRunnerState(cfg, { healthchecks: { ...(prev ?? { checks: [] }), error: redact(String(e)).slice(0, 300), errorAt: new Date().toISOString() } });
    return null;
  }
}

/** Aktive Alarme aus Grafana (eingebauter Alertmanager). null: Quelle aus oder nicht erreichbar. */
export async function fetchGrafanaAlerts(cfg: Config): Promise<Alert[] | null> {
  const token = process.env.GRAFANA_TOKEN;
  if (!token) return null;
  const base = (cfg.incidents?.grafana?.url || "http://127.0.0.1:3300").replace(/\/+$/, "");
  try {
    const data = await getJson(`${base}/api/alertmanager/grafana/api/v2/alerts?active=true&silenced=false&inhibited=false`,
      { Authorization: `Bearer ${token}` });
    if (!Array.isArray(data)) throw new Error("Antwort ist keine Liste");
    return data.filter((a: any) => (a?.status?.state ?? "active") === "active" && safeKey(a?.fingerprint)).map((a: any): Alert => {
      const labels: Record<string, string> = a.labels ?? {};
      const notes: Record<string, string> = a.annotations ?? {};
      const where = [labels.umgebung, labels.instance].filter(Boolean).join(", ");
      return {
        key: `${KEY_PREFIX.grafana}${safeKey(a.fingerprint)}`, source: "grafana",
        project: labels.projekt ?? "", title: `${labels.alertname ?? "Alarm"}${where ? ` (${where})` : ""}`,
        since: a.startsAt, link: a.generatorURL || undefined,
        details: [
          ...(notes.summary ? [notes.summary] : []),
          ...(notes.description ? [notes.description] : []),
          `Labels: ${Object.entries(labels).filter(([k]) => !k.startsWith("__")).map(([k, v]) => `\`${k}=${v}\``).join(" ")}`,
        ],
      };
    });
  } catch (e) {
    log("incident:source-error", { source: "grafana", error: String(e) });
    return null;
  }
}

/** Repo eines Projekts laut Config, sonst das Auffang-Repo. Leer: keins. */
export const incidentRepo = (cfg: Config, project: string) =>
  (project && cfg.incidents?.projects?.[project]) || cfg.incidents?.fallbackRepo || "";

/**
 * Issues, die der Runner für einen Alarm angelegt hat und die er noch einmal anlegen würde: Schlüssel → Repo und Nummer.
 * `recovered`: Alarm vorbei, Issue bleibt offen, weil die Factory daran arbeitet (Erholung schon kommentiert).
 */
type IncidentState = Record<string, { repo: string; issue: number; recovered?: boolean }>;
const incidentStateFile = (cfg: Config) => join(cfg.dataDir, "incidents.json");
function getIncidentState(cfg: Config): IncidentState {
  try { return JSON.parse(readFileSync(incidentStateFile(cfg), "utf8")); } catch { return {}; }
}

async function ensureIncidentLabel(repo: string) {
  if (incidentLabelReady.has(repo)) return;
  await gh(["label", "create", INCIDENT_LABEL, "-R", repo, "--color", "B60205", "--description", "Alarm aus Monitoring oder Watchdog", "--force"]);
  incidentLabelReady.add(repo);
}

/**
 * Gleicht Alarme und offene Incident-Issues ab. `results`: je Quelle die aktiven Alarme, null wenn die Quelle aus
 * oder nicht erreichbar war. Issues einer solchen Quelle bleiben unverändert, damit ein Ausfall der API nichts schließt.
 * Schließt ein Mensch das Issue, solange der Alarm noch aktiv ist, legt der Runner kein neues an (erst beim nächsten Alarm).
 */
export async function syncIncidents(cfg: Config, results: { source: IncidentSource; alerts: Alert[] | null }[]) {
  const reachable = new Set(results.filter((r) => r.alerts !== null).map((r) => r.source));
  const active = new Map<string, Alert>();
  for (const r of results) for (const a of r.alerts ?? []) active.set(a.key, a);
  const state = getIncidentState(cfg);
  const repos = new Set([...Object.values(cfg.incidents?.projects ?? {}), cfg.incidents?.fallbackRepo ?? ""].filter(Boolean));

  for (const a of active.values()) {
    const repo = incidentRepo(cfg, a.project);
    if (repo) { repos.add(repo); continue; }
    if (!unmappedLogged.has(a.key)) log("incident:unmapped", { key: a.key, source: a.source, project: a.project, title: a.title });
    unmappedLogged.add(a.key);
  }

  for (const repo of repos) {
    if (!legacyGate(cfg, repo).allowed) continue;
    try { await legacyEffects(cfg, repo, undefined, () => syncRepo(repo)); }
    catch (e) { log("incident:repo-error", { repo, error: String(e) }); }
  }

  async function syncRepo(repo: string) {
      const open: IncidentIssue[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", INCIDENT_LABEL, "--state", "open",
        "--json", "number,body,author,createdAt,labels", "--limit", "100"]));
      // Nur Issues, die der Runner selbst angelegt hat (wie bei den Markern in Kommentaren)
      const byKey = new Map<string, IncidentIssue[]>();
      for (const i of open.filter((i) => sameLogin(i.author?.login, factoryLoginFor(cfg, repo)))) {
        const key = (i.body ?? "").match(INCIDENT_MARK)?.[1];
        if (key) byKey.set(key, [...(byKey.get(key) ?? []), i].sort((x, y) => x.number - y.number));
      }
      // Erholt und an die Factory übergeben, inzwischen geschlossen: nicht mehr merken
      for (const [key, s] of Object.entries(state)) {
        if (s.recovered && s.repo === repo && !byKey.get(key)?.some((i) => i.number === s.issue)) delete state[key];
      }
      const t = texts(await projectLanguage(repo));

      for (const a of [...active.values()].filter((a) => incidentRepo(cfg, a.project) === repo)) {
        const [keep, ...duplicates] = byKey.get(a.key) ?? [];
        if (keep) {
          for (const d of duplicates.filter((d) => !handedToFactory(cfg, d))) {
            await gh(["issue", "comment", String(d.number), "-R", repo, "--body-file", "-"], `${MARK}incident:duplicate -->\n${t.incidentDuplicate(keep.number)}`);
            await gh(["issue", "close", String(d.number), "-R", repo, "--reason", "not planned"]);
            log("incident:duplicate-closed", { repo, issue: d.number, keep: keep.number, key: a.key });
          }
          state[a.key] = { repo, issue: keep.number };
          continue;
        }
        if (state[a.key]?.repo === repo) continue; // von Hand geschlossen, Alarm läuft noch
        await ensureIncidentLabel(repo);
        // Bewusst nur "incident", nie das Label der Factory
        const url = (await gh(["issue", "create", "-R", repo, "--title", t.incidentTitle(a), "--label", INCIDENT_LABEL, "--body-file", "-"],
          `<!-- software-factory:incident:${a.key} -->\n${redact(t.incidentBody(a))}`)).trim();
        const issue = Number(url.match(/\/issues\/(\d+)/)?.[1] ?? 0);
        state[a.key] = { repo, issue };
        log("incident:opened", { repo, issue, key: a.key, source: a.source, title: a.title });
      }

      // Erholt: offene Issues ohne aktiven Alarm schließen, aber nur wenn ihre Quelle erreichbar war.
      // Arbeitet die Factory daran, nur einmal kommentieren und offen lassen.
      for (const [key, issues] of byKey) {
        const source = sourceOfKey(key);
        if (active.has(key) || !source || !reachable.has(source)) continue;
        let keepOpen = false;
        for (const i of issues) {
          if (handedToFactory(cfg, i)) {
            keepOpen = true;
            if (state[key]?.recovered && state[key].issue === i.number) continue;
            await gh(["issue", "comment", String(i.number), "-R", repo, "--body-file", "-"], `${MARK}incident:resolved -->\n${t.incidentResolvedOpen(source)}`);
            state[key] = { repo, issue: i.number, recovered: true };
            log("incident:resolved-open", { repo, issue: i.number, key });
            continue;
          }
          await gh(["issue", "comment", String(i.number), "-R", repo, "--body-file", "-"], `${MARK}incident:resolved -->\n${t.incidentResolved(source)}`);
          await gh(["issue", "close", String(i.number), "-R", repo, "--reason", "completed"]);
          log("incident:resolved", { repo, issue: i.number, key });
        }
        if (!keepOpen) delete state[key];
      }
  }

  // Vorbei, während das Issue schon (von Hand) geschlossen war: beim nächsten Alarm wieder ein neues Issue
  for (const key of Object.keys(state)) {
    const source = sourceOfKey(key);
    if (!active.has(key) && source && reachable.has(source) && !state[key].recovered) delete state[key];
  }
  for (const key of unmappedLogged) if (!active.has(key)) unmappedLogged.delete(key);
  mkdirSync(cfg.dataDir, { recursive: true });
  writeFileSync(incidentStateFile(cfg), JSON.stringify(state));
}

export async function incidentIntake(cfg: Config) {
  if (!cfg.incidents?.enabled) return;
  const [hc, gf] = await Promise.all([fetchHealthchecks(cfg), fetchGrafanaAlerts(cfg)]);
  await syncIncidents(cfg, [{ source: "healthchecks", alerts: hc }, { source: "grafana", alerts: gf }]);
}

/** Lebenszeichen an healthchecks.io: Bleibt es aus, meldet healthchecks.io den Ausfall per E-Mail. */
export async function heartbeat(cfg: Config) {
  if (!cfg.heartbeatUrl) return;
  let ok = false;
  try {
    const res = await fetch(cfg.heartbeatUrl, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    ok = true;
  } catch (e) {
    log("heartbeat:error", { error: String(e) });
  }
  updateRunnerState(cfg, { heartbeat: { at: new Date().toISOString(), ok } });
}
