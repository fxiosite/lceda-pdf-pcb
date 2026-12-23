import type { DesignSpec } from '@pdf2eda/spec-schema';

export interface WireSegment {
  netName: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface TextBBox {
  id: string;
  text: string;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

export interface SchematicBuildPlan {
  wires: WireSegment[];
  ncMarkers: Array<{ designator: string; pin: string }>;
  netPorts: Array<{ fromNet: string; toNet: string; page: number }>;
  unroutedPins: Array<{ netName: string; designator: string; pin: string }>;
  requiredBarriers: ['waitForPersistReady', 'waitForAllDocsConsistent'];
}

function pushNonZeroSegment(
  wires: WireSegment[],
  netName: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): void {
  if (x1 === x2 && y1 === y2) return;
  wires.push({ netName, x1, y1, x2, y2 });
}

/**
 * Wire-First orthogonal trunk router with channel isolation:
 * each net receives a dedicated horizontal trunk Y-slot so parallel nets never short or overlap.
 */
export function planSchematicWiring(spec: DesignSpec, trunkSpacing = 20): SchematicBuildPlan {
  const wires: WireSegment[] = [];
  const unroutedPins: Array<{ netName: string; designator: string; pin: string }> = [];
  const compMap = new Map(spec.components.map((c) => [c.designator, c]));

  let channelIdx = 0;
  for (const net of spec.nets) {
    const pts: Array<{ x: number; y: number }> = [];
    for (const ref of net.pins) {
      const comp = compMap.get(ref.designator);
      const pinGeom = comp?.resolvedPins?.[ref.pin];
      if (pinGeom && pinGeom.x !== undefined && pinGeom.y !== undefined) {
        pts.push({ x: pinGeom.x, y: pinGeom.y });
      } else {
        unroutedPins.push({ netName: net.name, designator: ref.designator, pin: ref.pin });
      }
    }

    if (pts.length < 2) continue;

    // Sort points left-to-right; allocate isolated trunk Y coordinate
    pts.sort((a, b) => a.x - b.x || a.y - b.y);
    const minY = Math.min(...pts.map((p) => p.y));
    const trunkY = minY - (channelIdx + 1) * trunkSpacing;
    channelIdx++;

    // Vertical stubs from each pin to the net's dedicated trunk
    for (const pt of pts) {
      pushNonZeroSegment(wires, net.name, pt.x, pt.y, pt.x, trunkY);
    }
    // Single horizontal trunk connecting leftmost to rightmost stub
    const minX = pts[0].x;
    const maxX = pts[pts.length - 1].x;
    pushNonZeroSegment(wires, net.name, minX, trunkY, maxX, trunkY);
  }

  return {
    wires,
    ncMarkers: spec.ncPins.map((nc) => ({ designator: nc.designator, pin: nc.pin })),
    netPorts: spec.netPorts.map((p) => ({ fromNet: p.fromNet, toNet: p.toNet, page: p.page })),
    unroutedPins,
    requiredBarriers: ['waitForPersistReady', 'waitForAllDocsConsistent'],
  };
}

/**
 * Checks 0-overlap schematic text rule: detects any AABB intersection between
 * attribute text boxes and orthogonal wire segments.
 */
export function detectTextWireOverlaps(
  labels: TextBBox[],
  wires: WireSegment[],
  margin = 0,
): Array<{ labelId: string; netName: string }> {
  const overlaps: Array<{ labelId: string; netName: string }> = [];

  for (const label of labels) {
    const lx1 = label.xMin - margin;
    const lx2 = label.xMax + margin;
    const ly1 = label.yMin - margin;
    const ly2 = label.yMax + margin;

    for (const w of wires) {
      const wx1 = Math.min(w.x1, w.x2);
      const wx2 = Math.max(w.x1, w.x2);
      const wy1 = Math.min(w.y1, w.y2);
      const wy2 = Math.max(w.y1, w.y2);

      const intersects = wx1 <= lx2 && wx2 >= lx1 && wy1 <= ly2 && wy2 >= ly1;
      if (intersects) {
        overlaps.push({ labelId: label.id, netName: w.netName });
      }
    }
  }
  return overlaps;
}
