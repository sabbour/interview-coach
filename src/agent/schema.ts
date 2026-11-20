import type { JsonSchema } from "./types.ts";

type JsonRecord = Record<string, unknown>;

const SCHEMA_KEYS = new Set([
  "$ref",
  "additionalProperties",
  "anyOf",
  "const",
  "definitions",
  "enum",
  "items",
  "maxItems",
  "maxLength",
  "maximum",
  "minItems",
  "minLength",
  "minimum",
  "properties",
  "required",
  "type",
]);

export function validateJsonSchemaDefinition(schema: JsonSchema): void {
  const root = asRecord(schema);
  if (!root) throw new Error("Schema must be an object");
  validateSchemaNode(root, root, "$");
  assertAcyclicReferences(root, root, []);
}

function validateSchemaNode(
  node: JsonRecord,
  root: JsonRecord,
  path: string,
  depth = 0,
): void {
  if (depth > 32) throw new Error(`${path}: schema nesting exceeds the limit`);
  if (Object.keys(node).length === 0) throw new Error(`${path}: schema cannot be empty`);
  for (const key of Object.keys(node)) {
    if (!SCHEMA_KEYS.has(key)) throw new Error(`${path}: unsupported schema keyword '${key}'`);
  }

  if (node.$ref !== undefined) {
    if (typeof node.$ref !== "string" || !/^#\/definitions\/[A-Za-z0-9_-]+$/.test(node.$ref)) {
      throw new Error(`${path}: only local #/definitions references are supported`);
    }
    const definitions = asRecord(root.definitions);
    const name = node.$ref.slice("#/definitions/".length);
    if (!definitions || !definitions[name]) throw new Error(`${path}: unresolved reference '${node.$ref}'`);
  }

  const types = node.type === undefined ? [] : Array.isArray(node.type) ? node.type : [node.type];
  if (
    types.some(
      (type) =>
        !["object", "array", "string", "boolean", "integer", "null"].includes(
          String(type),
        ),
    ) ||
    (Array.isArray(node.type) && new Set(types).size !== types.length)
  ) {
    throw new Error(`${path}: unsupported or duplicate schema type`);
  }

  for (const keyword of ["minLength", "maxLength", "minItems", "maxItems"] as const) {
    const value = node[keyword];
    if (value !== undefined && (!Number.isInteger(value) || Number(value) < 0)) {
      throw new Error(`${path}: '${keyword}' must be a non-negative integer`);
    }
    if (
      (node.minLength !== undefined &&
        node.maxLength !== undefined &&
        Number(node.minLength) > Number(node.maxLength)) ||
      (node.minItems !== undefined &&
        node.maxItems !== undefined &&
        Number(node.minItems) > Number(node.maxItems))
    ) {
      throw new Error(`${path}: a minimum exceeds its maximum`);
    }
  }
  for (const keyword of ["minimum", "maximum"] as const) {
    const value = node[keyword];
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
      throw new Error(`${path}: '${keyword}' must be a finite number`);
    }
  }
  if (
    node.minimum !== undefined &&
    node.maximum !== undefined &&
    Number(node.minimum) > Number(node.maximum)
  ) {
    throw new Error(`${path}: minimum exceeds maximum`);
  }

  if (node.enum !== undefined && (!Array.isArray(node.enum) || node.enum.length === 0)) {
    throw new Error(`${path}: enum must be a non-empty array`);
  }
  if (node.required !== undefined) {
    if (
      !Array.isArray(node.required) ||
      node.required.some((name) => typeof name !== "string") ||
      new Set(node.required).size !== node.required.length
    ) {
      throw new Error(`${path}: required must contain unique property names`);
    }
  }

  const properties = node.properties;
  if (properties !== undefined) {
    if (!types.includes("object")) throw new Error(`${path}: properties require an object type`);
    const propertyRecord = asRecord(properties);
    if (!propertyRecord) throw new Error(`${path}: properties must be an object`);
    for (const [name, propertySchema] of Object.entries(propertyRecord)) {
      const child = asRecord(propertySchema);
      if (!child) throw new Error(`${path}.properties.${name}: must be a schema object`);
      validateSchemaNode(child, root, `${path}.properties.${name}`, depth + 1);
    }
  }
  if (node.items !== undefined) {
    if (!types.includes("array")) throw new Error(`${path}: items require an array type`);
    const items = asRecord(node.items);
    if (!items) throw new Error(`${path}: items must be a schema object`);
    validateSchemaNode(items, root, `${path}.items`, depth + 1);
  }
  if (types.includes("object")) {
    if (!asRecord(node.properties)) throw new Error(`${path}: object schemas need properties`);
    if (typeof node.additionalProperties !== "boolean") {
      throw new Error(`${path}: object schemas need a boolean additionalProperties value`);
    }
    if (Array.isArray(node.required)) {
      const propertiesRecord = asRecord(node.properties) ?? {};
      if (node.required.some((name) => !Object.hasOwn(propertiesRecord, String(name)))) {
        throw new Error(`${path}: required names must be declared in properties`);
      }
    }
  }
  if (types.includes("array") && !asRecord(node.items)) {
    throw new Error(`${path}: array schemas need items`);
  }
  if (
    (node.minLength !== undefined || node.maxLength !== undefined) &&
    !types.includes("string")
  ) {
    throw new Error(`${path}: string length bounds require a string type`);
  }
  if (
    (node.minItems !== undefined || node.maxItems !== undefined) &&
    !types.includes("array")
  ) {
    throw new Error(`${path}: item bounds require an array type`);
  }
  if (
    (node.minimum !== undefined || node.maximum !== undefined) &&
    !types.includes("integer")
  ) {
    throw new Error(`${path}: numeric bounds require an integer type`);
  }

  if (node.anyOf !== undefined) {
    if (!Array.isArray(node.anyOf) || node.anyOf.length < 2) {
      throw new Error(`${path}: anyOf needs at least two schemas`);
    }
    node.anyOf.forEach((choice, index) => {
      const child = asRecord(choice);
      if (!child) throw new Error(`${path}.anyOf[${index}]: must be a schema object`);
      validateSchemaNode(child, root, `${path}.anyOf[${index}]`, depth + 1);
    });
  }

  const definitions = node.definitions;
  if (definitions !== undefined) {
    const definitionRecord = asRecord(definitions);
    if (!definitionRecord) throw new Error(`${path}: definitions must be an object`);
    for (const [name, definition] of Object.entries(definitionRecord)) {
      const child = asRecord(definition);
      if (!child) throw new Error(`${path}.definitions.${name}: must be a schema object`);
      validateSchemaNode(child, root, `${path}.definitions.${name}`, depth + 1);
    }
  }
}

