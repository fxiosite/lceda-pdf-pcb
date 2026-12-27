import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('stages only missing display fields and never overwrites its input or an existing file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eda-stage-'));
  try {
    const source = join(dir, 'input.epcb2');
    const target = join(dir, 'output.epcb2');
    const script = fileURLToPath(new URL('../scripts/stage-display-defaults.mjs', import.meta.url));
    const input = '{"type":"ATTR"}|||\n{"type":"PREFERENCE"}||{"snap":true}|\n{"type":"LINE"}||{"x":2}|';
    writeFileSync(source, input);
    const run = () => execFileSync(process.execPath, [script, source, target], { stdio: 'pipe' });
    run();
    expect(readFileSync(target, 'utf8')).toBe(input.replace('"snap":true', '"snap":true,"preferenceConfig":{}'));
    expect(() => run()).toThrow();
    expect(readFileSync(source, 'utf8')).toBe(input);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
