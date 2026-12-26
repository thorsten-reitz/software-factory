import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// checkShape deliberately supports a small subset of JSON Schema. A new
// constraint in the published schema must not be silently ignored offline.
test("#162 the public v1 schema stays within checkShape's vocabulary", () => {
  const { $defs, ...root } = JSON.parse(readFileSync(new URL("./security-catalogue/v1.schema.json", import.meta.url), "utf8"));
  const metadata = ["title", "description", "$id", "$schema", "$comment"];
  const resolving = new Set<string>();

  function visit(s: any, at: string): string {
    const only = (...keys: string[]) => {
      for (const key of Object.keys(s))
        assert(metadata.includes(key) || keys.includes(key), `${at}: unsupported keyword ${key}`);
    };
    if ("$ref" in s) {
      only("$ref");
      assert.match(s.$ref, /^#\/\$defs\/[a-zA-Z0-9]+$/, at);
      const name = s.$ref.split("/")[2];
      assert(Object.hasOwn($defs, name) && !resolving.has(name), `${at}: missing or circular reference`);
      resolving.add(name);
      const type = visit($defs[name], s.$ref);
      resolving.delete(name);
      return type;
    }
    if ("oneOf" in s) {
      only("oneOf");
      assert(Array.isArray(s.oneOf) && s.oneOf.length, at);
      const tags = new Set<string>();
      for (const [i, variant] of s.oneOf.entries()) {
        visit(variant, `${at}/oneOf/${i}`);
        assert(variant.type === "object" && variant.required.includes("type"), at);
        const tag = variant.properties.type.const;
        assert(typeof tag === "string" && !tags.has(tag), `${at}: expected distinct type tags`);
        tags.add(tag);
      }
      return "object";
    }
    switch (s.type) {
      case "object":
        only("type", "properties", "required", "additionalProperties");
        assert.equal(s.additionalProperties, false, at);
        assert(Array.isArray(s.required) && new Set(s.required).size === s.required.length, at);
        for (const key of s.required) assert(typeof key === "string" && Object.hasOwn(s.properties, key), at);
        for (const [key, child] of Object.entries(s.properties)) visit(child, at + "/" + key);
        break;
      case "array": {
        only("type", "items", "minItems", "maxItems", "uniqueItems");
        assert(Number.isSafeInteger(s.minItems) && Number.isSafeInteger(s.maxItems) && 0 <= s.minItems && s.minItems <= s.maxItems, at);
        assert(!("uniqueItems" in s) || typeof s.uniqueItems === "boolean", at);
        const item = visit(s.items, at + "/items");
        if (s.uniqueItems) assert(["string", "integer", "boolean"].includes(item), at);
        break;
      }
      case "integer":
        only("type", "minimum", "maximum");
        assert(Number.isSafeInteger(s.minimum) && Number.isSafeInteger(s.maximum) && s.minimum <= s.maximum, at);
        break;
      case "string":
        only("type", "const", "enum", "pattern", "maxLength");
        if ("const" in s) assert.equal(typeof s.const, "string", at);
        if ("enum" in s) assert(Array.isArray(s.enum) && s.enum.length && s.enum.every((v: unknown) => typeof v === "string"), at);
        if ("maxLength" in s) assert(Number.isSafeInteger(s.maxLength) && s.maxLength >= 0, at);
        if ("pattern" in s) {
          assert.equal(typeof s.pattern, "string", at);
          new RegExp(s.pattern, "u");
        }
        break;
      case "boolean": only("type"); break;
      default: assert.fail(at + ": unsupported schema type");
    }
    return s.type;
  }

  visit(root, "#");
  for (const [name, schema] of Object.entries($defs)) visit(schema, "#/$defs/" + name);
});
