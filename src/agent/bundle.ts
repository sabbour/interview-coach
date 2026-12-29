import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { validateJsonSchemaDefinition } from "./schema.ts";
import type {
  AgentBundle,
  AgentManifest,
  AgentOperation,
  AgentRole,
  AgentSkill,
  JsonSchema,
  OperationAssetRef,
  RoleId,
  SkillId,
} from "./types.ts";

const ROLE_IDS: readonly RoleId[] = ["interviewer", "coach"];
const SKILL_IDS: readonly SkillId[] = [
  "research",
  "prepare",
  "probe",
  "observe",
  "review",
];
const MAX_ASSET_BYTES = 128 * 1024;
const MAX_INSTRUCTIONS_LENGTH = 30_000;
const OPERATIONS: readonly AgentOperation[] = [
  "research",
  "prepare",
  "proposeProbe",
  "observe",
  "review",
];

const EXPECTED_OPERATIONS: Readonly<Record<AgentOperation, OperationAssetRef>> = {
  research: {
    roleId: "interviewer",
    skillId: "research",
    inputSchema: "research.input",
    outputSchema: "research.output",
  },
  prepare: {
    roleId: "interviewer",
    skillId: "prepare",
    inputSchema: "prepare.input",
    outputSchema: "prepare.output",
  },
  proposeProbe: {
    roleId: "interviewer",
    skillId: "probe",
    inputSchema: "probe.input",
    outputSchema: "probe.output",
  },
  observe: {
    roleId: "coach",
    skillId: "observe",
    inputSchema: "observe.input",
    outputSchema: "observe.output",
  },
  review: {
    roleId: "coach",
    skillId: "review",
    inputSchema: "review.input",
    outputSchema: "review.output",
  },
};

export class AgentBundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentBundleError";
  }
}

export function validateAgentManifest(value: unknown): AgentManifest {
  return parseManifest(value).manifest;
}

export function parseAgentRoleAsset(
  text: string,
  path: string,
  id: RoleId,
  legacyToolNames?: readonly string[],
): ReturnType<typeof parseMarkdownAsset> {
  const profile = parseMarkdownAsset(text, path, legacyToolNames);
  if (profile.name !== id) throw new AgentBundleError(`${path}: name must be '${id}'`);
  return profile;
}

export async function loadAgentBundle(directory: string): Promise<AgentBundle> {
  try {
    const root = resolve(directory);
    const rootInfo = await lstat(root);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
      throw new AgentBundleError("Agent asset folder must be a real directory");
    }

    const fileMap: Record<string, string> = {};
    const manifestText = await readAsset(root, "manifest.json");
    fileMap["manifest.json"] = manifestText;
    const parsedManifest = parseManifest(parseJson(manifestText, "manifest.json"));
    const { manifest, legacyToolPaths, legacyToolNames } = parsedManifest;

    const roles = {} as Record<RoleId, AgentRole>;
    for (const id of ROLE_IDS) {
      const path = manifest.roles[id];
      const text = await readAsset(root, path);
      fileMap[path] = text;
      const profile = parseAgentRoleAsset(text, path, id, legacyToolNames);
      roles[id] = {
        id,
        name: profile.name,
        description: profile.description,
        instructions: profile.instructions,
        roleVersion: await sha256(text),
      };
    }

    const skills = {} as Record<SkillId, AgentSkill>;
    for (const id of SKILL_IDS) {
      const path = manifest.skills[id];
      const text = await readAsset(root, path);
      fileMap[path] = text;
      const skill = parseMarkdownAsset(text, path);
      if (skill.name !== id) throw new AgentBundleError(`${path}: name must be '${id}'`);
      skills[id] = {
        id,
        name: skill.name,
        description: skill.description,
        instructions: skill.instructions,
        skillVersion: await sha256(text),
      };
    }

    const schemas: Record<string, JsonSchema> = {};
    for (const [name, path] of Object.entries(manifest.schemas)) {
      const text = await readAsset(root, path);
      fileMap[path] = text;
      const schema = parseJson(text, path);
      if (!isRecord(schema)) throw new AgentBundleError(`${path}: schema must be an object`);
      try {
        validateJsonSchemaDefinition(schema as JsonSchema);
      } catch (error) {
        throw new AgentBundleError(`${path}: ${messageOf(error)}`);
      }
      schemas[name] = schema as JsonSchema;
    }

    for (const path of Object.values(legacyToolPaths)) {
      fileMap[path] = await readAsset(root, path);
    }

    validateOperationSchemas(manifest, schemas);

    const bundleRevision = await hashFiles(fileMap);
    const promptVersions = {} as Record<AgentOperation, string>;
    const schemaVersions = {} as Record<AgentOperation, string>;
    for (const operation of OPERATIONS) {
      const reference = manifest.operations[operation];
      promptVersions[operation] = await sha256(
        `${roles[reference.roleId].instructions}\n${skills[reference.skillId].instructions}`,
      );
      schemaVersions[operation] = await sha256(
        `${JSON.stringify(schemas[reference.inputSchema])}\n${JSON.stringify(schemas[reference.outputSchema])}`,
      );
    }

    return deepFreeze({
      bundleVersion: manifest.bundleVersion,
      revision: bundleRevision,
      manifest,
      roles,
      skills,
      schemas,
      schemaVersions,
      promptVersions,
      files: fileMap,
    });
  } catch (error) {
    if (error instanceof AgentBundleError) throw error;
    throw new AgentBundleError(messageOf(error));
  }
}

