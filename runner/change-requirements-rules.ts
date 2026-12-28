// Change-specific planning supplements. Nothing in this vocabulary can
// replace a control from an effective project profile or approve an action.
import type { Operation } from "./engineering-contract.ts";
import type { FeatureForm } from "./feature-specification.ts";

export const changeAssets = ["documentation", "application", "authentication"] as const;
export type ChangeAsset = typeof changeAssets[number];
export type Asset = ChangeAsset | "unknown";
export type Text = { en: string; de: string };
export type Control = {
  control: string; operation: Operation; classification: "required" | "optional" | "excluded";
  source: string; revision: string; requirement: Text; reason: Text; role: Text; next: Text;
};
// Supply the full comparison, including added/deleted paths and *both*
// sides of a rename. Absence means planning only. A failed read must be
// represented by complete:false, never by an empty or omitted comparison.
export type ChangeDiff = { base: string; head: string; complete: boolean; paths: string[] };
export const say = (en: string, de: string): Text => ({ en, de });

const risk: Record<Asset, Text> = {
  unknown: say("The affected asset is unclear.", "Der betroffene Bereich ist unklar."),
  documentation: say("Incorrect guidance can lead to misuse.", "Eine falsche Anleitung kann zu Fehlbedienung führen."),
  application: say("Changed behaviour can invalidate existing results.", "Geändertes Verhalten kann bisherige Ergebnisse verfälschen."),
  authentication: say("Changed identity checks can permit unintended access.", "Geänderte Identitätsprüfungen können unberechtigten Zugriff ermöglichen."),
};

function sensitive(value: string) {
  // Include camel-case symbols, path segments and German compounds.
  const words = value.normalize("NFKC").replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_"," ");
  return /\b(?:auth|authn|authz|authentication|authorization|authorisation|sso|oauth2?|oidc|mfa|login|logout|jwt|passwords?|credentials?|permissions?|tokens?|session[ -]?cookie|sign[ -]?in|passkeys?|access[ -]?control)\b|anmeldung|authentifi|autorisier|passw[oö]rt|zugriffsrecht/i.test(words);
}

function fromBrief(form: FeatureForm): Asset {
  if (sensitive(Object.values(form).join("\n"))) return "authentication";
  const brief = form.title + "\n" + form.scope;
  if (/\b(?:docs?|documentation|readme|guide|handbook|typo|dokumentation|anleitung|handbuch|tippfehler)\b/i.test(brief))
    return "documentation";
  if (/\b(?:api|app|application|code|function|endpoint|service|plugin|database|component[s]?|ui|workflow|report|connectivity|anwendung|funktion|dienst|datenbank|komponente[n]?|bericht|konnektivität)\b/i.test(brief))
    return "application";
  return "unknown";
}

function validPath(path: string) {
  return typeof path === "string" && path.length > 0 && path.length <= 4096 && path.isWellFormed() &&
    !/[\\\x00-\x1f\x7f]/.test(path) && !path.split("/").some(p => p === "" || p === "." || p === "..");
}

export function assessAsset(form: FeatureForm, current: string, diff?: ChangeDiff, choice?: ChangeAsset) {
  let asset = fromBrief(form);
  const holds: Text[] = [];
  const raise = (a: ChangeAsset) => {
    if (asset === "unknown" || changeAssets.indexOf(a) > changeAssets.indexOf(asset)) asset = a;
  };
  if (diff !== undefined) {
    const good = diff?.complete === true && diff.base === current && diff.head !== diff.base &&
      typeof diff.head === "string" && /^[a-f0-9]{40}$/.test(diff.head) && Array.isArray(diff.paths) &&
      diff.paths.length > 0 && diff.paths.length <= 10000 && [...diff.paths].every(validPath);
    if (!good) holds.push(say("Ask engineering for a complete comparison against the current base.",
      "Bitte die Entwicklung um einen vollständigen Vergleich mit der aktuellen Basis."));
    else for (const path of diff.paths) {
      if (sensitive(path)) raise("authentication");
      else if (/^(?:(?:docs|features)\/.*\.(?:md|rst|txt)|[^/]+\.md)$/i.test(path)) raise("documentation");
      else raise("application");
    }
  }
  const canDecide = asset === "unknown" && !holds.length;
  if (choice && canDecide) raise(choice);
  if (asset === "unknown" && canDecide)
    holds.push(say("Specify the affected asset privately before handover.",
      "Benenne vor der Übergabe den betroffenen Bereich im privaten Entwurf."));
  return { asset, canDecide, risk: risk[asset], holds };
}

