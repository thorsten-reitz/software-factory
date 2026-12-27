// Shared by the Projects and Workbench scripts. Only render known display
// codes. A capability describes the host, never permission to start work.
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
      live: "This host supports live assistance. Ask and Suggest edits still use the local preview.",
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
      live: "Dieser Server unterstützt Live-Assistenz. Fragen und Änderungen vorschlagen nutzen weiter die lokale Vorschau.",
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
