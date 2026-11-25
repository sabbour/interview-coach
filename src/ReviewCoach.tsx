import { MarkdownText } from './markdown';

export type DesktopReviewContent = {
  interviewId: string;
  keep: string[];
  change: string[];
  exercise: string[];
};

type ReviewCoachProps = {
  interviewId: string;
  review: DesktopReviewContent | null;
  pending: boolean;
  error: string;
};

export function ReviewCoach({ interviewId, review, pending, error }: ReviewCoachProps) {
  const currentReview = review?.interviewId === interviewId ? review : null;
  const groups = currentReview
    ? [
      ['Keep doing', currentReview.keep],
      ['Change', currentReview.change],
      ['Practice', currentReview.exercise],
    ] as const
    : [];
  const hasFeedback = groups.some(([, items]) => items.length > 0);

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
    </section>
  );
}
