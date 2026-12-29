// Shared by the Projects and Workbench scripts. Only render known display
// codes. A capability describes the host, never permission to start work.
export const assistantHolds = {
  en: {
    service: "The assistant service is offline. You can keep editing and use local preview.",
    credential: "The assistant key is missing or does not match. Ask an operator to check it.",
    registration: "No approved model is available. Ask an operator to check the model list.",
    eligibility: "No model deployment is approved for this work and its sources. Use local preview or ask a project owner to review the policy.",
    qualification: "The model still needs a successful compatibility check. Contact an operator.",
    "credential-content": "Possible credentials detected. Remove them from the question or selection. For a source, ask its owner to review it.",
    scanner: "The credential check is unavailable. Nothing was sent for this step. Contact an operator.",
    spending: "The provider confirmed that the spending limit was reached. Contact the paying account owner. Your draft is safe and there is no automatic retry.",
  },
  de: {
    service: "Der Assistenzdienst ist offline. Du kannst weiterarbeiten und die lokale Vorschau nutzen.",
    credential: "Der Schlüssel der Assistenz fehlt oder passt nicht. Bitte den Betrieb, ihn zu prüfen.",
    registration: "Kein freigegebenes Modell verfügbar. Bitte den Betrieb, die Modellliste zu prüfen.",
    eligibility: "Für diese Aufgabe und ihre Quellen ist kein Modell freigegeben. Nutze die lokale Vorschau oder bitte die Projektleitung, die Richtlinie zu prüfen.",
    qualification: "Für das Modell fehlt ein erfolgreicher Kompatibilitätstest. Wende dich an den Betrieb.",
    "credential-content": "Mögliche Zugangsdaten erkannt. Entferne sie aus der Frage oder Auswahl. Ist eine Quelle betroffen, bitte die Verantwortlichen um Prüfung.",
    scanner: "Die Prüfung auf Zugangsdaten ist nicht verfügbar. In diesem Schritt wurde nichts gesendet. Wende dich an den Betrieb.",
    spending: "Laut Anbieter ist das Ausgabenlimit erreicht. Wende dich an die Verantwortlichen des Abrechnungskontos. Der Entwurf bleibt erhalten. Es gibt keinen automatischen Neuversuch.",
  },
};

const labels = {
  en: {
    assistance: {
      live: "Supervised live assistance", recording: "Assistance · test recording only",
      held: "Live assistance · held", unavailable: "Live assistance · unavailable",
    },
    engineering: {
      legacy: "Engineering · Legacy", held: "Engineering · held", unavailable: "Engineering · unavailable",
    },
    reasons: {
      ...assistantHolds.en,
      live: "Check the available modes and scope in the Workbench before sending.",
      recording: "Check for a test plan in the Workbench. No live calls.",
      off: "Disabled on this host. Ask an operator about access.",
      invalid: "Ask an operator to check the assistant settings.",
      provider: "No provider is ready. Contact an operator.",
      access: "Check your project access.",
      stale: "Refresh the project and check the current draft.",
      unsupported: "Choose a supported operation.",
      legacy: "No per-call controls. Check session limits before starting work.",
      observed: "The host only reports this policy. Enforcing it would hold new jobs.",
      "recording-only": "This test host cannot start real jobs. Check the deployment.",
      "engineering-off": "Legacy engineering is disabled on this host. Ask an operator before starting a coding job.",
      supervised: "This attempt needs a supervised runner. Check its history.",
      "session-limit": "Check the restrictions on this session.",
      policy: "Review the policy in Security.",
      detached: "Ask an operator to check the repository connection.",
      paused: "The repository is paused. Wait for it to resume.",
      unavailable: "Refresh to check the current status.",
    },
  },
  de: {
    assistance: {
      live: "Beaufsichtigte Live-Assistenz", recording: "Assistenz · nur Testaufzeichnung",
      held: "Live-Assistenz · gesperrt", unavailable: "Live-Assistenz · nicht verfügbar",
    },
    engineering: {
      legacy: "Entwicklung · Legacy", held: "Entwicklung · gesperrt", unavailable: "Entwicklung · nicht verfügbar",
    },
    reasons: {
      ...assistantHolds.de,
      live: "Prüfe vor dem Senden die verfügbaren Modi und den Umfang in der Workbench.",
      recording: "Prüfe in der Workbench, ob ein Testplan vorliegt. Keine Live-Aufrufe.",
      off: "Auf diesem Server deaktiviert. Frag den Betrieb nach der Freischaltung.",
      invalid: "Lass den Betrieb die Einstellungen der Assistenz prüfen.",
      provider: "Kein Modellanbieter ist bereit. Wende dich an den Betrieb.",
      access: "Prüfe deinen Projektzugriff.",
      stale: "Aktualisiere die Projektansicht und prüfe den Entwurf.",
      unsupported: "Wähle eine unterstützte Aktion.",
      legacy: "Keine Kontrolle einzelner Aufrufe. Prüfe vor dem Start die Sitzungslimits.",
      observed: "Die Richtlinie wird nur beobachtet. Ihre Durchsetzung würde neue Aufträge sperren.",
      "recording-only": "Dieser Testserver kann keine echten Aufträge starten. Prüfe die Umgebung.",
      "engineering-off": "Die Legacy-Entwicklung ist auf diesem Server deaktiviert. Wende dich vor einem Entwicklungsauftrag an den Betrieb.",
      supervised: "Dieser Versuch braucht einen beaufsichtigten Runner. Prüfe den Verlauf.",
      "session-limit": "Prüfe die Einschränkungen dieser Sitzung.",
      policy: "Prüfe die Richtlinie unter „Sicherheit“.",
      detached: "Lass den Betrieb die Repository-Anbindung prüfen.",
      paused: "Das Repository ist pausiert. Warte auf die Fortsetzung.",
      unavailable: "Aktualisiere die Ansicht, um den Status zu prüfen.",
    },
  },
};

export const ROUTE_JS = `
  function routeText(lang, service, decision) {
    const x = ${JSON.stringify(labels)}[lang === "de" ? "de" : "en"];
    const modes = x[service];
    if (!Object.hasOwn(modes, decision?.mode) || !Object.hasOwn(x.reasons, decision?.reason))
      return modes.unavailable + ". " + x.reasons.unavailable;
    return modes[decision.mode] + ". " + x.reasons[decision.reason];
  }
`;
