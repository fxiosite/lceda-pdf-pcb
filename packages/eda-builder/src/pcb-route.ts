import type { ComponentSpec, DesignSpec } from '@pdf2eda/spec-schema';
import { buildPcbSetupPlan, type PcbSetupPlan } from './pcb-setup.js';

export interface PlacedFootprint {
  designator: string;
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  rotationDeg: number;
  layer: 'Top' | 'Bottom';
  locked: boolean;
  zone: 'locked' | 'edge' | 'near' | 'interior';
}

export interface ModularPlacementPlan {
  setup: PcbSetupPlan;
  placements: PlacedFootprint[];
  unplaced: string[];
  collisionCount: number;
}

export interface PcbDrcStageResult {
  passed: boolean;
  violations: number;
  ratlineCount?: number;
  failedNets?: string[];
  details?: string[];
}

export interface TwoStagePcbDrcReport {
  ok: boolean;
  stage1Layout: { passed: boolean; violations: number };
  stage2Final: {
    passed: boolean;
    violations: number;
    ratlineCount: number;
    failedNets: string[];
  };
}

function estimateFootprintSizeMm(comp: ComponentSpec): { widthMm: number; heightMm: number } {
  const fp = comp.footprint.toUpperCase();
  if (/LQFP-?48|QFP-?48/.test(fp)) return { widthMm: 9.5, heightMm: 9.5 };
  if (/LQFP-?64|QFP-?64/.test(fp)) return { widthMm: 12.5, heightMm: 12.5 };
  if (/TYPE-?C|USB-?C/.test(fp)) return { widthMm: 9.5, heightMm: 8.0 };
  if (/USB-?A/.test(fp)) return { widthMm: 14.0, heightMm: 14.5 };
  if (/2512/.test(fp)) return { widthMm: 7.0, heightMm: 3.8 };
  if (/1812/.test(fp)) return { widthMm: 5.2, heightMm: 3.8 };
  if (/1206/.test(fp)) return { widthMm: 3.8, heightMm: 2.2 };
  if (/0805/.test(fp)) return { widthMm: 2.6, heightMm: 1.8 };
  if (/0603/.test(fp)) return { widthMm: 2.2, heightMm: 1.4 };
  if (/SOT-?23|SOT-?363/.test(fp)) return { widthMm: 3.4, heightMm: 3.2 };
  if (/SOD-?123/.test(fp)) return { widthMm: 4.2, heightMm: 2.2 };
  if (/3225/.test(fp)) return { widthMm: 4.0, heightMm: 3.3 };
  if (/HDR.*4P|4P/.test(fp)) return { widthMm: 10.8, heightMm: 3.0 };
  if (/SW|TS24CA/.test(fp)) return { widthMm: 5.2, heightMm: 3.6 };
  if (/M[234]|SCREW/.test(fp)) return { widthMm: 3.5, heightMm: 3.5 };
  return { widthMm: 4.0, heightMm: 3.0 };
}

function boxesOverlap(a: PlacedFootprint, b: PlacedFootprint, gapMm: number): boolean {
  const halfAw = a.widthMm / 2 + gapMm / 2;
  const halfAh = a.heightMm / 2 + gapMm / 2;
  const halfBw = b.widthMm / 2 + gapMm / 2;
  const halfBh = b.heightMm / 2 + gapMm / 2;
  return Math.abs(a.xMm - b.xMm) < halfAw + halfBw && Math.abs(a.yMm - b.yMm) < halfAh + halfBh;
}

function insideBoard(
  xMm: number,
  yMm: number,
  wMm: number,
  hMm: number,
  boardW: number,
  boardH: number,
  marginMm: number,
): boolean {
  return (
    xMm - wMm / 2 >= marginMm &&
    xMm + wMm / 2 <= boardW - marginMm &&
    yMm - hMm / 2 >= marginMm &&
    yMm + hMm / 2 <= boardH - marginMm
  );
}

/**
 * Deterministic modular pre-placement with estimated package bounds:
 * 1) Places & locks all `lockedPlacements`
 * 2) Places `edge`-hinted parts along free top/bottom edges
 * 3) Places `near`/`decoupling` parts radially around their target component
 * 4) Places remaining components cleanly on an interior grid
 */
