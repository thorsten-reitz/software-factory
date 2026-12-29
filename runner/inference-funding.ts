// Payer variants of a qualified deployment. An owner must separately
// approve each exact registration, including the billing grant and version.
import { accountSender } from "./anthropic-model.ts";
import type { Config } from "./config.ts";
import { accountOffer, accountSubmission, readAccounts, resolveAccount,
  type AccountScope, type AccountTarget, type InferenceAccount } from "./inference-accounts.ts";
import { accountsFile, inferenceChannel } from "./inference-channel.ts";
import { fingerprint } from "./security-action-storage.ts";
import { modelAdapter, type ModelProvider } from "./workbench-model.ts";
import type { installedModels, RegisteredModel } from "./workbench-registration.ts";
import type { SessionTask } from "./workbench-session.ts";
import { sessionStore } from "./workbench-session-store.ts";

type Context = Omit<AccountScope, keyof AccountTarget>;
type Adapter = ReturnType<typeof modelAdapter>;
export type Funding = {
  summary: { ownerType: InferenceAccount["owner"]["kind"]; version: string; projects: string[];
    expiresAt: number; registration: string };
  offer: (scope: Context) => {
    expiresAt: number; current: () => boolean;
    bind: (session: string, task: SessionTask, consent?: string) => Adapter;
  } | undefined;
};
type Options = {
  file?: string; now?: () => number;
  channel?: typeof inferenceChannel;
  sender?: typeof accountSender;
};

function variant(load: () => Config, base: RegisteredModel, account: InferenceAccount,
    { file = accountsFile, now = Date.now, channel = inferenceChannel, sender = accountSender }: Options): RegisteredModel | undefined {
  const { deployment, target, model, revision: registration, provider, routes } = base.catalogue;
  if (!routes.model || !base.encoding || !account.members.length) return;
  const { destination, audience } = routes.model;
  const receiver = { deploymentId: base.deploymentId, registration, deployment, target, model, provider, destination, audience };
  if (Object.entries(receiver).some(([key, value]) => account[key as keyof AccountTarget] !== value)) return;
  const { id, label, version, projects, expiresAt } = account;
  const ownerType = account.owner.kind;
  const ionos = provider === "ionos";
  if (ionos && (!base.ionosSender || id !== base.account || version !== base.accountRevision ||
      ownerType === "personal" || label !== base.accountLabel)) return;
  const members = base.members.filter(actor => account.members.includes(actor));
  if (!members.length || account.revoked || account.exhausted || now() < account.validFrom || now() >= expiresAt) return;
  const revision = fingerprint([ionos ? "funded-ionos/v1" : "funded-messages/v1", account]);
  const catalogue = { ...base.catalogue, revision };
  const summary = { ownerType, version, projects, expiresAt, registration };
  const adapter = (billing?: () => Pick<ModelProvider, "acquire" | "attribution"> | undefined) => modelAdapter(() => {
    const protocol = base.encoding!();
    const bound = billing?.();
    if (!protocol || billing && !bound) return;
    return { ...protocol, registration: catalogue, ...bound,
      async send() { throw Error("Unbound account"); } };
  });
  const funding: Funding = {
    summary,
    offer(context) {
      const scope = { ...receiver, ...context };
      const check = () => accountOffer(load(), readAccounts(file), scope, id, now());
      const approved = check();
      if (!approved || fingerprint(approved.account) !== fingerprint(account)) return;
      return {
        expiresAt: approved.expiresAt,
        current: () => check()?.revision === approved.revision,
        bind(session, task, consent) {
          if (ionos && task.action !== "ask") throw Error("Operation unavailable");
          const optIn = ownerType === "personal" && consent === session;
          const submission = accountSubmission(approved.revision, session, fingerprint([session, task]), optIn);
          const grant = { id, scope, submission };
          const authority = () => resolveAccount(load(), readAccounts(file), scope, id, submission, now());
          const selected = authority();
          if (!selected) throw Error("Account approval unavailable");
          // The version pins the service credential or vault identity. Fence all
          // grants using it, even if the service misses the notification.
          const hold = sessionStore(load(), fingerprint(["inference-exhausted/v1", version]));
          return adapter(() => {
            if (authority()?.reference !== selected.reference) return;
            return {
              attribution: { deploymentId: base.deploymentId, account: id, funding: {
                reference: selected.reference, version, ownerType, expiresAt: approved.expiresAt, consent: optIn,
              } },
              async acquire(signal) {
                if (signal.aborted || hold.read()) return;
                if (ionos) return base.ionosSender!();
                const key = await channel(grant, "resolve", signal);
                if (signal.aborted || typeof key !== "string" || hold.read() ||
                    authority()?.reference !== selected.reference) return;
                const limits = base.adapter.limits();
                const send = limits && sender(key, model, limits);
                if (!send) return;
                return async (...args) => {
                  const response = await send(...args);
                  if ("error" in response && response.error === "spending") {
                    const recorded = hold.append(0, { exhausted: true }, now());
                    const acknowledged = await channel(grant, "exhaust", AbortSignal.timeout(12000));
                    if (!recorded && !acknowledged && !hold.read()) throw Error("Billing hold unavailable");
                  }
                  return response;
                };
              },
            };
          });
        },
      };
    },
  };
  return { ...base, members, catalogue, funding, adapter: adapter(), account: id, accountLabel: label };
}

export function fundedModels(load: () => Config, models: ReturnType<typeof installedModels>,
    options: Options = {}): ReturnType<typeof installedModels> {
  return () => {
    const snapshot = models();
    const vault = load().admin?.inferenceCredentials === true;
    // IONOS has no implicit operator offer. A missing or revoked shared
    // account must never fall back to the qualification credential.
    const direct = snapshot.models.filter(m => m.catalogue.provider !== "ionos");
    const requiresAccount = direct.length !== snapshot.models.length;
    if (!vault && !requiresAccount) return snapshot;
    try {
      const { accounts } = readAccounts(options.file ?? accountsFile);
      const funded: RegisteredModel[] = [];
      for (const account of accounts) {
        if (!vault && account.provider !== "ionos") continue;
        const base = snapshot.models.find(m => m.catalogue.revision === account.registration);
        const choice = base && variant(load, base, account, options);
        if (choice) funded.push(choice);
      }
      const models = [...direct, ...funded];
      return { ...snapshot, models, reason: !models.length && requiresAccount ? "policy" : snapshot.reason };
    } catch {
      return { ...snapshot, models: direct, rejected: snapshot.rejected + 1,
        reason: !direct.length && requiresAccount ? "policy" : snapshot.reason };
    }
  };
}
