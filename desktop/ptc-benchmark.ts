import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AgentAdapterError, createAgent } from '@agent-core';
import { createActivityRecorder } from './activity';
import { AgentAssetStore } from './agent-assets';
import { ConnectionKeyError, ConnectionKeyManager, requireConnectionKey } from './connection-keys';
import { CopilotSdkRuntime } from './copilot-sdk';
import { normalizeFoundryEndpoint } from './foundry';
import { WindowsCredentialSecretStore } from './secret-store';
import { velocityExcerpts, velocityRole, velocityStage } from './velocity-packet-fixture';
import {
  benchmarkActions, benchmarkPage, benchmarkPageText, benchmarkProgram, constrainTool,
  createBenchmarkBrowser, sameToolArguments, type BenchmarkRequest,
} from './ptc-benchmark-plan';

const publicContext = { company: 'Microsoft', role: velocityRole };
const prompt = [
  `Plan a ${velocityStage} practice interview with Microsoft for a ${velocityRole}.`,
  'Use the three packets and find public Microsoft interview guidance.',
  `Inspect this synthetic reference on test domains for the platform project: ${benchmarkPage}`,
].join(' ');

type Phase = 'setup' | 'research';
const terminal = { setup: 'submit_setup_reply', research: 'submit_role_brief' } as const;
type Usage = { input_tokens?: number; output_tokens?: number };
type Reply = { usage?: Usage; response?: { usage?: Usage } };
type ObservedTool = {
  phase: Phase;
  name: string;
  id: string;
  programId?: string;
  argumentsMatch?: boolean;
  success?: boolean;
};

function readUsage(text: string): Usage | null {
  const lines = text.startsWith('{') ? [text] : text.split(/\r?\n/)
    .filter((line) => line.startsWith('data: {')).map((line) => line.slice(6)).reverse();
  for (const line of lines) {
    try {
      const event = JSON.parse(line) as Reply;
      const usage = event.usage ?? event.response?.usage;
      if (usage && Number.isFinite(usage.input_tokens) && Number.isFinite(usage.output_tokens)) {
        return { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens };
      }
    } catch {}
  }
  return null;
}

function failureCode(error: unknown) {
  return error instanceof AgentAdapterError || error instanceof ConnectionKeyError ? error.code : 'benchmark_error';
}

