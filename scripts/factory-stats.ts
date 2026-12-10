// factory-stats: Auswertung aller Factory-Läufe aus /var/lib/software-factory/metrics.jsonl
// Weil jede Aufgabe denselben Ablauf durchläuft, lässt sich messen, ob eine Änderung
// (Playbook, Skills, Modell) etwas bringt. Die Rechnung steht in admin/stats.ts; die Admin-Seite nutzt dieselbe.
//
//   factory-stats                 alle Läufe
//   factory-stats --tage 7        nur die letzten 7 Tage
//   factory-stats --repo name     nur ein Repo (Teil des Namens reicht)
//   factory-stats --seit 2026-11-12 [--bis 2026-11-19]   Zeitraum, z. B. vor/nach einer Playbook-Änderung
//   factory-stats --modell build=sonnet   nur Issues, deren Bau-Läufe mit diesem Modell liefen (Phasen wie in
//                                 config.json → models: check, build, accept, update), z. B. mit --seit/--bis zum Vergleich
//   factory-stats --aufwand build=high    ebenso für den Aufwand (default = ohne Angabe, Standard von Claude Code)
//   factory-stats --json          Rohdaten zusammengefasst als JSON
//
// metrics.jsonl hat außer den Läufen auch Wartezeiten auf CI ("kind":"ci", #59) und Triage-Läufe für Abhängigkeits-Updates
// ("kind":"triage", #79); Läufe zählen nur die Läufe der Issues, die Triage steht in einem eigenen Abschnitt.
// Durchlaufzeit, "wartet auf dich", "Warteschlange" und "wartet auf CI" kommen aus events.jsonl (Statuswechsel, seit #50) im selben
// Ordner. Für Zeiträume, die vor der ersten Zeile dieser Datei beginnen, gibt es sie nicht ("–").

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { BUILD_STEPS, computeStats, fmtDuration, fmtMinutes, fmtPct, fmtUsd, phaseValue, readJsonl, type MetricRun, type StatusEvent } from "../admin/stats.ts";

const file = process.env.FACTORY_METRICS ?? "/var/lib/software-factory/metrics.jsonl";
const eventsPath = process.env.FACTORY_EVENTS ?? join(dirname(file), "events.jsonl");
const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const days = Number(arg("--tage") ?? 0);
const repoFilter = arg("--repo");
const since = arg("--seit"), until = arg("--bis");
const model = arg("--modell"), effort = arg("--aufwand");
for (const [name, value] of [["--modell", model], ["--aufwand", effort]] as const) {
  if (value !== undefined && !phaseValue(value)) { console.error(`${name} erwartet <phase>=<wert>, Phase check, build, accept oder update (z. B. build=sonnet)`); process.exit(2); }
}

if (!existsSync(file)) { console.log(`Noch keine Daten (${file} fehlt).`); process.exit(0); }
const allRuns = readJsonl<MetricRun>(file) ?? [];
const events = readJsonl<StatusEvent>(eventsPath);
const summary = computeStats(allRuns, events, { days, repo: repoFilter, since, until, model, effort });
if (summary.laeufe === 0 && summary.triage.laeufe === 0) { console.log("Keine Läufe im gewählten Zeitraum."); process.exit(0); }

if (process.argv.includes("--json")) { console.log(JSON.stringify(summary, null, 2)); process.exit(0); }

