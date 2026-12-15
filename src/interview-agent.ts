import type {
  CoachFeedbackReply,
  CoverageReply,
  ProbeReply,
  PracticeQuestion,
  ReviewReply,
  SubmittedTurn,
} from '../desktop/contracts';
import type { InterviewSession } from './attempts';
import { QUESTIONS, type Question } from './data';

export { alignedQuestionText } from './agent/rubric';

// Desktop feedback comes only from Coach for each committed answer.
export function practiceQuestionToApp(question: PracticeQuestion, index: number): Question {
  const sample = QUESTIONS[index];
  const text = question.text;
  return {
    id: question.id,
    text,
    points: question.anchors.map((anchor) => ({
      id: anchor.id,
      label: anchor.label,
      keywords: anchor.coveredWhen.split(/\s*(?:\||;|,)\s*/).map((item) => item.trim()).filter(Boolean),
      tip: anchor.partialWhen,
    })),
    feedback: '',
    audio: sample?.text === text ? sample.audio : undefined,
    rubricAnchors: question.anchors,
    agentQuestion: { ...question, text },
  };
}

export function practiceQuestionFromApp(question: Question): PracticeQuestion {
  if (question.agentQuestion) {
    return {
      ...question.agentQuestion,
      id: question.id,
      text: question.text,
      anchors: question.rubricAnchors ?? question.agentQuestion.anchors,
    };
  }
  if (!question.rubricAnchors) throw new Error('The saved question is missing its frozen guide.');
  return {
    id: question.id,
    text: question.text,
    competency: 'Saved interview question',
    difficulty: 'intermediate',
    claimIds: [],
    generic: true,
    followUpIntent: null,
    anchors: question.rubricAnchors,
  };
}

export function submittedTurn(
  session: InterviewSession,
  question: Question,
  turnId: string,
  answerVersion: string,
  answer: string,
  replacesTurn?: { turnId: string; answerVersion: string },
): SubmittedTurn {
  if (!session.bundleRevision || !session.evidenceRevision || !session.rubricVersion || !question.rubricAnchors) {
    throw new Error('The active interview is missing its prepared revisions.');
  }
  return {
    interviewId: session.id,
    turnId,
    question: { id: question.id, text: question.text },
    rubric: question.rubricAnchors,
    committedAnswer: { version: answerVersion, text: answer },
    evidenceRevision: session.evidenceRevision,
    bundleRevision: session.bundleRevision,
    rubricVersion: session.rubricVersion,
    mode: session.mode ?? 'interview',
    ...(replacesTurn ? { replacesTurn } : {}),
  };
}

export function probeQuestion(
  reply: ProbeReply,
  question: Question,
  turnId: string,
  questions: readonly Question[] = [question],
): Question | null {
  if (reply.status !== 'completed' || !reply.followUp) return null;
  const questionIndex = questions.findIndex(({ id }) => id === question.id);
  const baseQuestion = questionIndex >= 0 && isFollowUpQuestion(question)
    ? [...questions.slice(0, questionIndex)]
      .reverse()
      .find((candidate) => !isFollowUpQuestion(candidate))
    : question;
  const rubricQuestion = baseQuestion ?? question;
  const anchor = rubricQuestion.rubricAnchors?.find(({ id }) => id === reply.followUp?.anchorId);
  const point = rubricQuestion.points.find(({ id }) => id === reply.followUp?.anchorId);
  if (!anchor || !point) return null;
  return {
    id: `followup-${turnId}`,
    text: reply.followUp.text,
    points: [{ ...point, keywords: [...point.keywords] }],
    feedback: '',
    rubricAnchors: [anchor],
    agentQuestion: rubricQuestion.agentQuestion
      ? {
          ...rubricQuestion.agentQuestion,
          id: `followup-${turnId}`,
          text: reply.followUp.text,
          claimIds: [],
          generic: true,
          followUpIntent: null,
          anchors: [anchor],
        }
      : undefined,
  };
}

export function isFollowUpQuestion(question: Question) {
  return question.id.startsWith('followup-');
}

export function applyCoachCoverage(session: InterviewSession, reply: ReviewReply): InterviewSession {
  if (reply.interviewId !== session.id
    || reply.bundleRevision !== session.bundleRevision
    || reply.evidenceRevision !== session.evidenceRevision
    || reply.rubricVersion !== session.rubricVersion) return session;

  const answers = { ...session.answers };
  for (const observation of reply.observations) {
    const answer = answers[observation.questionId];
    if (!answer
      || answer.turnId !== observation.answerId
      || answer.answerRevision !== observation.provenance.answerVersion) continue;
    if (observation.rating === 'covered' && answer.coverageStatus !== 'decision') {
      answers[observation.questionId] = {
        ...answer,
        covered: [...new Set([...answer.covered, observation.anchorId])],
      };
    }
    answers[observation.questionId] = {
      ...answers[observation.questionId],
      observations: [
        ...(answers[observation.questionId]?.observations ?? []).filter(
          (saved) => saved.anchorId !== observation.anchorId,
        ),
        observation,
      ],
    };
  }
  return { ...session, answers };
}

export function applyCoachFeedbackReply(
  session: InterviewSession,
  reply: CoachFeedbackReply,
): InterviewSession {
  if (reply.key.interviewId !== session.id
    || reply.bundleRevision !== session.bundleRevision
    || reply.evidenceRevision !== session.evidenceRevision
    || reply.rubricVersion !== session.rubricVersion) return session;
  const answer = session.answers[reply.key.questionId];
  if (!answer
    || answer.turnId !== reply.key.turnId
    || answer.answerRevision !== reply.key.answerVersion
    || answer.coachFeedbackStatus === 'ready') return session;
  const next = reply.status === 'ready'
    ? {
        ...answer,
        coachFeedbackStatus: 'ready' as const,
        coachFeedback: { ...reply.feedback },
        observations: reply.observations ? [...reply.observations] : answer.observations,
      }
    : { ...answer, coachFeedbackStatus: 'unavailable' as const, coachFeedback: undefined };
  return { ...session, answers: { ...session.answers, [reply.key.questionId]: next } };
}

export function markCoachFeedbackUnavailable(
  session: InterviewSession,
  questionId: string,
  turnId: string,
  answerVersion: string,
): InterviewSession {
  const answer = session.answers[questionId];
  if (!answer
    || answer.turnId !== turnId
    || answer.answerRevision !== answerVersion
    || answer.coachFeedbackStatus === 'ready') return session;
  return {
    ...session,
    answers: {
      ...session.answers,
      [questionId]: { ...answer, coachFeedbackStatus: 'unavailable', coachFeedback: undefined },
    },
  };
}

export function applyCoverageReply(session: InterviewSession, reply: CoverageReply): InterviewSession {
  if (reply.key.interviewId !== session.id
    || reply.bundleRevision !== session.bundleRevision
    || reply.evidenceRevision !== session.evidenceRevision
    || reply.rubricVersion !== session.rubricVersion) return session;
  const answer = session.answers[reply.key.questionId];
  if (!answer
    || answer.turnId !== reply.key.turnId
    || answer.answerRevision !== reply.key.answerVersion) return session;
  const coverageStatus = reply.source;
  if (reply.source === 'coach' && answer.coverageStatus === 'decision') return session;
  return {
    ...session,
    answers: {
      ...session.answers,
      [reply.key.questionId]: {
        ...answer,
        covered: reply.source === 'decision'
          ? [...reply.coveredAnchorIds]
          : [...new Set([...answer.covered, ...reply.coveredAnchorIds])],
        coverageStatus,
      },
    },
  };
}
