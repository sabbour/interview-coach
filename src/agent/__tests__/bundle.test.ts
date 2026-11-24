import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  AgentBundleError,
  loadAgentBundle,
} from "../index.ts";
import {
  parseAgentRoleAsset,
  validateAgentManifest,
} from "../bundle.ts";
import { validateJsonSchemaDefinition } from "../schema.ts";
import type { AgentManifest } from "../types.ts";

const assets = fileURLToPath(new URL("../../../agent-assets", import.meta.url));

test("rejects escaping paths and mismatched operation permissions in manifests", async () => {
  const bundle = await loadAgentBundle(assets);
  const manifest = JSON.parse(bundle.files["manifest.json"]) as AgentManifest;

  assert.throws(
    () =>
      validateAgentManifest({
        ...manifest,
        roles: { ...manifest.roles, interviewer: "../interviewer.agent.md" },
      }),
    AgentBundleError,
  );
  assert.throws(
    () =>
      validateAgentManifest({
        ...manifest,
        operations: {
          ...manifest.operations,
          observe: { ...manifest.operations.observe, tools: ["shell"] },
        },
      }),
    /undeclared legacy tool/,
  );
  assert.throws(
    () =>
      validateAgentManifest({
        ...manifest,
        operations: {
          ...manifest.operations,
          proposeProbe: { ...manifest.operations.proposeProbe, roleId: "coach" },
        },
      }),
    /invalid role, schema, or skill/,
  );
});

test("rejects unsupported, malformed, and unauthorized role frontmatter", () => {
  assert.throws(
    () =>
      parseAgentRoleAsset(
        [
          "---",
          "name: coach",
          "description: Coach",
          "tools:",
          "  - shell",
          "---",
          "Coach instructions.",
        ].join("\n"),
        "agents/coach.agent.md",
        "coach",
      ),
    /tools must be declared in manifest.json/,
  );
  assert.throws(
    () =>
      parseAgentRoleAsset(
        "---\nname: interviewer\ndescription: Interviewer\nmodel: extra\n---\nBody",
        "agents/interviewer.agent.md",
        "interviewer",
      ),
    /unsupported frontmatter syntax/,
  );
  assert.throws(
    () =>
      parseAgentRoleAsset(
        "---\nname: interviewer\ndescription: Interviewer\ntools:\n  - shell\n---\nBody",
        "agents/interviewer.agent.md",
        "interviewer",
        ["legacy-reader"],
      ),
    /unknown legacy tool/,
  );

  assert.equal(
    parseAgentRoleAsset(
      "---\nname: interviewer\ndescription: Interviewer\ntools:\n  - legacy-reader\n---\nBody",
      "agents/interviewer.agent.md",
      "interviewer",
      ["legacy-reader"],
    ).tools?.[0],
    "legacy-reader",
  );
});

test("rejects unresolved or unsupported schema references before inference", () => {
  assert.throws(
    () =>
      validateJsonSchemaDefinition({
        type: "object",
        properties: { value: { $ref: "#/definitions/notThere" } },
        required: ["value"],
        additionalProperties: false,
        definitions: {},
      }),
    /unresolved reference/,
  );
  assert.throws(
    () =>
      validateJsonSchemaDefinition({
        type: "object",
        properties: { value: { type: "string", pattern: ".*" } },
        required: ["value"],
        additionalProperties: false,
      }),
    /unsupported schema keyword/,
  );
  assert.throws(
    () =>
      validateJsonSchemaDefinition({
        type: "object",
        properties: { value: { $ref: "#/definitions/node" } },
        required: ["value"],
        additionalProperties: false,
        definitions: {
          node: {
            type: "object",
            properties: { child: { $ref: "#/definitions/node" } },
            required: ["child"],
            additionalProperties: false,
          },
        },
      }),
    /Recursive schema reference/,
  );
});

test("validates the full asset set and hashes every referenced file", async () => {
  const bundle = await loadAgentBundle(assets);
  assert.equal(Object.keys(bundle.files).length, 1 + 2 + 5 + 10);
  assert.equal(bundle.manifest.bundleVersion, "1.0.0");
  assert.equal("tools" in bundle.manifest, false);
  assert.equal(bundle.manifest.operations.research.roleId, "interviewer");
  assert.equal(bundle.manifest.operations.review.skillId, "review");
});

test("ignores declared legacy tools while retaining their files in the bundle hash", async () => {
  const root = path.resolve("desktop", `.test-legacy-bundle-${randomUUID()}`);
  await cp(assets, root, { recursive: true });
  try {
    const manifestPath = path.join(root, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      tools?: Record<string, string>;
      operations: Record<string, Record<string, unknown>>;
    };
    const toolName = "legacy-reader";
    const toolPath = "tools/legacy-reader.json";
    manifest.tools = { [toolName]: toolPath };
    for (const operation of Object.values(manifest.operations)) operation.tools = [];
    manifest.operations.research.tools = [toolName];
    await writeFile(manifestPath, JSON.stringify(manifest), "utf8");

    for (const [roleId, tools] of [["interviewer", [toolName]], ["coach", []]] as const) {
      const rolePath = path.join(root, "agents", `${roleId}.agent.md`);
      const lines = (await readFile(rolePath, "utf8")).split(/\r?\n/);
      const end = lines.indexOf("---", 1);
      lines.splice(end, 0, ...(tools.length ? ["tools:", ...tools.map((name) => `  - ${name}`)] : ["tools: []"]));
      await writeFile(rolePath, lines.join("\n"), "utf8");
    }

    const toolContents = '{"ignored":true}';
    await mkdir(path.dirname(path.join(root, toolPath)), { recursive: true });
    await writeFile(path.join(root, toolPath), toolContents, "utf8");
    const bundle = await loadAgentBundle(root);

    assert.equal("tools" in bundle.manifest, false);
    assert.equal("tools" in bundle.manifest.operations.research, false);
    assert.equal(bundle.files[toolPath], toolContents);
    const expectedHash = createHash("sha256")
      .update(Object.entries(bundle.files)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([file, text]) => `${file}\0${text}`)
        .join("\0"))
      .digest("hex");
    assert.equal(bundle.revision, expectedHash);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