function assertAcyclicReferences(
  node: JsonRecord,
  root: JsonRecord,
  active: readonly string[],
  depth = 0,
): void {
  if (depth > 32) throw new Error("Schema nesting exceeds the limit");
  if (typeof node.$ref === "string") {
    const name = node.$ref.slice("#/definitions/".length);
    if (active.includes(name)) throw new Error(`Recursive schema reference '${node.$ref}' is not supported`);
    const definition = asRecord(asRecord(root.definitions)?.[name]);
    if (!definition) throw new Error(`Unresolved schema reference '${node.$ref}'`);
    assertAcyclicReferences(definition, root, [...active, name], depth + 1);
  }

  for (const child of Object.values(asRecord(node.properties) ?? {})) {
    const schema = asRecord(child);
    if (schema) assertAcyclicReferences(schema, root, active, depth + 1);
  }
  const items = asRecord(node.items);
  if (items) assertAcyclicReferences(items, root, active, depth + 1);
  if (Array.isArray(node.anyOf)) {
    for (const child of node.anyOf) {
      const schema = asRecord(child);
      if (schema) assertAcyclicReferences(schema, root, active, depth + 1);
    }
  }
  for (const child of Object.values(asRecord(node.definitions) ?? {})) {
    const schema = asRecord(child);
    if (schema) assertAcyclicReferences(schema, root, active, depth + 1);
  }
}

export function resolveJsonSchema(schema: JsonSchema): JsonSchema {
  const root = asRecord(schema);
  if (!root) throw new Error("Schema must be an object");
  return expandNode(root, root) as JsonSchema;
}

