import type { DesignSpec } from '@pdf2eda/spec-schema';

export const MIL_PER_MM = 1000 / 25.4;

export function mmToMil(mm: number): number {
  return Math.round(mm * MIL_PER_MM * 1000) / 1000;
}

export interface PcbRuleConfig {
  clearanceMil: number;
  minTrackWidthMil: number;
  powerRuleName: string;
  powerDefaultWidthMil: number;
  powerMinWidthMil: number;
  powerNets: string[];
  minViaOuterMil: number;
  minViaInnerMil: number;
  diffPairs: Array<{
    name: string;
    posNet: string;
    negNet: string;
    widthMil?: number;
    gapMil?: number;
  }>;
}

export interface PcbBoardOutlinePlan {
  widthMm: number;
  heightMm: number;
  widthMil: number;
  heightMil: number;
  cornerRadiusMm: number;
  lineWidthMm: number;
  origin: 'bottom-left' | 'top-left' | 'center';
  locked: boolean;
}

export interface PcbLockedPlacementPlan {
  designator: string;
  xMm: number;
  yMm: number;
  xMil: number;
  yMil: number;
  rotationDeg: number;
  layer: 'Top' | 'Bottom';
  locked: boolean;
  silkNote?: string;
}

export interface PcbSetupPlan {
  layers: number;
  outline: PcbBoardOutlinePlan;
  rules: PcbRuleConfig;
  lockedPlacements: PcbLockedPlacementPlan[];
  warnings: string[];
}

/**
 * Compiles `spec.pcbConstraints` into a deterministic PCB setup plan (rules, outline, locked placements)
 * with mm -> mil conversion and boundary sanity checks.
 */
export function buildPcbSetupPlan(spec: DesignSpec): PcbSetupPlan {
  const c = spec.pcbConstraints;
  const warnings: string[] = [];

  const outlineCfg = c?.boardOutline ?? {
    widthMm: 60,
    heightMm: 40,
    cornerRadiusMm: 2,
    lineWidthMm: 0.254,
    origin: 'bottom-left' as const,
    locked: true,
  };

  if (!c?.boardOutline) {
    warnings.push('No boardOutline specified in pcbConstraints; defaulted to 60x40mm R2');
  }

  const outline: PcbBoardOutlinePlan = {
    widthMm: outlineCfg.widthMm,
    heightMm: outlineCfg.heightMm,
    widthMil: mmToMil(outlineCfg.widthMm),
    heightMil: mmToMil(outlineCfg.heightMm),
    cornerRadiusMm: outlineCfg.cornerRadiusMm ?? 0,
    lineWidthMm: outlineCfg.lineWidthMm ?? 0.254,
    origin: outlineCfg.origin ?? 'bottom-left',
    locked: outlineCfg.locked ?? true,
  };

  // Infer power & ground nets from spec.nets when rules.powerNets is omitted
  const inferredPowerNets = spec.nets
    .filter((n) => n.isPower || n.isGround)
    .map((n) => n.name);

  const r = c?.rules;
  const rules: PcbRuleConfig = {
    clearanceMil: r?.clearanceMil ?? 6,
    minTrackWidthMil: r?.minTrackWidthMil ?? 10,
    powerRuleName: r?.powerRuleName ?? 'POWER',
    powerDefaultWidthMil: r?.powerDefaultWidthMil ?? 20,
    powerMinWidthMil: r?.powerMinWidthMil ?? 10,
    powerNets: r?.powerNets && r.powerNets.length > 0 ? r.powerNets : inferredPowerNets,
    minViaOuterMil: r?.minViaOuterMil ?? 24,
    minViaInnerMil: r?.minViaInnerMil ?? 12,
    diffPairs: r?.diffPairs ?? [],
  };

  const compSet = new Set(spec.components.map((comp) => comp.designator));
  const lockedPlacements: PcbLockedPlacementPlan[] = [];

  for (const lp of c?.lockedPlacements ?? []) {
    if (!compSet.has(lp.designator)) {
      warnings.push(`Locked placement "${lp.designator}" not found in spec.components[]`);
    }
    if (
      outline.origin === 'bottom-left' &&
      (lp.xMm < 0 || lp.xMm > outline.widthMm || lp.yMm < 0 || lp.yMm > outline.heightMm)
    ) {
      warnings.push(
        `Locked placement "${lp.designator}" (${lp.xMm}, ${lp.yMm})mm lies outside ${outline.widthMm}x${outline.heightMm}mm board`,
      );
    }

    lockedPlacements.push({
      designator: lp.designator,
      xMm: lp.xMm,
      yMm: lp.yMm,
      xMil: mmToMil(lp.xMm),
      yMil: mmToMil(lp.yMm),
      rotationDeg: lp.rotationDeg,
      layer: lp.layer ?? 'Top',
      locked: lp.locked ?? true,
      ...(lp.silkNote ? { silkNote: lp.silkNote } : {}),
    });
  }

  return {
    layers: c?.layers ?? 2,
    outline,
    rules,
    lockedPlacements,
    warnings,
  };
}
