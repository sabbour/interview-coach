import { describe, expect, it } from 'vitest';
import {
  freshSetupPromptHistory,
  setupPromptHistory,
  setupPromptHistoryAfterKey,
  setupPromptHistoryDraft,
} from './setup-prompt-history';

describe('setup prompt history', () => {
  it('keeps history inside the current setup conversation and excludes packets', () => {
    const conversation = [
      { role: 'user', text: 'Product manager at Contoso' },
      { role: 'assistant', text: 'What round?' },
      { role: 'user', text: 'behavioral' },
      { role: 'user', text: '[Shared interview packet]', syntheticOnly: true },
    ];
    expect(setupPromptHistory(conversation)).toEqual([
      'Product manager at Contoso',
      'behavioral',
    ]);
    expect(setupPromptHistory([
      ...conversation,
      { role: 'assistant', text: 'Which ownership examples?' },
    ])).toEqual(setupPromptHistory(conversation));

    expect(setupPromptHistory([
      { role: 'user', text: 'Unrelated role at Fabrikam' },
    ])).toEqual(['Unrelated role at Fabrikam']);
  });

  it('recalls newest prompts, clamps at the oldest, and restores the draft', () => {
    const prompts = ['Product manager at Contoso', 'Focus on behavioral rounds'];
    const newest = setupPromptHistoryAfterKey(
      freshSetupPromptHistory(),
      prompts,
      'unfinished draft',
      'ArrowUp',
      0,
      0,
    )!;
    expect(setupPromptHistoryDraft(newest, prompts)).toBe('Focus on behavioral rounds');

    const oldest = setupPromptHistoryAfterKey(newest, prompts, '', 'ArrowUp', 0, 0)!;
    const boundary = setupPromptHistoryAfterKey(oldest, prompts, '', 'ArrowUp', 0, 0)!;
    expect(setupPromptHistoryDraft(boundary, prompts)).toBe('Product manager at Contoso');

    const forward = setupPromptHistoryAfterKey(boundary, prompts, '', 'ArrowDown', 0, 0)!;
    expect(setupPromptHistoryDraft(forward, prompts)).toBe('Focus on behavioral rounds');
    const restored = setupPromptHistoryAfterKey(forward, prompts, '', 'ArrowDown', 0, 0)!;
    expect(restored).toEqual({ index: -1, draft: 'unfinished draft' });
    expect(setupPromptHistoryDraft(restored, prompts)).toBe('unfinished draft');
  });

  it('leaves native navigation and selections alone', () => {
    const state = freshSetupPromptHistory();
    const prompts = ['Prior prompt'];
    expect(setupPromptHistoryAfterKey(state, prompts, 'draft', 'ArrowUp', 2, 2)).toBeNull();
    expect(setupPromptHistoryAfterKey(state, prompts, 'draft', 'ArrowUp', 0, 2)).toBeNull();
    expect(setupPromptHistoryAfterKey(state, prompts, 'draft', 'ArrowDown', 0, 0)).toBeNull();
    expect(setupPromptHistoryAfterKey(state, prompts, 'draft', 'ArrowUp', 0, 0, true)).toBeNull();
    expect(setupPromptHistoryAfterKey(state, prompts, 'draft', 'ArrowUp', 0, 0, false, true))
      .toBeNull();
    expect(setupPromptHistoryAfterKey(state, prompts, 'draft', 'ArrowLeft', 0, 0)).toBeNull();
  });
});
