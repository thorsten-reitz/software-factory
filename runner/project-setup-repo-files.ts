// The host proposes /init decisions for review. No interview text becomes a
// command, path or workflow. CI, deployment, service accounts and secrets are
// separate human decisions after the project has a reviewed skeleton.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { FACTORY_DIR, type Config } from "./config.ts";
import { inspect } from "./export-safety.ts";

export type RepositoryBootstrap = {
  repo: string; name: string; owner: string;
  kind: "service" | "component" | "non-service";
  brief: {
    purpose: string; users: string; outcome: string; constraints: string;
    sensitivity: string; responsibilities: string; exclusions: string;
  };
};

export const template = "thorsten-reitz/factory-template";
const json = (data: object) => JSON.stringify(data, null, 2) + "\n";

export function bootstrap(cfg: Config, { repo, name, owner, kind, brief }: RepositoryBootstrap) {
  const de = cfg.language === "de", language = de ? "de" : "en";
  const text = (en: string, german: string) => de ? german : en;
  const mode = {
    service: text("Operated", "Betrieben"),
    component: text("Delivered", "Ausgeliefert"),
    "non-service": text("Not a service", "Kein Dienst"),
  }[kind];
  const environments = kind === "non-service" ? [] : ["test"];
  const credentials = kind === "service" ? ["INFISICAL_PROJECT_ID", "INFISICAL_IDENTITY_ID"] : [];
  const prerequisites = [
    text("Review the stack, design and setup PR before enabling checks.", "Stack, Design und Einrichtung vor der CI-Freigabe im PR prüfen."),
    ...(kind === "service" ? [text("Plan hosting, backups, protected environments and supply credentials separately.",
      "Hosting, Backups und geschützte Umgebungen planen. Zugangsdaten separat hinterlegen.")] :
      kind === "component" ? [text("Agree the deployment contract with the consuming project.",
        "Auslieferung mit dem integrierenden Projekt abstimmen.")] : []),
    text("Complete the repository checklist and explicitly resume jobs when ready.",
      "Repository-Checkliste abschließen und Aufträge ausdrücklich fortsetzen."),
  ];
  // Indent interview answers as literal Markdown blocks, including embedded
  // newlines. They cannot inject headings, remote images or approval tasks.
  const section = (label: string, answer: string) => {
    if (typeof answer !== "string" || !answer.trim() || answer.length > 16_384 || answer.includes("\0"))
      throw Error("repository-changed");
    try { inspect(answer, "project briefing"); } catch { throw Error("repository-changed"); }
    return "## " + label + "\n\n" + answer.replace(/\r\n?/g, "\n").split("\n").map(line => "    " + line).join("\n") + "\n\n";
  };
  const goals = section(text("Purpose", "Zweck"), brief.purpose) + section(text("Users", "Nutzer"), brief.users) +
    section(text("Intended outcome", "Ziel"), brief.outcome);
  const limits = section(text("Constraints", "Rahmenbedingungen"), brief.constraints) +
    section(text("Out of scope", "Ausgeschlossen"), brief.exclusions);
  const controls = section(text("Data sensitivity", "Schutzbedarf"), brief.sensitivity) +
    section(text("Security responsibilities", "Verantwortung für Sicherheit"), brief.responsibilities);
  const version = readFileSync(join(FACTORY_DIR, "conventions/pipelines-version"), "utf8").trim();
  if (!/^v\d+\.\d+\.\d+$/.test(version)) throw Error("repository-unavailable");
  const schema = "https://raw.githubusercontent.com/thorsten-reitz/factory-pipelines/" + version + "/schema/delivery.schema.json";
  const project = repo.split("/")[1].toLowerCase();
  const checks = { "delivery-config": "check-jsonschema --schemafile " + schema + " .factory/delivery.json" };
  // Reserve the same platform IDs as /init. No spec exists until human
  // review, so leave the folder empty and the status at Roadmap.
  const count = kind === "service" ? 7 : kind === "component" ? 3 : 2;
  const root = join(FACTORY_DIR, "conventions/specs", language);
  const platform = readdirSync(root).filter(file => /^PROJ-[1-7]-.*\.md$/.test(file)).sort().slice(0, count);
  if (platform.length !== count) throw Error("repository-unavailable");
  const rows = platform.map((file, i) => {
    const title = readFileSync(join(root, file), "utf8").split(/\r?\n/)[0];
    const prefix = "# PROJ-" + (i + 1) + ": ";
    if (!title.startsWith(prefix)) throw Error("repository-unavailable");
    return "| PROJ-" + (i + 1) + " | " + title.slice(prefix.length) + " | " + text("Platform", "Plattform") + " | Roadmap | |";
  });
  const files: Record<string, string> = {
    "docs/briefing.md": "# Briefing\n\n" + section(text("Project", "Projekt"), name) +
      section(text("Accountable owner", "Verantwortlich"), owner) + goals + limits + controls,
    "docs/PRD.md": "# " + text("Product requirements", "Produktanforderungen") + "\n\n" + goals + limits,
    "docs/stack.md": "# Stack\n\n" + mode + "\n\n" + (kind === "non-service" ?
      text("Checks only. No runtime service or preview is provisioned.", "Nur Prüfungen. Kein Dienst und keine Vorschau.") :
      text("Compose for isolated tests. No persistent state or public endpoints are provisioned.",
        "Compose für isolierte Tests. Kein dauerhafter Speicher und keine öffentlichen Endpunkte.")) + "\n\n" + text(
      "The first check validates delivery configuration with check-jsonschema. Confirm the runtime, framework, storage and test tools in PROJ-1 before scaffolding.",
      "Die erste Prüfung validiert die Auslieferung mit check-jsonschema. Laufzeit, Framework, Datenspeicher und Testwerkzeuge vor dem Grundgerüst in PROJ-1 festlegen.") +
      "\n\n" + limits,
    "docs/operations.md": "# " + text("Operations", "Betrieb") + "\n\n**" + text("Operating mode", "Betriebsart") + ":** " + mode +
      "\n\n" + text("Environments", "Umgebungen") + " — " + (environments.join(", ") || "—") + "\n\n" +
      text("Credential names", "Variablennamen") + " — " + (credentials.join(", ") || "—") + "\n\n" + controls +
      prerequisites.map(item => "- [ ] " + item).join("\n") + "\n",
    "docs/design-system.md": "# Design\n\n" + section(text("Audience", "Zielgruppe"), brief.users) +
      text("Use explicit labels and actionable errors. Any interactive UI must support keyboard navigation and convey state independently of colour. Review the interaction model against these user needs before choosing a UI library.",
        "Eindeutige Beschriftungen und konkrete Fehlerhinweise verwenden. Interaktive Oberflächen per Tastatur bedienbar machen und Zustände unabhängig von Farben vermitteln. Bedienkonzept vor der Wahl einer UI-Bibliothek anhand dieser Anforderungen prüfen.") + "\n\n" + limits,
    "features/INDEX.md": "# " + text("Feature index", "Funktionsübersicht") + "\n\n" +
      text("| ID | Feature | Type | Status | Folder |", "| ID | Feature | Typ | Status | Ordner |") +
      "\n| --- | --- | --- | --- | --- |\n" + rows.join("\n") + "\n\n" +
      text("Build order", "Bau-Reihenfolge") + "\n\nPROJ-1 → PROJ-2\n\n" +
      text("Next product ID", "Nächste Produkt-ID") + " — PROJ-" + (count + 1) + "\n",
    ".factory/setup.json": json({ language, preview: false, checks }),
    ".factory/delivery.json": json({
      $schema: schema, ...(/^[a-z0-9][a-z0-9-]{0,39}$/.test(project) ? { project } : {}), tier: "compose",
      environments: environments.length ? { test: { e2e: false } } : {}, state: [], backup: { enabled: false },
      observability: { enabled: false, metrics: false }, watchdog: { provider: "none" }, flags: { enabled: false },
    }),
  };
  return { template, visibility: "private" as const, language, environments, credentials, prerequisites, files };
}
