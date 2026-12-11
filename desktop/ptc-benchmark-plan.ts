import { PublicFetchError, type BrowserPageReader, type PublicPageResult } from './web-fetch';
import type { BrowserAction } from './browser-page-reader';

export type BenchmarkToolCall = { name: string; args: Record<string, string> };

export const benchmarkPage = 'https://example.com/ptc-approved';
export const benchmarkPageText = 'This synthetic platform reference describes a test environment for an API. '
  + 'Use a reserved domain, monitor failed calls, and isolate test traffic from production traffic.';
export const benchmarkActions: readonly BenchmarkToolCall[] = [
  { name: 'web_search', args: { query: 'Microsoft official interview tips for candidates' } },
  { name: 'browser_open', args: { url: benchmarkPage } },
  { name: 'browser_snapshot', args: {} },
  { name: 'web_fetch', args: { url: 'https://example.com/ptc-unapproved' } },
];

// Foundry strict string enums reject double quotes.
const jsString = (value: string) => `'${JSON.stringify(value).slice(1, -1).replaceAll("'", "\\'")}'`;

export const benchmarkProgram: BenchmarkToolCall = {
  name: 'run_program',
  args: {
    code: [
      'const results = [];',
      ...benchmarkActions.map(({ name, args }) => {
        const properties = Object.entries(args).map(([key, value]) => `${jsString(key)}:${jsString(value)}`);
        return `results.push((await tools.call(${jsString(name)}, {${properties.join(',')}})).content);`;
      }),
      'return results;',
    ].join(' '),
  },
};

type RequestTool = { type: string; name?: string; [key: string]: unknown };
export type BenchmarkRequest = {
  tools?: RequestTool[];
  tool_choice?: unknown;
  parallel_tool_calls?: boolean;
};

export function constrainTool(body: BenchmarkRequest, name: string, args?: BenchmarkToolCall['args']) {
  const tool = body.tools?.find((candidate) => candidate.type === 'function' && candidate.name === name);
  if (!tool) throw new Error(`The benchmark did not find ${name} in the runtime allowlist.`);
  body.tool_choice = { type: 'function', name };
  body.parallel_tool_calls = false;
  if (args) {
    tool.strict = true;
    tool.parameters = {
      type: 'object',
      properties: Object.fromEntries(Object.entries(args).map(([key, value]) => [
        key, { type: 'string', enum: [value] },
      ])),
      required: Object.keys(args),
      additionalProperties: false,
    };
  }
}

export function sameToolArguments(actual: unknown, expected: BenchmarkToolCall['args']) {
  if (typeof actual === 'string') {
    try { actual = JSON.parse(actual); } catch { return false; }
  }
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
  const args = actual as Record<string, unknown>;
  return Object.keys(args).length === Object.keys(expected).length
    && Object.entries(expected).every(([key, value]) => args[key] === value);
}

export function createBenchmarkBrowser() {
  let opened = false;
  const page = (maxLength: number) => ({
    url: benchmarkPage, title: 'Synthetic platform reference', contentType: 'text/html',
    text: benchmarkPageText.slice(0, maxLength), truncated: benchmarkPageText.length > maxLength,
  });
  const read: BrowserPageReader = async (url, { maxLength, signal }) => {
    signal.throwIfAborted();
    if (url.href !== benchmarkPage) throw new PublicFetchError('browser_unavailable');
    opened = true;
    return { kind: 'page', redirects: 0, ...page(maxLength) };
  };
  return {
    read,
    interact: async (action: BrowserAction, maxLength: number, signal?: AbortSignal): Promise<PublicPageResult> => {
      signal?.throwIfAborted();
      if (!opened || action.kind !== 'snapshot') throw new PublicFetchError('browser_unavailable');
      return { requestedUrl: benchmarkPage, retrievalMethod: 'browser', ...page(maxLength) };
    },
  };
}
