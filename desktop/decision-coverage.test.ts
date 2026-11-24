import { describe, expect, it, vi } from 'vitest';
import {
  buildCoveragePayload,
  createDecisionCoverageCache,
  createDecisionCoverageClient,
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
  it('batches frozen criteria with only the committed answer as state', () => {
    const payload = buildCoveragePayload('Decision-1', 'I led the launch and raised activation by 8%.', anchors);
    expect(payload.state).toBe('I led the launch and raised activation by 8%.');
    expect(Object.keys(payload.questions)).toEqual(['criterion_0', 'criterion_1']);
    expect(JSON.stringify(payload)).not.toContain('raw draft');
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
