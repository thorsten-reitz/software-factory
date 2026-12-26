// Evaluate only the fixed vocabulary used by our bundled schema. No caller
// supplies a schema, a pattern, or a URL to resolve. Keep error paths limited
// to declared property names and array positions, including for unknown keys.
export class CatalogueError extends Error {
  constructor(path: string, reason: string) {
    super(path + ": " + reason);
    this.name = "CatalogueError";
  }
}

export type Schema = {
  $defs?: Record<string, Schema>; $ref?: string; type?: string;
  const?: string; enum?: string[]; pattern?: string; maxLength?: number;
  minimum?: number; maximum?: number;
  minItems?: number; maxItems?: number; uniqueItems?: boolean; items?: Schema;
  properties?: Record<string, Schema>; required?: string[]; additionalProperties?: boolean;
  oneOf?: Schema[];
};

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function checkShape(root: Schema, input: unknown, path: string) {
  function visit(schema: Schema, value: unknown, at: string): void {
    if (schema.$ref) {
      const match = /^#\/\$defs\/([a-zA-Z0-9]+)$/.exec(schema.$ref);
      if (!match || !Object.hasOwn(root.$defs!, match[1])) throw new Error("Invalid local schema reference");
      return visit(root.$defs![match[1]], value, at);
    }
    // All v1 alternatives are disjoint objects with a required type tag.
    if (schema.oneOf) {
      if (!object(value)) throw new CatalogueError(at, "expected an object");
      const variant = schema.oneOf.find(v => v.properties!.type.const === value.type);
      if (!variant) throw new CatalogueError(at + ".type", "unsupported type");
      return visit(variant, value, at);
    }
    switch (schema.type) {
      case "object": {
        if (!object(value)) throw new CatalogueError(at, "expected an object");
        for (const key of schema.required!) {
          if (!Object.hasOwn(value, key)) throw new CatalogueError(at + "." + key, "required field missing");
        }
        if (Object.keys(value).some(key => !Object.hasOwn(schema.properties!, key)))
          throw new CatalogueError(at, "unexpected field");
        for (const [key, child] of Object.entries(schema.properties!)) {
          if (Object.hasOwn(value, key)) visit(child, value[key], at + "." + key);
        }
        return;
      }
      case "array": {
        if (!Array.isArray(value)) throw new CatalogueError(at, "expected an array");
        if (value.length < schema.minItems!) throw new CatalogueError(at, "too few entries");
        if (value.length > schema.maxItems!) throw new CatalogueError(at, "too many entries");
        // uniqueItems is used for primitive lists only. Pins are checked by ID.
        const seen = new Set<unknown>();
        for (let i = 0; i < value.length; i++) {
          const pos = at + "[" + i + "]";
          visit(schema.items!, value[i], pos);
          if (schema.uniqueItems && seen.has(value[i])) throw new CatalogueError(pos, "duplicate entry");
          seen.add(value[i]);
        }
        return;
      }
      case "string":
        if (typeof value !== "string") throw new CatalogueError(at, "expected a string");
        if (schema.const !== undefined && value !== schema.const) throw new CatalogueError(at, "unsupported version or value");
        if (schema.enum && !schema.enum.includes(value)) throw new CatalogueError(at, "unsupported value");
        if (schema.maxLength !== undefined && [...value].length > schema.maxLength) throw new CatalogueError(at, "text too long");
        if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) throw new CatalogueError(at, "invalid text or identifier");
        return;
      case "integer":
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < schema.minimum! || value > schema.maximum!)
          throw new CatalogueError(at, "expected an integer within bounds");
        return;
      case "boolean":
        if (typeof value !== "boolean") throw new CatalogueError(at, "expected a boolean");
        return;
      default:
        throw new Error("Unsupported catalogue schema");
    }
  }
  visit(root, input, path);
}
