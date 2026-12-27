import { describe, expect, it } from 'vitest';
import { parseDesignSpec } from '@pdf2eda/spec-schema';
import { evaluateTripleGate, parseProtel2 } from '../src/sch-verify.js';

function makeSpec() {
  return parseDesignSpec({
    meta: { projectName: 'Verify-Test', schematicName: 'SCH1', pcbName: 'PCB1', sourcePdf: 'a.pdf' },
    bom: [{ item: 1, type: 'Res', designators: ['R1', 'R2'], qty: 2, footprint: 'R0603', value: '10k', lcsc: 'C95204' }],
    components: [
      { designator: 'R1', type: 'Res', value: '10k', footprint: 'R0603', lcsc: 'C95204' },
      { designator: 'R2', type: 'Res', value: '10k', footprint: 'R0603', lcsc: 'C95204' },
    ],
    nets: [
      {
        name: 'SIG',
        pins: [
          { designator: 'R1', pin: '1' },
          { designator: 'R2', pin: '1' },
        ],
      },
    ],
    ncPins: [],
  });
}

describe('evaluateTripleGate (ERC + Netlist Diff + format validate)', () => {
  it('passes only when all 3 gates succeed', () => {
    const res = evaluateTripleGate({
      spec: makeSpec(),
      erc: { fatalErrors: 0, errors: 0, warnings: 0 },
      actualNetlist: { components: ['R1', 'R2'], nets: [{ name: 'SIG', pins: ['R1.1', 'R2.1'] }] },
      formatValidate: { ok: true, value: { ok: true, summary: { errors: 0, warnings: 0 } } },
      strictWarnings: true,
    });
    expect(res.ok).toBe(true);
    expect(res.gates.erc.passed).toBe(true);
    expect(res.gates.netlistDiff.passed).toBe(true);
    expect(res.gates.formatValidate.passed).toBe(true);
  });

  it('fails when format validate top-level ok=true but inner value.ok=false', () => {
    const res = evaluateTripleGate({
      spec: makeSpec(),
      erc: { fatalErrors: 0, errors: 0, warnings: 0 },
      actualNetlist: { components: ['R1', 'R2'], nets: [{ name: 'SIG', pins: ['R1.1', 'R2.1'] }] },
      formatValidate: { ok: true, value: { ok: false, summary: { errors: 2, warnings: 0 } } },
    });
    expect(res.ok).toBe(false);
    expect(res.gates.formatValidate.passed).toBe(false);
    expect(res.gates.formatValidate.errorCount).toBe(2);
  });
});

describe('Protel2 export', () => {
  it('reads CRLF data with unnamed nets and alphanumeric pins', () => {
    const text = ['[', 'J1', 'USB', ']', '[', 'R1', '0603', ']', '(', '$1N2', 'J1-A5', 'R1-1', ')'];
    expect(parseProtel2(text.join('\r\n'))).toEqual({
      components: ['J1', 'R1'],
      nets: [{ name: '$1N2', pins: ['J1.A5', 'R1.1'] }],
    });
  });

  it('rejects truncated and malformed exports', () => {
    expect(() => parseProtel2('[\nR1')).toThrow(/Incomplete/);
    expect(() => parseProtel2('(\nN1\nR1\n)')).toThrow(/Invalid pin/);
    expect(() => parseProtel2('')).toThrow(/Empty/);
  });
});

it('reads JLCEDA Pro 4.1.140 tagged designators and pin metadata', () => {
  const exportText = [
    'PROTEL NETLIST 2.0', '[', 'DESIGNATOR', 'USB1', 'FOOTPRINT', 'TYPE-C', ']',
    '(', 'USB_D+ ', 'USB1-A6 TYPE-C 16PIN 2MD(073)-Dp1 Passive ', ')',
  ].join('\r\n');
  expect(parseProtel2(exportText)).toEqual({
    components: ['USB1'], nets: [{ name: 'USB_D+', pins: ['USB1.A6'] }],
  });
});
