import { describe, expect, it } from 'vitest';
import {
  buildCoveragePayload,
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

  it('rejects incomplete or unexpected criteria replies', async () => {
    const client = createDecisionCoverageClient({
      endpoint: 'https://resource.cognitiveservices.azure.com/openai/v1/',
      model: 'Decision-1',
      apiKey: 'test-key',
      fetch: async () => response({ criterion_0: covered('covered') }),
    });

    await expect(client.classify('Submitted answer', anchors)).rejects.toThrow('incomplete');
  });
});