async function main() {
  const profile = path.resolve('build', 'ptc-benchmark', randomUUID());
  const output = path.join('evaluation', 'reports', 'ptc-benchmark.json');
  const endpoint = process.env.INTERVIEW_COACH_FOUNDRY_ENDPOINT ?? '';
  const deployment = process.env.INTERVIEW_COACH_FOUNDRY_DEPLOYMENT ?? '';
  const onePair = process.argv.includes('--one-pair');
  const repetitions = onePair ? [false, true] : [false, true, true, false];
  const report: {
    schemaVersion: number; deployment: string; input: object;
    cases: ({ ptc: boolean; completed: boolean } & Record<string, unknown>)[];
    blocker?: string;
  } = {
    schemaVersion: 3,
    deployment,
    input: {
      ...publicContext, stage: velocityStage, packetNames: velocityExcerpts.map(({ label }) => label),
      prompt, actions: benchmarkActions, program: benchmarkProgram,
      browser: { transport: 'fixed synthetic page', url: benchmarkPage, text: benchmarkPageText },
    },
    cases: [],
  };
  let activeSdk: CopilotSdkRuntime | undefined;
  try {
    if (!endpoint || !deployment) {
      report.blocker = 'Set the Foundry endpoint and deployment.';
      return;
    }
    const target = normalizeFoundryEndpoint(endpoint);
    const apiKey = process.env.INTERVIEW_COACH_FOUNDRY_API_KEY || requireConnectionKey(
      await new ConnectionKeyManager(new WindowsCredentialSecretStore(path.resolve('desktop', 'windows-secret-store.ps1')))
        .resolve('foundry', endpoint),
    );
    await mkdir(profile, { recursive: true });
    const assets = new AgentAssetStore(path.resolve('agent-assets'), path.join(profile, 'agent-assets'));
    const bundle = await assets.pin(await assets.loadCurrent());
    await mkdir(path.dirname(output), { recursive: true });
    for (const [index, ptc] of repetitions.entries()) {
      const calls: {
        phase: Phase; status?: number; kind: 'search' | 'model'; forcedTool?: string; usage?: Usage | null;
      }[] = [];
      const usageReads: Promise<void>[] = [];
      const tools = new Map<string, ObservedTool>();
      const directSteps = ptc ? [benchmarkProgram] : benchmarkActions;
      const activityFailures: { phase: Phase; tool: string; code?: string }[] = [];
      let phase: Phase = 'setup';
      const conversationId = `ptc-${index}`;
      const activities = createActivityRecorder(
        { kind: 'setup', requestId: conversationId, turnIndex: 0 },
        (step) => {
          if (step.status === 'failed' && step.meta?.toolName) {
            activityFailures.push({ phase, tool: step.meta.toolName, code: step.meta.errorCode });
          }
        },
      );
      const sdk = activeSdk = new CopilotSdkRuntime({
        userDataPath: path.join(profile, conversationId),
        assetRoot: assets.localRoot,
        getBrowser: createBenchmarkBrowser,
        programmaticToolCalling: ptc,
        onToolEvent: (event) => {
          const { toolCallId, programToolCallId } = event.data;
          if (event.type === 'tool.execution_complete') {
            const call = tools.get(toolCallId);
            if (call) call.success = event.data.success;
            return;
          }
          const name = event.data.toolName;
          const expected = name === benchmarkProgram.name ? benchmarkProgram
            : benchmarkActions.find((action) => action.name === name);
          tools.set(toolCallId, {
            phase, name, id: toolCallId, programId: programToolCallId,
            ...(expected ? { argumentsMatch: sameToolArguments(event.data.arguments, expected.args) } : {}),
          });
        },
      });
      const measuredFetch: typeof fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin !== target.origin || !url.pathname.endsWith('/responses')) return fetch(input, init);
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) as BenchmarkRequest : null;
        const call: (typeof calls)[number] = {
          phase,
          kind: body?.tools?.some(({ type }) => type.startsWith('web_search')) ? 'search' : 'model',
        };
        if (body?.tools?.some(({ name }) => name === terminal[phase])) {
          const executed = [...tools.values()].filter((entry) => entry.phase === phase && !entry.programId
            && directSteps.some(({ name }) => entry.name === name)).length;
          const next = directSteps[executed];
          call.forcedTool = next?.name ?? terminal[phase];
          constrainTool(body, call.forcedTool, next?.args);
          init = { ...init, body: JSON.stringify(body) };
        }
        calls.push(call);
        const response = await fetch(input, init);
        call.status = response.status;
        if (response.ok) {
          usageReads.push(response.clone().text().then((text) => { call.usage = readUsage(text); }, () => {}));
        }
        return response;
      };
      const options = { endpoint, deployment, apiKey, activities, fetch: measuredFetch };
      const phases: Record<string, { wallMs: number; result: string; workloadVerified: boolean }> = {};
      const start = performance.now();
      for (const stage of ['setup', 'research'] as const) {
        phase = stage;
        const phaseStart = performance.now();
        let result: string;
        try {
          if (phase === 'setup') {
            result = (await sdk.runSetupTurn({
              ...options, conversationId, company: publicContext.company,
              messages: [{ role: 'user', text: prompt }],
              excerpts: velocityExcerpts.map(({ id, label, text }) => ({ id, name: label, text })),
            })).reply.kind;
          } else {
            const outcome = await createAgent(sdk.createAgentAdapters({ ...options, conversationId }), bundle).interviewer.research({
              publicContext, interviewType: velocityStage, evidenceRevision: 'ptc-benchmark-v3',
              publicLinks: [{ url: benchmarkPage }], privateExcerpts: velocityExcerpts,
            });
            result = outcome.ok ? 'ok' : outcome.error.code;
          }
        } catch (error) {
          result = failureCode(error);
        }
        const phaseTools = [...tools.values()].filter((tool) => tool.phase === phase);
        const wrappers = phaseTools.filter(({ name }) => name === benchmarkProgram.name);
        const actions = phaseTools.filter((tool) => benchmarkActions.some(({ name }) => name === tool.name));
        const denied = activityFailures.some((entry) => entry.phase === phase
          && entry.tool === 'web_fetch' && entry.code === 'source_not_allowed');
        const workloadVerified = wrappers.length === Number(ptc)
          && (!ptc || (wrappers[0].argumentsMatch === true && wrappers[0].success === true))
          && actions.length === benchmarkActions.length
          && actions.every((tool, i) => tool.name === benchmarkActions[i].name
            && tool.argumentsMatch === true && tool.programId === wrappers[0]?.id
            && tool.success === (tool.name !== 'web_fetch'))
          && denied;
        phases[phase] = { wallMs: Math.round(performance.now() - phaseStart), result, workloadVerified };
        console.log(JSON.stringify({ run: index + 1, ptc, phase, ...phases[phase] }));
      }
      const wallMs = Math.round(performance.now() - start);
      await sdk.close();
      activeSdk = undefined;
      await Promise.all(usageReads);
      const responses = calls.filter(({ status }) => status !== undefined && status >= 200 && status < 300);
      const usageComplete = responses.length > 0 && responses.every(({ usage }) => usage);
      const toolCalls = [...tools.values()];
      report.cases.push({
        run: index + 1, ptc, phases, wallMs, apiCalls: calls.length, responses: responses.length,
        inputTokens: usageComplete ? responses.reduce((sum, { usage }) => sum + usage!.input_tokens!, 0) : null,
        outputTokens: usageComplete ? responses.reduce((sum, { usage }) => sum + usage!.output_tokens!, 0) : null,
        toolCalls: tools.size, programCalls: toolCalls.filter(({ name }) => name === 'run_program').length,
        programChildren: toolCalls.filter(({ programId }) => programId).length,
        completed: phases.setup.result === 'plan' && phases.research.result === 'ok'
          && usageComplete && Object.values(phases).every(({ workloadVerified }) => workloadVerified),
        calls, tools: toolCalls, activityFailures,
        activities: activities.snapshot().filter(({ category }) => category === 'tool')
          .map(({ name, status }) => ({ name, status })),
      });
      await writeFile(output, JSON.stringify(report, null, 2) + '\n');
    }
    if ([false, true].some((ptc) =>
      report.cases.filter((entry) => entry.ptc === ptc && entry.completed).length < (onePair ? 1 : 2))) {
      report.blocker = 'The benchmark did not complete enough verified cases in both modes.';
    }
  } catch (error) {
    report.blocker = failureCode(error);
  } finally {
    await activeSdk?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify(report, null, 2) + '\n');
    process.exitCode = report.blocker ? 1 : 0;
  }
}

void main();
