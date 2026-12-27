import { describe, expect, it } from 'vitest';
import { parseDesignSpec } from '../src/schema.js';
import { validateDesignSpec } from '../src/validator.js';

function makeBaseSpec() {
  return parseDesignSpec({
    meta: {
      projectName: 'Validator-Test',
      schematicName: 'SCH1',
      pcbName: 'PCB1',
      sourcePdf: 'demo.pdf',
    },
    bom: [
      {
        item: 1,
        type: 'Resistor',
        designators: ['R1', 'R2'],
        qty: 2,
        footprint: 'R0603',
        value: '5.1k',
        lcsc: 'C23186',
      },
      {
        item: 2,
        type: 'LDO',
        designators: ['U1'],
        qty: 1,
        footprint: 'SOT-23-5',
        value: 'TLV75733',
        lcsc: 'C485517',
      },
    ],
    components: [
      { designator: 'R1', type: 'Resistor', value: '5.1k', footprint: 'R0603', lcsc: 'C23186', pinCount: 2 },
      { designator: 'R2', type: 'Resistor', value: '5.1k', footprint: 'R0603', lcsc: 'C23186', pinCount: 2 },
      { designator: 'U1', type: 'LDO', value: 'TLV75733', footprint: 'SOT-23-5', lcsc: 'C485517', pinCount: 5 },
    ],
    nets: [
      {
        name: '+5V',
        isPower: true,
        pins: [
          { designator: 'U1', pin: '1' },
          { designator: 'U1', pin: '3' },
        ],
      },
      {
        name: '3V3',
        isPower: true,
        pins: [
          { designator: 'U1', pin: '5' },
          { designator: 'R1', pin: '1' },
        ],
      },
      {
        name: 'CC1',
        pins: [
          { designator: 'R1', pin: '2' },
          { designator: 'R2', pin: '1' },
        ],
      },
      {
        name: 'GND',
        isGround: true,
        pins: [
          { designator: 'U1', pin: '2' },
          { designator: 'R2', pin: '2' },
        ],
      },
    ],
    ncPins: [{ designator: 'U1', pin: '4', reason: 'LDO NC pin' }],
  });
}

describe('validateDesignSpec (Gate 1)', () => {
  it('passes cleanly when BOM, pins, and nets are conserved', () => {
    const report = validateDesignSpec(makeBaseSpec());
    expect(report.ok).toBe(true);
    expect(report.canProceedToBuild).toBe(true);
    expect(report.blockers).toHaveLength(0);
    expect(report.warnings).toHaveLength(0);
  });

  it('flags missing LCSC C-ID as a blocker until resolved by human review', () => {
    const spec = makeBaseSpec();
    spec.components[0].lcsc = null;

    const blocked = validateDesignSpec(spec);
    expect(blocked.canProceedToBuild).toBe(false);
    expect(blocked.blockers.some((b) => b.category === 'MISSING_LCSC' && b.target === 'R1')).toBe(true);

    // Human resolves via gate1OpenQuestions
    spec.humanReview.gate1OpenQuestions.push({
      id: 'MISSING_LCSC_R1',
      severity: 'blocker',
      category: 'MISSING_LCSC',
      target: 'R1',
      message: 'Confirmed',
      resolution: 'Use C23186',
    });
    const unblocked = validateDesignSpec(spec);
    expect(unblocked.canProceedToBuild).toBe(true);
    expect(unblocked.resolvedQuestions).toHaveLength(1);
  });

  it('detects pin conflict (pin both connected and NC) and unaccounted pins', () => {
    const spec = makeBaseSpec();
    // Mark U1.5 as NC even though it is connected to 3V3, and drop U1.4 from ncPins
    spec.ncPins = [{ designator: 'U1', pin: '5' }];

    const report = validateDesignSpec(spec);
    expect(report.canProceedToBuild).toBe(false);
    expect(report.blockers.some((b) => b.category === 'PIN_CONFLICT' && b.target === 'U1.5')).toBe(true);
  });

  it('warns on single-character net name typo while allowing expected diff/indexed pairs', () => {
    const spec = makeBaseSpec();
    spec.nets.push(
      {
        name: 'USB_D+',
        pins: [
          { designator: 'R1', pin: '1' },
          { designator: 'R2', pin: '1' },
        ],
      },
      {
        name: 'USB_D-',
        pins: [
          { designator: 'R1', pin: '2' },
          { designator: 'R2', pin: '2' },
        ],
      },
      {
        name: 'ADC_VOLT',
        pins: [
          { designator: 'R1', pin: '1' },
          { designator: 'R2', pin: '2' },
        ],
      },
      {
        name: 'ADC_V0LT', // typo: 0 instead of O
        pins: [
          { designator: 'R1', pin: '2' },
          { designator: 'R2', pin: '1' },
        ],
      },
    );

    const report = validateDesignSpec(spec);
    const similarWarnings = report.warnings.filter((w) => w.category === 'SIMILAR_NET_NAME');
    expect(similarWarnings).toHaveLength(1);
    expect(similarWarnings[0].target).toBe('ADC_VOLT <-> ADC_V0LT');
  });

  it('exempts mechanical mounting holes (SCREW1..4) from MISSING_LCSC blockers', () => {
    const spec = makeBaseSpec();
    spec.bom.push({
      item: 3,
      type: 'M3螺丝',
      designators: ['SCREW1', 'SCREW2'],
      qty: 2,
      footprint: 'M3',
      value: 'M3',
      lcsc: null,
    });
    spec.components.push(
      { designator: 'SCREW1', type: 'M3螺丝', value: 'M3', footprint: 'M3', lcsc: null, probeStatus: 'pending' },
      { designator: 'SCREW2', type: 'M3螺丝', value: 'M3', footprint: 'M3', lcsc: null, probeStatus: 'pending' },
    );

    const report = validateDesignSpec(spec);
    expect(report.canProceedToBuild).toBe(true);
    expect(report.blockers).toHaveLength(0);
  });
});

