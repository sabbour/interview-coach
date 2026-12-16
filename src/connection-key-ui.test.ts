import { describe, expect, it } from 'vitest';
import { SAVED_KEY_MASK, keyFieldPresentation } from './connection-key-ui';

describe('saved connection key presentation', () => {
  it('shows only a decorative mask for the exact saved endpoint', () => {
    const presentation = keyFieldPresentation(
      'https://saved.example',
      { endpoint: 'https://saved.example', configured: true },
      '',
    );
    expect(presentation).toMatchObject({
      configured: true,
      hasDraft: false,
      placeholder: SAVED_KEY_MASK,
      statusText: 'Saved for this endpoint',
      testDraft: undefined,
      canSave: false,
    });
  });

  it('does not show saved state for an endpoint that is missing or different', () => {
    expect(keyFieldPresentation(
      'https://new.example',
      { endpoint: 'https://saved.example', configured: true },
      '',
    )).toMatchObject({
      configured: false,
      placeholder: undefined,
      statusText: 'Key not saved',
    });
    expect(keyFieldPresentation(
      'https://new.example',
      { endpoint: '', configured: false },
      '',
    ).placeholder).toBeUndefined();
  });

  it('keeps a timed-out status distinct from a missing key', () => {
    expect(keyFieldPresentation(
      'https://saved.example',
      { endpoint: 'https://saved.example', configured: false, error: 'timeout' },
      '',
    )).toMatchObject({
      configured: false,
      placeholder: undefined,
      statusText: 'Saved-key status unavailable',
    });
  });

  it('uses a new draft for Test and restores the indicator after Cancel', () => {
    const draft = keyFieldPresentation(
      'https://saved.example',
      { endpoint: 'https://saved.example', configured: true },
      'replacement-key',
    );
    expect(draft.placeholder).toBeUndefined();
    expect(draft.testDraft).toBe('replacement-key');
    expect(draft.canSave).toBe(true);

    const cancelled = keyFieldPresentation(
      'https://saved.example',
      { endpoint: 'https://saved.example', configured: true },
      '',
    );
    expect(cancelled.placeholder).toBe(SAVED_KEY_MASK);
    expect(cancelled.testDraft).toBeUndefined();
  });
});