const min = (sec: number) => fmtMinutes(sec);
const pct = fmtPct;
const usd = (x: number) => fmtUsd(x);
const e = summary.ereignisse;
const zeitraum = since || until ? `${since ?? "Anfang"} bis ${until ?? "heute"}` : days > 0 ? `letzte ${days} Tage` : "gesamt";
console.log(`\nSoftware Factory · Auswertung (${zeitraum}${repoFilter ? `, Repo: ${repoFilter}` : ""}${model ? `, Modell ${model}` : ""}${effort ? `, Aufwand ${effort}` : ""})\n`);
console.log(`Läufe insgesamt              ${summary.laeufe}`);
console.log(`Aufgaben bis Review          ${summary.aufgabenBisReview}`);
console.log(`Laufzeit pro Aufgabe         Median ${min(summary.laufzeitProAufgabeMedianSek)} · Schnitt ${min(summary.laufzeitProAufgabeSchnittSek)}`);
console.log(`Durchlaufzeit bis Merge      Median ${fmtDuration(e?.durchlaufzeitMedianSek ?? null)}${e ? ` (${e.issues} Issues)` : ""}`);
console.log(`  davon wartet auf dich      Median ${fmtDuration(e?.wartetAufDichMedianSek ?? null)}`);
console.log(`  davon Warteschlange        Median ${fmtDuration(e?.warteschlangeMedianSek ?? null)}`);
console.log(`  davon wartet auf CI        Median ${fmtDuration(e?.wartetAufCiMedianSek ?? null)}`);
if (!e) console.log(`  (erst ab dem Beginn von ${eventsPath}${events?.length ? `, ${events[0].t.slice(0, 10)}` : ""})`);
console.log(`\nPrüfung                      ${summary.pruefung.laeufe} Läufe`);
console.log(`  freigegeben                ${summary.pruefung.freigegeben} (${pct(summary.pruefung.freigegeben, summary.pruefung.laeufe)})`);
console.log(`  Rückfrage                  ${summary.pruefung.rueckfrage} (${pct(summary.pruefung.rueckfrage, summary.pruefung.laeufe)})`);
console.log(`  abgelehnt                  ${summary.pruefung.abgelehnt} (${pct(summary.pruefung.abgelehnt, summary.pruefung.laeufe)})`);
console.log(`\nEntwicklung                  ${summary.entwicklung.laeufe} Läufe · Schnitt ${min(summary.entwicklung.schnittSek)} · ${Math.round(summary.entwicklung.schnittSchritte)} Schritte`);
console.log(`  davon Änderungswünsche     ${summary.entwicklung.aenderungswuensche}`);
console.log(`  davon Rückgaben Abnahme    ${summary.entwicklung.rueckgabenAusAbnahme}`);
console.log(`  davon Branch-Updates       ${summary.entwicklung.aktualisierungen}`);
const STEP_NAMES: Record<string, string> = { architecture: "Architektur", implementing: "Umsetzung", verifying: "Tests" };
for (const step of BUILD_STEPS) {
  const x = summary.schritte[step];
  console.log(`  Schritt ${STEP_NAMES[step].padEnd(19)}${x ? `Median ${min(x.medianSek)} (${x.laeufe} Läufe)` : "–"}`);
}
console.log(`\nWartezeit auf CI             ${summary.ci.medianSek === null ? "–" : `Median ${fmtDuration(summary.ci.medianSek)} · Schnitt ${fmtDuration(summary.ci.schnittSek)} (${summary.ci.commits} Commits)`}`);
console.log(`  davon rot                  ${summary.ci.rot}`);
console.log(`  davon ohne Ergebnis        ${summary.ci.ohneErgebnis}`);
console.log(`\nAbnahme                      ${summary.abnahme.laeufe} Läufe`);
console.log(`  beim ersten Mal bestanden  ${summary.abnahme.beimErstenMalBestanden} von ${summary.abnahme.mitAbnahme} (${pct(summary.abnahme.beimErstenMalBestanden, summary.abnahme.mitAbnahme)})`);
console.log(`  zurückgegeben              ${summary.abnahme.zurueckgegeben}`);
console.log(`  nicht bestanden (du entsch.) ${summary.abnahme.nichtBestandenMensch}`);
console.log(`\nModelle je Phase (Läufe)`);
for (const phase of ["check", "build", "accept", "update"]) {
  const m = summary.modelle[phase];
  if (m) console.log(`  ${phase.padEnd(27)}${Object.entries(m).map(([k, n]) => `${k} ${n}`).join(" · ")}`);
}
console.log(`\nFehlgeschlagen               ${summary.fehlgeschlagen}`);
console.log(`Kosten-Gegenwert (API-Preis) ${usd(summary.kostenGegenwertUsd)}  · läuft über dein Abo, zählt gegen dessen Limits`);
const tr = summary.triage;
console.log(`\nTriage (Abhängigkeits-Updates, nicht in den Zahlen oben)`);
console.log(`  Läufe                      ${tr.laeufe}${tr.laeufe ? ` · ${tr.prs} Pull Requests · ${tr.fehlgeschlagen} fehlgeschlagen` : ""}`);
if (tr.laeufe) console.log(`  Modelle                    ${Object.entries(tr.modelle).map(([k, n]) => `${k} ${n}`).join(" · ")}`);
console.log(`  Kosten-Gegenwert           ${usd(tr.kostenGegenwertUsd)}\n`);
