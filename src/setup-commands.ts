export const SETUP_COMMANDS = [
  { name: '/clear', description: 'Clear this setup conversation', action: 'Clear' },
  { name: '/attach', description: 'Add an interview packet', action: 'Attach' },
  { name: '/sample', description: 'Start a sample interview', action: 'Start' },
  { name: '/settings', description: 'Open Settings', action: 'Open' },
  { name: '/start', description: 'Start the ready interview plan', action: 'Start' },
  { name: '/interview', description: 'Use Interview practice mode', action: 'Mode' },
  { name: '/case', description: 'Use Case practice mode', action: 'Mode' },
  { name: '/writing', description: 'Use Writing / Pitch practice mode', action: 'Mode' },
] as const;

export type SetupCommand = (typeof SETUP_COMMANDS)[number];

export function setupCommandQuery(draft: string): string | null {
  if (!draft.startsWith('/')) return null;
  return draft.split(/\s/, 1)[0].toLowerCase();
}

export function setupCommandAfterKey(
  key: string,
  index: number,
  count: number,
  isComposing = false,
  hasModifier = false,
) {
  if (isComposing) return { action: 'ignore' as const };
  if (key === 'Enter' && hasModifier) return null;
  const nextIndex = setupCommandIndexAfterKey(index, key, count);
  if (nextIndex !== null) return { action: 'select' as const, index: nextIndex };
  if (key === 'Escape') return { action: 'dismiss' as const };
  if (key === 'Tab') return { action: 'complete' as const };
  if (key === 'Enter') return { action: 'execute' as const };
  return null;
}

export function setupCommandOptions(query: string): readonly SetupCommand[] {
  const matches = SETUP_COMMANDS.filter(({ name }) => name.startsWith(query));
  return matches.length ? matches : SETUP_COMMANDS;
}

export function isKnownSetupCommandQuery(query: string): boolean {
  return SETUP_COMMANDS.some(({ name }) => name.startsWith(query));
}

export function setupCommandIndexAfterKey(index: number, key: string, count: number): number | null {
  if (count < 1) return null;
  if (key === 'ArrowDown') return (index + 1 + count) % count;
  if (key === 'ArrowUp') return (index - 1 + count) % count;
  return null;
}

export function setupCommandCompletion(query: string, command: SetupCommand): string | null {
  return command.name.startsWith(query) ? `${command.name} ` : null;
}
