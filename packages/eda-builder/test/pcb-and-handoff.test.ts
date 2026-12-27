import { describe, expect, it } from 'vitest';
import { parseDesignSpec } from '@pdf2eda/spec-schema';
import { buildPcbSetupPlan, mmToMil } from '../src/pcb-setup.js';
import { evaluateTwoStagePcbDrc, planModularPlacement } from '../src/pcb-route.js';
import { buildGate2HandoffChecklist, renderGate2HandoffMarkdown } from '../src/handoff.js';

function makeAmmeterPcbSpec() {
  return parseDesignSpec({
    meta: {
      projectName: 'USB-Ammeter-M4',
      schematicName: 'SCH-USB',
      pcbName: 'PCB-USB',
      sourcePdf: 'demo.pdf',
    },
    bom: [
      { item: 1, type: 'USB-C', designators: ['USB1'], qty: 1, footprint: 'USB-C-SMD_TYPE-C16PIN', value: 'Type-C', lcsc: 'C2765186' },
      { item: 2, type: 'USB-A', designators: ['USB2'], qty: 1, footprint: 'USB-A-TH_AF-WJDG', value: 'Type-A', lcsc: 'C456018' },
      { item: 3, type: 'Header', designators: ['H1'], qty: 1, footprint: 'HDR-TH_4P-P2.54-V-F', value: '1x4P', lcsc: 'C2718488' },
      { item: 4, type: 'Header', designators: ['H2'], qty: 1, footprint: 'HDR-TH_4P-P2.54-V-M', value: 'SWD', lcsc: 'C492403' },
      { item: 5, type: 'MCU', designators: ['U2'], qty: 1, footprint: 'LQFP-48', value: 'STM32F103C8T6', lcsc: 'C8734' },
      { item: 6, type: 'Crystal', designators: ['X1'], qty: 1, footprint: 'SMD3225-4P', value: '8MHz', lcsc: 'C400090' },
      { item: 7, type: 'Amp', designators: ['U4'], qty: 1, footprint: 'SOT-363-6', value: 'INA199A2DCKR', lcsc: 'C131913' },
      { item: 8, type: 'Cap', designators: ['C3', 'C4'], qty: 2, footprint: 'C0603', value: '100nF', lcsc: 'C14663' },
    ],
    components: [
      { designator: 'USB1', type: 'USB-C', value: 'Type-C', footprint: 'USB-C-SMD_TYPE-C16PIN', lcsc: 'C2765186' },
      { designator: 'USB2', type: 'USB-A', value: 'Type-A', footprint: 'USB-A-TH_AF-WJDG', lcsc: 'C456018' },
      { designator: 'H1', type: 'Header', value: '1x4P', footprint: 'HDR-TH_4P-P2.54-V-F', lcsc: 'C2718488' },
      { designator: 'H2', type: 'Header', value: 'SWD', footprint: 'HDR-TH_4P-P2.54-V-M', lcsc: 'C492403' },
      { designator: 'U2', type: 'MCU', value: 'STM32F103C8T6', footprint: 'LQFP-48', lcsc: 'C8734' },
      { designator: 'X1', type: 'Crystal', value: '8MHz', footprint: 'SMD3225-4P', lcsc: 'C400090' },
      { designator: 'U4', type: 'Amp', value: 'INA199A2DCKR', footprint: 'SOT-363-6', lcsc: 'C131913' },
      { designator: 'C3', type: 'Cap', value: '100nF', footprint: 'C0603', lcsc: 'C14663' },
      { designator: 'C4', type: 'Cap', value: '100nF', footprint: 'C0603', lcsc: 'C14663' },
    ],
    nets: [
      { name: '3V3', isPower: true, pins: [{ designator: 'U2', pin: '24' }, { designator: 'C3', pin: '1' }] },
      { name: 'GND', isGround: true, pins: [{ designator: 'U2', pin: '23' }, { designator: 'C3', pin: '2' }] },
      { name: 'USB_D+', pins: [{ designator: 'USB1', pin: '6' }, { designator: 'USB2', pin: '3' }] },
      { name: 'USB_D-', pins: [{ designator: 'USB1', pin: '5' }, { designator: 'USB2', pin: '2' }] },
      { name: 'IN+', pins: [{ designator: 'U4', pin: '4' }, { designator: 'USB1', pin: '2' }] },
      { name: 'IN-', pins: [{ designator: 'U4', pin: '5' }, { designator: 'USB2', pin: '1' }] },
    ],
    ncPins: [],
    pcbConstraints: {
      layers: 2,
      boardOutline: {
        widthMm: 60,
        heightMm: 20,
        cornerRadiusMm: 2,
        lineWidthMm: 0.254,
        origin: 'bottom-left',
        locked: true,
      },
      rules: {
        clearanceMil: 6,
        minTrackWidthMil: 10,
        powerRuleName: 'POWER',
        powerDefaultWidthMil: 20,
        powerMinWidthMil: 10,
        minViaOuterMil: 24,
        minViaInnerMil: 12,
      },
      lockedPlacements: [
        { designator: 'USB1', xMm: 5, yMm: 10, rotationDeg: 270, locked: true },
        { designator: 'USB2', xMm: 55.5, yMm: 10, rotationDeg: 90, locked: true },
        { designator: 'H1', xMm: 13, yMm: 10, rotationDeg: 90, locked: true, silkNote: 'OLED I2C' },
      ],
      placementHints: [
        { designators: ['H2'], rule: 'edge', note: 'SWD header near edge' },
        { designators: ['X1'], rule: 'near', target: 'U2' },
        { designators: ['C3', 'C4'], rule: 'decoupling', target: 'U2' },
      ],
    },
  });
}

