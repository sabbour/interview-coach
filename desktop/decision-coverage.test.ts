import { describe, expect, it, vi } from 'vitest';
import { createActivityRecorder } from './activity';
import {
  buildCoveragePayload,
  checkDecisionQuality,
  createCustomDecisionConnection,
  createDecisionCoverageCache,
  createDecisionCoverageClient,
  type DecisionTrace,
} from './decision-coverage';

const anchors = [
  {
    id: 'context',
    label: 'Context',
    coveredWhen: 'Names the situation and goal.',
    partialWhen: 'Names only the situation.',
  },
  {
    id: 'result',
    label: 'Result',
    coveredWhen: 'Gives a measurable result.',
    partialWhen: 'Gives a result without a measure.',
  },
];

function response(answers: Record<string, unknown>) {
  return new Response(JSON.stringify({
    model: 'Decision-1',
    answers,
    usage: { input: 10, output: 5 },
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const covered = (choice: 'covered' | 'missing') => ({
  type: 'choice',
  choice,
  confidence: 0.9,
  probabilities: choice === 'covered'
    ? { covered: 0.9, missing: 0.1 }
    : { covered: 0.1, missing: 0.9 },
});

describe('Decision coverage', () => {
  it.each(['completions', 'responses'] as const)(
    'uses the custom Decision %s wire and forwards safe headers',
    async (wireApi) => {
      let sentUrl = '';
      let sent: RequestInit | undefined;
      const answers = {
        criterion_0: covered('covered'),
        criterion_1: covered('missing'),
      };
      const connection = createCustomDecisionConnection({
        endpoint: 'https://decision.example/v1',
        model: 'decision-model',
        apiKey: 'decision-secret',
        wireApi,
        headers: { 'X-Tenant': 'tenant-1' },
        fetch: async (url, init) => {
          sentUrl = String(url);
          sent = init;
          return wireApi === 'completions'
            ? Response.json({
                choices: [{
                  finish_reason: 'stop',
                  message: { role: 'assistant', content: JSON.stringify(answers) },
                }],
              })
            : Response.json({
                status: 'completed',
                output: [{ type: 'message', content: [
                  { type: 'output_text', text: JSON.stringify(answers) },
                ] }],
              });
        },
      });

      await expect(createDecisionCoverageClient(connection).classify('Submitted answer', anchors))
        .resolves.toEqual({ model: 'decision-model', coveredAnchorIds: ['context'] });
      expect(sentUrl).toBe(`https://decision.example/v1/${wireApi === 'responses' ? 'responses' : 'chat/completions'}`);
      expect(sent?.method).toBe('POST');
      const headers = new Headers(sent?.headers);
      expect(headers.get('x-tenant')).toBe('tenant-1');
      expect(headers.get('authorization')).toBe('Bearer decision-secret');
      expect(headers.get('content-type')).toBe('application/json');
      const payload = JSON.parse(String(sent?.body));
      expect(JSON.stringify(payload)).not.toContain('decision-secret');
      if (wireApi === 'responses') {
        expect(payload).toMatchObject({ model: 'decision-model', store: false, max_output_tokens: 2048 });
        expect(payload.input).toContain('criterion_0');
        expect(payload).not.toHaveProperty('messages');
      } else {
        expect(payload).toMatchObject({
          model: 'decision-model', stream: false, max_tokens: 2048,
          response_format: { type: 'json_object' },
        });
        expect(payload.messages[1].content).toContain('criterion_0');
      }
    },
  );

  it('rejects unsafe custom Decision headers before sending', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const connection = createCustomDecisionConnection({
      endpoint: 'https://decision.example/v1',
      model: 'decision-model',
      apiKey: 'decision-secret',
      headers: { Cookie: 'secret=session' },
      fetch,
    });
    await expect(createDecisionCoverageClient(connection).classify('Submitted answer', anchors))
      .rejects.toMatchObject({ code: 'provider_unavailable' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('batches frozen criteria with only the committed answer as state', () => {
    const payload = buildCoveragePayload('Decision-1', 'I led the launch and raised activation by 8%.', anchors);
    expect(payload.state).toBe('I led the launch and raised activation by 8%.');
    expect(Object.keys(payload.questions)).toEqual(['criterion_0', 'criterion_1']);
    expect(JSON.stringify(payload)).not.toContain('raw draft');
  });

  it('uses native SystemOne coverage without a cloud endpoint or key', async () => {
    const model = 'kev-0.8b-generic-cpu:2';
    const decide = vi.fn(async () => ({
      model, answers: { criterion_0: covered('missing'), criterion_1: covered('covered') },
      usage: { billing_units: 0 },
    }));
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(createDecisionCoverageCache().classify({
      scopeId: 'local-interview', endpoint: '', apiKey: '', model, decide, fetch,
      question: 'What did you achieve?', answer: 'Wait time decreased 10%.', anchors,
    })).resolves.toMatchObject({ model, coveredAnchorIds: ['result'] });
    expect(decide).toHaveBeenCalledWith(buildCoveragePayload(model, 'Wait time decreased 10%.', anchors), expect.any(AbortSignal));
    expect(fetch).not.toHaveBeenCalled();
  });

  describe('Decision quality checks', () => {
    const input = {
      role: 'Product manager',
      interviewType: 'Hiring manager',
      employerClaims: [],
      frameworkClaims: [],
      stagePrepClaims: [],
      question: 'What decision did you own?',
      coachText: 'Name the decision you made. Bearer example-token',
    };
    const connection = {
      endpoint: 'https://resource.cognitiveservices.azure.com/openai/v1/',
      model: 'Decision-1',
      apiKey: 'saved-decision-key',
    };
    const result = (pass: string, fail: string, confidence: number) => ({
      type: 'choice',
      choice: fail,
      confidence,
      probabilities: { [pass]: 1 - confidence, [fail]: confidence },
    });

    it('uses one request and returns only exact failure reasons with sufficient confidence', async () => {
      const fetcher = vi.fn<typeof fetch>(async () => response({
        company_method: result('aligned', 'misaligned', 0.6),
        actionable_coaching: result('concrete', 'generic_or_scripted', 0.59),
      }));
      await expect(checkDecisionQuality({ ...connection, fetch: fetcher }, input, Date.now() + 5_000))
        .resolves.toEqual(['company_method: misaligned']);
      expect(fetcher).toHaveBeenCalledTimes(1);
      const [url, request] = fetcher.mock.calls[0];
      expect(String(url)).toMatch(/\/providers\/microsoft\/v1\/systemone$/);
      expect(request?.body).not.toContain(connection.apiKey);
      expect(request?.body).not.toContain('example-token');
    });

    it('fails open at the remaining operation deadline even when the body stalls', async () => {
      vi.useFakeTimers();
      try {
        const activities = createActivityRecorder({ kind: 'prepare', interviewId: 'deadline' });
        const fetcher = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({
          pull: () => new Promise<void>(() => {}),
        })));
        const pending = checkDecisionQuality({ ...connection, fetch: fetcher }, input, Date.now() + 200, activities);
        await vi.advanceTimersByTimeAsync(100);
        await expect(pending).resolves.toEqual([]);
        expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
        expect(activities.snapshot()).toMatchObject([{
          name: 'decision-api', status: 'failed', meta: { decisionStatus: 'failed', decisionErrorCode: 'timeout' },
        }]);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('returns only matching covered anchor IDs from one validated reply', async () => {
    let sent: RequestInit | undefined;
    const client = createDecisionCoverageClient({
      endpoint: 'https://resource.cognitiveservices.azure.com/openai/v1/',
      model: 'Decision-1',
      apiKey: 'test-key',
      fetch: async (_url, init) => {
        sent = init;
        return response({
          criterion_0: covered('covered'),
          criterion_1: covered('missing'),
        });
      },
    });

    await expect(client.classify('Submitted answer', anchors)).resolves.toEqual({
      model: 'Decision-1',
      coveredAnchorIds: ['context'],
    });
    expect(new Headers(sent?.headers).get('api-key')).toBe('test-key');
    expect(JSON.stringify(JSON.parse(String(sent?.body)))).not.toContain('Draft');
  });

  it('returns detailed classifications for each anchor', async () => {
    const client = createDecisionCoverageClient({
      endpoint: 'https://resource.cognitiveservices.azure.com/openai/v1/',
      model: 'Decision-1',
      apiKey: 'test-key',
      fetch: async () => response({
        criterion_0: covered('covered'),
        criterion_1: covered('missing'),
      }),
    });

    await expect(client.classifyDetailed('Submitted answer', anchors)).resolves.toEqual({
      model: 'Decision-1',
      coveredAnchorIds: ['context'],
      anchors: [
        {
          anchorId: 'context',
          label: 'Context',
          choice: 'covered',
          confidence: 0.9,
          coveredProbability: 0.9,
        },
        {
          anchorId: 'result',
          label: 'Result',
          choice: 'missing',
          confidence: 0.9,
          coveredProbability: 0.1,
        },
      ],
    });
  });

  it('rejects incomplete or unexpected criteria replies', async () => {
    const client = createDecisionCoverageClient({
      endpoint: 'https://resource.cognitiveservices.azure.com/openai/v1/',
      model: 'Decision-1',
      apiKey: 'test-key',
      fetch: async () => response({ criterion_0: covered('covered') }),
    });

    await expect(client.classify('Submitted answer', anchors)).rejects.toThrow('incomplete');
  });

  it('shares an in-flight classification for the same scoped turn', async () => {
    let resolveResponse!: (result: Response) => void;
    const fetcher: typeof globalThis.fetch = vi.fn(() => new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    }));
    const cache = createDecisionCoverageCache();
    const request = {
      scopeId: 'interview-1',
      endpoint: 'https://resource.cognitiveservices.azure.com/openai/v1/',
      model: 'Decision-1',
      apiKey: 'test-key',
      question: 'Tell me about a launch.',
      answer: 'I led a launch.',
      anchors,
      fetch: fetcher,
    };

    const first = cache.classify(request);
    const second = cache.classify(request);
    expect(second).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(1);
    resolveResponse(response({
      criterion_0: covered('covered'),
      criterion_1: covered('missing'),
    }));
    await expect(first).resolves.toMatchObject({ coveredAnchorIds: ['context'] });
  });

  it('records successful API calls, cache hits, and their timings without request details', async () => {
    const fetcher = vi.fn(async () => response({
      criterion_0: covered('covered'),
      criterion_1: covered('missing'),
    }));
    const cache = createDecisionCoverageCache();
    const traces: DecisionTrace[] = [];
    const request = {
      scopeId: 'interview-trace',
      endpoint: 'https://resource.cognitiveservices.azure.com/openai/v1/',
      model: 'Decision-1',
      apiKey: 'private-test-key',
      question: 'Tell me about a launch.',
      answer: 'I led a launch.',
      anchors,
      fetch: fetcher,
      onTrace: (trace: DecisionTrace) => traces.push(trace),
    };

    await cache.classify(request);
    await cache.classify(request);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(traces.map(({ status, source, operation }) => ({ status, source, operation }))).toEqual([
      { status: 'called', source: 'decision-api', operation: 'classify' },
      { status: 'cached', source: 'cache', operation: 'classify' },
    ]);
    for (const trace of traces) {
      expect(Number.isFinite(Date.parse(trace.startedAt!))).toBe(true);
      expect(Number.isFinite(Date.parse(trace.endedAt!))).toBe(true);
      expect(trace.durationMs).toBeGreaterThanOrEqual(0);
    }
    expect(JSON.stringify(traces)).not.toContain('private-test-key');
    expect(JSON.stringify(traces)).not.toContain('resource.cognitiveservices');
  });

  it('records a safe failed-call trace and unavailable cache scope', async () => {
    const cache = createDecisionCoverageCache();
    const traces: DecisionTrace[] = [];
    const request = {
      scopeId: 'interview-failure',
      endpoint: 'https://resource.cognitiveservices.azure.com/openai/v1/',
      model: 'Decision-1',
      apiKey: 'private-test-key',
      question: 'Tell me about a launch.',
      answer: 'I led a launch.',
      anchors,
      fetch: async () => { throw new Error('Private endpoint and api_key=private-test-key'); },
      onTrace: (trace: DecisionTrace) => traces.push(trace),
    };

    await expect(cache.classify(request)).rejects.toThrow('request failed');
    expect(traces[0]).toMatchObject({
      status: 'failed',
      source: 'decision-api',
      operation: 'classify',
      errorCode: 'provider_unavailable',
    });
    expect(traces[0].startedAt).toBeTruthy();
    expect(traces[0].endedAt).toBeTruthy();
    expect(traces[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(traces)).not.toContain('private-test-key');
    expect(JSON.stringify(traces)).not.toContain('Private endpoint');

    cache.clearScope(request.scopeId);
    await expect(cache.classify(request)).rejects.toThrow('scope is closed');
    expect(traces[1]).toMatchObject({
      status: 'unavailable',
      source: null,
      operation: 'classify',
      errorCode: 'scope_closed',
    });
  });

  it('marks a request unavailable when validation blocks it before any Decision API call', async () => {
    const fetcher = vi.fn();
    const cache = createDecisionCoverageCache();
    const traces: DecisionTrace[] = [];
    await expect(cache.classify({
      scopeId: 'interview-unavailable',
      endpoint: 'https://resource.cognitiveservices.azure.com/openai/v1/',
      model: 'Decision-1',
      apiKey: '',
      question: 'Tell me about a launch.',
      answer: 'I led a launch.',
      anchors,
      fetch: fetcher,
      onTrace: (trace) => traces.push(trace),
    })).rejects.toThrow('API key is required');

    expect(fetcher).not.toHaveBeenCalled();
    expect(traces[0]).toMatchObject({
      status: 'unavailable',
      source: null,
      operation: 'classify',
      errorCode: 'key_required',
    });
  });

  it('evicts failed classifications so a later request can retry', async () => {
    let calls = 0;
    const fetcher: typeof globalThis.fetch = async () => {
      calls += 1;
      if (calls === 1) throw new Error('Network failed.');
      return response({
        criterion_0: covered('covered'),
        criterion_1: covered('missing'),
      });
    };
    const cache = createDecisionCoverageCache();
    const request = {
      scopeId: 'interview-1',
      endpoint: 'https://resource.cognitiveservices.azure.com/openai/v1/',
      model: 'Decision-1',
      apiKey: 'test-key',
      question: 'Tell me about a launch.',
      answer: 'I led a launch.',
      anchors,
      fetch: fetcher,
    };

    await expect(cache.classify(request)).rejects.toThrow('request failed');
    await expect(cache.classify(request)).resolves.toMatchObject({ coveredAnchorIds: ['context'] });
    expect(calls).toBe(2);
  });

  it('clears only the requested scope and clears all remaining entries', async () => {
    const cache = createDecisionCoverageCache();
    const baseRequest = {
      endpoint: 'https://resource.cognitiveservices.azure.com/openai/v1/',
      model: 'Decision-1',
      apiKey: 'test-key',
      question: 'Tell me about a launch.',
      answer: 'I led a launch.',
      anchors,
      fetch: async () => response({
        criterion_0: covered('covered'),
        criterion_1: covered('missing'),
      }),
    };
    const first = { ...baseRequest, scopeId: 'interview-1' };
    const second = { ...baseRequest, scopeId: 'interview-2' };
    await Promise.all([cache.classify(first), cache.classify(second)]);

    cache.clearScope('interview-1');
    await expect(cache.classify(first)).rejects.toThrow('scope is closed');
    await cache.classify(second);
    cache.clearAll();
    await expect(cache.classify(second)).rejects.toThrow('scope is closed');
  });
});
