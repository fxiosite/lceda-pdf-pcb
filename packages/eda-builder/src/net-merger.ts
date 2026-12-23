import type { DesignSpec } from '@pdf2eda/spec-schema';

export interface PdfWordCoord {
  page: number;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

export interface PdfLayoutInput {
  pageWidth?: number;
  pageHeight?: number;
  found: Record<string, PdfWordCoord[]>;
}

export interface SchematicAnchor {
  designator: string;
  x: number;
  y: number;
  blockId?: string;
}

export interface PinCoord {
  designator: string;
  pin: string;
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
}

export interface MergedWireSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Only set on ONE representative trunk segment per cluster (undefined for unnamed single-cluster nets) */
  netLabel?: string;
}

export interface MergedClusterSummary {
  netName: string;
  clusterIndex: number;
  pinCount: number;
  labeled: boolean;
}

export interface MergedNetPlan {
  wires: MergedWireSegment[];
  clusters: MergedClusterSummary[];
  stats: {
    rawPinConnections: number;
    mergedLabelCount: number;
    reductionPercent: number;
    directWiredClusters: number;
  };
}

function snapToGrid(v: number, step = 10): number {
  return Math.round(v / step) * step;
}

/**
 * Maps PDF vector designator coordinates (top-left origin, points) onto the JLCEDA schematic
 * 10-mil canvas (bottom-left origin) while preserving functional module groupings and resolving
 * close-neighbor overlaps so pins have room for direct orthogonal wires.
 */
export function mapPdfLocationsToSchematicCoords(
  spec: DesignSpec,
  pdfLayout: PdfLayoutInput,
  options: {
    scale?: number;
    margin?: number;
    minSepX?: number;
    minSepY?: number;
  } = {},
): SchematicAnchor[] {
  const pageW = pdfLayout.pageWidth ?? 841.89;
  const pageH = pdfLayout.pageHeight ?? 595.28;
  // Uniform aspect-preserving scale: A4 (842x595 pt) -> ~1770x1250 (10mil units)
  // Keeps passive stacks (e.g. R1/R2/F1) compact just like the original PDF.
  const scale = options.scale ?? 2.1;
  const margin = options.margin ?? 150;
  const minSepX = options.minSepX ?? 60;
  const minSepY = options.minSepY ?? 40;

  // Map designator -> blockId from spec.blocks[] or component.blockId
  const blockOfDes = new Map<string, string>();
  for (const b of spec.blocks) {
    for (const d of b.components ?? []) blockOfDes.set(d, b.id);
  }
  for (const c of spec.components) {
    if (c.blockId && !blockOfDes.has(c.designator)) blockOfDes.set(c.designator, c.blockId);
  }

  const anchors: SchematicAnchor[] = [];
  let fallbackIdx = 0;

  for (const comp of spec.components) {
    const boxes = pdfLayout.found[comp.designator];
    let x: number;
    let y: number;

    if (boxes && boxes.length > 0) {
      const cx = boxes.reduce((s, b) => s + (b.xMin + b.xMax) / 2, 0) / boxes.length;
      const cy = boxes.reduce((s, b) => s + (b.yMin + b.yMax) / 2, 0) / boxes.length;
      x = snapToGrid(margin + cx * scale);
      // Flip Y axis: PDF y=0 is top, schematic y=0 is bottom
      y = snapToGrid(margin + (pageH - cy) * scale);
    } else {
      x = snapToGrid(margin + (fallbackIdx % 6) * 240);
      y = snapToGrid(margin + Math.floor(fallbackIdx / 6) * 200);
      fallbackIdx++;
    }

    const blockId = blockOfDes.get(comp.designator);
    anchors.push({
      designator: comp.designator,
      x,
      y,
      ...(blockId ? { blockId } : {}),
    });
  }

  // Gentle repulsion ONLY between components in the SAME functional block (never push across blocks!)
  for (let iter = 0; iter < 6; iter++) {
    let moved = false;
    for (let i = 0; i < anchors.length; i++) {
      for (let j = i + 1; j < anchors.length; j++) {
        const a = anchors[i];
        const b = anchors[j];
        if (a.blockId && b.blockId && a.blockId !== b.blockId) continue;

        const dx = b.x - a.x;
        const dy = b.y - a.y;
        if (Math.abs(dx) < minSepX && Math.abs(dy) < minSepY) {
          const pushX = dx === 0 && dy === 0 ? 20 : Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 10 : -10) : 0;
          const pushY = pushX === 0 ? (dy >= 0 ? 10 : -10) : 0;
          a.x = snapToGrid(a.x - pushX);
          a.y = snapToGrid(a.y - pushY);
          b.x = snapToGrid(b.x + pushX);
          b.y = snapToGrid(b.y + pushY);
          moved = true;
        }
      }
    }
    if (!moved) break;
  }

  // Suppress unused warning on pageW while keeping it available for future clamping
  void pageW;
  return anchors;
}

/**
 * Spatial single-linkage clustering: groups pins belonging to the same net that are
 * physically within `clusterRadius` (10mil units) so they are wired directly together
 * instead of spawning redundant net labels on every pin.
 */
