import { expect, it } from 'vitest';
import { auditPcbSource } from '../src/pcb-audit.js';

it('counts only live PCB copper, ignoring footprint graphics and retired records', () => {
  const text = [
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT"}|',
    '{"type":"LINE","id":"pad"}||{"layerId":1}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"LINE","id":"silk"}||{"layerId":3}|',
    '{"type":"LINE","id":"old"}||{"layerId":2}|',
    '{"type":"LINE","id":"old"}|||',
    '{"type":"LINE","id":"route"}||{"netName":"X","layerId":1,"startX":0,"startY":0,"endX":300,"endY":400,"width":10}|',
    '{"type":"VIA","id":"v"}||{"netName":"X","holeDiameter":12,"viaDiameter":24}|',
  ].join('\r\n');
  expect(auditPcbSource(text)).toMatchObject({
    totalMm: 12.7, minWidthMil: 10, vias: 1, nets: { X: { topMm: 12.7, bottomMm: 0, vias: 1 } },
  });
  expect(() => auditPcbSource(text + '\n' + text)).toThrow(/one PCB/);
});