const planningRevision = "change-risk/v1";
// Additional expected checks for the planning inventory. These are deliberately
// identified separately from signed measures. No role or permission is granted.
export function supplements(asset: Asset, ref: (key: string) => string): Control[] {
  const auth = asset === "authentication";
  const documentation = asset === "documentation";
  const required = auth || asset === "unknown";
  const excluded = say("No identity boundary identified in this scope.", "In diesem Umfang wurde keine Identitätsgrenze erkannt.");
  const security = say("Security reviewer", "Sicherheitsprüfung");
  const none = say("Recheck if scope changes.", "Bei geänderten Anforderungen erneut prüfen.");
  return [
    {
      control: ref("authentication-tests"), operation: "tested", source:"AUTH-TEST", revision:planningRevision,
      classification: required ? "required" : "excluded",
      requirement: say("Positive and negative access tests", "Positive und negative Zugriffstests"),
      reason: required ? risk[asset] : excluded,
      role: say("Engineering", "Entwicklung"),
      next: required ? say("Check permitted access and rejection with invalid credentials.",
        "Prüfe erlaubten Zugriff und Ablehnung mit ungültigen Anmeldedaten.") : none,
    },
    {
      control: ref("identity-review"), operation: "merge", source:"AUTH-REVIEW", revision:planningRevision,
      classification: required ? "required" : "excluded",
      requirement: say("Independent review of the identity boundary", "Unabhängige Prüfung der Identitätsgrenze"),
      reason: required ? risk[asset] : excluded, role: security,
      next: required ? say("Review changed trust and denial paths.", "Prüfe die geänderten Vertrauens- und Ablehnungspfade.") : none,
    },
    {
      control: ref("example"), operation: "review", source:"EXAMPLE", revision:planningRevision,
      classification: "optional", reason: risk[asset],
      requirement: documentation ? say("Worked example", "Anwendungsbeispiel") : say("Domain example", "Fachliches Beispiel"),
      role: say("Domain reviewer", "Fachliche Prüfung"),
      next: documentation ? say("Follow the revised instructions.", "Prüfe die überarbeitete Anleitung.")
        : say("Compare the expected and observed result.", "Vergleiche das erwartete und das beobachtete Ergebnis."),
    },
  ];
}

export const policyCopy = {
  send: {
    requirement: say("Review disclosure", "Weitergabe prüfen"),
    reason: say("Content leaves the workspace.", "Inhalte verlassen den Arbeitsbereich."),
    next: say("Check the exact content and its audience.", "Prüfe den genauen Inhalt und den Empfängerkreis."),
  },
  "review-access": {
    requirement: say("Review current access", "Aktuelle Berechtigungen prüfen"),
    reason: say("Automation acts with repository access.", "Automatisierung nutzt Zugriffsrechte auf das Repository."),
    next: say("Check reviewer and service grants.", "Prüfe Berechtigungen von Prüfenden und Diensten."),
  },
  "verify-change": {
    requirement: say("Verify the exact change", "Genau diese Änderung prüfen"),
    reason: say("Results must match this revision.", "Ergebnisse müssen zu diesem Stand gehören."),
    next: say("Check the original run for this revision.", "Prüfe den ursprünglichen Lauf für diesen Stand."),
  },
  release: {
    requirement: say("Review release independently", "Freigabe unabhängig prüfen"),
    reason: say("Only the tested artefact may be released.", "Nur das geprüfte Artefakt darf freigegeben werden."),
    next: say("Match the tested digest and intended destination.", "Vergleiche den geprüften Digest und das vorgesehene Ziel."),
  },
};
