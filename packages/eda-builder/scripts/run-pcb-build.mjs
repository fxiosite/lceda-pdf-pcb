// Universal lceda-pro invoke script: import schematic to PCB, draw rounded board outline,
// apply collision-free modular placement, auto-route 45 deg, pour Top+Bottom GND, and run strict DRC.
const placementPlan = __CLI__.args && __CLI__.args.placementPlan;
if (!placementPlan || !placementPlan.setup?.outline) {
  throw new Error('placementPlan is required in --args');
}

const MM = 39.37007874;
const outline = placementPlan.setup.outline;
const W = outline.widthMm * MM;
const H = outline.heightMm * MM;
const R = (outline.cornerRadiusMm || 0) * MM;

const schs = await eda.dmt_Schematic.getAllSchematicsInfo();
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
if (!schs?.length || !pcbs?.length) throw new Error('Missing schematic or PCB in project');
const schUuid = schs[0].uuid;
const pcbUuid = pcbs[0].uuid;

// Ensure board link matches current schUuid & pcbUuid
const boards = await eda.dmt_Board.getAllBoardsInfo();
const linked = (boards || []).find((b) => b.schematic?.uuid === schUuid && b.pcb?.uuid === pcbUuid);
if (!linked) {
  if (boards?.length) throw new Error('Existing board links do not match the selected schematic and PCB');
  await eda.dmt_Board.createBoard(schUuid, pcbUuid);
  await eda.dmt_Project.waitForReady();
}

const tabId = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId))) throw new Error('PCB not ready');

// 1. Import schematic changes into PCB
const imported = await eda.pcb_Document.importChanges(undefined, true);
if (imported === false || imported?.ok === false) throw new Error('PCB import failed');

async function poll(read, ready, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  do {
    const value = await read();
    if (ready(value)) return value;
    await new Promise((resolve) => eda.sys_Timer.setTimeoutTimer('poll-' + Math.random(), 250, resolve));
  } while (Date.now() < deadline);
  throw new Error(label + ' timed out');
}

const planned = new Set(placementPlan.placements.map((p) => p.designator));
if (planned.size !== placementPlan.placements.length || !planned.size) throw new Error('Invalid placement plan');
const allComps = await poll(
  () => eda.pcb_PrimitiveComponent.getAll(),
  (items) => {
    const actual = new Set((items ?? []).map((c) => c.getState_Designator()));
    return items?.length === planned.size && actual.size === planned.size && [...actual].every((d) => planned.has(d));
  },
  15000, 'PCB component reconciliation',
);

// 2. Replace board outline on Layer 11
const oldPolys = await eda.pcb_PrimitivePolyline.getAll();
const outlineIds = (oldPolys || [])
  .filter((p) => p.getState_Layer() === 11)
  .map((p) => p.getState_PrimitiveId());
if (outlineIds.length) await eda.pcb_PrimitivePolyline.delete(outlineIds);

let poly = eda.pcb_MathPolygon.createPolygon(['R', 0, H, W, H, 0, R]);
let center = poly.getCenter();
if (Math.abs(center.y - H / 2) > 50) {
  poly = eda.pcb_MathPolygon.createPolygon(['R', 0, 0, W, H, 0, R]);
  center = poly.getCenter();
}
const border = await eda.pcb_PrimitivePolyline.create('', 11, poly, outline.lineWidthMm * MM, Boolean(outline.locked));
if (!border) throw new Error('Board outline creation failed');

// 3. Apply modular placement coordinates
const posByDes = {};
for (const p of placementPlan.placements || []) {
  posByDes[p.designator] = p;
}


let moved = 0;
const missingInPlan = [];
for (const c of allComps || []) {
  const des = c.getState_Designator();
  const pos = posByDes[des];
  if (!pos) {
    missingInPlan.push(des);
    continue;
  }
  const ac = c.toAsync();
  ac.setState_X(pos.xMm * MM);
  ac.setState_Y(pos.yMm * MM);
  ac.setState_Rotation(pos.rotationDeg || 0);
  if (pos.locked) ac.setState_PrimitiveLock(true);
  await ac.done();
  moved++;
}

await eda.pcb_Document.zoomToBoardOutline();
if ((await eda.pcb_Document.save()) === false) throw new Error('PCB save failed');

// Stage 1 Layout DRC
const stage1Raw = await eda.pcb_Drc.check(true, false, true);
// Routing is still pending. Only incomplete connections are expected at this point.
if (!Array.isArray(stage1Raw)) throw new Error('Missing layout DRC details');
const layoutErrors = stage1Raw.filter((group) => group.name !== 'Connection Error');
if (layoutErrors.length) {
  return { ok: false, stage: 'placement', layoutErrors, moved, totalComps: allComps.length, missingInPlan };
}

