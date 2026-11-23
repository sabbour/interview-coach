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
  ToolFunctionDeclaration,
  ToolId,
} from "./types.ts";

const ROLE_IDS: readonly RoleId[] = ["interviewer", "coach"];
const SKILL_IDS: readonly SkillId[] = [
  "research",
  "prepare",
  "probe",
  "observe",
  "review",
];
const TOOL_IDS: readonly ToolId[] = ["public-discovery", "public-reader"];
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
    tools: ["public-discovery", "public-reader"],
  },
  prepare: {
    roleId: "interviewer",
    skillId: "prepare",
    inputSchema: "prepare.input",
    outputSchema: "prepare.output",
    tools: [],
  },
  proposeProbe: {
    roleId: "interviewer",
    skillId: "probe",
    inputSchema: "probe.input",
    outputSchema: "probe.output",
    tools: [],
  },
  observe: {
    roleId: "coach",
    skillId: "observe",
    inputSchema: "observe.input",
    outputSchema: "observe.output",
    tools: [],
  },
  review: {
    roleId: "coach",
    skillId: "review",
    inputSchema: "review.input",
    outputSchema: "review.output",
    tools: [],
  },
};

const TOOL_NAMES: Readonly<Record<ToolId, string>> = {
  "public-discovery": "public_discovery",
  "public-reader": "public_reader",
};

export class AgentBundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentBundleError";
  }
}

export function validateAgentManifest(value: unknown): AgentManifest {
  return parseManifest(value);
}