async function readAsset(root: string, assetPath: string): Promise<string> {
  if (!isSafeAssetPath(assetPath)) {
    throw new AgentBundleError(`Unsafe asset path '${assetPath}'`);
  }

  const target = resolve(root, ...assetPath.split("/"));
  const relativePath = relative(root, target);
  if (!relativePath || relativePath.startsWith(`..${sep}`) || relativePath === "..") {
    throw new AgentBundleError(`Asset path escapes the bundle: '${assetPath}'`);
  }

  let current = root;
  const parts = assetPath.split("/");
  for (let index = 0; index < parts.length; index += 1) {
    current = resolve(current, parts[index]);
    const info = await lstat(current);
    if (info.isSymbolicLink()) {
      throw new AgentBundleError(`Symbolic links are not allowed in agent assets: '${assetPath}'`);
    }
    if (info.size > MAX_ASSET_BYTES) {
      throw new AgentBundleError(`Agent asset exceeds the size limit: '${assetPath}'`);
    }
    if (index < parts.length - 1 ? !info.isDirectory() : !info.isFile()) {
      throw new AgentBundleError(`Invalid asset path '${assetPath}'`);
    }
  }

  const resolvedTarget = await realpath(target);
  // Compare real paths: AppX redirection or a junction above the root changes the real path.
  const resolvedRelative = relative(await realpath(root), resolvedTarget);
  if (
    !resolvedRelative ||
    resolvedRelative.startsWith(`..${sep}`) ||
    resolvedRelative === ".."
  ) {
    throw new AgentBundleError(`Asset path escapes the bundle: '${assetPath}'`);
  }
  return readFile(resolvedTarget, "utf8");
}

function isSafeAssetPath(assetPath: string): boolean {
  return Boolean(
    assetPath &&
      !assetPath.includes("\\") &&
      !isAbsolute(assetPath) &&
      !assetPath.split("/").some((part) => part === "" || part === "." || part === ".."),
  );
}

