import { describe, expect, it } from 'vitest';
import { parseDesignSpec } from '@pdf2eda/spec-schema';
import { evaluateLibGate, normalizePassiveValue } from '../src/lib-gate.js';

describe('lib-gate (7-rule anti-hallucination BOM gate)', () => {
  it('normalizes equivalent resistor and capacitor values across units', () => {
    expect(normalizePassiveValue('10kΩ')).toEqual({ kind: 'R', base: 10_000 });
    expect(normalizePassiveValue('10mΩ').base).toBeCloseTo(0.01);
    expect(normalizePassiveValue('100nF').base).toBeCloseTo(1e-7);
    expect(normalizePassiveValue('0.1µF').base).toBeCloseTo(1e-7);
  });

  it('passes valid LCSC parts and rejects hallucinated/mismatched C-IDs', () => {
    const spec = parseDesignSpec({
      meta: { projectName: 'LibGate-Test', schematicName: 'SCH1', pcbName: 'PCB1', sourcePdf: 'a.pdf' },
      bom: [
        { item: 1, type: 'Resistor', designators: ['R1'], qty: 1, footprint: 'R0603', value: '5.1kΩ', lcsc: 'C23186' },
        { item: 2, type: 'Capacitor', designators: ['C3'], qty: 1, footprint: 'C0603', value: '100nF', lcsc: 'C14663' },
        { item: 3, type: 'Resistor', designators: ['R99'], qty: 1, footprint: 'R0603', value: '10kΩ', lcsc: 'C999999' },
      ],
      components: [
        { designator: 'R1', type: 'Resistor', value: '5.1kΩ', footprint: 'R0603', lcsc: 'C23186', pinCount: 2 },
        { designator: 'C3', type: 'Capacitor', value: '100nF', footprint: 'C0603', lcsc: 'C14663', pinCount: 2 },
        { designator: 'R99', type: 'Resistor', value: '10kΩ', footprint: 'R0603', lcsc: 'C999999', pinCount: 2 },
      ],
      nets: [],
      ncPins: [],
    });

    const report = evaluateLibGate(spec, [
      {
        lcsc: 'C23186',
        deviceUuid: 'dev-1',
        symbolUuid: 'sym-1',
        footprintUuid: 'fp-1',
        title: '5.1kΩ ±1% 0603 Thick Film Resistor',
        mpn: '0603WAF5101T5E',
        footprintName: 'R0603',
        value: '5.1kΩ',
        pinCount: 2,
      },
      {
        lcsc: 'C14663',
        deviceUuid: 'dev-2',
        symbolUuid: 'sym-2',
        footprintUuid: 'fp-2',
        title: '0.1uF 50V X7R 0603 MLCC',
        mpn: 'CL10B104KB8NNNC',
        footprintName: 'C0603',
        value: '0.1uF',
        pinCount: 2,
      },
      // C999999 intentionally missing -> must fail R1_EXISTENCE
    ]);

    expect(report.ok).toBe(false);
    expect(report.passedCount).toBe(2);
    expect(report.failedCount).toBe(1);
    const bad = report.items.find((i) => i.lcsc === 'C999999');
    expect(bad?.ok).toBe(false);
    expect(bad?.checks[0].rule).toBe('R1_EXISTENCE');
    expect(bad?.checks[0].passed).toBe(false);
  });

  it('normalizes connector pin abbreviations (e.g. TYPE-C 6PIN <-> TYPE-C 6P(073))', () => {
    const spec = parseDesignSpec({
      meta: { projectName: 'Conn-Norm', schematicName: 'SCH1', pcbName: 'PCB1', sourcePdf: 'a.pdf' },
      bom: [{ item: 1, type: 'USB', designators: ['USB2'], qty: 1, footprint: 'USB-C', value: 'TYPE-C 6PIN', lcsc: 'C668623' }],
      components: [{ designator: 'USB2', type: 'USB', value: 'TYPE-C 6PIN', footprint: 'USB-C', lcsc: 'C668623' }],
      nets: [],
      ncPins: [],
    });

    const report = evaluateLibGate(spec, [
      {
        lcsc: 'C668623',
        deviceUuid: 'dev-6p',
        symbolUuid: 'sym-6p',
        footprintUuid: 'fp-6p',
        title: 'TYPE-C 6P(073)',
        mpn: 'TYPE-C 6P(073)',
        value: 'Type-C 母 卧贴',
      },
    ]);
    expect(report.ok).toBe(true);
    expect(report.passedCount).toBe(1);
  });
});
