import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface CliEnvelope<T = unknown> {
  ok: boolean;
  value?: T;
  error?: {
    code?: string;
    message?: string;
  };
}

export interface DoctorValue {
  connected: boolean;
  versionMatch: boolean;
  clientVersion?: string;
  apiVersion?: string;
}

export interface SessionInfo {
  sessionId: string;
  origin?: 'cli' | 'user' | string;
  path?: string;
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
  constructor(private readonly executable = process.env.LCEDA_PRO_BIN ?? 'lceda-pro') {}

  private async runJson<T>(cliArgs: string[], timeoutMs = 120_000): Promise<CliEnvelope<T>> {
    const { stdout } = await execFileAsync(this.executable, cliArgs, {
      timeout: timeoutMs,
      maxBuffer: 20 * 1024 * 1024,
    });
    const trimmed = stdout.trim();
    if (!trimmed) {
      return { ok: false, error: { code: 'EMPTY_STDOUT', message: 'lceda-pro returned empty output' } };
    }
    return JSON.parse(trimmed) as CliEnvelope<T>;
  }

  doctor(): Promise<CliEnvelope<DoctorValue>> {
    return this.runJson<DoctorValue>(['doctor'], 30_000);
  }

  openProject(projectPath?: string, headless = true): Promise<CliEnvelope<{ sessionId: string }>> {
    const args = ['open', '--headless', headless ? 'true' : 'false'];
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
    const opened = await this.runner.openProject(projectPath, true);
    if (!opened.ok || !opened.value?.sessionId) {
      throw new Error(
        `Failed to open session (${projectPath ?? 'blank'}): ${opened.error?.message ?? 'unknown'}`,
      );
    }
    const { sessionId } = opened.value;
    try {
      await this.assertHealthy();
      return await fn(sessionId);
    } finally {
      await this.runner.closeSession(sessionId, true).catch(() => {
        // Best-effort cleanup so original error is never masked
      });
    }
  }
}
