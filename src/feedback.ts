export type FeedbackState = {
  answerActive: boolean;
  pending: boolean;
  played: boolean;
};

export const freshFeedback = (): FeedbackState => ({
  answerActive: true,
  pending: false,
  played: false,
});

export function requestFeedback(state: FeedbackState): FeedbackState {
  if (state.played || state.pending) return state;
  return { ...state, pending: true };
}

export function finishAnswer(state: FeedbackState): {
  state: FeedbackState;
  playNow: boolean;
} {
  const playNow = state.pending && !state.played;
  return {
    state: {
      answerActive: false,
      pending: false,
      played: state.played || playNow,
    },
    playNow,
  };
}
