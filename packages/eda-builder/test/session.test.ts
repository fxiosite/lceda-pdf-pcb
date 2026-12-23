import { describe, expect, it, vi } from 'vitest';
import { LcedaSessionManager, type LcedaCliRunner } from '../src/session.js';

function createMockRunner(): LcedaCliRunner {
  return {
    doctor: vi.fn().mockResolvedValue({ ok: true, value: { connected: true, versionMatch: true } }),
    openProject: vi.fn().mockResolvedValue({ ok: true, value: { sessionId: 'sess-001' } }),
    listSessions: vi.fn().mockResolvedValue({ ok: true, value: [] }),
    closeSession: vi.fn().mockResolvedValue({ ok: true }),
    invoke: vi.fn().mockResolvedValue({ ok: true, value: {} }),
    formatValidate: vi.fn().mockResolvedValue({ ok: true, value: { ok: true } }),
  };
}

describe('LcedaSessionManager', () => {
  it('always closes headless session with --destroy even when callback throws', async () => {
    const runner = createMockRunner();
    const mgr = new LcedaSessionManager(runner);

    await expect(
      mgr.withHeadlessSession('/tmp/demo.eprj3', async () => {
        throw new Error('boom inside invoke');
      }),
    ).rejects.toThrow('boom inside invoke');

    expect(runner.openProject).toHaveBeenCalledWith('/tmp/demo.eprj3', true);
    expect(runner.closeSession).toHaveBeenCalledWith('sess-001', true);
  });

  it('closes session and throws if doctor reports disconnected after open', async () => {
    const runner = createMockRunner();
    runner.doctor = vi.fn().mockResolvedValue({
      ok: true,
      value: { connected: false, versionMatch: true },
    });
    const mgr = new LcedaSessionManager(runner);

    await expect(mgr.withHeadlessSession('/tmp/demo.eprj3', async () => 'ok')).rejects.toThrow(
      /unhealthy/,
    );
    expect(runner.closeSession).toHaveBeenCalledWith('sess-001', true);
  });
});