function expandNode(node: JsonRecord, root: JsonRecord): unknown {
  if (typeof node.$ref === "string") {
    const name = node.$ref.slice("#/definitions/".length);
    const definition = asRecord(asRecord(root.definitions)?.[name]);
    if (!definition) throw new Error(`Unresolved schema reference '${node.$ref}'`);
    return expandNode(definition, root);
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "definitions") continue;
    if (key === "properties") {
      const entries = asRecord(value);
      if (!entries) continue;
      result[key] = Object.fromEntries(
        Object.entries(entries).map(([name, child]) => [
          name,
          expandNode(child as JsonRecord, root),
        ]),
      );
    } else if (key === "items") {
      result[key] = expandNode(value as JsonRecord, root);
    } else if (key === "anyOf") {
      result[key] = (value as unknown[]).map((child) =>
        expandNode(child as JsonRecord, root),
      );
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function validateJsonValue(
  value: unknown,
  schema: JsonSchema,
  path = "$",
): string | undefined {
  const root = asRecord(schema);
  if (!root) return `${path}: schema must be an object`;
  return validateValue(value, root, root, path);
}

function validateValue(
  value: unknown,
  schema: JsonRecord,
  root: JsonRecord,
  path: string,
): string | undefined {
  if (typeof schema.$ref === "string") {
    const name = schema.$ref.slice("#/definitions/".length);
    const definition = asRecord(asRecord(root.definitions)?.[name]);
    return definition
      ? validateValue(value, definition, root, path)
      : `${path}: unresolved schema reference`;
  }

  if (schema.anyOf !== undefined) {
    const choices = schema.anyOf as unknown[];
    if (
      !choices.some((choice) => {
        const candidate = asRecord(choice);
        return candidate && !validateValue(value, candidate, root, path);
      })
    ) {
      return `${path}: does not match any allowed shape`;
    }
  }
  if (schema.const !== undefined && !sameJson(value, schema.const)) {
    return `${path}: must equal the required constant`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => sameJson(value, entry))) {
    return `${path}: is not an allowed value`;
  }

  const types = schema.type === undefined
    ? []
    : Array.isArray(schema.type)
      ? schema.type
      : [schema.type];
  if (types.length && !types.some((type) => matchesType(value, type))) {
    return `${path}: has the wrong type`;
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < Number(schema.minLength)) {
      return `${path}: is shorter than minLength`;
    }
    if (schema.maxLength !== undefined && value.length > Number(schema.maxLength)) {
      return `${path}: is longer than maxLength`;
    }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < Number(schema.minimum)) {
      return `${path}: is less than minimum`;
    }
    if (schema.maximum !== undefined && value > Number(schema.maximum)) {
      return `${path}: is greater than maximum`;
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < Number(schema.minItems)) {
      return `${path}: has fewer than minItems`;
    }
    if (schema.maxItems !== undefined && value.length > Number(schema.maxItems)) {
      return `${path}: has more than maxItems`;
    }
    const itemSchema = asRecord(schema.items);
    if (itemSchema) {
      for (let index = 0; index < value.length; index += 1) {
        const issue = validateValue(value[index], itemSchema, root, `${path}[${index}]`);
        if (issue) return issue;
      }
    }
  }
  if (isRecord(value) && schema.properties) {
    const properties = asRecord(schema.properties) ?? {};
    for (const name of (schema.required as string[] | undefined) ?? []) {
      if (!Object.hasOwn(value, name)) return `${path}.${name}: is required`;
    }
    for (const [name, propertyValue] of Object.entries(value)) {
      const propertySchema = asRecord(properties[name]);
      if (!propertySchema) {
        if (schema.additionalProperties === false) {
          return `${path}.${name}: is not allowed`;
        }
        continue;
      }
      const issue = validateValue(propertyValue, propertySchema, root, `${path}.${name}`);
      if (issue) return issue;
    }
  }
  return undefined;
}

function matchesType(value: unknown, type: unknown): boolean {
  switch (type) {
    case "object":
      return isRecord(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return Number.isInteger(value);
    case "null":
      return value === null;
    default:
      return false;
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): JsonRecord | undefined {
  return isRecord(value) ? value : undefined;
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
