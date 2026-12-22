import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DESKTOP_APP_NAME = 'Interview Coach';

export function resolveDesktopPackageFamilyName(executablePath: string) {
  const packageDirectory = path.win32.basename(path.win32.dirname(path.win32.dirname(executablePath)));
  const match = packageDirectory.match(/^(.+)_\d+\.\d+\.\d+\.\d+_[^_]+__([A-Za-z0-9]+)$/);
  return match ? `${match[1]}_${match[2]}` : null;
}

export function resolveDesktopLogsDirectory({
  platform,
  packaged,
  userDataPath,
  executablePath = '',
  localAppDataPath = process.env.LOCALAPPDATA,
  smokeRun = false,
}: {
  platform: NodeJS.Platform;
  packaged: boolean;
  userDataPath: string;
  executablePath?: string;
  localAppDataPath?: string;
  smokeRun?: boolean;
}) {
  if (smokeRun || platform !== 'win32' || !packaged) {
    return path.join(userDataPath, 'logs');
  }
  const packageFamilyName = resolveDesktopPackageFamilyName(executablePath);
  const localRoot = localAppDataPath?.trim() || path.join(os.homedir(), 'AppData', 'Local');
  return packageFamilyName
    ? path.join(localRoot, 'Packages', packageFamilyName, 'LocalCache', 'Roaming',
      DESKTOP_APP_NAME, 'logs')
    : path.join(userDataPath, 'logs');
}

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
