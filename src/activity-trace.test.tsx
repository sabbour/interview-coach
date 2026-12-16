// @vitest-environment happy-dom

import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import type { ActivityStep } from '../desktop/activity';
import {
  ActivityTrace,
  matchesActivityTarget,
  mergeActivitySteps,
  pendingSetupActivitySteps,
  recordLocalActivity,
} from './activity-trace';

const coachTarget = { kind: 'askCoach' as const, interviewId: 'interview-1', requestId: 'request-1' };

function activity(
  status: ActivityStep['status'] = 'running',
  overrides: Partial<ActivityStep> = {},
): ActivityStep {
  return {
    id: 'scope-1:0',
    seq: 0,
    scopeId: 'scope-1',
    target: coachTarget,
    category: 'skill',
    name: 'coach/ask-coach',
    status,
    startedAt: 10,
    durationMs: status === 'running' ? null : 42,
    meta: status === 'failed' ? { errorCode: 'unavailable' } : null,
    ...overrides,
  };
}

describe('activity trace', () => {
  it('expands while running, collapses on completion, and reopens on click', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const running = activity('running', {
      category: 'reasoning',
      name: 'thinking',
      meta: { heading: 'Evidence', body: 'Review the source.' },
    });

    try {
      await act(async () => root.render(<ActivityTrace steps={[running]} />));
      const button = container.querySelector('button');
      expect(button?.getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelector('.activity-trace__reasoning')).not.toBeNull();

      await act(async () => root.render(
        <ActivityTrace steps={[{ ...running, status: 'completed', durationMs: 42 }]} />,
      ));
      expect(button?.getAttribute('aria-expanded')).toBe('false');
      expect(container.querySelector('.activity-trace__reasoning')).toBeNull();

      await act(async () => button?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
      expect(button?.getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelector('.activity-trace__reasoning')).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
    }
  });

  it('replaces running steps with terminal snapshots by id', () => {
    const running = activity();
    const completed = activity('completed');
    expect(mergeActivitySteps([running], [completed])).toEqual([completed]);
  });

  it('matches every operation target field', () => {
    expect(matchesActivityTarget(coachTarget, coachTarget)).toBe(true);
    expect(matchesActivityTarget(coachTarget, { ...coachTarget, requestId: 'request-2' })).toBe(false);
    expect(matchesActivityTarget(coachTarget, {
      kind: 'turn',
      interviewId: 'interview-1',
      turnId: 'turn-1',
    })).toBe(false);
    const setupTarget = { kind: 'setup' as const, requestId: 'setup-1', turnIndex: 0 };
    expect(matchesActivityTarget(setupTarget, setupTarget)).toBe(true);
    expect(matchesActivityTarget(setupTarget, { ...setupTarget, requestId: 'setup-2' })).toBe(false);
    expect(matchesActivityTarget(setupTarget, { ...setupTarget, turnIndex: 1 })).toBe(false);
  });

  it('does not duplicate a setup trace after its assistant message attaches', () => {
    const target = { kind: 'setup' as const, requestId: 'setup-1', turnIndex: 0 };
    const step = activity('running', {
      target,
      category: 'tool',
      name: 'web-search',
      meta: { toolName: 'web_search' },
    });

    expect(pendingSetupActivitySteps([step], target, [])).toEqual([step]);
    expect(pendingSetupActivitySteps([step], target, [
      { role: 'assistant', requestId: 'setup-1', turnIndex: 0 },
    ])).toEqual([]);
    expect(pendingSetupActivitySteps([step], target, [
      { role: 'assistant', requestId: 'setup-2', turnIndex: 0 },
    ])).toEqual([step]);
  });

  it('records browser sample work with local status and count metadata', () => {
    const emitted: ActivityStep[] = [];
    const result = recordLocalActivity(
      { kind: 'turn', interviewId: 'interview-1', turnId: 'turn-1' },
      'local-answer-score',
      () => ['impact'],
      (step) => emitted.push(step),
      (covered) => ({ coveredCount: covered.length, totalCount: 1 }),
    );

    expect(result).toEqual(['impact']);
    expect(emitted.map(({ status }) => status)).toEqual(['running', 'completed']);
    expect(emitted[1]).toMatchObject({
      category: 'local',
      meta: { coveredCount: 1, totalCount: 1 },
    });
  });

  it('renders collapsible reasoning and argument-based tool labels', () => {
    const markup = renderToStaticMarkup(
      <ActivityTrace
        steps={[
          activity('completed', {
            id: 'scope-1:0',
            category: 'reasoning',
            name: 'thinking',
            meta: { heading: 'Plan', body: 'Read the source before drafting.' },
          }),
          activity('completed', {
            id: 'scope-1:1',
            seq: 1,
            category: 'tool',
            name: 'web-fetch',
            meta: { toolName: 'web_fetch', pageLabel: 'example.com · Careers page' },
          }),
        ]}
        label="Coach activity"
      />,
    );

    expect(markup).toContain('Plan');
    expect(markup).not.toContain('Read the source before drafting.');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('<details class="activity-trace__tools">');
    expect(markup).toContain('Used 1 tool');
    expect(markup).toContain('Read example.com · Careers page');
    expect(markup).not.toContain('https://');
    expect(markup).not.toContain('Needs attention');
    expect(markup).not.toContain('In progress');
    expect(markup).not.toContain('Failed</span>');
    expect(markup).not.toContain('dehedge');
    expect(markup).not.toContain('simple-english');
  });

  it('renders empty reasoning as a plain row without a disclosure control', () => {
    const markup = renderToStaticMarkup(
      <ActivityTrace steps={[activity('completed', {
        category: 'reasoning',
        name: 'thinking',
        meta: { heading: 'Reasoning complete', body: ' \n\t ' },
      })]} />,
    );

    expect(markup).toContain('<span class="activity-trace__row" title="Reasoning complete">');
    expect(markup).toContain('<strong class="activity-trace__step-copy">Reasoning complete</strong>');
    expect(markup).not.toContain('<button');
    expect(markup).not.toContain('activity-trace__reasoning-toggle');
    expect(markup).not.toContain('chevron');
  });

  it('labels an uninvoked Decision API explicitly and shows only safe trace details', () => {
    const markup = renderToStaticMarkup(
      <ActivityTrace steps={[activity('completed', {
        category: 'tool',
        name: 'decision-api',
        meta: {
          decisionStatus: 'not_called',
          decisionStartedAt: null,
          decisionEndedAt: null,
          decisionDurationMs: null,
          decisionErrorCode: null,
        },
      })]} />,
    );

    expect(markup).toContain('Decision API not called');
    expect(markup).not.toContain('undefined');
    expect(markup).not.toContain('endpoint');
  });

  it('uses neutral labels and plain reasoning rows for preparation activity', () => {
    const markup = renderToStaticMarkup(
      <ActivityTrace steps={[
        activity('completed', {
          target: { kind: 'prepare', interviewId: 'interview-1' },
          category: 'reasoning',
          name: 'thinking',
          meta: {
            heading: 'Future question: systems design',
            body: 'Private answer and rubric details.',
          },
        }),
        activity('completed', {
          id: 'prepare-search',
          target: { kind: 'prepare', interviewId: 'interview-1' },
          category: 'tool',
          name: 'web-search',
          meta: { toolName: 'web_search', queryLabel: 'company interview guidance' },
        }),
        activity('completed', {
          id: 'prepare-fetch',
          target: { kind: 'prefetch', interviewId: 'interview-1', sequence: 2 },
          category: 'tool',
          name: 'web-fetch',
          meta: { toolName: 'web_fetch', pageLabel: 'example.com · Interview page' },
        }),
        activity('completed', {
          id: 'prepare-grep',
          target: { kind: 'prepare', interviewId: 'interview-1' },
          category: 'tool',
          name: 'search-files',
          meta: {
            toolName: 'rg',
            pattern: 'Jane Smith private resume text',
          } as unknown as ActivityStep['meta'],
        }),
        activity('completed', {
          id: 'unsafe-query',
          target: { kind: 'prepare', interviewId: 'interview-1' },
          category: 'tool',
          name: 'web-search',
          meta: { toolName: 'web_search', queryLabel: 'Acme Platform Engineer system design' },
        }),
        activity('failed', {
          id: 'unsafe-page-label',
          target: { kind: 'prepare', interviewId: 'interview-1' },
          category: 'tool',
          name: 'web-fetch',
          meta: { toolName: 'web_fetch', pageLabel: 'jane-smith-private-diagnosis.example.com' },
        }),
      ]} />,
    );

    expect(markup).toContain('Searched company interview guidance');
    expect(markup).toContain('Read example.com · Interview page');
    expect(markup).toContain('Searching packets');
    expect(markup).toContain('Searched company interview guidance');
    expect(markup).toContain('Page unavailable · Public page');
    expect(markup).not.toContain('Acme Platform Engineer');
    expect(markup).not.toContain('https://');
    expect(markup).not.toContain('Jane Smith private resume text');
    expect(markup).not.toContain('Future question');
    expect(markup).not.toContain('Private answer');
    expect(markup).not.toContain('rubric details');
    expect(markup).not.toContain('jane-smith-private-diagnosis');
    expect(markup).toContain('Reasoning');
    expect(markup).not.toContain('activity-trace__reasoning-toggle');
  });

  it('auto-expands the active reasoning section and shows the active tool label', () => {
    const markup = renderToStaticMarkup(
      <ActivityTrace steps={[
        activity('running', {
          category: 'reasoning',
          name: 'thinking',
          meta: { heading: 'Evidence', body: 'Review the source.' },
        }),
        activity('running', {
          id: 'scope-1:1',
          seq: 1,
          category: 'tool',
          name: 'web-search',
          meta: { toolName: 'web_search', queryLabel: 'private packet text' },
        }),
        activity('failed', {
          id: 'scope-1:2',
          seq: 2,
          category: 'tool',
          name: 'web-fetch',
          meta: {
            toolName: 'web_fetch',
            pageLabel: 'example.com',
            errorCode: 'source_unavailable',
          },
        }),
      ]} />,
    );
    expect(markup).toContain('aria-expanded="true"');
    expect(markup).toContain('Searching public web sources');
    expect(markup).toContain('Page unavailable · example.com');
    expect(markup).not.toContain('private packet text');
    expect(markup).toContain('1 failed');
    expect(markup).not.toContain('Used 3 tools');
    expect(markup).toContain('activity-trace__spinner');
  });

  it('shows safe failure text on failed tool rows', () => {
    const markup = renderToStaticMarkup(
      <ActivityTrace steps={[
        activity('failed', {
          category: 'tool',
          name: 'web-fetch',
          meta: {
            toolName: 'web_fetch',
            pageLabel: 'example.com · Careers page',
            failureReason: 'HTTP 404',
          },
        }),
        activity('failed', {
          id: 'scope-1:1',
          seq: 1,
          category: 'tool',
          name: 'web-search',
          meta: {
            toolName: 'web_search',
            queryLabel: 'public web sources',
            failureReason: 'Search failed',
          },
        }),
        activity('failed', {
          id: 'scope-1:2',
          seq: 2,
          category: 'tool',
          name: 'web-search',
          meta: { toolName: 'web_search', failureReason: 'private network response' },
        }),
        activity('failed', {
          id: 'scope-1:3',
          seq: 3,
          category: 'tool',
          name: 'web-fetch',
          meta: {
            toolName: 'web_fetch',
            pageLabel: 'example.com',
            failureReason: 'Link not from you or search',
          },
        }),
      ]} />,
    );

    expect(markup).toContain('Failed (HTTP 404)');
    expect(markup).toContain('Failed (Search failed)');
    expect(markup).toContain('Failed (Link not from you or search)');
    expect(markup).toContain('Failed</span>');
    expect(markup).not.toContain('private network response');
  });

  it('deduplicates typed search configuration warnings', () => {
    const cause = {
      kind: 'configuration' as const,
      code: 'request_rejected',
      httpStatus: 400,
      providerCode: 'unsupported_parameter',
      retryable: false,
    };
    const markup = renderToStaticMarkup(
      <ActivityTrace steps={[0, 1].map((index) => activity('failed', {
        id: `scope-1:${index}`,
        seq: index,
        category: 'tool',
        name: 'web-search',
        meta: {
          toolName: 'web_search',
          failureReason: 'HTTP 400',
          failureCause: cause,
        },
      }))} />,
    );
    expect(markup.match(/class="activity-trace__tool-failure"/g)).toHaveLength(1);
    expect(markup).toContain('1 failed');
  });

  it('uses the required icons and labels for skills, file reads, searches, and decider', () => {
    const steps: ActivityStep[] = [
      activity('completed', {
        id: 'scope-1:0',
        category: 'tool',
        name: 'skill-invocation',
        meta: { toolName: 'skill', skillName: 'coach/observe' },
      }),
      activity('completed', {
        id: 'scope-1:1',
        seq: 1,
        category: 'tool',
        name: 'read-file',
        meta: { toolName: 'view', fileName: 'C:\\Users\\candidate\\AppData\\InterviewCoach\\1-resume.txt' },
      }),
      activity('completed', {
        id: 'scope-1:2',
        seq: 2,
        category: 'tool',
        name: 'search-files',
        meta: {
          toolName: 'grep',
          pattern: 'launch metrics',
        } as unknown as ActivityStep['meta'],
      }),
      activity('completed', {
        id: 'scope-1:3',
        seq: 3,
        category: 'tool',
        name: 'decider',
        meta: { toolName: 'decider' },
      }),
    ];
    const markup = renderToStaticMarkup(<ActivityTrace steps={steps} />);
    expect(markup).toContain('Invoking skill &#x27;coach/observe&#x27;');
    expect(markup).toContain('Reading 1-resume.txt');
    expect(markup).not.toContain('AppData');
    expect(markup).toContain('Searching packets');
    expect(markup).not.toContain('launch metrics');
    expect(markup).toContain('Assessing rubric coverage with decider');
  });
});
