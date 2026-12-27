import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

// Invoke scripts are async function bodies, just as in lceda-pro.
const source = readFileSync(new URL('../scripts/run-pcb-build.mjs', import.meta.url), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const run = new AsyncFunction('eda', '__CLI__', 'EPCB_AutoRoutingOptimization', source);
const args = {
  autoRoute: true,
  placementPlan: {
    setup: { outline: { widthMm: 10, heightMm: 10 } },
    placements: [{ designator: 'R1', xMm: 5, yMm: 5 }],
  },
};

function mockEditor(status: string) {
  const schematic = { uuid: 'sch' };
  const pcb = { uuid: 'pcb' };
  const component = {
    getState_Designator: () => 'R1',
    toAsync: () => ({ setState_X() {}, setState_Y() {}, setState_Rotation() {}, done() {} }),
  };
  const empty = { getAll: () => [] };
  return {
    dmt_Schematic: { getAllSchematicsInfo: () => [schematic] },
    dmt_Pcb: { getAllPcbsInfo: () => [pcb] },
    dmt_Board: { getAllBoardsInfo: () => [{ schematic, pcb }] },
    dmt_EditorControl: { openDocument: () => 'tab', waitForDocumentReady: () => true },
    pcb_Document: {
      importChanges() {}, save() {}, zoomToBoardOutline() {}, clearRouting() {},
      startAutoRouting: () => ({ jobId: 'job' }),
      getAutoJobStatus: () => ({ status }),
      cancelAutoJob: vi.fn().mockResolvedValue(true),
      getRatlines: () => [] as string[],
    },
    pcb_PrimitiveComponent: { getAll: () => [component] },
    pcb_PrimitivePolyline: { ...empty, create: () => ({}) },
    pcb_PrimitiveLine: empty,
    pcb_PrimitiveVia: empty,
    pcb_PrimitivePour: { ...empty, create: vi.fn().mockResolvedValue({}) },
    pcb_MathPolygon: { createPolygon: () => ({ getCenter: () => ({ y: 197 }) }) },
    pcb_Drc: { check: (_a: boolean, _b: boolean, detail: boolean) => detail ? [] : true },
  };
}

it.each(['failed', 'canceled'])('stops before pouring when routing is %s', async (status) => {
  const eda = mockEditor(status);
  await expect(run(eda, { args }, {})).rejects.toThrow(/Routing failed/);
  expect(eda.pcb_PrimitivePour.create).not.toHaveBeenCalled();
});

it('requires a completed route with no remaining ratlines', async () => {
  const eda = mockEditor('completed');
  expect((await run(eda, { args }, {})).ok).toBe(true);
  eda.pcb_Document.getRatlines = () => ['N1'];
  expect((await run(eda, { args }, {})).ok).toBe(false);
});

it('blocks routing when real footprints violate clearance despite a clean plan', async () => {
  const eda = mockEditor('completed');
  const start = vi.spyOn(eda.pcb_Document, 'startAutoRouting');
  const drc = { check: () => [{ name: 'Clearance Error' }, { name: 'Connection Error' }] };
  const result = await run({ ...eda, pcb_Drc: drc }, { args }, {});
  expect(result).toMatchObject({ ok: false, stage: 'placement', layoutErrors: [{ name: 'Clearance Error' }] });
  expect(start).not.toHaveBeenCalled();
});

it('applies the requested component lock through the primitive API', async () => {
  const eda = mockEditor('completed');
  const setState_PrimitiveLock = vi.fn();
  const component = eda.pcb_PrimitiveComponent.getAll()[0];
  const modified = { ...component, toAsync: () => ({ ...component.toAsync(), setState_PrimitiveLock }) };
  eda.pcb_PrimitiveComponent.getAll = () => [modified];
  const locked = structuredClone(args);
  Object.assign(locked.placementPlan.placements[0], { locked: true });
  await run(eda, { args: locked }, {});
  expect(setState_PrimitiveLock).toHaveBeenCalledWith(true);
});

it('rejects narrow copper and undersized vias despite a passing editor DRC', async () => {
  const eda = mockEditor('completed');
  const custom = structuredClone(args);
  Object.assign(custom.placementPlan.setup, { rules: {
    powerNets: ['VBUS'], minTrackWidthMil: 10, powerMinWidthMil: 10, minViaOuterMil: 24, minViaInnerMil: 12,
  } });
  const pcb_PrimitiveLine = { getAll: () => [{
    getState_Layer: () => 1, getState_Net: () => 'OSC_IN',
    getState_LineWidth: () => 9.54, getState_PrimitiveId: () => 'line',
  }] };
  const pcb_PrimitiveVia = { getAll: () => [{
    getState_Diameter: () => 24, getState_HoleDiameter: () => 10, getState_PrimitiveId: () => 'via',
  }] };
  const result = await run({ ...eda, pcb_PrimitiveLine, pcb_PrimitiveVia }, { args: custom }, {});
  expect(result.ok).toBe(false);
  expect(result.undersized.map((issue: { kind: string }) => issue.kind)).toEqual(['width', 'hole']);
});
