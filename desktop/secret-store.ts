import { spawn } from 'node:child_process';

export type SecretStoreErrorCode = 'store_unavailable' | 'access_denied' | 'timeout';

export class SecretStoreError extends Error {
  constructor(readonly code: SecretStoreErrorCode) {
    super(code);
    this.name = 'SecretStoreError';
  }
}

export interface SecretStore {
  get(target: string): Promise<string | null>;
  set(target: string, secret: string): Promise<void>;
  delete(target: string): Promise<void>;
}

type StoreOperation = 'read' | 'write' | 'delete';
type StoreReply = { ok: true; found?: boolean; secret?: string } | { ok: false; error: SecretStoreErrorCode };

const MAX_SECRET_BYTES = 4_096;
const MAX_OUTPUT_BYTES = 8_192;
const STORE_TIMEOUT_MS = 5_000;

export class WindowsCredentialSecretStore implements SecretStore {
  constructor(
    private readonly scriptPath: string,
    private readonly platform = process.platform,
  ) {}

  async get(target: string) {
    const reply = await this.invoke('read', target);
    if (!reply.found) return null;
    if (typeof reply.secret !== 'string') throw new SecretStoreError('store_unavailable');
    return reply.secret;
  }

  async set(target: string, secret: string) {
    if (!secret || Buffer.byteLength(secret, 'utf8') > MAX_SECRET_BYTES
      || /[\u0000-\u001f\u007f]/.test(secret)) {
      throw new SecretStoreError('store_unavailable');
    }
    await this.invoke('write', target, secret);
  }

  async delete(target: string) {
    await this.invoke('delete', target);
  }

  private invoke(operation: StoreOperation, target: string, secret?: string): Promise<StoreReply & { ok: true }> {
    if (this.platform !== 'win32' || !/^InterviewCoach\/v1\/(?:foundry|decision|speech)\/[a-f0-9]{64}$/.test(target)) {
      return Promise.reject(new SecretStoreError('store_unavailable'));
    }

    return new Promise((resolve, reject) => {
      const childEnvironment = { ...process.env };
      delete childEnvironment.INTERVIEW_COACH_FOUNDRY_API_KEY;
      delete childEnvironment.INTERVIEW_COACH_DECISION_API_KEY;
      delete childEnvironment.INTERVIEW_COACH_SPEECH_API_KEY;
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn('powershell.exe', [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          this.scriptPath,
          operation,
          target,
        ], {
          shell: false,
          windowsHide: true,
          env: childEnvironment,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch {
        reject(new SecretStoreError('store_unavailable'));
        return;
      }

      const stdout: Buffer[] = [];
      let outputBytes = 0;
      let settled = false;
      const finish = (error?: SecretStoreError, reply?: StoreReply & { ok: true }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (error) reject(error);
        else if (reply) resolve(reply);
        else reject(new SecretStoreError('store_unavailable'));
      };
      const timeout = setTimeout(() => {
        child.kill();
        finish(new SecretStoreError('timeout'));
      }, STORE_TIMEOUT_MS);
      const input = child.stdin;
      const output = child.stdout;
      const errorOutput = child.stderr;
      if (!input || !output || !errorOutput) {
        child.kill();
        finish(new SecretStoreError('store_unavailable'));
        return;
      }
      output.on('data', (chunk: Buffer) => {
        outputBytes += chunk.byteLength;
        if (outputBytes > MAX_OUTPUT_BYTES) {
          child.kill();
          finish(new SecretStoreError('store_unavailable'));
          return;
        }
        stdout.push(Buffer.from(chunk));
      });
      errorOutput.resume();
      child.once('error', () => finish(new SecretStoreError('store_unavailable')));
      child.once('close', (code) => {
        if (settled) return;
        if (code !== 0) {
          finish(new SecretStoreError('store_unavailable'));
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(stdout, outputBytes).toString('utf8')) as StoreReply;
          if (!parsed || typeof parsed !== 'object' || parsed.ok !== true) {
            const error = parsed && typeof parsed === 'object' && parsed.ok === false
              ? parsed.error
              : 'store_unavailable';
            finish(new SecretStoreError(error));
            return;
          }
          finish(undefined, parsed);
        } catch {
          finish(new SecretStoreError('store_unavailable'));
        }
      });

      const request = JSON.stringify(secret === undefined ? {} : { secret });
      input.once('error', () => finish(new SecretStoreError('store_unavailable')));
      input.end(request, 'utf8');
    });
  }
}
