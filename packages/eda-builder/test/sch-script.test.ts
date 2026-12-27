import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../scripts/run-sch-build.mjs', import.meta.url), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const run = new AsyncFunction('eda', '__CLI__', source);

function fixture() {
  const components = ['R1', 'R2', 'R3'].map((designator) => ({ designator, lcsc: 'C123' }));
  const nets = [{ name: 'N1', pins: components.map(({ designator }) => ({ designator, pin: '2' })) }];
  const anchors = components.map(({ designator }, i) => ({ designator, x: 100 + i * 50, y: 90 }));
  const empty = { getAll: () => [] };
  const eda = {
    dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'proj' }) },
    dmt_Board: { getAllBoardsInfo: () => [{}] },
    dmt_Pcb: { getAllPcbsInfo: () => [{}] },
    dmt_Schematic: { getAllSchematicsInfo: () => [{}], getAllSchematicPagesInfo: () => [{ uuid: 'page' }] },
    dmt_EditorControl: { openDocument: () => 'tab', waitForDocumentReady: () => true },
    lib_Device: { getByLcscIds: () => [{ supplierPart: 'C123' }] },
    sch_PrimitiveComponent: {
      ...empty,
      create: (_device: unknown, x: number) => ({
        toAsync: () => ({ setState_Designator() {}, done() {} }),
        getState_PrimitiveId: () => x,
      }),
    },
    sch_SourcePin: {
      getGeometry: ({ primitiveId }: { primitiveId: number }) => ({
        ok: true, value: [{ pinId: 'p', number: '2', x: primitiveId, y: 100, side: 'bottom' }],
      }),
    },
    sch_PrimitiveWire: { ...empty, create: vi.fn().mockReturnValue({}) },
    sch_PrimitiveRectangle: empty,
    sch_PrimitiveText: empty,
    sch_Document: { save() {}, waitForAllDocsConsistent: () => ({ ok: true }) },
    sch_SourceDocument: { waitForPersistReady: vi.fn().mockResolvedValue({ ok: true }) },
    sch_Drc: { check: (_a: boolean, _b: boolean, detail: boolean) => detail ? [] : true },
    sch_Netlist: { getNetlist: vi.fn().mockReturnValue('netlist') },
  };
  return { eda, args: { spec: { components, nets }, anchors } };
}

it('splits the horizontal trunk at each intermediate pin', async () => {
  const { eda, args } = fixture();
  expect((await run(eda, { args })).ok).toBe(true);
  const wires = eda.sch_PrimitiveWire.create.mock.calls.map(([line]) => line);
  expect(wires).toContainEqual([100, 60, 150, 60]);
  expect(wires).toContainEqual([150, 60, 200, 60]);
  expect(eda.sch_Netlist.getNetlist).toHaveBeenCalledWith('Protel2');
});

it('never treats a missing alphanumeric identifier as an ordinal', async () => {
  const { eda, args } = fixture();
  args.spec.nets[0].pins[0].pin = '1A';
  expect(await run(eda, { args })).toMatchObject({ ok: false, missingPins: ['R1.1A (N1)'] });
});

it('stops on a persistence error before exporting a stale netlist', async () => {
  const { eda, args } = fixture();
  eda.sch_SourceDocument.waitForPersistReady.mockResolvedValue({ ok: false, error: { code: 'PERSIST_FAILED' } });
  await expect(run(eda, { args })).rejects.toThrow(/PERSIST_FAILED/);
  expect(eda.sch_Netlist.getNetlist).not.toHaveBeenCalled();
});

it('waits for the default board without creating a duplicate', async () => {
  const { eda, args } = fixture();
  const getAllBoardsInfo = vi.fn().mockReturnValueOnce([]).mockReturnValue([{}]);
  const editor = {
    ...eda,
    dmt_Board: { getAllBoardsInfo },
    sys_Timer: { setTimeoutTimer: (_id: string, _delay: number, resume: () => void) => resume() },
  };
  expect((await run(editor, { args })).ok).toBe(true);
  expect(getAllBoardsInfo).toHaveBeenCalledTimes(2);
});

it('checks all probed pins before the first wire, including pins absent from the spec', async () => {
  const { eda, args } = fixture();
  const original = eda.sch_SourcePin.getGeometry;
  eda.sch_SourcePin.getGeometry = (input) => {
    const result = original(input);
    if (input.primitiveId === 100) {
      result.value.push({ pinId: 'p1', number: '1', x: 100, y: 120, side: 'top' });
    }
    return result;
  };
  expect(await run(eda, { args })).toMatchObject({ ok: false, unassignedPins: ['R1.1'] });
  const spec = { ...args.spec, ncPins: [{ designator: 'R1', pin: '1' }] };
  expect(await run(eda, { args: { ...args, spec } })).toMatchObject({ ok: false, ncFailed: ['R1.1'] });
  expect(eda.sch_PrimitiveWire.create).not.toHaveBeenCalled();
  const setNoConnect = vi.fn().mockResolvedValue({ ok: true });
  Object.assign(eda.sch_SourcePin, { setNoConnect });
  Object.assign(spec.ncPins[0], { reason: 'Intentional open option in reference' });
  expect(await run(eda, { args: { ...args, spec } })).toMatchObject({ ok: true, ncApplied: 1 });
  expect(setNoConnect).toHaveBeenCalledWith(expect.objectContaining({ pinId: 'p1', noConnect: true }));
});
