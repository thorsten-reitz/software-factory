// Feste Texte der Factory in Deutsch und Englisch.
// Projektsprache (`.factory/setup.json` → `language`): alles, was in Issues und PRs eines Projekts landet.
// Factory-Sprache (`language` in der Factory-Config): das gemeinsame Board und die Hinweise auf dem Server.
// Andere Sprachen: Der Agent schreibt in der gewählten Sprache, feste Texte kommen auf Englisch.

export type Lang = "de" | "en";

/** Sprache, wenn ein Projekt keine angibt. Bestehende Projekte waren alle deutsch. */
export const DEFAULT_LANGUAGE = "de";

/** Prüft einen BCP-47-Sprachcode (z. B. `de`, `en`, `pt-BR`). Alles andere: Standardsprache. */
export function normalizeLanguage(tag: unknown): string {
  if (typeof tag !== "string") return DEFAULT_LANGUAGE;
  const t = tag.trim();
  return /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/.test(t) ? t : DEFAULT_LANGUAGE;
}

/** Sprache der festen Texte: Deutsch für `de-*`, sonst Englisch. */
export const textLang = (tag?: string): Lang => (normalizeLanguage(tag).split("-")[0].toLowerCase() === "de" ? "de" : "en");

/** Name der Sprache auf Englisch für den Prompt, z. B. `de` → "German". */
export function languageName(tag: string): string {
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag; } catch { return tag; }
}

// ---------- Factory-Sprache: Board und Server ----------

type BoardText = {
  status: Record<string, { name: string; description: string }>;
  steps: Record<string, string>;
  stepField: string;
  domainNotice: string;
};

export const BOARD: Record<Lang, BoardText> = {
  de: {
    status: {
      new: { name: "Neu", description: "Angelegt, die Factory hat es noch nicht geprüft" },
      checking: { name: "In Prüfung", description: "Die Factory prüft Spec bzw. Bug-Beschreibung" },
      question: { name: "Rückfrage", description: "Die Factory braucht eine Antwort von dir" },
      rejected: { name: "Abgelehnt", description: "So nicht baubar, die Spec muss überarbeitet werden" },
      waiting: { name: "Wartet", description: "Geprüft, wartet auf noch nicht gemergte Abhängigkeiten und startet dann von selbst" },
      approved: { name: "Freigegeben", description: "Prüfung bestanden, wartet auf einen freien Platz" },
      working: { name: "In Arbeit", description: "Architektur, Umsetzung, Tests" },
      accepting: { name: "Abnahme", description: "Ein unabhängiger Agent testet den Pull Request" },
      review: { name: "Review", description: "PR ist bereit (mit Vorschau, wenn die App eine hat), du bist dran" },
      done: { name: "Fertig", description: "Gemergt" },
      failed: { name: "Fehlgeschlagen", description: "Technisch hängen geblieben, Kommentar startet neuen Versuch" },
      paused: { name: "Pausiert", description: "Nutzungslimit erreicht, setzt nach dem Reset automatisch fort" },
    },
    steps: { architecture: "Architektur", implementing: "Umsetzung", verifying: "Tests", ci: "Wartet auf CI" },
    stepField: "Schritt",
    domainNotice: "Software Factory: Vorschauen laufen auf eigenen Ports.",
  },
  en: {
    status: {
      new: { name: "New", description: "Created, the factory has not checked it yet" },
      checking: { name: "Checking", description: "The factory is checking the spec or bug report" },
      question: { name: "Question", description: "The factory needs an answer from you" },
      rejected: { name: "Rejected", description: "Not buildable like this, the spec needs revising" },
      waiting: { name: "Waiting", description: "Checked, waiting for unmerged dependencies, then starts by itself" },
      approved: { name: "Approved", description: "Check passed, waiting for a free slot" },
      working: { name: "In progress", description: "Architecture, implementation, tests" },
      accepting: { name: "Acceptance", description: "An independent agent is testing the pull request" },
      review: { name: "Review", description: "PR is ready (with a preview if the app has one), your turn" },
      done: { name: "Done", description: "Merged" },
      failed: { name: "Failed", description: "Technically stuck, a comment starts a new attempt" },
      paused: { name: "Paused", description: "Usage limit reached, resumes automatically after the reset" },
    },
    steps: { architecture: "Architecture", implementing: "Implementation", verifying: "Tests", ci: "Waiting for CI" },
    stepField: "Step",
    domainNotice: "Software Factory: previews run on their own ports.",
  },
};

// ---------- Projektsprache: Kommentare in Issues und PRs ----------

/** Ein aktiver Alarm, wie er im Incident-Issue erscheint */
export type IncidentInfo = {
  source: "healthchecks" | "grafana";
  /** Projektname (Label `projekt` bzw. aus dem Check), leer wenn unbekannt */
  project: string;
  title: string;
  details: string[];
  since?: string;
  link?: string;
};
/** Issue-Verweise für Kommentare: #12, #15 */
const refs = (numbers: number[]) => numbers.map((n) => `#${n}`).join(", ");
/** Ein gemergtes Feature: ID aus INDEX.md und das Issue der Factory */
export type IndexFeature = { id: string; issue: number };
/** Angaben für den Bump-PR von factory-pipelines (#68, runner/pipelines.ts) */
export type BumpInfo = {
  pipelinesRepo: string; from: string[]; to: string; releaseUrl: string;
  /** Je Veröffentlichung seit der aufgerufenen Version, die älteste zuerst: "none", die Checkliste, oder null (keine genannt) */
  steps: { tag: string; url: string; steps: "none" | string | null }[];
  files: string[]; skipped: { path: string; line: number; ref: string }[];
};

