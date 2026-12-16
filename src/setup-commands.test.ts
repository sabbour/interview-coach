import { describe, expect, it } from 'vitest';
import {
  SETUP_COMMANDS,
  setupCommandAfterKey,
  setupCommandCompletion,
  setupCommandIndexAfterKey,
  setupCommandOptions,
  setupCommandQuery,
  isKnownSetupCommandQuery,
} from './setup-commands';

describe('setup commands', () => {
  it('lists matching commands and keeps unknown slash commands local', () => {
    expect(setupCommandQuery('/cl')).toBe('/cl');
    expect(setupCommandOptions('/cl').map(({ name }) => name)).toEqual(['/clear']);
    expect(setupCommandOptions('/unknown')).toEqual(SETUP_COMMANDS);
    expect(isKnownSetupCommandQuery('/cl')).toBe(true);
    expect(isKnownSetupCommandQuery('/unknown')).toBe(false);
    expect(SETUP_COMMANDS.map(({ action }) => action)).toEqual([
      'Clear',
      'Attach',
      'Start',
      'Open',
      'Start',
      'Mode',
      'Mode',
      'Mode',
    ]);
    expect(setupCommandQuery(' /clear')).toBeNull();
  });

  it('cycles command selection and completes only matching commands', () => {
    expect(setupCommandIndexAfterKey(0, 'ArrowUp', 5)).toBe(4);
    expect(setupCommandIndexAfterKey(4, 'ArrowDown', 5)).toBe(0);
    expect(setupCommandIndexAfterKey(0, 'Enter', 5)).toBeNull();
    expect(setupCommandCompletion('/sta', SETUP_COMMANDS[4])).toBe('/start ');
    expect(setupCommandCompletion('/bad', SETUP_COMMANDS[4])).toBeNull();
    expect(setupCommandOptions('/wr').map(({ name }) => name)).toEqual(['/writing']);
  });

  it('handles command keys and leaves IME input alone', () => {
    expect(setupCommandAfterKey('ArrowDown', 0, 5)).toEqual({ action: 'select', index: 1 });
    expect(setupCommandAfterKey('Tab', 0, 5)).toEqual({ action: 'complete' });
    expect(setupCommandAfterKey('Enter', 0, 5)).toEqual({ action: 'execute' });
    expect(setupCommandAfterKey('Escape', 0, 5)).toEqual({ action: 'dismiss' });
    expect(setupCommandAfterKey('Enter', 0, 5, true)).toEqual({ action: 'ignore' });
    expect(setupCommandAfterKey('Enter', 0, 5, false, true)).toBeNull();
  });
});
