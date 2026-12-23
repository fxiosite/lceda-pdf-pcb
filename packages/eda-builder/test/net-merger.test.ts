import { describe, expect, it } from 'vitest';
import { parseDesignSpec } from '@pdf2eda/spec-schema';
import {
  mapPdfLocationsToSchematicCoords,
  mergeSchematicNetNodes,
  type PinCoord,
} from '../src/net-merger.js';

describe('net-merger (PDF-guided layout + direct-wire node merging)', () => {
  it('maps PDF coordinates to schematic canvas (Y-flipped) and repels overlapping parts', () => {
    const spec = parseDesignSpec({
      meta: { projectName: 'Merge-Test', schematicName: 'SCH1', pcbName: 'PCB1', sourcePdf: 'a.pdf' },
      bom: [
        { item: 1, type: 'Res', designators: ['R4', 'R5'], qty: 2, footprint: 'R0603', value: '10k', lcsc: 'C95204' },
        { item: 2, type: 'OpAmp', designators: ['U3'], qty: 1, footprint: 'SOT-23-5', value: 'LMV321', lcsc: 'C686637' },
      ],
      components: [
        { designator: 'R4', type: 'Res', value: '10k', footprint: 'R0603', lcsc: 'C95204' },
        { designator: 'R5', type: 'Res', value: '10k', footprint: 'R0603', lcsc: 'C95204' },
        { designator: 'U3', type: 'OpAmp', value: 'LMV321', footprint: 'SOT-23-5', lcsc: 'C686637' },
      ],
      nets: [],
      ncPins: [],
    });

    const anchors = mapPdfLocationsToSchematicCoords(spec, {
      pageWidth: 842,
      pageHeight: 595,
      found: {
        // R4 above R5 in PDF (smaller yMin in PDF -> larger Y in schematic)
        R4: [{ page: 1, xMin: 400, yMin: 180, xMax: 410, yMax: 190 }],
        R5: [{ page: 1, xMin: 400, yMin: 220, xMax: 410, yMax: 230 }],
        U3: [{ page: 1, xMin: 460, yMin: 200, xMax: 470, yMax: 210 }],
      },
    });

    const r4 = anchors.find((a) => a.designator === 'R4')!;
    const r5 = anchors.find((a) => a.designator === 'R5')!;
    const u3 = anchors.find((a) => a.designator === 'U3')!;

    expect(r4.y).toBeGreaterThan(r5.y);
    expect(u3.x).toBeGreaterThan(r4.x);
    expect(Math.hypot(r4.x - r5.x, r4.y - r5.y)).toBeGreaterThanOrEqual(100);
  });

  it('merges nearby same-net pins into direct wires and eliminates unnamed net labels', () => {
    const spec = parseDesignSpec({
      meta: { projectName: 'Merge-Test', schematicName: 'SCH1', pcbName: 'PCB1', sourcePdf: 'a.pdf' },
      bom: [
        { item: 1, type: 'Res', designators: ['R4', 'R5'], qty: 2, footprint: 'R0603', value: '10k', lcsc: 'C95204' },
        { item: 2, type: 'OpAmp', designators: ['U3'], qty: 1, footprint: 'SOT-23-5', value: 'LMV321', lcsc: 'C686637' },
      ],
      components: [
        { designator: 'R4', type: 'Res', value: '10k', footprint: 'R0603', lcsc: 'C95204' },
        { designator: 'R5', type: 'Res', value: '10k', footprint: 'R0603', lcsc: 'C95204' },
        { designator: 'U3', type: 'OpAmp', value: 'LMV321', footprint: 'SOT-23-5', lcsc: 'C686637' },
      ],
      nets: [
        {
          name: 'N$REF_DIV',
          unnamed: true,
          pins: [
            { designator: 'R4', pin: '2' },
            { designator: 'R5', pin: '1' },
            { designator: 'U3', pin: '1' },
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
      ],
      ncPins: [],
    });

    const pinPos = new Map<string, PinCoord>([
      ['R4.2', { designator: 'R4', pin: '2', x: 500, y: 800, anchorX: 500, anchorY: 820 }],
      ['R5.1', { designator: 'R5', pin: '1', x: 500, y: 740, anchorX: 500, anchorY: 720 }],
      ['U3.1', { designator: 'U3', pin: '1', x: 620, y: 780, anchorX: 650, anchorY: 780 }],
      ['R5.2', { designator: 'R5', pin: '2', x: 500, y: 700, anchorX: 500, anchorY: 720 }],
      ['U3.2', { designator: 'U3', pin: '2', x: 620, y: 720, anchorX: 650, anchorY: 780 }],
    ]);

    const merged = mergeSchematicNetNodes(spec, pinPos);

    // 5 raw pin connections -> only 1 net label (GND)! N$REF_DIV has 0 labels (pure direct wire!)
    expect(merged.stats.rawPinConnections).toBe(5);
    expect(merged.stats.mergedLabelCount).toBe(1);
    expect(merged.stats.reductionPercent).toBe(80);
    expect(merged.stats.directWiredClusters).toBe(2);

    const labeledWires = merged.wires.filter((w) => w.netLabel);
    expect(labeledWires).toHaveLength(1);
    expect(labeledWires[0].netLabel).toBe('GND');
  });
});