// 4. Optional Auto-route + Top/Bottom GND Copper Pour
const doAutoRoute = Boolean(__CLI__.args && __CLI__.args.autoRoute);
let routeRes = null;
if (doAutoRoute) {
  await eda.pcb_Document.clearRouting();
  const job = await eda.pcb_Document.startAutoRouting({
    optimization: EPCB_AutoRoutingOptimization.COMPLETION,
  });
  if (!job?.jobId) throw new Error('Router did not return a job ID');
  try {
    routeRes = await poll(
      () => eda.pcb_Document.getAutoJobStatus(job.jobId),
      (jobState) => {
        const state = jobState?.status ?? jobState?.state;
        if (!state || state === 'failed' || state === 'canceled') {
          throw new Error('Routing failed: ' + JSON.stringify(jobState));
        }
        if (state === 'completed' && jobState.partial) throw new Error('Partial auto-routing result');
        return state === 'completed';
      },
      600000, 'Auto-routing',
    );
  } catch (error) {
    await eda.pcb_Document.cancelAutoJob(job.jobId).catch(() => {});
    throw error;
  }
}

const oldPours = await eda.pcb_PrimitivePour.getAll();
if (oldPours?.length) await eda.pcb_PrimitivePour.delete(oldPours.map((p) => p.getState_PrimitiveId()));

const inset = 0.5 * MM;
const pourR = Math.max(0, R - inset);
const pourPoly = eda.pcb_MathPolygon.createPolygon([
  'R',
  inset,
  H - inset,
  W - 2 * inset,
  H - 2 * inset,
  0,
  pourR,
]);
const pourTop = await eda.pcb_PrimitivePour.create('GND', 1, pourPoly, 'solid', false, 'GND_TOP', 0, 10, false);
const pourBot = await eda.pcb_PrimitivePour.create('GND', 2, pourPoly, 'solid', false, 'GND_BOT', 0, 10, false);
if (pourTop?.rebuildCopperRegion) await pourTop.rebuildCopperRegion();
if (pourBot?.rebuildCopperRegion) await pourBot.rebuildCopperRegion();

await eda.pcb_Document.zoomToBoardOutline();
if ((await eda.pcb_Document.save()) === false) throw new Error('PCB save failed');

const lines = await eda.pcb_PrimitiveLine.getAll();
const vias = await eda.pcb_PrimitiveVia.getAll();
// Editor DRC may be configured more loosely than the design specification.
const rules = placementPlan.setup.rules;
const undersized = [];
const minimum = (item, kind, measured, required) => {
  if (!Number.isFinite(measured) || measured + 0.0001 < required) {
    undersized.push({ id: item.getState_PrimitiveId(), kind, measured, required });
  }
};
if (rules) {
  for (const line of lines ?? []) {
    if (![1, 2].includes(line.getState_Layer())) continue;
    const power = rules.powerNets.includes(line.getState_Net());
    minimum(line, 'width', line.getState_LineWidth(),
      power ? Math.max(rules.minTrackWidthMil, rules.powerMinWidthMil) : rules.minTrackWidthMil);
  }
  for (const via of vias ?? []) {
    minimum(via, 'diameter', via.getState_Diameter(), rules.minViaOuterMil);
    minimum(via, 'hole', via.getState_HoleDiameter(), rules.minViaInnerMil);
  }
}
const ratlines = await eda.pcb_Document.getRatlines();
const ratlineCount = Array.isArray(ratlines) ? ratlines.length : ratlines?.total ?? ratlines;
const drcStrict = await eda.pcb_Drc.check(true, false, false);
const drcDetail = await eda.pcb_Drc.check(true, false, true);

return {
  ok: !undersized.length && Array.isArray(lines) && Array.isArray(vias) && Array.isArray(drcDetail) && drcDetail.every((group) => group.name === 'Connection Error') &&
    moved === planned.size && !missingInPlan.length &&
    (!doAutoRoute || (drcStrict === true && ratlineCount === 0)),
  undersized,
  autoRouted: doAutoRoute,
  totalComps: (allComps || []).length,
  moved,
  missingInPlan,
  stage1DrcCount: Array.isArray(stage1Raw) ? stage1Raw.length : stage1Raw,
  routeRes,
  lineCount: lines?.length || 0,
  viaCount: vias?.length || 0,
  ratlineCount,
  drcStrict,
  drcDetailCount: Array.isArray(drcDetail) ? drcDetail.length : drcDetail,
  drcDetailSample: Array.isArray(drcDetail) ? drcDetail.slice(0, 10) : drcDetail,
};
