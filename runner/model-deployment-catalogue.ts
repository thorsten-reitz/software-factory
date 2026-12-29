// A private, reviewed preset supplies the authority to *describe* one model
// at one endpoint. It never authorises a call or substitutes for a test.
import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { regular } from "./archive-files.ts";
import { ionosModel } from "./ionos-model.ts";
import { deploymentId as id, type Preset, type Selection } from "./model-deployment-contract.ts";
import { fingerprint } from "./security-action-storage.ts";
import { credentialFree } from "./workbench-credential-check.ts";
import { legacySnapshot, reviewedMessages, reviewedIonos, type Deployment, type IonosDeployment,
  type DirectDeployment, type RegistrationOptions } from "./workbench-registration.ts";

// External names can contain slashes. The reviewed template supplies the
// short policy ID. Never split a wire name or derive a permissive alias.
export type Definition = {
  id: string; providerName: string; operator: string; modelRevision: string; locations: string[];
  expiresAt: number; template: Omit<Deployment, "deploymentId"> | Omit<IonosDeployment, "deploymentId">;
};
export type CatalogueOptions = RegistrationOptions & {
  // Test harness only. No file, API or environment option supplies a port.
  receivers?: ReadonlyMap<string, number>;
};
type Legacy = ReturnType<typeof legacySnapshot>["rows"][number];

function inherited({ deployment, qualification }: Legacy): Definition {
  const { deploymentId, ...template } = deployment;
  return { id: "installed:" + fingerprint(deploymentId), providerName: template.provider, operator: template.provider,
    modelRevision: template.model, locations: ["unspecified"], expiresAt: qualification.expiresAt, template };
}

export function selectionOf(row: Legacy): Selection {
  const { effort, maxOutputTokens } = row.deployment.settings;
  return { preset: inherited(row).id, maxOutputTokens, ...(effort && { effort }) };
}

export function summary(d: Definition, destination: string): Preset {
  const { id, modelRevision, operator, locations, template } = d;
  const { model, provider, protocol, runtime, audience, accountLabel, settings } = template;
  return { id, model, modelRevision, operator, locations, provider, protocol, runtime, audience, accountLabel,
    target: template.target, deployment: template.deployment,
    destination, maxOutputTokens: settings.maxOutputTokens, effort: "effort" in settings && !!settings.effort };
}

function parse(d: Definition, at: number) {
  if (!d || Object.keys(d).sort().join() !== "expiresAt,id,locations,modelRevision,operator,providerName,template" ||
      ![d.id, d.operator, d.modelRevision].every(id) || d.id.startsWith("installed:") ||
      !Array.isArray(d.locations) || !d.locations.length || d.locations.length > 32 || !d.locations.every(id) ||
      typeof d.providerName !== "string" || d.providerName.length > 200 || !d.providerName.split("/").every(id) ||
      !Number.isSafeInteger(d.expiresAt) || d.expiresAt <= at || d.expiresAt > 8640000000000000 ||
      !d.template || Object.hasOwn(d.template, "deploymentId") || !credentialFree(Buffer.from(JSON.stringify(d)))) return;
  return d;
}

function reviewed(file: string) {
  const path = join(dirname(file), "model-presets.json");
  if (!lstatSync(path, { throwIfNoEntry: false })) return [];
  const rows = JSON.parse(regular(path, 512 * 1024, true).data.toString("utf8"));
  if (!Array.isArray(rows) || rows.length > 64) throw Error("Invalid preset list");
  return rows as Definition[];
}

export function deploymentCatalogue(options: CatalogueOptions, at: number) {
  const legacy = legacySnapshot({ ...options, now: () => at });
  const definitions = new Map<string, Definition>();
  const presets: Preset[] = [];
  let rejected = legacy.rejected;
  const port = (key: string) => options.receivers && !key.startsWith("installed:")
    ? options.receivers.get(key) ?? 0 : options.port;

  function bind(d: Definition, deployment: DirectDeployment) {
    const receiver = port(d.id);
    if (deployment.provider === "ionos") {
      // Never infer operator or country from the API format. This pilot
      // has a single pinned wire model and a separately reviewed preset.
      if (d.providerName !== ionosModel || d.operator !== "ionos" ||
          d.locations.length !== 1 || d.locations[0] !== "DE") return;
      return reviewedIonos(deployment, options.credentials, receiver, d);
    }
    return reviewedMessages(deployment, options.credentials, receiver, d);
  }

  function resolve(deploymentId: string, selection: Selection) {
    try {
      const definition = definitions.get(selection.preset);
      if (!definition) return;
      const { template } = definition;
      const { maxOutputTokens, effort } = selection;
      const supportsEffort = "effort" in template.settings && !!template.settings.effort;
      if (maxOutputTokens > template.settings.maxOutputTokens || supportsEffort !== !!effort) return;
      const settings = { maxOutputTokens, ...(effort && { thinking: "disabled" as const, effort }) };
      const deployment = { ...template, deploymentId, settings };
      const binding = bind(definition, deployment);
      if (!binding) return;
      const { registration } = binding.provider;
      const accountRevision = fingerprint([template.account, template.credentialRef, template.credentialVersion]);
      const bindingId = fingerprint(["deployment/v1", definition, registration.revision, accountRevision]);
      return { ...binding, deployment, bindingId, accountRevision, expiresAt: definition.expiresAt,
        summary: summary(definition, registration.routes.model!.destination) };
    } catch { return; }
  }

  function include(d: Definition) {
    // Check the complete template first, including unknown or unsupported
    // settings. An edit must not silently discard a bad option.
    const binding = bind(d, { ...d.template, deploymentId: "preflight" });
    if (!binding) { rejected++; return; }
    definitions.set(d.id, d);
    presets.push(summary(d, binding.provider.registration.routes.model!.destination));
  }

  for (const row of legacy.rows) {
    try { include(inherited(row)); } catch { rejected++; }
  }
  try {
    const rows = reviewed(options.file);
    for (const row of rows) {
      try {
        const d = parse(row, at);
        if (!d || rows.filter(r => r?.id === d.id).length !== 1) { rejected++; continue; }
        include(d);
      } catch { rejected++; }
    }
  } catch { rejected++; }
  return { presets, legacy, rejected, resolve };
}
