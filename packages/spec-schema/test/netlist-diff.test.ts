import { describe, expect, it } from 'vitest';
import { parseDesignSpec } from '../src/schema.js';
import { validateDesignSpec } from '../src/validator.js';
import { mergeNetPorts, diffNetlists } from '../src/netlist-diff.js';

function makeDiffSpec() {
  return parseDesignSpec({
    meta: {
      projectName: 'Diff-Test',
      schematicName: 'SCH1',
      pcbName: 'PCB1',
      sourcePdf: 'demo.pdf',
    },
    bom: [
      { item: 1, type: 'MCU', designators: ['U2'], qty: 1, footprint: 'LQFP-48', value: 'STM32', lcsc: 'C8734' },
      { item: 2, type: 'Amp', designators: ['U3'], qty: 1, footprint: 'SOT-23-5', value: 'LMV321', lcsc: 'C686637' },
      { item: 3, type: 'Sensor', designators: ['U4'], qty: 1, footprint: 'SOT-363-6', value: 'INA199', lcsc: 'C131913' },
      { item: 4, type: 'Res', designators: ['R4', 'R5'], qty: 2, footprint: 'R0603', value: '10k', lcsc: 'C95204' },
      { item: 5, type: 'Xtal', designators: ['X1'], qty: 1, footprint: 'SMD3225-4P', value: '8MHz', lcsc: 'C400090' },
    ],
    components: [
      { designator: 'U2', type: 'MCU', value: 'STM32', footprint: 'LQFP-48', lcsc: 'C8734' },
      { designator: 'U3', type: 'Amp', value: 'LMV321', footprint: 'SOT-23-5', lcsc: 'C686637' },
      { designator: 'U4', type: 'Sensor', value: 'INA199', footprint: 'SOT-363-6', lcsc: 'C131913' },
      { designator: 'R4', type: 'Res', value: '10k', footprint: 'R0603', lcsc: 'C95204' },
      { designator: 'R5', type: 'Res', value: '10k', footprint: 'R0603', lcsc: 'C95204' },
      {
        designator: 'X1',
        type: 'Xtal',
        value: '8MHz',
        footprint: 'SMD3225-4P',
        lcsc: 'C400090',
        probeStatus: 'resolved',
        resolvedPins: {
          OSC_IN: { number: '1', name: 'X1' },
        },
      },
    ],
    nets: [
      // Two nets connected via NetPort alias: PA1 <-> ADC_CURRENT
      { name: 'PA1', pins: [{ designator: 'U2', pin: '11' }] },
      { name: 'ADC_CURRENT', pins: [{ designator: 'U4', pin: '6' }] },
      // Unnamed net (EDA will export as $1N42)
      {
        name: '$UNNAMED_DIV',
        unnamed: true,
        pins: [
          { designator: 'R4', pin: '2' },
          { designator: 'R5', pin: '1' },
          { designator: 'U3', pin: '1' },
        ],
      },
      // Symbolic pin resolved by Probe-First
      {
        name: 'OSC_IN',
        pins: [
          { designator: 'U2', pin: '5' },
          { designator: 'X1', pin: 'OSC_IN', pinRefType: 'symbolic' },
        ],
      },
    ],
    netPorts: [{ fromNet: 'PA1', toNet: 'ADC_CURRENT' }],
  });
}

describe('diffNetlists', () => {
  it('matches 100% across NetPort aliases, unnamed nets, and probe-resolved symbolic pins', () => {
    const spec = makeDiffSpec();
    const report = diffNetlists(spec, {
      components: ['U2', 'U3', 'U4', 'R4', 'R5', 'X1'],
      nets: [
        { name: 'ADC_CURRENT', pins: ['U2.11', 'U4.6'] },
        { name: '$1N42', pins: ['U3.1', 'R5.1', 'R4.2'] },
        { name: 'OSC_IN', pins: ['U2.5', 'X1.1'] },
      ],
    });

    expect(report.ok).toBe(true);
    expect(report.summary.matchedCount).toBe(3);
    expect(report.mismatchedNets).toHaveLength(0);
    expect(report.missingComponents).toHaveLength(0);
  });

  it('pinpoints missing and extra pins when a single wire is wrong', () => {
    const spec = makeDiffSpec();
    const report = diffNetlists(spec, {
      components: ['U2', 'U3', 'U4', 'R4', 'R5', 'X1'],
      nets: [
        { name: 'ADC_CURRENT', pins: ['U2.11', 'U4.6'] },
        // Mistake: U3.3 wired instead of U3.1
        { name: '$1N42', pins: ['U3.3', 'R5.1', 'R4.2'] },
        { name: 'OSC_IN', pins: ['U2.5', 'X1.1'] },
      ],
    });

    expect(report.ok).toBe(false);
    expect(report.mismatchedNets).toHaveLength(1);
    expect(report.mismatchedNets[0].missingPins).toEqual(['U3.1']);
    expect(report.mismatchedNets[0].extraPins).toEqual(['U3.3']);
  });
});

describe('physical connectivity', () => {
  it('merges chained ports without mutating the source specification', () => {
    const spec = makeDiffSpec();
    spec.netPorts.push({ ...spec.netPorts[0], fromNet: 'ADC_CURRENT', toNet: 'OSC_IN' });
    const nets = mergeNetPorts(spec);
    expect(nets).toHaveLength(2);
    expect(nets[0].pins).toHaveLength(4);
    expect(spec.nets[0].pins).toHaveLength(1);
  });

  it('rejects a symbolic and numeric reference to the same pin on independent nets', () => {
    const spec = makeDiffSpec();
    spec.nets[0].pins.push({ designator: 'X1', pin: '1', pinRefType: 'numeric' });
    expect(validateDesignSpec(spec).blockers).toContainEqual(
      expect.objectContaining({ category: 'PIN_CONFLICT', target: 'X1.1' }),
    );
    spec.netPorts.push({ ...spec.netPorts[0], toNet: 'OSC_IN' });
    expect(validateDesignSpec(spec).blockers.filter((q) => q.category === 'PIN_CONFLICT')).toEqual([]);
  });
});