type BumpWords = {
  intro: (repo: string, from: string, to: string, url: string) => string;
  files: string; more: string; noMore: string; steps: string; none: string; noSection: string; release: string;
  skipped: string; footer: string;
};
/** Text des Bump-PRs für factory-pipelines (#68): Versionen, Link, Upgrade-Schritte je Veröffentlichung (die neueste zuletzt) */
function bumpBody(i: BumpInfo, w: BumpWords): string {
  const from = i.from.map((v) => `\`${v}\``).join(", ");
  const parts = [w.intro(i.pipelinesRepo, from, `\`${i.to}\``, i.releaseUrl), "", w.files, ...i.files.map((f) => `- \`${f}\``), ""];
  const more = i.steps.some((s) => s.steps !== null && s.steps !== "none");
  parts.push(more ? w.more : w.noMore, "", `### ${w.steps}`, "");
  for (const s of i.steps) {
    parts.push(`**${s.tag}**${s.url ? ` ([${w.release}](${s.url}))` : ""}`, "");
    parts.push(s.steps === "none" ? w.none : s.steps === null ? w.noSection : s.steps, "");
  }
  if (i.skipped.length) parts.push(w.skipped, ...i.skipped.map((k) => `- \`${k.path}\` (${k.line}): \`@${k.ref}\``), "");
  parts.push(`_${w.footer}_`);
  return parts.join("\n");
}
const featureList = (features: IndexFeature[]) => features.map((f) => `- ${f.id} (#${f.issue})`).join("\n");
/** Für den Commit-Titel: bis drei IDs ausgeschrieben, sonst die Anzahl */
const featureIds = (features: IndexFeature[], many: (n: number) => string) =>
  features.length <= 3 ? features.map((f) => f.id).join(", ") : many(features.length);
const SOURCE_NAME: Record<IncidentInfo["source"], string> = { healthchecks: "healthchecks.io", grafana: "Grafana" };
const incidentBody = (a: IncidentInfo, l: { heading: string; project: string; unknown: string; since: string; open: string; footer: string }) =>
  `### 🚨 ${l.heading} ${SOURCE_NAME[a.source]}\n\n**${a.title}**\n\n` +
  `- ${l.project}: ${a.project ? `\`${a.project}\`` : l.unknown}\n` +
  (a.since ? `- ${l.since}: ${a.since}\n` : "") +
  a.details.map((d) => `- ${d}\n`).join("") +
  (a.link ? `\n[${l.open}](${a.link})\n` : "") +
  `\n_${l.footer}_`;

type ProjectText = {
  incidentTitle: (a: IncidentInfo) => string;
  incidentBody: (a: IncidentInfo) => string;
  incidentResolved: (source: IncidentInfo["source"]) => string;
  incidentResolvedOpen: (source: IncidentInfo["source"]) => string;
  incidentDuplicate: (keep: number) => string;
  claimed: string;
  interrupted: (when: string, n: number) => string;
  paused: (when: string, n: number, max: number) => string;
  failed: (problem: string, detail: string) => string;
  lost: string;
  /** #101: eine unterbrochene Session kann nicht fortgesetzt werden; Grund aus recoveryReasons */
  resumeBlocked: (reason: string) => string;
  recoveryReasons: Record<string, string>;
  /** #108: Der reservierte Container ist verschwunden (z. B. Neustart des Servers) */
  reservationLost: string;
  /** #108: Eine Pause aus der Zeit vor den Sessions kann nicht fortgesetzt werden */
  legacyPaused: string;
  /** Alle Abhängigkeiten eines wartenden Issues sind gemergt */
  released: (needs: number[]) => string;
  /** Eine Abhängigkeit wurde ohne Merge geschlossen oder existiert nicht */
  dependencyBroken: (broken: number[]) => string;
  /** PR im Review ist veraltet oder hat einen Konflikt: die Factory aktualisiert den Branch */
  updating: (why: "conflict" | "behind", base: string) => string;
  /** Andere haben nach der Prüfung auf den Branch gepusht: erneut prüfen statt Abnahme. `commits`: eine Zeile je Commit */
  reverifying: (commits: string[]) => string;
  /** CI-Gate rot: zurück in die Entwicklung. `checks`: eine Zeile je rotem Check (Markdown-Link) */
  ciRed: (checks: string[], n: number, max: number) => string;
  /** CI-Gate rot, Rückgaben aufgebraucht: Kommentar zum Fehlschlag */
  ciRedFinal: (checks: string[], max: number) => string;
  /** CI-Gate ohne Ergebnis nach `minutes`: Kommentar zum Fehlschlag. `pending`: Namen der offenen Checks */
  ciTimeout: (minutes: number, pending: string[]) => string;
  /** Der Stand nach dem Rebase durch GitHub verletzt eine Regel der Factory (#60) */
  rebaseRejected: (reason: string) => string;
  /** Abnahme bestanden bzw. Update fertig und CI grün (oder keine Checks): jetzt Review */
  ciGreen: (pr: string, noChecks: boolean) => string;
  /** Commit, der den Status gemergter Features in features/INDEX.md auf Done setzt */
  indexCommit: (features: IndexFeature[]) => string;
  /** Docs-PR dafür, wenn der Standard-Branch keine direkten Commits erlaubt */
  indexPr: (features: IndexFeature[]) => { title: string; body: string };
  /** Bump-PR für eine neue Veröffentlichung von factory-pipelines (#68): Titel, Text und Commit-Nachricht */
  pipelinesBump: (info: BumpInfo) => { title: string; body: string; commit: string };
  preview: (link: string) => string;
  noVerify: string;
  notPushed: (branch: string) => string;
  shaMismatch: (ran: string, pushed: string) => string;
  specChanged: (spec: string) => string;
  mergeCommits: (shas: string[]) => string;
  stoppedBy: (login: string) => string;
  /** Letzte Zeile eines Kommentars, den der Runner für eine Aktion vom Board schreibt (#48) */
  boardSentBy: (login: string) => string;
  /** "Erneut versuchen" vom Board ohne Hinweis */
  boardRetry: string;
  /** Voraussetzung einer Plattform-Spec auf dem Board bestätigt */
  boardConfirmed: (item: string) => string;
  /** Issue, das "Übergeben" auf dem Board anlegt (Form wie /to-factory) */
  handover: { criteria: string; contract: string; by: (login: string) => string };
  scannerException: (file: string) => string;
  noResult: string;
  /** Die Factory konnte die Meldung des Laufs nicht annehmen. `field`: welcher Teil (InvalidReport.field) */
  invalidReport: (field: string) => string;
  /** Spec bzw. Issue-Text wurde während des Laufs geändert */
  taskChanged: string;
  /** Der Pull Request des Laufs ist nicht mehr offen, zielt auf einen anderen Branch oder ist nicht der gemeldete */
  pullChanged: string;
  /** Commits nach dem abgenommenen Stand: Die Abnahme läuft für `sha` noch einmal */
  acceptAgain: (sha: string) => string;
  /** Der Stand hat sich so oft geändert, dass die Factory nicht noch einmal von selbst abnimmt */
  keepsMoving: (times: number) => string;
  /** Ein Mensch hat den Status während des Laufs geändert: sein Status gilt, das Ergebnis des Laufs steht nur hier */
  overruled: (stage: string, outcome: string, summary: string) => string;
  cliError: (code: number) => string;
  limitExhausted: (max: number) => string;
  timeout: (minutes: number) => string;
  /** Einschätzung eines Abhängigkeits-Updates als Kommentar im PR (#79). Texte des Agents sind schon bereinigt. */
  triage: (v: TriageText, sha: string, login: string) => string;
};

/** Felder eines Urteils für den Kommentar (runner/triage.ts, TriageVerdict) */
export type TriageText = {
  verdict: "merge" | "reject" | "delay"; risk: "low" | "medium" | "high"; reason: string;
  ignore?: "version" | "major"; until?: string; checked: string[]; notChecked: string[];
};
const triageBody = (v: TriageText, sha: string, login: string, l: {
  heading: string; verdict: Record<TriageText["verdict"], string>; risk: string; level: Record<TriageText["risk"], string>;
  reason: Record<TriageText["verdict"], string>; ignore: string; ignoreWhat: Record<"version" | "major", string>; until: string;
  checked: string; notChecked: string; nothing: string; footer: (sha: string, login: string) => string;
}) =>
  `### 🔎 ${l.heading}: **${l.verdict[v.verdict]}** · ${l.risk} **${l.level[v.risk]}**\n\n` +
  `**${l.reason[v.verdict]}:** ${v.reason}\n` +
  (v.verdict === "reject" && v.ignore ? `\n**${l.ignore}:** ${l.ignoreWhat[v.ignore]}\n` : "") +
  (v.verdict === "delay" && v.until ? `\n**${l.until}:** ${v.until}\n` : "") +
  `\n**${l.checked}**\n${v.checked.map((x) => `- ${x}`).join("\n")}\n` +
  `\n**${l.notChecked}**\n${v.notChecked.length ? v.notChecked.map((x) => `- ${x}`).join("\n") : `- ${l.nothing}`}\n` +
  `\n_${l.footer(sha, login)}_`;