export function planModularPlacement(
  spec: DesignSpec,
  options: { edgeMarginMm?: number; partGapMm?: number; gridStepMm?: number } = {},
): ModularPlacementPlan {
  const edgeMarginMm = options.edgeMarginMm ?? 1.0;
  // The library courtyard often exceeds the nominal body (notably 0603).
  // Leave room for pads and still require the editor's actual clearance DRC.
  const partGapMm = options.partGapMm ?? 0.85;
  const gridStepMm = options.gridStepMm ?? 0.5;

  const setup = buildPcbSetupPlan(spec);
  const { widthMm: boardW, heightMm: boardH } = setup.outline;
  const compMap = new Map(spec.components.map((c) => [c.designator, c]));

  const placements: PlacedFootprint[] = [];
  const placedSet = new Set<string>();
  const unplaced: string[] = [];

  const fits = (cand: PlacedFootprint, ignoreBoardBounds = false): boolean => {
    if (
      !ignoreBoardBounds &&
      !insideBoard(cand.xMm, cand.yMm, cand.widthMm, cand.heightMm, boardW, boardH, edgeMarginMm)
    ) {
      return false;
    }
    return placements.every((p) => !boxesOverlap(p, cand, partGapMm));
  };

  // 1. Locked placements first
  for (const lp of setup.lockedPlacements) {
    const comp = compMap.get(lp.designator);
    const size = comp ? estimateFootprintSizeMm(comp) : { widthMm: 6, heightMm: 6 };
    const swapped = Math.abs(lp.rotationDeg % 180) === 90;
    placements.push({
      designator: lp.designator,
      xMm: lp.xMm,
      yMm: lp.yMm,
      widthMm: swapped ? size.heightMm : size.widthMm,
      heightMm: swapped ? size.widthMm : size.heightMm,
      rotationDeg: lp.rotationDeg,
      layer: lp.layer,
      locked: lp.locked,
      zone: 'locked',
    });
    placedSet.add(lp.designator);
  }

  // Build hint maps
  const edgeDesignators = new Set<string>();
  const nearTarget = new Map<string, string>();
  const padOffsets = new Map<string, { x: number; y: number }>();
  function targetPoint(des: string, target: PlacedFootprint) {
    const offset = padOffsets.get(des);
    if (!offset) return [target.xMm, target.yMm] as const;
    const angle = target.rotationDeg * Math.PI / 180;
    return [
      target.xMm + offset.x * Math.cos(angle) - offset.y * Math.sin(angle),
      target.yMm + offset.x * Math.sin(angle) + offset.y * Math.cos(angle),
    ] as const;
  }
  for (const hint of spec.pcbConstraints?.placementHints ?? []) {
    if (hint.rule === 'edge') {
      for (const d of hint.designators) edgeDesignators.add(d);
    } else if ((hint.rule === 'near' || hint.rule === 'decoupling') && hint.target) {
      for (const d of hint.designators) {
        nearTarget.set(d, hint.target);
        if (hint.targetOffsetMm) padOffsets.set(d, hint.targetOffsetMm);
        else padOffsets.delete(d);
      }
    }
  }

  const placeOnGridNear = (
    comp: ComponentSpec,
    anchorX: number,
    anchorY: number,
    zone: PlacedFootprint['zone'],
  ): boolean => {
    const size = estimateFootprintSizeMm(comp);
    let best: PlacedFootprint | null = null;
    let bestDist = Number.POSITIVE_INFINITY;

    for (let y = edgeMarginMm + size.heightMm / 2; y <= boardH - edgeMarginMm - size.heightMm / 2; y += gridStepMm) {
      for (let x = edgeMarginMm + size.widthMm / 2; x <= boardW - edgeMarginMm - size.widthMm / 2; x += gridStepMm) {
        const cand: PlacedFootprint = {
          designator: comp.designator,
          xMm: Math.round(x * 100) / 100,
          yMm: Math.round(y * 100) / 100,
          widthMm: size.widthMm,
          heightMm: size.heightMm,
          rotationDeg: 0,
          layer: 'Top',
          locked: false,
          zone,
        };
        if (!fits(cand)) continue;
        const dist = Math.hypot(cand.xMm - anchorX, cand.yMm - anchorY);
        if (dist < bestDist) {
          bestDist = dist;
          best = cand;
        }
      }
    }

    if (best) {
      placements.push(best);
      placedSet.add(comp.designator);
      return true;
    }
    return false;
  };

  // 2. Edge-hinted parts (buttons, SWD header) along top/bottom edges
  for (const des of edgeDesignators) {
    if (placedSet.has(des)) continue;
    const comp = compMap.get(des);
    if (!comp) continue;
    const size = estimateFootprintSizeMm(comp);
    const edgeYs = [edgeMarginMm + size.heightMm / 2, boardH - edgeMarginMm - size.heightMm / 2];
    let ok = false;
    for (const ey of edgeYs) {
      for (let x = edgeMarginMm + size.widthMm / 2; x <= boardW - edgeMarginMm - size.widthMm / 2; x += gridStepMm) {
        const cand: PlacedFootprint = {
          designator: comp.designator,
          xMm: Math.round(x * 100) / 100,
          yMm: Math.round(ey * 100) / 100,
          widthMm: size.widthMm,
          heightMm: size.heightMm,
          rotationDeg: 0,
          layer: 'Top',
          locked: false,
          zone: 'edge',
        };
        if (fits(cand)) {
          placements.push(cand);
          placedSet.add(comp.designator);
          ok = true;
          break;
        }
      }
      if (ok) break;
    }
    if (!ok) unplaced.push(comp.designator);
  }

  // 3. Place remaining large ICs first (center of board) so `near` parts have anchors
  const remaining = spec.components.filter((c) => !placedSet.has(c.designator));
  const largeFirst = [...remaining].sort((a, b) => {
    const sa = estimateFootprintSizeMm(a);
    const sb = estimateFootprintSizeMm(b);
    return sb.widthMm * sb.heightMm - sa.widthMm * sa.heightMm;
  });

  // Reserve nearby space for crystals/decoupling before unrelated passives fill it.
  const placeDependents = (anchor: PlacedFootprint) => {
    for (const comp of largeFirst) {
      if (!placedSet.has(comp.designator) && nearTarget.get(comp.designator) === anchor.designator) {
        placeOnGridNear(comp, ...targetPoint(comp.designator, anchor), 'near');
      }
    }
  };
  for (const anchor of [...placements]) placeDependents(anchor);

  // First pass: non-dependent large components
  for (const comp of largeFirst) {
    if (placedSet.has(comp.designator) || nearTarget.has(comp.designator)) continue;
    if (placeOnGridNear(comp, boardW / 2, boardH / 2, 'interior')) {
      placeDependents(placements[placements.length - 1]);
    }
  }

  // Second pass: `near` / `decoupling` components anchored to their target
  for (const comp of largeFirst) {
    if (placedSet.has(comp.designator)) continue;
    const targetDes = nearTarget.get(comp.designator);
    const targetPos = targetDes ? placements.find((p) => p.designator === targetDes) : undefined;
    const [ax, ay] = targetPos
      ? targetPoint(comp.designator, targetPos)
      : [boardW / 2, boardH / 2];
    if (!placeOnGridNear(comp, ax, ay, targetPos ? 'near' : 'interior')) {
      unplaced.push(comp.designator);
    }
  }

  // Count any overlaps (e.g. if user's own locked placements overlapped)
  let collisionCount = 0;
  for (let i = 0; i < placements.length; i++) {
    for (let j = i + 1; j < placements.length; j++) {
      if (boxesOverlap(placements[i], placements[j], 0)) collisionCount++;
    }
  }

  return { setup, placements, unplaced: [...new Set(unplaced)].filter((d) => !placedSet.has(d)), collisionCount };
}

/**
 * Evaluates the Two-Stage PCB DRC Gate:
 * - Stage 1 (pre-route layout): 0 courtyard/clearance collisions
 * - Stage 2 (post-route & pour): 0 violations, 0 ratlines, 0 failed nets
 */
export function evaluateTwoStagePcbDrc(
  stage1: PcbDrcStageResult,
  stage2: PcbDrcStageResult,
): TwoStagePcbDrcReport {
  const s1Ok = stage1.passed && stage1.violations === 0;
  const ratlines = stage2.ratlineCount ?? 0;
  const failedNets = stage2.failedNets ?? [];
  const s2Ok = stage2.passed && stage2.violations === 0 && ratlines === 0 && failedNets.length === 0;

  return {
    ok: s1Ok && s2Ok,
    stage1Layout: { passed: s1Ok, violations: stage1.violations },
    stage2Final: {
      passed: s2Ok,
      violations: stage2.violations,
      ratlineCount: ratlines,
      failedNets,
    },
  };
}
