import { MarkdownText } from './markdown';
import type { ScorecardEntry } from './scorecard';

export type DesktopReviewContent = {
  interviewId: string;
  keep: string[];
  change: string[];
  exercise: string[];
  rewrites?: readonly {
    questionId: string;
    answerId: string;
    observationIds: readonly string[];
    text: string;
    evidenceSpans: readonly { start: number; end: number; quote: string }[];
  }[];
};

type ReviewCoachProps = {
  interviewId: string;
  review: DesktopReviewContent | null;
  pending: boolean;
  error: string;
  scorecard?: readonly ScorecardEntry[];
  onDrill?: (entry: ScorecardEntry) => void;
};

export function ReviewCoach({ interviewId, review, pending, error, scorecard = [], onDrill }: ReviewCoachProps) {
  const currentReview = review?.interviewId === interviewId ? review : null;
  const groups = currentReview
    ? [
      ['Keep doing', currentReview.keep],
      ['Change', currentReview.change],
      ['Practice', currentReview.exercise],
    ] as const
    : [];
  const hasFeedback = groups.some(([, items]) => items.length > 0);
  const drillTarget = scorecard.find(({ score }) => score === 0)
    ?? scorecard.find(({ score }) => score === 1);

  return (
    <section className="question-review review-coach" aria-labelledby="desktop-review-title">
      <h2 id="desktop-review-title">Coach review</h2>
      {pending ? (
        <p className="review-status" role="status">
          Coach review is in progress. Your answer summary is available below.
        </p>
      ) : error ? (
        <p className="review-status" role="status">{error}</p>
      ) : hasFeedback ? (
        groups.map(([label, items]) => items.length > 0 && (
          <div className="review-list" key={label}>
            <h3>{label}</h3>
            {items.map((text, index) => (
              <article className="review-row" key={`${label}-${index}`}>
                <MarkdownText text={text} />
              </article>
            ))}
          </div>
        ))
      ) : (
        <p className="review-status" role="status">
          Coach review is not available for this interview. Your answer summary is available below.
        </p>
      )}
      <div className="scorecard">
        <div className="scorecard-heading">
          <h3>Hiring Committee Scorecard</h3>
          {drillTarget && onDrill && (
            <button className="secondary-button" type="button" onClick={() => onDrill(drillTarget)}>
              Drill {drillTarget.anchorLabel}
            </button>
          )}
        </div>
        <div className="scorecard-list">
          {scorecard.map((entry) => (
            <article key={`${entry.questionId}:${entry.anchorId}`}>
              <div>
                <strong>{entry.anchorLabel}</strong>
                <span>{entry.question}</span>
              </div>
              <span className="scorecard-score">
                {entry.score === null ? 'Not scored' : `${entry.score}/2`}
              </span>
              {entry.quote && <blockquote>{entry.quote}</blockquote>}
            </article>
          ))}
        </div>
      </div>
      {(currentReview?.rewrites ?? []).map((rewrite) => (
        <div className="model-rewrite" key={`${rewrite.answerId}:${rewrite.observationIds.join('-')}`}>
          <h3>30–60-second model rewrite</h3>
          <MarkdownText text={rewrite.text} />
          {rewrite.evidenceSpans.map((span) => (
            <blockquote key={`${span.start}:${span.end}`}>{span.quote}</blockquote>
          ))}
        </div>
      ))}
    </section>
  );
}