export const TEXT: Record<Lang, ProjectText> = {
  de: {
    incidentTitle: (a) => `Incident: ${a.title}`,
    incidentBody: (a) => incidentBody(a, {
      heading: "Alarm von", project: "Projekt", unknown: "nicht zugeordnet (incidents.projects in der Factory-Config)",
      since: "Seit", open: "In der Quelle ansehen",
      footer: "Dieses Issue ist nicht an die Factory übergeben. Soll sie sich darum kümmern, füge das Label `factory` hinzu. " +
        "Der Runner kommentiert und schließt es, sobald der Alarm vorbei ist (arbeitet die Factory daran, bleibt es offen).",
    }),
    incidentResolved: (source) => `### ✅ Alarm vorbei\n\n${SOURCE_NAME[source]} meldet den Alarm nicht mehr. Die Factory schließt das Issue.`,
    incidentResolvedOpen: (source) =>
      `### ✅ Alarm vorbei\n\n${SOURCE_NAME[source]} meldet den Alarm nicht mehr. Das Issue bleibt offen, weil die Factory daran arbeitet.`,
    incidentDuplicate: (keep) => `Doppelt zu #${keep}. Die Factory schließt dieses Issue, der Alarm wird dort verfolgt.`,
    claimed:"🏭 Die Factory hat das Issue übernommen und prüft es jetzt. Den Fortschritt siehst du am Status (Label bzw. Board).",
    paused: (when, n, max) =>
      `### ⏸️ Nutzungslimit erreicht\n\nDer Lauf wurde vom Nutzungslimit von Claude Code unterbrochen. Die Factory setzt ihn **ab ${when}** automatisch fort, ` +
      `mit derselben Claude-Session und dem bisherigen Arbeitsstand (Fortsetzung ${n} von ${max}).\n\n` +
      `_Bis dahin startet die Factory auch für andere Issues keinen Lauf._`,
    failed: (problem, detail) =>
      `### ⚠️ Der Lauf wurde ohne gültiges Ergebnis beendet\n\n**Grund:** ${problem}\n\n` +
      (detail ? "Letzte Ausgabe:\n```\n" + detail + "\n```\n\n" : "") +
      `_Schreib einen Kommentar mit einem Hinweis, dann versucht die Factory es erneut._`,
    resumeBlocked: (reason) =>
      `### ⏸️ Fortsetzung nicht möglich\n\n**Grund:** ${reason}\n\n` +
      `Der Arbeitsstand der unterbrochenen Session bleibt auf dem Server erhalten. Die Factory prüft alle 15 Minuten erneut.\n\n` +
      `_Um neu zu beginnen, schreib \`/factory retry\` als eigenen Kommentar: Die Factory startet dann mit den aktuellen Einstellungen und dem gepushten Stand._`,
    interrupted: (when, n) => `Lauf unterbrochen. Die Factory prüft ab ${when} den gespeicherten Arbeitsstand (Versuch ${n} von 3).`,
    recoveryReasons: {
      publication_changed: "Branch, Pull Request oder veröffentlichte Meldungen haben sich geändert oder sind unvollständig.",
      ci_changed: "Die CI-Prüfungen der Abnahme sind nicht mehr grün.",
      restore_retry_only: "Diese wiederhergestellte Sitzung erlaubt nur einen neuen, verknüpften Versuch.",
      model_unavailable: "Das ursprüngliche Modell ist nicht verfügbar. Für einen neuen Versuch ein anderes konfiguriertes Modell wählen.",
      credentials: "Anmeldung fehlgeschlagen. Nach Prüfung desselben Kontos mit /factory resume oder auf der Admin-Seite fortsetzen oder mit /factory retry neu starten.",
      uncertain_write: "Die Veröffentlichung ist unklar. Bitte Issue und Pull Request prüfen. Nur mit /factory retry neu starten.",
      task_changed: "Die Spec hat sich seit der Unterbrechung geändert.",
      identity_mismatch: "Phase, Modell oder Aufwand passen nicht mehr zur unterbrochenen Session.",
      invalid_budget: "Die erlaubten Fortsetzungen sind ausgeschöpft.",
      head_changed: "Der Head des Pull Requests hat sich seit der unterbrochenen Abnahme geändert.",
      invalid_attempt: "Es gibt keinen passenden unterbrochenen Versuch, oder die Session ist in Quarantäne.",
      image_changed: "Das Job-Image hat sich geändert, und seine Claude-Code-Version ist nicht lesbar.",
      runtime_incompatible: "Das Job-Image enthält eine andere Claude-Code-Version als der unterbrochene Lauf.",
      runtime_changed: "Die Zugangsdaten haben sich geändert: Das Claude-Token wurde erneuert, oder Workflow bzw. GitHub-Rechte sind andere.",
      workspace_missing: "Arbeitsstand, Branch oder die abschließende Beobachtung des Arbeitsstands fehlen.",
      native_missing: "Die ursprüngliche Claude-Unterhaltung fehlt.",
      unreadable: "Die Daten der Session sind unvollständig oder beschädigt.",
      missing_pr: "Die Abnahme braucht einen offenen Pull Request.",
      invalid_parent: "Die vorige Session läuft noch oder gehört zu einem anderen Issue.",
    },
    lost: `### ⚠️ Der Lauf ist wiederholt verloren gegangen\n\nDie Factory startet ihn nicht noch einmal automatisch, damit keine Endlosschleife entsteht.\n\n_Schreib einen Kommentar, dann versucht sie es erneut._`,
    reservationLost: `### ⚠️ Der Lauf ist verloren gegangen\n\nSein Container existiert nicht mehr. Der Arbeitsstand bleibt auf dem Server erhalten, die Factory setzt ihn aber nicht automatisch fort.\n\n_Schreib einen Kommentar, dann startet sie einen neuen Versuch._`,
    legacyPaused: `### ⚠️ Fortsetzung nicht möglich\n\nDer unterbrochene Lauf stammt aus einer älteren Version der Factory oder von einem anderen Server. Er wird nicht fortgesetzt. Ein vorhandener Arbeitsstand liegt zur Prüfung auf dem Server.\n\n_Schreib einen Kommentar, dann startet die Factory einen neuen Versuch._`,
    released: (needs) =>
      `### 🔓 Abhängigkeiten gemergt\n\n${refs(needs)} ${needs.length === 1 ? "ist" : "sind"} gemergt. ` +
      `Die Factory gleicht die Spec jetzt mit dem neuen Stand ab und baut dann.`,
    dependencyBroken: (broken) => {
      const one = broken.length === 1;
      return `### ❓ Abhängigkeit fehlt\n\nDieses Issue wartet auf ${refs(broken)}, ${one ? "das" : "die"} ohne Merge geschlossen ` +
        `${one ? "wurde oder nicht existiert" : "wurden oder nicht existieren"}. So ${one ? "wird es" : "werden sie"} nie gemergt, und die Factory würde ewig warten.\n\n` +
        `_Antworte hier: Ist die Abhängigkeit anders erledigt (wo?), gibt es ein neues Issue dafür (Nummer?), oder soll die Spec ohne sie auskommen? Die Factory prüft danach erneut._`;
    },
    updating: (why, base) =>
      `### 🔄 Die Factory bringt den Branch auf den neuen Stand\n\n` +
      (why === "conflict"
        ? `Der Pull Request hat einen Konflikt mit \`${base}\`.`
        : `\`${base}\` hat neue Commits, und die Pflicht-Checks verlangen einen aktuellen Branch.`) +
      ` Die Factory rebased den Branch, lässt die Checks laufen und meldet dann wieder Review. ` +
      `Musste sie dabei den Code des Features anpassen, läuft vorher noch einmal die Abnahme.\n\n` +
      `_Du musst nichts tun. Bitte nicht \`${base}\` in den Branch mergen: Die Factory hält ihn selbst aktuell, per Rebase._`,
    reverifying: (commits) =>
      `### 🔄 Neue Commits von anderen auf dem Branch, die Factory prüft erneut\n\n` +
      `Nach der letzten Prüfung durch die Factory kamen diese Commits auf den Branch:\n\n${commits.map((c) => `- ${c}`).join("\n")}\n\n` +
      `Die Factory rebased den Branch auf den neuen Stand (Merge-Commits fallen dabei weg, die übrigen Änderungen bleiben), ` +
      `prüft erneut und gibt ihn dann in die Abnahme.\n\n` +
      `_Den Standard-Branch musst du nicht in Factory-Branches mergen: Das macht die Factory selbst, per Rebase._`,
    ciRed: (checks, n, max) =>
      `### 🔴 CI ist rot, zurück in die Entwicklung\n\nDiese Checks des Pull Requests sind fehlgeschlagen:\n\n${checks.map((c) => `- ${c}`).join("\n")}\n\n` +
      `Die Factory behebt das mit dem Log der Checks und lässt danach die Abnahme erneut laufen (Rückgabe ${n} von ${max}).\n\n_Du musst nichts tun._`,
    ciRedFinal: (checks, max) =>
      `### ⚠️ CI ist wieder rot, du entscheidest\n\nDie Factory hat rote Checks schon ${max}-mal behoben. Fehlgeschlagene Checks:\n\n` +
      `${checks.map((c) => `- ${c}`).join("\n")}\n\n_Schreib einen Kommentar mit einem Hinweis, dann versucht sie es erneut._`,
    ciTimeout: (minutes, pending) =>
      `### ⚠️ CI ohne Ergebnis\n\nDie Checks des Pull Requests haben nach ${minutes} Minuten kein Ergebnis` +
      (pending.length ? ` (noch offen: ${pending.map((p) => `\`${p}\``).join(", ")})` : "") +
      `.\n\n_Hängt CI oder läuft es nicht an, schreib einen Kommentar: Dann versucht die Factory es erneut._`,
    rebaseRejected: (reason) =>
      `### ⚠️ Der Branch nach dem Rebase durch GitHub verletzt eine Regel der Factory\n\n**Grund:** ${reason}\n\n` +
      `_Schreib einen Kommentar mit einem Hinweis, dann versucht die Factory es erneut._`,
    ciGreen: (pr, noChecks) =>
      `### 👀 ${noChecks ? "Keine CI-Checks am Pull Request" : "CI ist grün"}, bereit zum Review: ${pr}\n\n` +
      `_Review und Merge machst du. Änderungswünsche einfach hier ins Issue schreiben. Den Branch hält die Factory selbst aktuell (per Rebase); bitte nicht den Standard-Branch hineinmergen._`,
    indexCommit: (features) =>
      `docs(features): Status Done für ${featureIds(features, (n) => `${n} Features`)} nach dem Merge\n\n${featureList(features)}`,
    indexPr: (features) => ({
      title: "docs(features): Status Done in features/INDEX.md",
      body: `Die Factory setzt nach dem Merge den Status der fertigen Features in \`features/INDEX.md\` auf \`Done\`. ` +
        `Direkt auf den Standard-Branch darf sie hier nicht schreiben (Regeln des Repos), deshalb dieser Pull Request. ` +
        `Er ändert nur Status-Zellen. Die Factory hält ihn auf dem neuesten Stand und nimmt weitere fertige Features auf; merge ihn, wann es passt.\n\n` +
        `${featureList(features)}`,
    }),
    pipelinesBump: (i) => ({
      title: `ci: factory-pipelines auf ${i.to}`,
      commit: `ci: factory-pipelines auf ${i.to}\n\nDie Factory setzt jeden Verweis auf ${i.pipelinesRepo} (${i.from.join(", ")}) auf ${i.to}. Sonst ändert sich nichts.`,
      body: bumpBody(i, {
        intro: (repo, from, to, url) => `Die Factory hebt die Version von [${repo}](https://github.com/${repo}) an: ${from} → **${to}** ([Veröffentlichung](${url})).`,
        files: "Geändert sind nur die Verweise auf die Version (Workflow-Aufrufe und Schema-URLs):",
        more: "> [!WARNING]\n> **Dieses Projekt braucht mehr als diese Änderung.** Die Veröffentlichung nennt Upgrade-Schritte (unten). Erledige sie auf diesem Branch, bevor du mergst.",
        noMore: "Die Veröffentlichung nennt keine Schritte, die das Projekt außer dieser Änderung braucht.",
        steps: "Upgrade-Schritte", none: "keine", release: "Release Notes",
        noSection: "_Diese Veröffentlichung nennt keine Upgrade-Schritte (sie ist älter als der Abschnitt). Im Zweifel die Release Notes lesen._",
        skipped: "Nicht angefasst (SHA, Branch oder wandernder Haupt-Tag; bitte selbst prüfen):",
        footer: "Die Factory merged nicht. Die CI des Projekts läuft an diesem PR; Review und Merge machst du. Kommt vor dem Merge eine neuere Version, bringt die Factory diesen PR auf den neuen Stand. Schließt du ihn, öffnet sie für diese Version keinen neuen.",
      }),
    }),
    preview: (link) =>
      `### 🔍 Vorschau zum Durchklicken\n\n${link}\n\nLogin: \`factory\` · Passwort: steht in \`/etc/software-factory/config.json\` auf dem Server.\n\n` +
      `_Die Vorschau läuft jetzt. Nach jedem neuen Stand startet sie neu (1–2 Minuten). Nach Merge oder Schließen des PRs wird sie entfernt._`,
    noVerify: "Die Pflicht-Checks wurden nicht ausgeführt oder sind nicht grün (`factory-verify`).",
    notPushed: (branch) => `Der Branch \`${branch}\` wurde nicht gepusht.`,
    shaMismatch: (ran, pushed) => `Die Checks liefen auf \`${ran}\`, gepusht ist aber \`${pushed}\`. Nach dem letzten Commit muss \`factory-verify\` erneut laufen.`,
    specChanged: (spec) => `Der Pull Request ändert die Spec \`${spec}\`. Die Spec ist der Vertrag und darf nur vom Menschen geändert werden.`,
    mergeCommits: (shas) =>
      `Der Branch enthält Merge-Commits (${shas.map((s) => `\`${s}\``).join(", ")}). Die Factory aktualisiert ihren Branch nur per Rebase, ` +
      `sonst lässt sich der PR in Repos, die nur Rebase-Merges erlauben, nicht mergen.`,
    stoppedBy: (login) => `Auf der Admin-Seite von \`${login}\` gestoppt.`,
    boardSentBy: (login) => `_Auf dem Board der Admin-Seite gesendet von \`${login}\`._`,
    boardRetry: "Bitte erneut versuchen.",
    boardConfirmed: (item) => `Voraussetzung erledigt: ${item}`,
    handover: {
      criteria: "Akzeptanzkriterien (Kurzfassung)",
      contract: "_Die Spec ist der Vertrag. Die Factory baut danach und meldet sich hier bei Fragen._",
      by: (login) => `_Auf dem Board der Admin-Seite übergeben von \`${login}\`, ohne die lokale Vorprüfung von \`/to-factory\`._`,
    },
    scannerException: (file) =>
      `Der Pull Request ändert \`${file}\`. Ausnahmen vom Secret-Scan entscheidet der Mensch; die Factory schlägt sie nur im Issue vor.`,
    noResult: "Der Lauf hat kein Ergebnis gemeldet.",
    invalidReport: (field) => `Der Lauf hat ein Ergebnis gemeldet, das die Factory nicht annehmen kann (\`${field}\`). Es wurde nicht veröffentlicht.`,
    taskChanged: "Die Spec bzw. der Issue-Text wurde während des Laufs geändert. Das Ergebnis gilt für die alte Fassung und wurde nicht übernommen.",
    pullChanged: "Der Pull Request ist nicht mehr offen, zielt auf einen anderen Branch oder ist nicht der, an dem der Lauf gearbeitet hat.",
    acceptAgain: (sha) =>
      `### 🔄 Neuer Stand im Pull Request, die Abnahme läuft noch einmal\n\n` +
      `Seit dem letzten geprüften Stand sind Commits dazugekommen. Ein Ergebnis gilt nur für genau einen Stand, ` +
      `deshalb nimmt die Factory jetzt \`${sha}\` ab.\n\n_Du musst nichts tun._`,
    keepsMoving: (times) => `Der Pull Request hat sich ${times}-mal während der Abnahme geändert. Die Factory wartet, bis keine Commits mehr dazukommen.`,
    overruled: (stage, outcome, summary) =>
      `### ℹ️ Status während des Laufs geändert\n\nDas Issue steht jetzt auf ${stage ? `\`factory:${stage}\`` : "keinem Status"}, und die Factory macht dort weiter. ` +
      `Der Lauf endete mit \`${outcome}\`, das ändert den Status nicht mehr.` + (summary && `\n\n${summary}`),
    cliError: (code) => `Claude Code wurde mit einem Fehler beendet (Exit-Code ${code}).`,
    limitExhausted: (max) => `Nutzungslimit erreicht, der Lauf wurde bereits ${max}-mal fortgesetzt.`,
    timeout: (minutes) => `Zeitlimit von ${minutes} Minuten überschritten.`,
    triage: (v, sha, login) => triageBody(v, sha, login, {
      heading: "Einschätzung des Updates", verdict: { merge: "Mergen", reject: "Ablehnen", delay: "Zurückstellen" },
      risk: "Risiko", level: { low: "niedrig", medium: "mittel", high: "hoch" },
      reason: { merge: "Warum unbedenklich", reject: "Grund", delay: "Warum warten" },
      ignore: "Ignorieren", ignoreWhat: { version: "nur diese Version", major: "die ganze Hauptversion" }, until: "Zurückstellen bis",
      checked: "Geprüft", notChecked: "Nicht geprüft", nothing: "nichts",
      footer: (sha, login) => `Eingeschätzt wurde der Stand \`${sha}\`, angefordert von \`${login}\` auf der Admin-Seite. ` +
        `Das ist ein Rat: Die Factory mergt, schließt und labelt diesen Pull Request nicht. Mit einem neuen Commit gilt die Einschätzung als veraltet.`,
    }),
  },
  en: {
    incidentTitle: (a) => `Incident: ${a.title}`,
    incidentBody: (a) => incidentBody(a, {
      heading: "Alert from", project: "Project", unknown: "not mapped (incidents.projects in the factory config)",
      since: "Since", open: "View in source",
      footer: "Not handed to the factory. Add the label `factory` if it should take care of it. " +
        "The runner comments and closes this issue as soon as the alert is over (it stays open while the factory works on it).",
    }),
    incidentResolved: (source) => `### ✅ Alert over\n\n${SOURCE_NAME[source]} no longer reports the alert. The factory closes this issue.`,
    incidentResolvedOpen: (source) =>
      `### ✅ Alert over\n\n${SOURCE_NAME[source]} no longer reports the alert. The issue stays open because the factory is working on it.`,
    incidentDuplicate: (keep) => `Duplicate of #${keep}. The factory closes this issue, the alert is tracked there.`,
    claimed:"🏭 The factory has picked up this issue and is checking it now. You can follow the progress via the status (label or board).",
    paused: (when, n, max) =>
      `### ⏸️ Usage limit reached\n\nThe run was interrupted by the Claude Code usage limit. The factory resumes it automatically **from ${when}**, ` +
      `with the same Claude session and the current working state (resume ${n} of ${max}).\n\n` +
      `_Until then the factory starts no runs for other issues either._`,
    failed: (problem, detail) =>
      `### ⚠️ The run ended without a valid result\n\n**Reason:** ${problem}\n\n` +
      (detail ? "Last output:\n```\n" + detail + "\n```\n\n" : "") +
      `_Write a comment with a hint and the factory will try again._`,
    resumeBlocked: (reason) =>
      `### ⏸️ Cannot resume\n\n**Reason:** ${reason}\n\n` +
      `The interrupted session's working state stays on the server. The factory checks again every 15 minutes.\n\n` +
      `_To start over, post \`/factory retry\` as a comment of its own: the factory then starts with the current settings and the pushed state._`,
    interrupted: (when, n) => `Run interrupted. The factory will check the saved workspace from ${when} (attempt ${n} of 3).`,
    recoveryReasons: {
      publication_changed: "Branch, pull request or published reports changed or cannot be verified.",
      ci_changed: "The acceptance checks are no longer green.",
      restore_retry_only: "This restored session permits only a fresh linked retry.",
      model_unavailable: "The original model is unavailable. Choose another configured model for a fresh retry.",
      credentials: "Authentication failed. Verify the same account, then post /factory resume, use Resume on the admin page, or use /factory retry to start fresh.",
      uncertain_write: "Publication is uncertain. Inspect the issue and pull request before explicitly starting over with /factory retry.",
      task_changed: "The spec changed since the interruption.",
      identity_mismatch: "Phase, model or effort no longer match the interrupted session.",
      invalid_budget: "The allowed resumes are used up.",
      head_changed: "The pull request's head changed since the interrupted acceptance.",
      invalid_attempt: "There is no matching interrupted attempt, or the session is quarantined.",
      image_changed: "The job image changed and its Claude Code version cannot be read.",
      runtime_incompatible: "The job image contains another Claude Code version than the interrupted run.",
      runtime_changed: "Credentials changed: the Claude token was renewed, or the workflow or GitHub permissions differ.",
      workspace_missing: "The working state, the branch or the final observation of the working state is missing.",
      native_missing: "The original Claude conversation is missing.",
      unreadable: "The session's records are incomplete or damaged.",
      missing_pr: "Acceptance needs an open pull request.",
      invalid_parent: "The previous session is still running or belongs to another issue.",
    },
    lost: `### ⚠️ The run was lost repeatedly\n\nThe factory will not restart it automatically again, to avoid an endless loop.\n\n_Write a comment and it will try again._`,
    reservationLost: `### ⚠️ The run was lost\n\nIts container no longer exists. The working state stays on the server, but the factory does not resume it automatically.\n\n_Write a comment and it will start a new attempt._`,
    legacyPaused: `### ⚠️ Cannot resume\n\nThe interrupted run comes from an older version of the factory or from another server. It will not be resumed. Any working state is kept on the server for inspection.\n\n_Write a comment and the factory will start a new attempt._`,
    released: (needs) =>
      `### 🔓 Dependencies merged\n\n${refs(needs)} ${needs.length === 1 ? "is" : "are"} merged. ` +
      `The factory now compares the spec with the new state and then builds.`,
    dependencyBroken: (broken) => {
      const one = broken.length === 1;
      return `### ❓ Dependency missing\n\nThis issue waits for ${refs(broken)}, which ${one ? "was" : "were"} closed without a merge or ` +
        `${one ? "does" : "do"} not exist. ${one ? "It" : "They"} will never be merged, so the factory would wait forever.\n\n` +
        `_Reply here: was the dependency done another way (where?), is there a new issue for it (number?), or should the spec do without it? The factory then checks again._`;
    },
    updating: (why, base) =>
      `### 🔄 The factory is bringing the branch up to date\n\n` +
      (why === "conflict"
        ? `The pull request conflicts with \`${base}\`.`
        : `\`${base}\` has new commits, and the required checks need an up-to-date branch.`) +
      ` The factory rebases the branch, runs the checks and then reports review again. ` +
      `If it had to change the feature's code to do so, the acceptance runs once more first.\n\n` +
      `_Nothing to do for you. Please do not merge \`${base}\` into the branch: the factory keeps it up to date itself, by rebasing._`,
    reverifying: (commits) =>
      `### 🔄 New commits by others on the branch, the factory checks again\n\n` +
      `After the factory's last verification, these commits arrived on the branch:\n\n${commits.map((c) => `- ${c}`).join("\n")}\n\n` +
      `The factory rebases the branch onto the current state (merge commits drop out, the other changes stay), ` +
      `verifies again and then hands it to the acceptance.\n\n` +
      `_You do not need to merge the default branch into factory branches: the factory does that itself, by rebasing._`,
    ciRed: (checks, n, max) =>
      `### 🔴 CI is red, back to development\n\nThese checks of the pull request failed:\n\n${checks.map((c) => `- ${c}`).join("\n")}\n\n` +
      `The factory fixes this with the checks' log and then runs the acceptance again (return ${n} of ${max}).\n\n_Nothing to do for you._`,
    ciRedFinal: (checks, max) =>
      `### ⚠️ CI is red again, your decision\n\nThe factory has already fixed red checks ${max} times. Failing checks:\n\n` +
      `${checks.map((c) => `- ${c}`).join("\n")}\n\n_Write a comment with a hint and it will try again._`,
    ciTimeout: (minutes, pending) =>
      `### ⚠️ CI without a result\n\nThe checks of the pull request have no result after ${minutes} minutes` +
      (pending.length ? ` (still open: ${pending.map((p) => `\`${p}\``).join(", ")})` : "") +
      `.\n\n_If CI is stuck or does not start, write a comment and the factory will try again._`,
    rebaseRejected: (reason) =>
      `### ⚠️ The branch breaks a factory rule after GitHub's rebase\n\n**Reason:** ${reason}\n\n` +
      `_Write a comment with a hint and the factory will try again._`,
    ciGreen: (pr, noChecks) =>
      `### 👀 ${noChecks ? "No CI checks on the pull request" : "CI is green"}, ready for review: ${pr}\n\n` +
      `_Review and merge are yours. Just write change requests here in the issue. The factory keeps the branch up to date itself (by rebasing); please do not merge the default branch into it._`,
    indexCommit: (features) =>
      `docs(features): status Done for ${featureIds(features, (n) => `${n} features`)} after merge\n\n${featureList(features)}`,
    indexPr: (features) => ({
      title: "docs(features): status Done in features/INDEX.md",
      body: `After the merge, the factory sets the status of finished features in \`features/INDEX.md\` to \`Done\`. ` +
        `This repository does not allow it to write to the default branch directly, hence this pull request. ` +
        `It changes status cells only. The factory keeps it up to date and adds further finished features; merge it whenever it suits you.\n\n` +
        `${featureList(features)}`,
    }),
    pipelinesBump: (i) => ({
      title: `ci: factory-pipelines to ${i.to}`,
      commit: `ci: factory-pipelines to ${i.to}\n\nThe factory sets every reference to ${i.pipelinesRepo} (${i.from.join(", ")}) to ${i.to}. Nothing else changes.`,
      body: bumpBody(i, {
        intro: (repo, from, to, url) => `The factory bumps [${repo}](https://github.com/${repo}): ${from} → **${to}** ([release](${url})).`,
        files: "Only the references to the version change (workflow calls and schema URLs):",
        more: "> [!WARNING]\n> **This project needs more than this change.** The release names upgrade steps (below). Do them on this branch before you merge.",
        noMore: "The release names no steps the project needs besides this change.",
        steps: "Upgrade steps", none: "none", release: "release notes",
        noSection: "_This release names no upgrade steps (it predates the section). When in doubt, read the release notes._",
        skipped: "Not touched (SHA, branch or moving major tag; please check yourself):",
        footer: "The factory does not merge. The project's CI runs on this pull request; you review and merge. If a newer version comes out before the merge, the factory updates this pull request. If you close it, it opens none again for this version.",
      }),
    }),
    preview: (link) =>
      `### 🔍 Preview to click through\n\n${link}\n\nLogin: \`factory\` · Password: in \`/etc/software-factory/config.json\` on the server.\n\n` +
      `_The preview is running now. After every new commit it restarts (1–2 minutes). It is removed when the PR is merged or closed._`,
    noVerify: "The mandatory checks were not run or are not green (`factory-verify`).",
    notPushed: (branch) => `The branch \`${branch}\` was not pushed.`,
    shaMismatch: (ran, pushed) => `The checks ran on \`${ran}\`, but \`${pushed}\` is pushed. \`factory-verify\` must run again after the last commit.`,
    specChanged: (spec) => `The pull request changes the spec \`${spec}\`. The spec is the contract and may only be changed by a human.`,
    mergeCommits: (shas) =>
      `The branch contains merge commits (${shas.map((s) => `\`${s}\``).join(", ")}). The factory updates its branch only by rebasing; ` +
      `otherwise the PR cannot be merged in repositories that allow only rebase merges.`,
    stoppedBy: (login) => `Stopped by \`${login}\` on the admin page.`,
    boardSentBy: (login) => `_Sent from the admin board by \`${login}\`._`,
    boardRetry: "Please try again.",
    boardConfirmed: (item) => `Prerequisite done: ${item}`,
    handover: {
      criteria: "Acceptance criteria (short)",
      contract: "_The spec is the contract. The factory builds against it and asks here if anything is unclear._",
      by: (login) => `_Handed over from the admin board by \`${login}\`, without the local pre-check of \`/to-factory\`._`,
    },
    scannerException: (file) =>
      `The pull request changes \`${file}\`. Exceptions to the secret scan are a human decision; the factory only proposes them in the issue.`,
    noResult: "The run did not report a result.",
    invalidReport: (field) => `The run reported a result that the factory cannot accept (\`${field}\`). It was not published.`,
    taskChanged: "The spec or the issue text was changed during the run. The result belongs to the old version and was not used.",
    pullChanged: "The pull request is no longer open, targets another branch or is not the one the run worked on.",
    acceptAgain: (sha) =>
      `### 🔄 New commits on the pull request, the acceptance runs again\n\n` +
      `Commits arrived after the last checked commit. A result counts for exactly one commit, ` +
      `so the factory now checks \`${sha}\`.\n\n_Nothing to do for you._`,
    keepsMoving: (times) => `The pull request changed ${times} times during acceptance. The factory waits until no more commits arrive.`,
    overruled: (stage, outcome, summary) =>
      `### ℹ️ Status changed during the run\n\nThe issue is now at ${stage ? `\`factory:${stage}\`` : "no status"}, and the factory continues there. ` +
      `The run ended with \`${outcome}\`, which no longer changes the status.` + (summary && `\n\n${summary}`),
    cliError: (code) => `Claude Code exited with an error (exit code ${code}).`,
    limitExhausted: (max) => `Usage limit reached, the run has already been resumed ${max} times.`,
    timeout: (minutes) => `Time limit of ${minutes} minutes exceeded.`,
    triage: (v, sha, login) => triageBody(v, sha, login, {
      heading: "Assessment of this update", verdict: { merge: "Merge", reject: "Reject", delay: "Delay" },
      risk: "risk", level: { low: "low", medium: "medium", high: "high" },
      reason: { merge: "Why it is safe", reject: "Reason", delay: "Why wait" },
      ignore: "Ignore", ignoreWhat: { version: "this version only", major: "the whole major version" }, until: "Delay until",
      checked: "Checked", notChecked: "Not checked", nothing: "nothing",
      footer: (sha, login) => `Assessed commit \`${sha}\`, requested by \`${login}\` on the admin page. ` +
        `This is advice: the factory does not merge, close or label this pull request. A new commit makes this assessment outdated.`,
    }),
  },
};
