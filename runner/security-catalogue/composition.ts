// The composition input is local to the host. Reuse the v1 vocabulary for
// every pin and rule parameter and close all objects to unsupported overrides.
import { readFileSync } from "node:fs";
import type { Catalogue, Parameters, Pin } from "../security-catalogue.ts";
import { checkShape, type Schema } from "./shape.ts";

export type Requirement = Pin & { narrow?: Parameters };
export type Profile = Omit<Catalogue["profile"], "measures"> & {
  requires: Pin[]; measures: Requirement[];
};
type Assignment = { id: string; profiles: Pin[] };
type Project = Assignment & {
  ownerRef: "project.owner"; offerings: string[]; workItems: Assignment[];
  automaticBaseline?: Pin;
};
export type Plan = {
  profiles: Profile[]; organisation: Assignment; offerings: Assignment[]; projects: Project[];
};
export type Target = { project: string; workItem?: string };

const { $defs } = JSON.parse(readFileSync(new URL("./v1.schema.json", import.meta.url), "utf8"));
const object = (properties: Record<string, Schema>, required = Object.keys(properties)): Schema =>
  ({ type: "object", properties, required, additionalProperties: false });
const array = (items: Schema, minItems = 0): Schema => ({ type: "array", items, minItems, maxItems: 4096 });
const workspaceId = { type: "string", pattern: "^[a-z0-9][a-z0-9._-]*$" };
const profile = object({
  ...$defs.profile.properties,
  requires: array($defs.pin),
  measures: array(object({ ...$defs.pin.properties, narrow: $defs.parameters }, ["id", "revision"])),
});
const optional = array($defs.pin);
const planShape = {
  $defs, ...object({
    profiles: array(profile),
    organisation: object({ id: workspaceId, profiles: optional }),
    offerings: array(object({ id: workspaceId, profiles: optional })),
    projects: array(object({
      id: workspaceId, profiles: optional, automaticBaseline: $defs.pin, ownerRef: { type: "string", const: "project.owner" },
      offerings: array(workspaceId), workItems: array(object({ id: $defs.identifier, profiles: optional })),
    }, ["id", "profiles", "ownerRef", "offerings", "workItems"]), 1),
  }),
};
const targetShape = object({ project: workspaceId, workItem: $defs.identifier }, ["project"]);

export function readPlan(raw: unknown, target: unknown) {
  checkShape(planShape, raw, "plan");
  checkShape(targetShape, target, "target");
  return { plan: structuredClone(raw) as Plan, target: structuredClone(target) as Target };
}