describe('two-terminal pin coverage', () => {
  function withCapacitor() {
    const spec = makeBaseSpec();
    spec.components.push({
      designator: 'C1', type: '电容', value: '1uF', footprint: 'C0603',
      lcsc: 'C15849', probeStatus: 'pending',
    });
    spec.bom.push({ ...spec.bom[0], item: 3, type: '电容', designators: ['C1'],
      qty: 1, footprint: 'C0603', value: '1uF', lcsc: 'C15849' });
    spec.nets.find((n) => n.name === 'GND')!.pins.push({ designator: 'C1', pin: '2', pinRefType: 'numeric' });
    return spec;
  }

  it('blocks an omitted capacitor terminal even without a BOM pin count', () => {
    const spec = withCapacitor();
    expect(validateDesignSpec(spec).blockers.map((q) => q.id)).toEqual(['PIN_UNACCOUNTED_C1']);
    spec.nets[0].pins.push({ designator: 'C1', pin: '1', pinRefType: 'numeric' });
    expect(validateDesignSpec(spec).canProceedToBuild).toBe(true);
  });

  it('requires a reason on an intentional passive NC even after a stale approval', () => {
    const spec = withCapacitor();
    spec.ncPins.push({ designator: 'C1', pin: '1', reason: ' ' });
    const report = validateDesignSpec(spec);
    expect(report.blockers.map((q) => q.target)).toEqual(['C1.1']);
    spec.humanReview.gate1OpenQuestions.push({ ...report.blockers[0], resolution: 'OK' });
    expect(validateDesignSpec(spec).canProceedToBuild).toBe(false);
    spec.ncPins[1].reason = 'Unpopulated option, intentionally open in source schematic';
    expect(validateDesignSpec(spec).canProceedToBuild).toBe(true);
  });

  it('rejects duplicate NC aliases resolving to one physical pin', () => {
    const spec = makeBaseSpec();
    spec.components[2].resolvedPins = { UNUSED: { number: '4' } };
    spec.ncPins.push({ designator: 'U1', pin: 'UNUSED' });
    expect(validateDesignSpec(spec).blockers.map((q) => q.id)).toEqual(['DUPLICATE_NC_U1_4']);
  });
});
