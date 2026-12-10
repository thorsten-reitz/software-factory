// Software Factory – Runner: Texte in Factory- und Projektsprache

import { BOARD, DEFAULT_LANGUAGE, TEXT, normalizeLanguage, textLang } from "./strings.ts";
import type { Config } from "./config.ts";
import { gh } from "./shell.ts";

export const boardText = (cfg: Config) => BOARD[textLang(cfg.language)];
/** Projekt-Texte (Kommentare in Issues und PRs) für einen Sprachcode */
export const texts = (language: string) => TEXT[textLang(language)];

/** Liest `language` aus `.factory/setup.json` vom Standard-Branch. Ohne Datei oder Angabe: Standardsprache. */
export function languageFromSetup(content: string | null | undefined): string {
  try { return normalizeLanguage(JSON.parse(content ?? "").language); } catch { return DEFAULT_LANGUAGE; }
}

// Projektsprache je Repo, einige Minuten zwischengespeichert, damit nicht jeder Durchlauf GitHub fragt
const LANGUAGE_TTL_MS = 5 * 60_000;
const languageCache = new Map<string, { language: string; at: number }>();
/** Projektsprache eines Repos (`.factory/setup.json` → `language`, BCP 47). Bei einem Fehler bleibt der letzte bekannte Wert. */
export async function projectLanguage(repo: string): Promise<string> {
  const cached = languageCache.get(repo);
  if (cached && Date.now() - cached.at < LANGUAGE_TTL_MS) return cached.language;
  let language = cached?.language ?? DEFAULT_LANGUAGE;
  try {
    const file = JSON.parse(await gh(["api", `repos/${repo}/contents/.factory/setup.json`]));
    language = languageFromSetup(Buffer.from(file.content ?? "", "base64").toString("utf8"));
  } catch (e) {
    // Datei fehlt (404): Standardsprache. Andere Fehler: letzten bekannten Wert behalten.
    if (/not found|404/i.test(String(e))) language = DEFAULT_LANGUAGE;
  }
  languageCache.set(repo, { language, at: Date.now() });
  return language;
}