describe('Phase M4: PCB setup, modular pre-placement, DRC, and Gate 2 handoff', () => {
  it('compiles PCB setup rules, mm->mil outline, and validates locked placements', () => {
    const spec = makeAmmeterPcbSpec();
    const setup = buildPcbSetupPlan(spec);

    expect(setup.outline.widthMm).toBe(60);
    expect(setup.outline.heightMm).toBe(20);
    expect(setup.outline.widthMil).toBeCloseTo(mmToMil(60), 2);
    expect(setup.rules.powerRuleName).toBe('POWER');
    expect(setup.rules.powerNets).toEqual(['3V3', 'GND']);
    expect(setup.lockedPlacements).toHaveLength(3);
    expect(setup.warnings).toHaveLength(0);
  });

  it('places all components with zero collisions while honoring locked, edge, and near hints', () => {
    const spec = makeAmmeterPcbSpec();
    const plan = planModularPlacement(spec);

    expect(plan.unplaced).toHaveLength(0);
    expect(plan.collisionCount).toBe(0);
    expect(plan.placements).toHaveLength(spec.components.length);

    const usb1 = plan.placements.find((p) => p.designator === 'USB1');
    const h2 = plan.placements.find((p) => p.designator === 'H2');
    const x1 = plan.placements.find((p) => p.designator === 'X1');
    expect(usb1).toMatchObject({ xMm: 5, yMm: 10, rotationDeg: 270, locked: true, zone: 'locked' });
    expect(h2?.zone).toBe('edge');
    expect(x1?.zone).toBe('near');
  });

  it('evaluates Two-Stage PCB DRC strictly (fails on any ratline or violation)', () => {
    const pass = evaluateTwoStagePcbDrc(
      { passed: true, violations: 0 },
      { passed: true, violations: 0, ratlineCount: 0, failedNets: [] },
    );
    expect(pass.ok).toBe(true);

    const fail = evaluateTwoStagePcbDrc(
      { passed: true, violations: 0 },
      { passed: true, violations: 0, ratlineCount: 1, failedNets: ['3V3'] },
    );
    expect(fail.ok).toBe(false);
  });

  it('auto-synthesizes Gate 2 Handoff Checklist (Kelvin, crystal guard, USB diff, power vias, teardrops)', () => {
    const spec = makeAmmeterPcbSpec();
    const checklist = buildGate2HandoffChecklist(spec);
    const categories = checklist.map((i) => i.category);

    expect(categories).toContain('kelvin');
    expect(categories).toContain('crystal_guard');
    expect(categories).toContain('diff_pair');
    expect(categories).toContain('multi_via_power');
    expect(categories).toContain('teardrop');

    const md = renderGate2HandoffMarkdown(spec, checklist, planModularPlacement(spec));
    expect(md).toContain('Gate 2 人工精修交接单');
    expect(md).toContain('60 mm × 20 mm');
    expect(md).toContain('开尔文');
  });
});

it('places decouplers toward the measured PCB pads after target rotation', () => {
  const spec = makeAmmeterPcbSpec();
  spec.pcbConstraints!.lockedPlacements.push({
    designator: 'U2', xMm: 30, yMm: 10, rotationDeg: 90, layer: 'Top', locked: true,
  });
  spec.pcbConstraints!.placementHints = ['C3', 'C4'].map((d, i) => ({
    designators: [d], target: 'U2', rule: 'decoupling', targetOffsetMm: { x: i ? 4 : -4, y: 0 },
  }));
  const plan = planModularPlacement(spec);
  const y = (d: string) => plan.placements.find((p) => p.designator === d)!.yMm;
  expect(y('C3')).toBeLessThan(6);
  expect(y('C4')).toBeGreaterThan(14);
});
