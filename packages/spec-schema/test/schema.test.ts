import { describe, expect, it } from 'vitest';
import { parseDesignSpec } from '../src/schema.js';

function createMinimalValidSpec() {
  return {
    meta: {
      projectName: 'Demo-Ammeter-Fixture',
      schematicName: 'SCH-Demo',
      pcbName: 'PCB-Demo',
      sourcePdf: 'examples/demo.pdf',
      pageCount: 1,
    },
    bom: [
      {
        item: 1,
        type: 'Resistor',
        designators: ['R4', 'R5'],
        qty: 2,
        footprint: 'R0603',
        value: '10k',
        tolerance: '±0.1%',
        lcsc: 'C95204',
      },
      {
        item: 2,
        type: 'OpAmp',
        designators: ['U3'],
        qty: 1,
        footprint: 'SOT-23-5',
        value: 'LMV321',
        lcsc: 'C686637',
      },
    ],
    components: [
      {
        designator: 'R4',
        type: 'Resistor',
        value: '10k',
        footprint: 'R0603',
        lcsc: 'C95204',
        pinCount: 2,
        probeStatus: 'resolved',
      },
      {
        designator: 'R5',
        type: 'Resistor',
        value: '10k',
        footprint: 'R0603',
        lcsc: 'C95204',
        pinCount: 2,
        probeStatus: 'resolved',
      },
      {
        designator: 'U3',
        type: 'OpAmp',
        value: 'LMV321',
        footprint: 'SOT-23-5',
        lcsc: 'C686637',
        pinCount: 5,
        probeStatus: 'resolved',
      },
    ],
    nets: [
      {
        name: '3V3',
        isPower: true,
        pins: [
          { designator: 'R4', pin: '1' },
          { designator: 'U3', pin: '5' },
        ],
      },
      {
        name: 'GND',
        isGround: true,
        pins: [
          { designator: 'R5', pin: '2' },
          { designator: 'U3', pin: '2' },
        ],
      },
      {
        name: '$UNNAMED_DIV',
        unnamed: true,
        pins: [
          { designator: 'R4', pin: '2' },
          { designator: 'R5', pin: '1' },
          { designator: 'U3', pin: '1' },
        ],
      },
      {
        name: '$UNNAMED_REF',
        unnamed: true,
        pins: [
          { designator: 'U3', pin: '3' },
          { designator: 'U3', pin: '4' },
        ],
      },
    ],
    pcbConstraints: {
      layers: 2,
      boardOutline: {
        widthMm: 60,
        heightMm: 20,
        cornerRadiusMm: 2,
        origin: 'bottom-left',
        locked: true,
      },
      lockedPlacements: [
        { designator: 'USB1', xMm: 5, yMm: 10, rotationDeg: 270, locked: true },
      ],
      specialRouting: [
        {
          kind: 'kelvin',
          priority: 'P0',
          targets: ['R6', 'U4'],
          instruction: 'Route IN+ and IN- as Kelvin sense pair from inner pads of R6',
        },
      ],
    },
  };
}

describe('DesignSpecSchema', () => {
  it('parses a valid design spec and applies defaults', () => {
    const parsed = parseDesignSpec(createMinimalValidSpec());
    expect(parsed.schemaVersion).toBe('1.0.0');
    expect(parsed.meta.unit).toBe('10mil');
    expect(parsed.components).toHaveLength(3);
    expect(parsed.humanReview.gate1OpenQuestions).toEqual([]);
    expect(parsed.pcbConstraints?.boardOutline?.lineWidthMm).toBe(0.254);
  });

  it('rejects invalid LCSC part number format', () => {
    const bad = createMinimalValidSpec();
    bad.bom[0].lcsc = 'INVALID_123';
    expect(() => parseDesignSpec(bad)).toThrow(/LCSC part number/);
  });

  it('rejects empty pin list in a net', () => {
    const bad = createMinimalValidSpec();
    bad.nets[0].pins = [];
    expect(() => parseDesignSpec(bad)).toThrow();
  });
});
