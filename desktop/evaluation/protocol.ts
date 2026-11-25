import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MAX_PROTOCOL_FILE_BYTES = 8 * 1024 * 1024;

export async function writeAtomicJson(filePath: string, value: unknown) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
    let renameError: unknown;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await rename(temporaryPath, filePath);
        renameError = null;
        break;
      } catch (error) {
        renameError = error;
        const code = error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code)
          : '';
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
      }
    }
    if (renameError) throw renameError;
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function readJsonFile(filePath: string): Promise<unknown> {
  const info = await lstat(filePath);
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_PROTOCOL_FILE_BYTES) {
    throw new TypeError('Protocol file is not a regular file within the size limit.');
  }
  return JSON.parse(await readFile(filePath, 'utf8')) as unknown;
}

export type ProtocolReadResult<T> =
  | { status: 'responded'; response: T }
  | { status: 'pending' }
  | { status: 'timed_out' };

export type ProtocolValidator<T> = (value: unknown) => T;

export type AutomaticProtocolResponder = {
  respond<T>(request: unknown, validate: ProtocolValidator<T>): Promise<T>;
};

export interface EvaluationProtocol {
  readonly automatic: boolean;
  request<T>(
    requestId: string,
    request: unknown,
    timeoutMs: number,
    validate: ProtocolValidator<T>,
    canonicalize?: (value: unknown) => unknown,
  ): Promise<ProtocolReadResult<T>>;
}

export class FileCopilotProtocol {
  readonly requestDirectory: string;
  readonly responseDirectory: string;
  readonly automatic: boolean;

  constructor(
    readonly directory: string,
    private readonly automaticResponder?: AutomaticProtocolResponder,
  ) {
    this.requestDirectory = path.join(directory, 'copilot', 'requests');
    this.responseDirectory = path.join(directory, 'copilot', 'responses');
    this.automatic = Boolean(automaticResponder);
  }

  async request<T>(
    requestId: string,
    request: unknown,
    timeoutMs: number,
    validate: (value: unknown) => T,
    canonicalize: (value: unknown) => unknown = (value) => value,
  ): Promise<ProtocolReadResult<T>> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
      throw new TypeError('Protocol request ID must be a UUID.');
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > 24 * 60 * 60 * 1000) {
      throw new TypeError('Protocol timeout is invalid.');
    }
    await mkdir(this.requestDirectory, { recursive: true });
    await mkdir(this.responseDirectory, { recursive: true });
    const requestPath = path.join(this.requestDirectory, `${requestId}.json`);
    const responsePath = path.join(this.responseDirectory, `${requestId}.json`);
    const publishedRequest = canonicalize(request);
    try {
      const current = await readJsonFile(requestPath);
      if (JSON.stringify(canonicalize(current)) !== JSON.stringify(publishedRequest)) {
        throw new Error('Protocol request ID already names different content.');
      }
      if (JSON.stringify(current) !== JSON.stringify(publishedRequest)) {
        await writeAtomicJson(requestPath, publishedRequest);
      }
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error
        && (error as { code?: string }).code === 'ENOENT')) throw error;
      await writeAtomicJson(requestPath, publishedRequest);
    }

    if (this.automaticResponder) {
      try {
        return { status: 'responded', response: validate(await readJsonFile(responsePath)) };
      } catch (error) {
        const missing = error && typeof error === 'object' && 'code' in error
          && (error as { code?: string }).code === 'ENOENT';
        if (!missing && error instanceof SyntaxError) {
          // A malformed saved response can be replaced by the automatic service.
        } else if (!missing && !(error instanceof TypeError)) {
          throw error;
        }
      }
      const response = await this.automaticResponder.respond(publishedRequest, validate);
      await writeAtomicJson(responsePath, response);
      return { status: 'responded', response: validate(await readJsonFile(responsePath)) };
    }

    const deadline = Date.now() + timeoutMs;
    do {
      try {
        return { status: 'responded', response: validate(await readJsonFile(responsePath)) };
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error
          && (error as { code?: string }).code === 'ENOENT') {
          if (timeoutMs === 0) return { status: 'pending' };
        } else {
          throw error;
        }
      }
      if (Date.now() >= deadline) return { status: 'timed_out' };
      await new Promise((resolve) => setTimeout(resolve, Math.min(250, deadline - Date.now())));
    } while (Date.now() <= deadline);
    return { status: 'timed_out' };
  }
}
