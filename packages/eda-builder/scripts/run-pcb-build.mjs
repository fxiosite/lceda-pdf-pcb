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
  for (const b of boards || []) {
    await eda.dmt_Board.deleteBoard(b.name);
  }
  await eda.dmt_Project.waitForReady();
  await eda.dmt_Board.createBoard(schUuid, pcbUuid);
  await eda.dmt_Project.waitForReady();
  await new Promise((r) => eda.sys_Timer.setTimeoutTimer('wait-link-' + Math.random(), 1000, r));
}

const tabId = await eda.dmt_EditorControl.openDocument(pcbUuid);
await eda.dmt_EditorControl.waitForDocumentReady(tabId);

// 1. Import schematic changes into PCB
await eda.pcb_Document.importChanges(schUuid, true);
await new Promise((r) => eda.sys_Timer.setTimeoutTimer('wait-imp-' + Math.random(), 2000, r));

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
await eda.pcb_PrimitivePolyline.create('', 11, poly, 10, false);

// 3. Apply modular placement coordinates
const posByDes = {};
for (const p of placementPlan.placements || []) {
  posByDes[p.designator] = p;
}

const allComps = await eda.pcb_PrimitiveComponent.getAll();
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
  await ac.done();
  moved++;
}

await eda.pcb_Document.zoomToBoardOutline();
await eda.pcb_Document.save();

// Stage 1 Layout DRC
const stage1Raw = await eda.pcb_Drc.check(true, false, true);

// 4. Optional Auto-route + Top/Bottom GND Copper Pour
const doAutoRoute = Boolean(__CLI__.args && __CLI__.args.autoRoute);
let routeRes = null;
if (doAutoRoute) {
  await eda.pcb_Document.clearRouting();
  routeRes = await eda.pcb_Document.autoRouting({
    cornerStyle: EPCB_AutoRoutingCornerStyle.DEGREE_45,
    optimization: EPCB_AutoRoutingOptimization.COMPLETION,
  });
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

await new Promise((r) => eda.sys_Timer.setTimeoutTimer('wait-pour-' + Math.random(), 1000, r));
await eda.pcb_Document.zoomToBoardOutline();
await eda.pcb_Document.save();

const lines = await eda.pcb_PrimitiveLine.getAll();
const vias = await eda.pcb_PrimitiveVia.getAll();
const ratlines = await eda.pcb_Document.getRatlines();
const drcStrict = await eda.pcb_Drc.check(true, false, false);
const drcDetail = await eda.pcb_Drc.check(true, false, true);

return {
  ok: true,
  autoRouted: doAutoRoute,
  totalComps: (allComps || []).length,
  moved,
  missingInPlan,
  stage1DrcCount: Array.isArray(stage1Raw) ? stage1Raw.length : stage1Raw,
  routeRes,
  lineCount: lines?.length || 0,
  viaCount: vias?.length || 0,
  ratlineCount: Array.isArray(ratlines) ? ratlines.length : (ratlines?.total ?? ratlines),
  drcStrict,
  drcDetailCount: Array.isArray(drcDetail) ? drcDetail.length : drcDetail,
  drcDetailSample: Array.isArray(drcDetail) ? drcDetail.slice(0, 10) : drcDetail,
};
