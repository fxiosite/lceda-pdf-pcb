import { describe, expect, it } from 'vitest';
import { parseDesignSpec, validateDesignSpec } from '@pdf2eda/spec-schema';
import { applyGate1Answers, renderGate1Markdown } from '../src/gate1.js';

describe('gate1 review & approval', () => {
  it('renders blocker markdown and auto-backfills LCSC C-ID on approval', () => {
    const spec = parseDesignSpec({
      meta: {
        projectName: 'Gate1-Demo',
        schematicName: 'SCH1',
        pcbName: 'PCB1',
        sourcePdf: 'demo.pdf',
      },
      bom: [
        { item: 1, type: 'Resistor', designators: ['R1'], qty: 1, footprint: 'R0603', value: '10k', lcsc: null },
      ],
      components: [
        { designator: 'R1', type: 'Resistor', value: '10k', footprint: 'R0603', lcsc: null },
      ],
      nets: [],
      ncPins: [],
    });

    const before = validateDesignSpec(spec);
    expect(before.canProceedToBuild).toBe(false);

    const md = renderGate1Markdown(spec, before);
    expect(md).toContain('MISSING_LCSC_R1');
    expect(md).toContain('阻断问题');

    const { updatedSpec, report } = applyGate1Answers(spec, {
      MISSING_LCSC_R1: 'Confirmed C95204',
    });
    expect(report.canProceedToBuild).toBe(true);
    expect(updatedSpec.components[0].lcsc).toBe('C95204');
    expect(updatedSpec.bom[0].lcsc).toBe('C95204');
  });
});
