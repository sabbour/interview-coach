import { mkdir } from 'node:fs/promises';

const failureMessage = 'The logs folder could not be opened. Open the location shown below.';

export async function openDiagnosticLogsFolder(
  directory: string,
  openPath: (path: string) => Promise<string>,
) {
  try {
    await mkdir(directory, { recursive: true });
  } catch {
    return {
      reply: { ok: false, message: failureMessage },
      reason: 'directory_unavailable',
    };
  }

  try {
    const errorMessage = await openPath(directory);
    return {
      reply: errorMessage
        ? { ok: false, message: failureMessage }
        : { ok: true, message: 'The logs folder is open.' },
      reason: errorMessage ? 'shell_open_failed' : null,
    };
  } catch {
    return {
      reply: { ok: false, message: failureMessage },
      reason: 'shell_open_failed',
    };
  }
}
