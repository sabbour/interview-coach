import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DESKTOP_APP_NAME = 'Interview Coach';

const smokeFlags = new Set([
  '--smoke',
  '--foundry-smoke',
  '--foundry-local-smoke',
  '--foundry-capture-smoke',
  '--secret-store-smoke',
  '--speech-smoke',
]);

export function isDesktopSmokeRun(args: readonly string[]) {
  return args.some((argument) => smokeFlags.has(argument));
}

export function resolveSmokeUserDataPath(args: readonly string[], tempDirectory = os.tmpdir()) {
  if (!isDesktopSmokeRun(args)) return null;

  const profileArg = args.find((argument) =>
    (args.includes('--smoke') && args.includes('--setup-chat-smoke')
      && argument.startsWith('--setup-chat-profile='))
    || (args.includes('--foundry-capture-smoke')
      && argument.startsWith('--capture-user-data=')));
  const configuredPath = profileArg?.slice(profileArg.indexOf('=') + 1);
  return configuredPath
    ? path.resolve(configuredPath)
    : mkdtempSync(path.join(tempDirectory, 'interview-coach-smoke-'));
}