export function parseAgentRoleAsset(
  text: string,
  path: string,
  id: RoleId,
): ReturnType<typeof parseMarkdownAsset> {
  const profile = parseMarkdownAsset(text, path, true);
  if (profile.name !== id) throw new AgentBundleError(`${path}: name must be '${id}'`);
  const tools = profile.tools ?? [];
  if (id === "coach" && tools.length !== 0) {
    throw new AgentBundleError("Coach profile cannot declare tools");
  }
  if (id === "interviewer" && !sameStringSet(tools, TOOL_IDS)) {
    throw new AgentBundleError("Interviewer profile must declare only public discovery and reader");
  }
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
    const manifest = parseManifest(parseJson(manifestText, "manifest.json"));

    const roles = {} as Record<RoleId, AgentRole>;
    for (const id of ROLE_IDS) {
      const path = manifest.roles[id];
      const text = await readAsset(root, path);
      fileMap[path] = text;
      const profile = parseAgentRoleAsset(text, path, id);
      const tools = profile.tools ?? [];
      roles[id] = {
        id,
        name: profile.name,
        description: profile.description,
        tools,
        instructions: profile.instructions,
        roleVersion: await sha256(text),
      };
    }

    const skills = {} as Record<SkillId, AgentSkill>;
    for (const id of SKILL_IDS) {
      const path = manifest.skills[id];
      const text = await readAsset(root, path);
      fileMap[path] = text;
      const skill = parseMarkdownAsset(text, path, false);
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

    const tools = {} as Record<ToolId, ToolFunctionDeclaration>;
    for (const id of TOOL_IDS) {
      const path = manifest.tools[id];
      const text = await readAsset(root, path);
      fileMap[path] = text;
      const declaration = parseJson(text, path);
      tools[id] = parseTool(id, declaration, path);
    }
    validateHostToolDeclarations(tools);
    validateOperationPermissions(manifest, roles, schemas, tools);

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
      tools,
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
  const resolvedRelative = relative(root, resolvedTarget);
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

function parseManifest(value: unknown): AgentManifest {
  if (!isRecord(value)) throw new AgentBundleError("manifest.json must contain an object");
  assertKeys(
    value,
    ["formatVersion", "bundleVersion", "roles", "skills", "schemas", "tools", "operations"],
    "manifest",
  );
  if (value.formatVersion !== 1) throw new AgentBundleError("Unsupported manifest formatVersion");
  const bundleVersion = requireString(value.bundleVersion, "manifest.bundleVersion");
  if (!isRecord(value.roles) || !isRecord(value.skills) || !isRecord(value.schemas) ||
      !isRecord(value.tools) || !isRecord(value.operations)) {
    throw new AgentBundleError("manifest asset maps must be objects");
  }

  assertExactNames(value.roles, ROLE_IDS, "manifest.roles");
  assertExactNames(value.skills, SKILL_IDS, "manifest.skills");
  assertExactNames(value.tools, TOOL_IDS, "manifest.tools");
  assertExactNames(value.schemas, [
    "research.input", "research.output", "prepare.input", "prepare.output",
    "probe.input", "probe.output", "observe.input", "observe.output",
    "review.input", "review.output",
  ], "manifest.schemas");
  assertExactNames(value.operations, OPERATIONS, "manifest.operations");

  const roles = stringPathMap(value.roles, ROLE_IDS, "manifest.roles");
  const skills = stringPathMap(value.skills, SKILL_IDS, "manifest.skills");
  const schemas = stringPathMap(value.schemas, Object.keys(value.schemas), "manifest.schemas");
  const toolPaths = stringPathMap(value.tools, TOOL_IDS, "manifest.tools");
  const operations = {} as Record<AgentOperation, OperationAssetRef>;
  for (const operation of OPERATIONS) {
    const item = value.operations[operation];
    if (!isRecord(item)) throw new AgentBundleError(`manifest.operations.${operation} must be an object`);
    assertKeys(item, ["roleId", "skillId", "inputSchema", "outputSchema", "tools"], `operation ${operation}`);
    const expected = EXPECTED_OPERATIONS[operation];
    const tools = parseToolIdArray(item.tools, `operation ${operation}.tools`);
    if (
      item.roleId !== expected.roleId ||
      item.skillId !== expected.skillId ||
      item.inputSchema !== expected.inputSchema ||
      item.outputSchema !== expected.outputSchema ||
      !sameStringSet(tools, expected.tools)
    ) {
      throw new AgentBundleError(`Operation '${operation}' has an invalid role, schema, skill, or tool permission`);
    }
    operations[operation] = {
      roleId: expected.roleId,
      skillId: expected.skillId,
      inputSchema: expected.inputSchema,
      outputSchema: expected.outputSchema,
      tools,
    };
  }

  const allPaths = [
    ...Object.values(roles),
    ...Object.values(skills),
    ...Object.values(schemas),
    ...Object.values(toolPaths),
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
    formatVersion: 1,
    bundleVersion,
    roles,
    skills,
    schemas,
    tools: toolPaths,
    operations,
  };
}

function parseMarkdownAsset(
  text: string,
  path: string,
  isRole: boolean,
): { name: string; description: string; instructions: string; tools?: readonly ToolId[] } {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  if (lines[0] !== "---") throw new AgentBundleError(`${path}: missing opening frontmatter delimiter`);
  const end = lines.indexOf("---", 1);
  if (end < 0) throw new AgentBundleError(`${path}: missing closing frontmatter delimiter`);

  const fields: Record<string, string> = {};
  let tools: ToolId[] | undefined;
  for (let index = 1; index < end; index += 1) {
    const line = lines[index];
    const simpleField = /^(name|description):\s*(.+)$/.exec(line);
    if (simpleField) {
      if (fields[simpleField[1]]) throw new AgentBundleError(`${path}: duplicate ${simpleField[1]} field`);
      fields[simpleField[1]] = simpleField[2].trim();
      continue;
    }
    if (isRole && line === "tools: []") {
      if (tools) throw new AgentBundleError(`${path}: duplicate tools field`);
      tools = [];
      continue;
    }
    if (isRole && line === "tools:") {
      if (tools) throw new AgentBundleError(`${path}: duplicate tools field`);
      tools = [];
      while (index + 1 < end && /^  - .+$/.test(lines[index + 1])) {
        const toolName = lines[++index].slice(4);
        if (!TOOL_IDS.includes(toolName as ToolId)) {
          throw new AgentBundleError(`${path}: unknown tool '${toolName}'`);
        }
        tools.push(toolName as ToolId);
      }
      continue;
    }
    if (!line.trim()) continue;
    throw new AgentBundleError(`${path}: unsupported frontmatter syntax`);
  }

  if (Object.keys(fields).some((key) => key !== "name" && key !== "description")) {
    throw new AgentBundleError(`${path}: unsupported frontmatter field`);
  }
  if (isRole && !tools) throw new AgentBundleError(`${path}: role frontmatter needs a tools list`);
  if (!isRole && tools) throw new AgentBundleError(`${path}: skill frontmatter cannot declare tools`);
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
    ...(isRole ? { tools } : {}),
  };
}

function parseTool(id: ToolId, value: unknown, path: string): ToolFunctionDeclaration {
  if (!isRecord(value)) throw new AgentBundleError(`${path}: tool declaration must be an object`);
  assertKeys(value, ["type", "name", "description", "parameters"], path);
  if (value.type !== "function" || value.name !== TOOL_NAMES[id]) {
    throw new AgentBundleError(`${path}: invalid function name or type`);
  }
  if (typeof value.description !== "string" || !value.description.trim()) {
    throw new AgentBundleError(`${path}: tool description is required`);
  }
  if (!isRecord(value.parameters)) throw new AgentBundleError(`${path}: parameters must be a schema`);
  try {
    validateJsonSchemaDefinition(value.parameters as JsonSchema);
  } catch (error) {
    throw new AgentBundleError(`${path}: ${messageOf(error)}`);
  }
  return {
    type: "function",
    name: TOOL_NAMES[id],
    description: value.description,
    parameters: value.parameters as JsonSchema,
  };
}

export function validateHostToolDeclarations(
  tools: Readonly<Record<ToolId, ToolFunctionDeclaration>>,
): void {
  const discovery = exactToolProperties(
    tools["public-discovery"].parameters,
    ["publicContext", "approvedDomains", "maxResults"],
    "public-discovery",
  );
  const publicContext = exactObjectProperties(
    discovery.publicContext,
    ["company", "role"],
    "public-discovery.publicContext",
  );
  expectString(publicContext.company, 1, 200, "public-discovery.company");
  expectString(publicContext.role, 1, 200, "public-discovery.role");
  const approvedDomains = asRecord(discovery.approvedDomains);
  const minDomains = approvedDomains?.minItems === 0 ? 0 : 1;
  expectArrayOfStrings(discovery.approvedDomains, minDomains, 20, 1, 253, "public-discovery.approvedDomains");
  expectInteger(discovery.maxResults, 1, 10, "public-discovery.maxResults");

  const reader = exactToolProperties(
    tools["public-reader"].parameters,
    ["links", "maxPages", "maxTotalCharacters"],
    "public-reader",
  );
  const links = expectArray(reader.links, 1, 10, "public-reader.links");
  const link = exactObjectProperties(links.items, ["url"], "public-reader.links[]");
  expectString(link.url, 1, 2048, "public-reader.links[].url");
  expectInteger(reader.maxPages, 1, 10, "public-reader.maxPages");
  expectInteger(reader.maxTotalCharacters, 1, 50_000, "public-reader.maxTotalCharacters");
}

function exactToolProperties(
  schema: JsonSchema,
  names: readonly string[],
  label: string,
): Record<string, unknown> {
  const value = schema as Record<string, unknown>;
  if (
    value.type !== "object" ||
    value.additionalProperties !== false ||
    !isRecord(value.properties) ||
    !sameStringSet(Object.keys(value.properties), names) ||
    !Array.isArray(value.required) ||
    !sameStringSet(value.required as string[], names)
  ) {
    throw new AgentBundleError(`Tool '${label}' does not match its exact host adapter contract`);
  }
  return value.properties;
}

function exactObjectProperties(
  schema: unknown,
  names: readonly string[],
  label: string,
): Record<string, unknown> {
  const value = asRecord(schema);
  if (
    !value ||
    value.type !== "object" ||
    value.additionalProperties !== false ||
    !isRecord(value.properties) ||
    !sameStringSet(Object.keys(value.properties), names) ||
    !Array.isArray(value.required) ||
    !sameStringSet(value.required as string[], names)
  ) {
    throw new AgentBundleError(`${label} does not match its exact object contract`);
  }
  return value.properties;
}

function expectString(
  schema: unknown,
  minLength: number,
  maxLength: number,
  label: string,
): void {
  const value = asRecord(schema);
  if (
    !value ||
    value.type !== "string" ||
    value.minLength !== minLength ||
    value.maxLength !== maxLength
  ) {
    throw new AgentBundleError(`${label} must match its bounded string contract`);
  }
}

function expectArray(
  schema: unknown,
  minItems: number,
  maxItems: number,
  label: string,
): Record<string, unknown> {
  const value = asRecord(schema);
  if (
    !value ||
    value.type !== "array" ||
    value.minItems !== minItems ||
    value.maxItems !== maxItems ||
    !isRecord(value.items)
  ) {
    throw new AgentBundleError(`${label} must match its bounded array contract`);
  }
  return value;
}

function expectArrayOfStrings(
  schema: unknown,
  minItems: number,
  maxItems: number,
  minLength: number,
  maxLength: number,
  label: string,
): void {
  const array = expectArray(schema, minItems, maxItems, label);
  expectString(array.items, minLength, maxLength, `${label}[]`);
}

function expectInteger(
  schema: unknown,
  minimum: number,
  maximum: number,
  label: string,
): void {
  const value = asRecord(schema);
  if (
    !value ||
    value.type !== "integer" ||
    value.minimum !== minimum ||
    value.maximum !== maximum
  ) {
    throw new AgentBundleError(`${label} must match its bounded integer contract`);
  }
}

function validateOperationPermissions(
  manifest: AgentManifest,
  roles: Readonly<Record<RoleId, AgentRole>>,
  schemas: Readonly<Record<string, JsonSchema>>,
  tools: Readonly<Record<ToolId, ToolFunctionDeclaration>>,
): void {
  for (const operation of OPERATIONS) {
    const reference = manifest.operations[operation];
    if (!schemas[reference.inputSchema] || !schemas[reference.outputSchema]) {
      throw new AgentBundleError(`Operation '${operation}' references a missing schema`);
    }
    for (const id of reference.tools) {
      if (!tools[id]) throw new AgentBundleError(`Operation '${operation}' names an unknown tool`);
    }
    if (operation !== "research" && reference.tools.length) {
      throw new AgentBundleError(`Only interviewer.research can use host tools`);
    }
    if (reference.roleId === "coach" && roles.coach.tools.length) {
      throw new AgentBundleError("Coach profile cannot declare tools");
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

function parseToolIdArray(value: unknown, label: string): readonly ToolId[] {
  if (!Array.isArray(value)) throw new AgentBundleError(`${label} must be an array`);
  const result = value.map((item) => {
    if (typeof item !== "string" || !TOOL_IDS.includes(item as ToolId)) {
      throw new AgentBundleError(`${label} contains an unknown tool`);
    }
    return item as ToolId;
  });
  if (new Set(result).size !== result.length) throw new AgentBundleError(`${label} contains duplicate tools`);
  return result;
}

function assertExactNames(value: Record<string, unknown>, names: readonly string[], label: string): void {
  if (!sameStringSet(Object.keys(value), names)) {
    throw new AgentBundleError(`${label} must contain exactly: ${names.join(", ")}`);
  }
}

function assertKeys(value: Record<string, unknown>, keys: readonly string[], label: string): void {
  if (Object.keys(value).some((key) => !keys.includes(key)) ||
      keys.some((key) => !Object.hasOwn(value, key))) {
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
