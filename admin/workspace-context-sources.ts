// Fetch only exact, currently permitted source numbers. A number is a lookup
// hint. The repository and item nodes must also match before using a pin.
import type { Config } from "../runner/config.ts";
import { checkedEffects } from "../runner/shell.ts";
import { contributionSources, type ContributionSource } from "./workspace-contribution-sources.ts";
import { sourceKey, validRevision, validSource } from "./workspace-contribution-store.ts";
import type { Pin } from "./workspace-context-store.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { ScopeError } from "./workspace-scope-error.ts";

export async function contextSources(cfg: Config, sources: QueueSources, pins: Pin[],
    grant: (p: Pin) => { repo: string } | undefined, verify: () => void, candidate?: { repo: string; number: number }) {
  const read = sources.contributions ?? contributionSources;
  const wanted = new Map<string, Set<number>>();
  function want(repo: string, number: number) {
    if (!wanted.has(repo)) wanted.set(repo, new Set());
    wanted.get(repo)!.add(number);
  }
  for (const pin of pins) {
    const access = grant(pin);
    if (access) want(access.repo, pin.origin.number);
  }
  if (candidate) want(candidate.repo, candidate.number);
  const rows = new Map<string, ContributionSource>(), failed = new Set<string>();
  const requests = [...wanted];
  for (let i = 0; i < requests.length; i += 4) {
    await Promise.all(requests.slice(i, i + 4).map(async ([name, numbers]) => {
      try {
        const result = await checkedEffects(verify, () => read(cfg, name, [...numbers])).finally(verify);
        if (result.incomplete) failed.add(name.toLowerCase());
        for (const n of numbers) {
          const matches = result.sources.filter(s => s.number === n && s.repo === name);
          const s = matches[0];
          if (matches.length === 1 && validSource(s) && validRevision(s.type, s.sourceRevision))
            rows.set(sourceKey(s), s);
        }
      } catch (error) {
        if (error instanceof ScopeError) throw error;
        failed.add(name.toLowerCase());
      }
    }));
  }
  verify();
  function requirePin(pin: Pin) {
    if (!grant(pin)) throw new ScopeError("not-found");
    if (!rows.has(sourceKey(pin.origin)))
      throw new ScopeError(failed.has(pin.origin.repo) ? "unavailable" : "not-found");
  }
  return { rows, failed, requirePin };
}
