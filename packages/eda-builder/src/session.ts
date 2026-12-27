import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface CliEnvelope<T = unknown> {
  ok: boolean;
  evidenceError?: Error;
  value?: T;
  error?: {
    code?: string;
    message?: string;
  };
}

export interface DoctorValue {
  connected: boolean;
  versionMatch: boolean | null;
  clientVersion?: string;
  apiVersion?: string;
}

export interface SessionInfo {
  sessionId: string;
  status?: string;
  origin?: 'cli' | 'user' | string;
  path?: string | null;
}

export interface FormatValidateValue {
  ok: boolean;
  summary?: {
    errors: number;
    warnings: number;
  };
  problems?: Array<{
    file?: string;
    line?: number;
    severity?: string;
    message: string;
  }>;
}

export interface LcedaCliRunner {
  doctor(): Promise<CliEnvelope<DoctorValue>>;
  openProject(projectPath?: string, headless?: boolean): Promise<CliEnvelope<{ sessionId: string }>>;
  listSessions(): Promise<CliEnvelope<SessionInfo[]>>;
  closeSession(sessionId: string, destroy?: boolean): Promise<CliEnvelope<unknown>>;
  invoke<T = unknown>(
    sessionId: string,
    codeFile: string,
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<CliEnvelope<T>>;
  formatValidate(filePath: string, lenient?: boolean): Promise<CliEnvelope<FormatValidateValue>>;
}

export class RealLcedaCliRunner implements LcedaCliRunner {
  private sequence = 0;

  constructor(
    private readonly executable = process.env.LCEDA_PRO_BIN ?? 'lceda-pro',
    private readonly evidenceDir?: string,
  ) {}

  private async runJson<T>(cliArgs: string[], timeoutMs = 120_000): Promise<CliEnvelope<T>> {
    const prefix = String(++this.sequence).padStart(2, '0') + '-' + cliArgs[0];
    const record = async (suffix: string, data: string) => {
      if (!this.evidenceDir) return;
      await mkdir(this.evidenceDir, { recursive: true });
      await writeFile(path.join(this.evidenceDir, prefix + suffix), data);
    };
    let trimmed: string;
    try {
      const { stdout } = await execFileAsync(this.executable, cliArgs, {
        timeout: timeoutMs,
        maxBuffer: 20 * 1024 * 1024,
      });
      trimmed = stdout.trim();
    } catch (error) {
      const failure = error as Error & { stdout?: string; stderr?: string; code?: string };
      await record('.error.json', JSON.stringify({
        code: failure.code, stdout: failure.stdout, stderr: failure.stderr,
      }));
      throw error;
    }
    if (!trimmed) {
      await record('.json', trimmed);
      return { ok: false, error: { code: 'EMPTY_STDOUT', message: 'lceda-pro returned empty output' } };
    }
    const result = JSON.parse(trimmed) as CliEnvelope<T>;
    try {
      await record('.json', trimmed);
    } catch (error) {
      // Let the headless session manager take ownership before reporting the failure.
      if (cliArgs[0] !== 'open' || cliArgs.includes('--no-headless') || !result.ok) throw error;
      result.evidenceError = error as Error;
    }
    return result;
  }

  doctor(): Promise<CliEnvelope<DoctorValue>> {
    return this.runJson<DoctorValue>(['doctor'], 30_000);
  }

  openProject(projectPath?: string, headless = true): Promise<CliEnvelope<{ sessionId: string }>> {
    const args = headless ? ['open'] : ['open', '--no-headless'];
    if (projectPath) {
      args.push('--path', projectPath.replace(/\\/g, '/'));
    }
    return this.runJson<{ sessionId: string }>(args, 60_000);
  }

  listSessions(): Promise<CliEnvelope<SessionInfo[]>> {
    return this.runJson<SessionInfo[]>(['session', 'list'], 30_000);
  }

  closeSession(sessionId: string, destroy = true): Promise<CliEnvelope<unknown>> {
    const args = ['session', 'close', '--session', sessionId];
    if (destroy) args.push('--destroy');
    return this.runJson<unknown>(args, 30_000);
  }

