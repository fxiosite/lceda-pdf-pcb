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

  it('cleans up if the bridge stays disconnected after open', async () => {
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

  it('starts a cold client and accepts a closed history entry', async () => {
    const runner = createMockRunner();
    vi.mocked(runner.doctor).mockResolvedValueOnce({
      ok: true, value: { connected: false, versionMatch: null },
    });
    vi.mocked(runner.listSessions).mockResolvedValueOnce({ ok: true, value: [] })
      .mockResolvedValueOnce({ ok: true, value: [{ sessionId: 'sess-001', status: 'closed' }] });
    await expect(new LcedaSessionManager(runner).withHeadlessSession(undefined, async () => 'ready'))
      .resolves.toBe('ready');
    expect(runner.doctor).toHaveBeenCalledTimes(2);
  });

  it('rejects a connected incompatible bridge before open', async () => {
    const runner = createMockRunner();
    vi.mocked(runner.doctor).mockResolvedValueOnce({
      ok: true, value: { connected: true, versionMatch: false },
    });
    await expect(new LcedaSessionManager(runner).withHeadlessSession(undefined, vi.fn()))
      .rejects.toThrow(/incompatible/);
    expect(runner.openProject).not.toHaveBeenCalled();
  });

  it('never destroys an existing session returned by open', async () => {
    const runner = createMockRunner();
    runner.listSessions = vi.fn().mockResolvedValue({ ok: true, value: [{ sessionId: 'sess-001' }] });
    const work = vi.fn();
    await expect(new LcedaSessionManager(runner).withHeadlessSession(undefined, work))
      .rejects.toThrow(/pre-existing/);
    expect(work).not.toHaveBeenCalled();
    expect(runner.closeSession).not.toHaveBeenCalled();
  });

  it('reports cleanup failure after successful work', async () => {
    const runner = createMockRunner();
    runner.closeSession = vi.fn().mockResolvedValue({ ok: false });
    await expect(new LcedaSessionManager(runner).withHeadlessSession(undefined, async () => true))
      .rejects.toThrow(/cleanup/);
  });
});
