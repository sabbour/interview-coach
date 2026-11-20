import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  AgentBundleError,
  loadAgentBundle,
} from "../index.ts";
import {
  validateHostToolDeclarations,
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
          observe: { ...manifest.operations.observe, tools: ["public-reader"] },
        },
      }),
    /invalid role, schema, skill, or tool permission/,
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
    /invalid role, schema, skill, or tool permission/,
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
          "  - public-reader",
          "---",
          "Coach instructions.",
        ].join("\n"),
        "agents/coach.agent.md",
        "coach",
      ),
    /Coach profile cannot declare tools/,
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
      ),
    /unknown tool/,
  );
});

test("rejects tool declarations that exceed the trusted adapter argument contract", async () => {
  const bundle = await loadAgentBundle(assets);
  const discovery = bundle.tools["public-discovery"];
  const parameters = discovery.parameters as Record<string, any>;
  assert.throws(
    () =>
      validateHostToolDeclarations({
        ...bundle.tools,
        "public-discovery": {
          ...discovery,
          parameters: {
            ...parameters,
            properties: {
              ...parameters.properties,
              committedAnswer: { type: "string" },
            },
          },
        },
      }),
    /exact host adapter contract/,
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
  assert.equal(Object.keys(bundle.files).length, 1 + 2 + 5 + 10 + 2);
  assert.equal(bundle.manifest.bundleVersion, "1.0.0");
  assert.equal(bundle.roles.coach.tools.length, 0);
  assert.equal(bundle.manifest.operations.research.roleId, "interviewer");
  assert.equal(bundle.manifest.operations.review.skillId, "review");
});