  invoke<T = unknown>(
    sessionId: string,
    codeFile: string,
    args: Record<string, unknown>,
    timeoutMs = 120_000,
  ): Promise<CliEnvelope<T>> {
    const normalizedFile = codeFile.replace(/\\/g, '/');
    return this.runJson<T>(
      [
        'invoke',
        '--session',
        sessionId,
        '--args',
        JSON.stringify(args),
        '--code-file',
        normalizedFile,
        '--timeout',
        String(timeoutMs),
      ],
      timeoutMs + 10_000,
    );
  }

  formatValidate(filePath: string, lenient = false): Promise<CliEnvelope<FormatValidateValue>> {
    const args = ['format', 'validate', '--file', filePath.replace(/\\/g, '/')];
    if (lenient) args.push('--lenient');
    return this.runJson<FormatValidateValue>(args, 30_000);
  }
}

/**
 * Safe session lifecycle manager: verifies doctor health, opens a dedicated headless session,
 * and ALWAYS closes it with `--destroy` in `finally` (never touches `origin: "user"` sessions).
 */
function normalizeProjectPath(value: string): string {
  const normalized = value.replace(/\\/g, '/');
  if (process.platform === 'win32' || /^[A-Za-z]:\//.test(normalized)) {
    return path.win32.resolve(normalized).toLowerCase();
  }
  return path.resolve(normalized);
}

export class LcedaSessionManager {
  constructor(private readonly runner: LcedaCliRunner) {}

  async assertHealthy(): Promise<DoctorValue> {
    const res = await this.runner.doctor();
    if (!res.ok || !res.value) {
      throw new Error(`lceda-pro doctor failed: ${res.error?.message ?? 'unknown error'}`);
    }
    if (!res.value.connected || !res.value.versionMatch) {
      throw new Error(
        `lceda-pro unhealthy (connected=${res.value.connected}, versionMatch=${res.value.versionMatch})`,
      );
    }
    return res.value;
  }

  async withHeadlessSession<T>(
    projectPath: string | undefined,
    fn: (sessionId: string) => Promise<T>,
  ): Promise<T> {
    // A cold client has no bridge until open creates the first CLI window.
    const initial = await this.runner.doctor();
    if (!initial.ok || !initial.value ||
        (initial.value.connected !== false && !initial.value.versionMatch)) {
      throw new Error(initial.error?.message ?? 'lceda-pro preflight failed or incompatible version');
    }
    const before = await this.runner.listSessions();
    if (!before.ok || !Array.isArray(before.value)) throw new Error('Cannot list sessions');
    const requested = projectPath && normalizeProjectPath(projectPath);
    if (requested && before.value.some((s) =>
      s.status !== 'closed' && s.path && normalizeProjectPath(s.path) === requested)) {
      throw new Error('Project already open. Refusing to overwrite an active session.');
    }
    const opened = await this.runner.openProject(projectPath, true);
    if (!opened.ok || !opened.value?.sessionId) {
      throw new Error(
        `Failed to open session (${projectPath ?? 'blank'}): ${opened.error?.message ?? 'unknown'}`,
      );
    }
    const { sessionId } = opened.value;
    if (before.value.some((s) => s.sessionId === sessionId)) {
      throw new Error('Refusing to modify or destroy a pre-existing session');
    }
    let failed = false;
    try {
      if (opened.evidenceError) throw opened.evidenceError;
      await this.assertHealthy();
      return await fn(sessionId);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      try {
        const closed = await this.runner.closeSession(sessionId, true);
        const after = await this.runner.listSessions();
        if (!closed.ok || !after.ok || !Array.isArray(after.value) ||
            after.value.some((s) => s.sessionId === sessionId && s.status !== 'closed')) {
          throw new Error(`Session cleanup unconfirmed: ${sessionId}`);
        }
      } catch (error) {
        if (!failed) throw error;
        console.error('Session cleanup failed', sessionId, error);
      }
    }
  }
}
