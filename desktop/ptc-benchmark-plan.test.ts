import { describe, expect, it, vi } from 'vitest';
import {
  benchmarkActions, benchmarkPage, benchmarkPageText, benchmarkProgram, constrainTool, createBenchmarkBrowser,
  sameToolArguments, type BenchmarkRequest,
} from './ptc-benchmark-plan';

describe('controlled PTC benchmark', () => {
  it('forces the exact program through the existing runtime definition', () => {
    const body: BenchmarkRequest = { tools: [
      { type: 'function', name: benchmarkProgram.name, description: 'Runtime tool' },
      { type: 'function', name: 'submit_setup_reply' },
    ] };
    constrainTool(body, benchmarkProgram.name, benchmarkProgram.args);

    expect(body.tool_choice).toEqual({ type: 'function', name: 'run_program' });
    expect(body.parallel_tool_calls).toBe(false);
    expect(body.tools?.[0]).toMatchObject({
      description: 'Runtime tool', strict: true,
      parameters: { properties: { code: { enum: [benchmarkProgram.args.code] } }, required: ['code'] },
    });
    expect(body.tools?.[1]).toEqual({ type: 'function', name: 'submit_setup_reply' });
    expect(() => constrainTool(body, 'not_allowed')).toThrow('runtime allowlist');
  });

  it('uses the same serial tool calls and preserves a child failure as a tool result', async () => {
    const run = Function('tools', `return (async () => { ${benchmarkProgram.args.code} })();`);
    const call = vi.fn(async (name: string) => ({
      content: name === 'web_fetch' ? '{"errorCode":"source_not_allowed"}' : name,
    }));

    await expect(run({ call })).resolves.toEqual([
      'web_search', 'browser_open', 'browser_snapshot', '{"errorCode":"source_not_allowed"}',
    ]);
    expect(call.mock.calls).toEqual(benchmarkActions.map(({ name, args }) => [name, args]));
    expect(sameToolArguments('{"direction":"down"}', {})).toBe(false);
  });

  it('requires an open page before snapshot and leaves allowlist rejection to the app', async () => {
    const browser = createBenchmarkBrowser();
    const options = { maxLength: 30, signal: new AbortController().signal };

    await expect(browser.interact({ kind: 'snapshot' }, options.maxLength))
      .rejects.toMatchObject({ code: 'browser_unavailable' });
    await expect(browser.read(new URL(benchmarkActions[3].args.url), options))
      .rejects.toMatchObject({ code: 'browser_unavailable' });
    await browser.read(new URL(benchmarkPage), options);
    await expect(browser.interact({ kind: 'snapshot' }, options.maxLength))
      .resolves.toMatchObject({ text: benchmarkPageText.slice(0, options.maxLength), url: benchmarkPage });
  });
});
