import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReviewCoach, type DesktopReviewContent } from './ReviewCoach';

function renderReview({
  review = null,
  interviewId = 'interview-1',
  pending = false,
  error = '',
}: {
  review?: DesktopReviewContent | null;
  interviewId?: string;
  pending?: boolean;
  error?: string;
} = {}) {
  return renderToStaticMarkup(
    <ReviewCoach
      interviewId={interviewId}
      review={review}
      pending={pending}
      error={error}
    />,
  );
}

describe('Coach review presentation', () => {
  it('announces loading and error states while keeping the answer summary available', () => {
    expect(renderReview({ pending: true })).toContain(
      'Coach review is in progress. Your answer summary is available below.',
    );
    expect(renderReview({ error: 'Coach review is unavailable.' })).toContain(
      'Coach review is unavailable.',
    );
    expect(renderReview({ pending: true })).toContain('role="status"');
  });

  it('shows a clear fallback when the review is missing, empty, or belongs to another interview', () => {
    const missingMessage =
      'Coach review is not available for this interview. Your answer summary is available below.';
    expect(renderReview()).toContain(missingMessage);
    expect(renderReview({
      review: { interviewId: 'interview-2', keep: ['Old feedback'], change: [], exercise: [] },
    })).toContain(missingMessage);
    expect(renderReview({
      review: { interviewId: 'interview-1', keep: [], change: [], exercise: [] },
    })).toContain(missingMessage);
  });

  it('keeps short and long feedback readable in their labeled groups', () => {
    const longFeedback = `Use a clear example. ${'Explain the result and your role. '.repeat(30)}`;
    const html = renderReview({
      review: {
        interviewId: 'interview-1',
        keep: ['A concise strength.'],
        change: [longFeedback],
        exercise: [],
      },
    });

    expect(html).toContain('<h3>Keep doing</h3>');
    expect(html).toContain('A concise strength.');
    expect(html).toContain('<h3>Change</h3>');
    expect(html).toContain(longFeedback.trimEnd());
    expect(html).not.toContain('<h3>Practice</h3>');
  });

  it('shows scored anchors and evidence-backed model rewrites without a verdict', () => {
    const html = renderToStaticMarkup(
      <ReviewCoach
        interviewId="interview-1"
        review={{
          interviewId: 'interview-1',
          keep: [],
          change: [],
          exercise: [],
          rewrites: [{
            questionId: 'question-1',
            answerId: 'answer-1',
            observationIds: ['observation-1'],
            text: 'I weighed ___ against the customer signal.',
            evidenceSpans: [{ start: 0, end: 8, quote: 'I weighed' }],
          }],
        }}
        pending={false}
        error=""
        scorecard={[{
          questionId: 'question-1',
          question: 'Tell me about a decision?',
          anchorId: 'decision',
          anchorLabel: 'Decision evidence',
          score: 2,
          rating: 'covered',
          quote: 'I weighed',
          quoteRange: { start: 0, end: 8 },
          reason: 'Specific evidence.',
          observationId: 'observation-1',
        }]}
      />,
    );
    expect(html).toContain('Hiring Committee Scorecard');
    expect(html).toContain('Decision evidence');
    expect(html).toContain('2/2');
    expect(html).toContain('30–60-second model rewrite');
    expect(html).toContain('I weighed ___ against the customer signal.');
    expect(html).not.toMatch(/\b(no hire|strong hire|hire verdict)\b/i);
  });
});
