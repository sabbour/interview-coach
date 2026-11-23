type ComposerKeyboardEvent = Pick<
  KeyboardEvent,
  'key' | 'keyCode' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'isComposing' | 'repeat'
>;

export const composerEnterAction = (event: ComposerKeyboardEvent) => {
  if (event.key !== 'Enter') return 'ignore';
  if (event.isComposing || event.keyCode === 229) return 'ignore';
  if (event.shiftKey) return 'block';
  if (event.repeat) return 'block';
  if (event.ctrlKey) {
    return event.altKey || event.metaKey ? 'ignore' : 'newline';
  }
  if (event.altKey || event.metaKey) return 'ignore';
  return 'submit';
};

export const insertComposerNewline = (value: string, start: number, end: number) => ({
  value: `${value.slice(0, start)}\n${value.slice(end)}`,
  caret: start + 1,
});
