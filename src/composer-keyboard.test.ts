import { describe, expect, it } from 'vitest';
import { composerEnterAction, insertComposerNewline } from './composer-keyboard';

const enter = (overrides: Partial<KeyboardEvent> = {}) => ({
  key: 'Enter',
  keyCode: 13,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  isComposing: false,
  repeat: false,
  ...overrides,
});

describe('composer keyboard handling', () => {
  it('submits on plain Enter', () => {
    expect(composerEnterAction(enter())).toBe('submit');
  });

  it.each([
    ['Ctrl+Enter', { ctrlKey: true }, 'newline'],
    ['Meta+Enter', { metaKey: true }, 'ignore'],
    ['Shift+Enter', { shiftKey: true }, 'block'],
    ['Ctrl+Shift+Enter', { ctrlKey: true, shiftKey: true }, 'block'],
    ['Alt+Enter', { altKey: true }, 'ignore'],
    ['IME composition', { isComposing: true }, 'ignore'],
    ['IME composition with Shift+Enter', { isComposing: true, shiftKey: true }, 'ignore'],
    ['IME key code', { keyCode: 229 }, 'ignore'],
    ['IME key code with Shift+Enter', { keyCode: 229, shiftKey: true }, 'ignore'],
    ['a repeated key', { repeat: true }, 'block'],
    ['a different key', { key: 'Escape' }, 'ignore'],
  ] as const)('handles %s', (_name, overrides, action) => {
    expect(composerEnterAction(enter(overrides))).toBe(action);
  });

  it('inserts a newline at the selection and returns the caret position', () => {
    expect(insertComposerNewline('first last', 5, 6)).toEqual({
      value: 'first\nlast',
      caret: 6,
    });
  });
});