function parseManifest(value: unknown): {
  manifest: AgentManifest;
  legacyToolPaths: Readonly<Record<string, string>>;
  legacyToolNames?: readonly string[];
} {
  if (!isRecord(value)) throw new AgentBundleError("manifest.json must contain an object");
  assertKeys(
    value,
    ["formatVersion", "bundleVersion", "roles", "skills", "schemas", "operations", "tools"],
    "manifest",
    ["formatVersion", "bundleVersion", "roles", "skills", "schemas", "operations"],
  );
  if (value.formatVersion !== 1) throw new AgentBundleError("Unsupported manifest formatVersion");
  const bundleVersion = requireString(value.bundleVersion, "manifest.bundleVersion");
  if (!isRecord(value.roles) || !isRecord(value.skills) || !isRecord(value.schemas) ||
      !isRecord(value.operations) || (value.tools !== undefined && !isRecord(value.tools))) {
    throw new AgentBundleError("manifest asset maps must be objects");
  }

  assertExactNames(value.roles, ROLE_IDS, "manifest.roles");
  assertExactNames(value.skills, SKILL_IDS, "manifest.skills");
  assertExactNames(value.schemas, [
    "research.input", "research.output", "prepare.input", "prepare.output",
    "probe.input", "probe.output", "observe.input", "observe.output",
    "review.input", "review.output",
  ], "manifest.schemas");
  assertExactNames(value.operations, OPERATIONS, "manifest.operations");

  const roles = stringPathMap(value.roles, ROLE_IDS, "manifest.roles");
  const skills = stringPathMap(value.skills, SKILL_IDS, "manifest.skills");
  const schemas = stringPathMap(value.schemas, Object.keys(value.schemas), "manifest.schemas");
  const legacyToolPaths = parseLegacyToolPaths(value.tools);
  const legacyToolNames = Object.keys(legacyToolPaths);
  const operations = {} as Record<AgentOperation, OperationAssetRef>;
  for (const operation of OPERATIONS) {
    const item = value.operations[operation];
    if (!isRecord(item)) throw new AgentBundleError(`manifest.operations.${operation} must be an object`);
    assertKeys(
      item,
      ["roleId", "skillId", "inputSchema", "outputSchema", "tools"],
      `operation ${operation}`,
      ["roleId", "skillId", "inputSchema", "outputSchema"],
    );
    if (item.tools !== undefined) parseLegacyToolNames(item.tools, `operation ${operation}.tools`, legacyToolNames);
    const expected = EXPECTED_OPERATIONS[operation];
    if (
      item.roleId !== expected.roleId ||
      item.skillId !== expected.skillId ||
      item.inputSchema !== expected.inputSchema ||
      item.outputSchema !== expected.outputSchema
    ) {
      throw new AgentBundleError(`Operation '${operation}' has an invalid role, schema, or skill`);
    }
    operations[operation] = {
      roleId: expected.roleId,
      skillId: expected.skillId,
      inputSchema: expected.inputSchema,
      outputSchema: expected.outputSchema,
    };
  }

  const allPaths = [
    ...Object.values(roles),
    ...Object.values(skills),
    ...Object.values(schemas),
    ...Object.values(legacyToolPaths),
  ];
  for (const assetPath of allPaths) {
    if (!isSafeAssetPath(assetPath)) {
      throw new AgentBundleError(`Unsafe asset path '${assetPath}'`);
    }
  }
  if (new Set(allPaths).size !== allPaths.length) {
    throw new AgentBundleError("Each manifest entry must reference a distinct asset file");
  }

  return {
    manifest: {
      formatVersion: 1,
      bundleVersion,
      roles,
      skills,
      schemas,
      operations,
    },
    legacyToolPaths,
    ...(value.tools !== undefined ? { legacyToolNames } : {}),
  };
}

function parseMarkdownAsset(
  text: string,
  path: string,
  legacyToolNames?: readonly string[],
): { name: string; description: string; instructions: string; tools?: readonly string[] } {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  if (lines[0] !== "---") throw new AgentBundleError(`${path}: missing opening frontmatter delimiter`);
  const end = lines.indexOf("---", 1);
  if (end < 0) throw new AgentBundleError(`${path}: missing closing frontmatter delimiter`);

  const fields: Record<string, string> = {};
  let tools: string[] | undefined;
  for (let index = 1; index < end; index += 1) {
    const line = lines[index];
    const simpleField = /^(name|description):\s*(.+)$/.exec(line);
    if (simpleField) {
      if (fields[simpleField[1]]) throw new AgentBundleError(`${path}: duplicate ${simpleField[1]} field`);
      fields[simpleField[1]] = simpleField[2].trim();
      continue;
    }
    if (line === "tools: []") {
      if (tools) throw new AgentBundleError(`${path}: duplicate tools field`);
      tools = [];
      continue;
    }
    if (line === "tools:") {
      if (tools) throw new AgentBundleError(`${path}: duplicate tools field`);
      if (legacyToolNames === undefined) {
        throw new AgentBundleError(`${path}: tools must be declared in manifest.json`);
      }
      tools = [];
      while (index + 1 < end && /^  - .+$/.test(lines[index + 1])) {
        const name = lines[++index].slice(4);
        if (!legacyToolNames.includes(name)) {
          throw new AgentBundleError(`${path}: unknown legacy tool '${name}'`);
        }
        if (tools.includes(name)) throw new AgentBundleError(`${path}: duplicate legacy tool '${name}'`);
        tools.push(name);
      }
      continue;
    }
    if (!line.trim()) continue;
    throw new AgentBundleError(`${path}: unsupported frontmatter syntax`);
  }

  if (tools !== undefined && legacyToolNames === undefined) {
    throw new AgentBundleError(`${path}: tools must be declared in manifest.json`);
  }
  if (tools !== undefined && !tools.every((name) => legacyToolNames!.includes(name))) {
    throw new AgentBundleError(`${path}: unknown legacy tool`);
  }
  if (Object.keys(fields).some((key) => key !== "name" && key !== "description")) {
    throw new AgentBundleError(`${path}: unsupported frontmatter field`);
  }
  const name = fields.name;
  const description = fields.description;
  if (!name || !description || description.length > 500) {
    throw new AgentBundleError(`${path}: name and a description of at most 500 characters are required`);
  }

  const instructions = lines.slice(end + 1).join("\n").trim();
  if (!instructions || instructions.length > MAX_INSTRUCTIONS_LENGTH) {
    throw new AgentBundleError(`${path}: instructions must be non-empty and at most 30000 characters`);
  }
  return {
    name,
    description,
    instructions,
    ...(tools ? { tools } : {}),
  };
}