function clusterPinsSpatially(pins: PinCoord[], clusterRadius: number): PinCoord[][] {
  const n = pins.length;
  const visited = new Array<boolean>(n).fill(false);
  const clusters: PinCoord[][] = [];

  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    const queue = [i];
    visited[i] = true;
    const group: PinCoord[] = [];

    while (queue.length > 0) {
      const curr = queue.shift()!;
      group.push(pins[curr]);
      for (let j = 0; j < n; j++) {
        if (visited[j]) continue;
        const dist = Math.hypot(pins[curr].x - pins[j].x, pins[curr].y - pins[j].y);
        if (dist <= clusterRadius) {
          visited[j] = true;
          queue.push(j);
        }
      }
    }
    clusters.push(group);
  }
  return clusters;
}

function pushSegment(
  wires: MergedWireSegment[],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  netLabel?: string,
): void {
  if (x1 === x2 && y1 === y2) return;
  wires.push({ x1, y1, x2, y2, ...(netLabel ? { netLabel } : {}) });
}

/**
 * Universal Schematic Net-Node Merger:
 * - Clusters nearby pins on the same net (same functional module)
 * - Connects every cluster with direct orthogonal wires (shared trunk + stubs)
 * - Collapses redundant net labels:
 *   - Unnamed single-cluster nets -> 0 labels (pure wire!)
 *   - Named single/multi-cluster nets -> at most 1 label per cluster trunk
 */
export function mergeSchematicNetNodes(
  spec: DesignSpec,
  pinPositions: Map<string, PinCoord>,
  options: {
    signalClusterRadius?: number;
    powerClusterRadius?: number;
    trunkSpacing?: number;
  } = {},
): MergedNetPlan {
  const signalRadius = options.signalClusterRadius ?? 520;
  const powerRadius = options.powerClusterRadius ?? 360;
  const trunkSpacing = options.trunkSpacing ?? 20;

  const wires: MergedWireSegment[] = [];
  const clusters: MergedClusterSummary[] = [];

  let rawPinConnections = 0;
  let mergedLabelCount = 0;
  let directWiredClusters = 0;
  let globalChannel = 0;

  for (const net of spec.nets) {
    const resolved: PinCoord[] = [];
    for (const ref of net.pins) {
      const coord = pinPositions.get(`${ref.designator}.${ref.pin}`);
      if (coord) resolved.push(coord);
    }
    rawPinConnections += resolved.length;
    if (resolved.length === 0) continue;

    const isPowerLike = Boolean(net.isPower || net.isGround);
    const radius = isPowerLike ? powerRadius : signalRadius;
    const pinClusters = clusterPinsSpatially(resolved, radius);

    pinClusters.forEach((group, cIdx) => {
      // Single-cluster unnamed nets need ZERO net labels — direct wires are sufficient!
      const needsLabel = !(net.unnamed && pinClusters.length === 1);
      const label = needsLabel ? net.name : undefined;

      if (group.length === 1) {
        // Isolated cross-block pin: short outward 20-unit stub with 1 net label
        const p = group[0];
        const dx = p.x - p.anchorX;
        const dy = p.y - p.anchorY;
        const sx = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 20 : -20) : 0;
        const sy = sx === 0 ? (dy >= 0 ? 20 : -20) : 0;
        pushSegment(wires, p.x, p.y, p.x + sx, p.y + sy, label);
        if (label) mergedLabelCount++;
        clusters.push({ netName: net.name, clusterIndex: cIdx, pinCount: 1, labeled: Boolean(label) });
        return;
      }

      // Multi-pin cluster: wire all pins directly to a shared orthogonal bus/trunk!
      directWiredClusters++;
      const sorted = [...group].sort((a, b) => a.x - b.x || a.y - b.y);
      const minX = sorted[0].x;
      const maxX = sorted[sorted.length - 1].x;
      const minY = Math.min(...sorted.map((p) => p.y));
      const maxY = Math.max(...sorted.map((p) => p.y));

      // Place GND bus below cluster, power bus above cluster, signal trunk offset neatly
      const offset = ((globalChannel % 5) + 1) * trunkSpacing;
      globalChannel++;
      const trunkY = net.isGround
        ? snapToGrid(minY - 30 - offset)
        : net.isPower
          ? snapToGrid(maxY + 30 + offset)
          : snapToGrid(minY - 20 - offset);

      for (const p of sorted) {
        pushSegment(wires, p.x, p.y, p.x, trunkY);
      }

      if (minX !== maxX) {
        pushSegment(wires, minX, trunkY, maxX, trunkY, label);
      } else {
        // All pins share the same X: add a small 20-unit horizontal tab for the single net label
        pushSegment(wires, minX, trunkY, minX + 20, trunkY, label);
      }

      if (label) mergedLabelCount++;
      clusters.push({
        netName: net.name,
        clusterIndex: cIdx,
        pinCount: group.length,
        labeled: Boolean(label),
      });
    });
  }

  const reductionPercent =
    rawPinConnections === 0
      ? 0
      : Math.round(((rawPinConnections - mergedLabelCount) / rawPinConnections) * 1000) / 10;

  return {
    wires,
    clusters,
    stats: {
      rawPinConnections,
      mergedLabelCount,
      reductionPercent,
      directWiredClusters,
    },
  };
}
