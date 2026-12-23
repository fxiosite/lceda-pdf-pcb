import { describe, expect, it } from 'vitest';
import { parseDesignSpec } from '@pdf2eda/spec-schema';
import { applyPinProbeResults } from '../src/probe.js';
import { detectTextWireOverlaps, planSchematicWiring } from '../src/sch-builder.js';

describe('Probe-First & Wire-First schematic planner', () => {
  it('resolves symbolic pins, computes half-grid snap delta, and plans isolated orthogonal wires', () => {
    const spec = parseDesignSpec({
      meta: { projectName: 'Probe-Wire-Test', schematicName: 'SCH1', pcbName: 'PCB1', sourcePdf: 'a.pdf' },
      bom: [
        { item: 1, type: 'MCU', designators: ['U2'], qty: 1, footprint: 'LQFP-48', value: 'STM32', lcsc: 'C8734' },
        { item: 2, type: 'Xtal', designators: ['X1'], qty: 1, footprint: 'SMD3225-4P', value: '8MHz', lcsc: 'C400090' },
      ],
      components: [
        { designator: 'U2', type: 'MCU', value: 'STM32', footprint: 'LQFP-48', lcsc: 'C8734' },
        { designator: 'X1', type: 'Xtal', value: '8MHz', footprint: 'SMD3225-4P', lcsc: 'C400090' },
      ],
      nets: [
        {
          name: 'OSC_IN',
          pins: [
            { designator: 'U2', pin: '5' },
            { designator: 'X1', pin: 'OSC_IN', pinRefType: 'symbolic' },
          ],
        },
        {
          name: 'OSC_OUT',
          pins: [
            { designator: 'U2', pin: '6' },
            { designator: 'X1', pin: 'OSC_OUT', pinRefType: 'symbolic' },
          ],
        },
      ],
      ncPins: [],
    });

    const probed = applyPinProbeResults(spec, [
      {
        designator: 'U2',
        anchorX: 200,
        anchorY: 300,
        pins: [
          { number: '5', name: 'PD0', x: 100, y: 200 },
          { number: '6', name: 'PD1', x: 100, y: 190 },
        ],
      },
      {
        // Half-grid offset (±5) on Y!
        designator: 'X1',
        anchorX: 400,
        anchorY: 205,
        pins: [
          { number: '1', name: 'OSC_IN', x: 350, y: 205 },
          { number: '3', name: 'OSC_OUT', x: 450, y: 205 },
        ],
      },
    ]);

    expect(probed.unresolvedSymbolicPins).toHaveLength(0);
    expect(probed.gridAdjustments).toHaveLength(1);
    expect(probed.gridAdjustments[0]).toMatchObject({ designator: 'X1', dx: 0, dy: -5 });
    expect(probed.updatedSpec.nets[0].pins[1]).toMatchObject({ designator: 'X1', pin: '1', pinRefType: 'numeric' });

    const plan = planSchematicWiring(probed.updatedSpec);
    expect(plan.unroutedPins).toHaveLength(0);
    expect(plan.wires.length).toBeGreaterThanOrEqual(4);
    // Every wire must be strictly orthogonal and non-zero length
    for (const w of plan.wires) {
      expect(w.x1 === w.x2 || w.y1 === w.y2).toBe(true);
      expect(w.x1 === w.x2 && w.y1 === w.y2).toBe(false);
    }

    // AABB text-wire overlap detection
    const cleanOverlaps = detectTextWireOverlaps(
      [{ id: 'L1', text: 'X1', xMin: 500, yMin: 500, xMax: 520, yMax: 510 }],
      plan.wires,
    );
    expect(cleanOverlaps).toHaveLength(0);

    const hitOverlaps = detectTextWireOverlaps(
      [{ id: 'L2', text: 'BAD', xMin: 95, yMin: 175, xMax: 105, yMax: 185 }],
      plan.wires,
    );
    expect(hitOverlaps.length).toBeGreaterThan(0);
  });
});
