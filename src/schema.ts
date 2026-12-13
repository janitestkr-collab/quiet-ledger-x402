// Deliberately bounded JSON Schema vocabulary for small, deterministic data products.
export type Schema =
  | { type: "string"; minLength?: number; maxLength?: number; const?: string; enum?: string[]; pattern?: string }
  | { type: "integer" | "number"; minimum?: number; maximum?: number }
  | { type: "boolean" }
  | { type: "array"; items: Schema; maxItems: number; minItems?: number; uniqueItems?: boolean }
  | { type: "object"; properties: Record<string, Schema>; required: string[]; additionalProperties: false };

export function object(properties: Record<string, Schema>, required = Object.keys(properties)): Schema {
  return { type: "object", properties, required, additionalProperties: false };
}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function matches(schema: Schema, value: unknown): boolean {
  switch (schema.type) {
    case "object":
      return record(value) && schema.required.every(key => Object.hasOwn(value, key)) &&
        Object.entries(value).every(([k, v]) => Object.hasOwn(schema.properties, k) && matches(schema.properties[k], v));
    case "array":
      return Array.isArray(value) && value.length >= (schema.minItems ?? 0) && value.length <= schema.maxItems &&
        (!schema.uniqueItems || new Set(value).size === value.length) && value.every(v => matches(schema.items, v));
    case "boolean":
      return typeof value === "boolean";
    case "string": {
      if (typeof value !== "string" || (schema.const !== undefined && schema.const !== value)) return false;
      if ((schema.enum && !schema.enum.includes(value)) || (schema.pattern && !new RegExp(schema.pattern).test(value))) return false;
      const length = Array.from(value).length;
      return length >= (schema.minLength ?? 0) && length <= (schema.maxLength ?? Infinity);
    }
    default:
      return typeof value === "number" && Number.isFinite(value) &&
        (schema.type !== "integer" || Number.isSafeInteger(value)) &&
        value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
  }
}
