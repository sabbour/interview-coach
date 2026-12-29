type SetupPromptTurn = {
  role: string;
  text: string;
  syntheticOnly?: boolean;
};

export type SetupPromptHistoryState = {
  index: number;
  draft: string;
};

export const freshSetupPromptHistory = (): SetupPromptHistoryState => ({
  index: -1,
  draft: '',
});

// Derive history from this in-memory Setup conversation only; never persist prompt text.
export function setupPromptHistory(turns: readonly SetupPromptTurn[]): string[] {
  return turns
    .filter((turn) => turn.role === 'user' && !turn.syntheticOnly && turn.text.trim())
    .map((turn) => turn.text);
}

export function setupPromptHistoryAfterKey(
  state: SetupPromptHistoryState,
  prompts: readonly string[],
  draft: string,
  key: string,
  selectionStart: number,
  selectionEnd: number,
  isComposing = false,
  hasModifier = false,
): SetupPromptHistoryState | null {
  if (isComposing || hasModifier || key !== 'ArrowUp' && key !== 'ArrowDown'
    || prompts.length === 0) return null;

  if (state.index < 0) {
    if (key !== 'ArrowUp' || selectionStart !== 0 || selectionEnd !== 0) return null;
    return {
      index: prompts.length - 1,
      draft,
    };
  }

  if (selectionStart !== selectionEnd) return null;
  if (key === 'ArrowUp') {
    return {
      ...state,
      index: Math.max(0, state.index - 1),
    };
  }
  return state.index + 1 < prompts.length
    ? { ...state, index: state.index + 1 }
    : { index: -1, draft: state.draft };
}

export function setupPromptHistoryDraft(
  state: SetupPromptHistoryState,
  prompts: readonly string[],
): string {
  return state.index < 0 ? state.draft : prompts[state.index] ?? state.draft;
}