function validateOperationSchemas(
  manifest: AgentManifest,
  schemas: Readonly<Record<string, JsonSchema>>,
): void {
  for (const operation of OPERATIONS) {
    const reference = manifest.operations[operation];
    if (!schemas[reference.inputSchema] || !schemas[reference.outputSchema]) {
      throw new AgentBundleError(`Operation '${operation}' references a missing schema`);
    }
  }
}

function stringPathMap<T extends string>(
  value: Record<string, unknown>,
  names: readonly T[],
  label: string,
): Record<T, string> {
  const result = {} as Record<T, string>;
  for (const name of names) {
    result[name] = requireString(value[name], `${label}.${name}`);
  }
  return result;
}

function parseLegacyToolPaths(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new AgentBundleError("manifest.tools must be an object");
  const paths: Record<string, string> = {};
  for (const [name, rawPath] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(name)) {
      throw new AgentBundleError(`manifest.tools has an invalid legacy tool name '${name}'`);
    }
    const assetPath = requireString(rawPath, `manifest.tools.${name}`);
    if (!isSafeAssetPath(assetPath)) {
      throw new AgentBundleError(`Unsafe asset path '${assetPath}'`);
    }
    paths[name] = assetPath;
  }
  return paths;
}

function parseLegacyToolNames(value: unknown, label: string, declaredNames: readonly string[]): string[] {
  if (!Array.isArray(value)) throw new AgentBundleError(`${label} must be an array`);
  const names: string[] = [];
  for (const name of value) {
    if (typeof name !== "string" || !declaredNames.includes(name)) {
      throw new AgentBundleError(`${label} contains an undeclared legacy tool`);
    }
    if (names.includes(name)) throw new AgentBundleError(`${label} contains a duplicate legacy tool`);
    names.push(name);
  }
  return names;
}

function assertExactNames(value: Record<string, unknown>, names: readonly string[], label: string): void {
  if (!sameStringSet(Object.keys(value), names)) {
    throw new AgentBundleError(`${label} must contain exactly: ${names.join(", ")}`);
  }
}

function assertKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  label: string,
  requiredKeys = keys,
): void {
  if (Object.keys(value).some((key) => !keys.includes(key)) ||
      requiredKeys.some((key) => !Object.hasOwn(value, key))) {
    throw new AgentBundleError(`${label} has missing or unsupported fields`);
  }
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new AgentBundleError(`${label} must be a non-empty string`);
  }
  return value;
}

function parseJson(text: string, path: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new AgentBundleError(`${path}: invalid JSON`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && new Set(left).size === left.length &&
    right.every((item) => left.includes(item));
}

async function hashFiles(files: Readonly<Record<string, string>>): Promise<string> {
  const content = Object.entries(files)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([path, text]) => `${path}\0${text}`)
    .join("\0");
  return sha256(content);
}

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
