import type { DesignSpec } from '@pdf2eda/spec-schema';

export interface FetchedLcscDevice {
  lcsc: string;
  deviceUuid: string;
  symbolUuid: string;
  footprintUuid: string;
  title: string;
  mpn?: string;
  category?: string;
  footprintName?: string;
  value?: string;
  pinCount?: number;
}

export interface LibGateRuleCheck {
  rule:
    | 'R1_EXISTENCE'
    | 'R2_VALUE_MATCH'
    | 'R3_CATEGORY_SANITY'
    | 'R4_PIN_COUNT'
    | 'R5_FOOTPRINT_COMPAT'
    | 'R6_POLARITY_ADVISORY'
    | 'R7_MPN_PRESENT';
  passed: boolean;
  severity: 'error' | 'warning';
  detail: string;
}

export interface LibGateItemReport {
  lcsc: string;
  designators: string[];
  ok: boolean;
  checks: LibGateRuleCheck[];
}

export interface LibGateReport {
  ok: boolean;
  totalLcscCount: number;
  passedCount: number;
  failedCount: number;
  items: LibGateItemReport[];
}

/**
 * Normalizes passive values (resistors/capacitors) into comparable base units (Ohms / Farads)
 * so "10kΩ" === "10k", "100nF" === "0.1uF", "10mΩ" === "0.01R".
 */
export function normalizePassiveValue(raw: string): { kind: 'R' | 'C' | 'OTHER'; base: number } {
  const cleaned = raw
    .trim()
    .replace(/±[\d.]+%/g, '')
    .replace(/\s+/g, '')
    .replace(/µ/g, 'u')
    .replace(/μ/g, 'u');

  // Capacitor: pF, nF, uF, mF
  const capMatch = cleaned.match(/^([\d.]+)(p|n|u|m)f$/i);
  if (capMatch) {
    const val = Number.parseFloat(capMatch[1]);
    const unit = capMatch[2].toLowerCase();
    const mult =
      unit === 'p' ? 1e-12 : unit === 'n' ? 1e-9 : unit === 'u' ? 1e-6 : 1e-3;
    return { kind: 'C', base: val * mult };
  }

  // Resistor: mΩ, Ω/R, kΩ/k, MΩ/M
  const resMatch = cleaned.match(/^([\d.]+)(m|k|M)?(?:Ω|ohm|R)?$/i);
  if (resMatch && /[ΩkMRmr]/.test(cleaned)) {
    const val = Number.parseFloat(resMatch[1]);
    const prefix = resMatch[2];
    const mult =
      prefix === 'm'
        ? 1e-3
        : prefix === 'k' || prefix === 'K'
          ? 1e3
          : prefix === 'M'
            ? 1e6
            : 1;
    return { kind: 'R', base: val * mult };
  }

  return { kind: 'OTHER', base: NaN };
}

function valuesCompatible(expected: string, actualText: string): boolean {
  const eNorm = normalizePassiveValue(expected);
  if (eNorm.kind !== 'OTHER') {
    const tokens = actualText.split(/[\s,/_()]+/).filter(Boolean);
    for (const tok of tokens) {
      const aNorm = normalizePassiveValue(tok);
      if (aNorm.kind === eNorm.kind) {
        const relErr = Math.abs(aNorm.base - eNorm.base) / Math.max(eNorm.base, 1e-18);
        if (relErr < 1e-3) return true;
      }
    }
    return false;
  }

  // Non-passive (IC / connector / crystal / TVS): token-aware & substring check
  const normExpected = expected.replace(/×/g, 'x').toUpperCase().replace(/(\d+)PIN\b/g, '$1P');
  const normActual = actualText.replace(/×/g, 'x').toUpperCase().replace(/(\d+)PIN\b/g, '$1P');
  const eKey = normExpected.replace(/[^A-Z0-9]/g, '');
  const aKey = normActual.replace(/[^A-Z0-9]/g, '');
  if (!eKey) return true;
  if (aKey.includes(eKey) || eKey.includes(aKey)) return true;

  // Token match (e.g. "1x4P_2.54mm" -> ["1X4P", "2.54"] matches "HDR-F_2.54_1x4P" and "1x4P 间距:2.54mm")
  const tokens = normExpected
    .replace(/MM\b/g, '')
    .split(/[^A-Z0-9.]+/)
    .filter((t) => t.length >= 2);
  if (tokens.length > 0 && tokens.every((t) => normActual.includes(t))) {
    return true;
  }
  return false;
}

function normalizeFootprintToken(fp: string): string {
  return fp
    .toUpperCase()
    .replace(/^[RCF](0402|0603|0805|1206|1210|1812|2512)$/, '$1')
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Evaluates the 7-rule anti-hallucination BOM library gate against live-fetched LCSC devices.
 */
export function evaluateLibGate(
  spec: DesignSpec,
  fetchedDevices: Map<string, FetchedLcscDevice> | FetchedLcscDevice[],
): LibGateReport {
  const deviceMap = Array.isArray(fetchedDevices)
    ? new Map(fetchedDevices.map((d) => [d.lcsc.toUpperCase(), d]))
    : new Map(Array.from(fetchedDevices.entries()).map(([k, v]) => [k.toUpperCase(), v]));

  // Group components by LCSC C-ID
  const byLcsc = new Map<string, DesignSpec['components']>();
  for (const comp of spec.components) {
    if (!comp.lcsc) continue;
    const key = comp.lcsc.toUpperCase();
    const list = byLcsc.get(key) ?? [];
    list.push(comp);
    byLcsc.set(key, list);
  }

  const items: LibGateItemReport[] = [];

  for (const [lcsc, comps] of byLcsc.entries()) {
    const sample = comps[0];
    const designators = comps.map((c) => c.designator);
    const dev = deviceMap.get(lcsc);
    const checks: LibGateRuleCheck[] = [];

    // R1: Existence & Device UUID
    const hasDevice = Boolean(dev && dev.deviceUuid);
    checks.push({
      rule: 'R1_EXISTENCE',
      passed: hasDevice,
      severity: 'error',
      detail: hasDevice
        ? `Resolved ${lcsc} (${dev!.title})`
        : `LCSC part ${lcsc} not found or missing device UUID`,
    });

    if (dev) {
      // R2: Value normalization match
      const combinedText = `${dev.value ?? ''} ${dev.title} ${dev.mpn ?? ''}`;
      const valOk = valuesCompatible(sample.value, combinedText);
      checks.push({
        rule: 'R2_VALUE_MATCH',
        passed: valOk,
        severity: 'error',
        detail: valOk
          ? `Value "${sample.value}" matches library "${dev.value ?? dev.title}"`
          : `Value mismatch: expected "${sample.value}", library returned "${dev.value ?? dev.title}"`,
      });

      // R3: Category sanity
      const catOk = Boolean((dev.category ?? dev.title).trim().length > 0);
      checks.push({
        rule: 'R3_CATEGORY_SANITY',
        passed: catOk,
        severity: 'warning',
        detail: catOk ? `Category/title present: ${dev.category ?? dev.title}` : 'Missing category metadata',
      });

      // R4: Pin count match (if declared on component and device)
      const declaredPins = sample.pinCount;
      const pinOk =
        declaredPins === undefined || dev.pinCount === undefined || declaredPins === dev.pinCount;
      checks.push({
        rule: 'R4_PIN_COUNT',
        passed: pinOk,
        severity: 'error',
        detail: pinOk
          ? `Pin count consistent (${declaredPins ?? dev.pinCount ?? 'unspecified'})`
          : `Pin count mismatch: spec=${declaredPins}, library=${dev.pinCount}`,
      });

      // R5: Footprint compatibility
      const expFp = normalizeFootprintToken(sample.footprint);
      const actFp = normalizeFootprintToken(dev.footprintName ?? dev.title);
      const fpOk = !expFp || !actFp || actFp.includes(expFp) || expFp.includes(actFp);
      checks.push({
        rule: 'R5_FOOTPRINT_COMPAT',
        passed: fpOk,
        severity: 'warning',
        detail: fpOk
          ? `Footprint "${sample.footprint}" compatible with "${dev.footprintName ?? dev.title}"`
          : `Footprint differs: spec="${sample.footprint}", library="${dev.footprintName ?? ''}"`,
      });

      // R6: Polarity / Pin-1 advisory
      const isPolarized = /diode|tvs|led|ic|mcu|ldo|opamp|amp|usb|conn|二极管|稳压|单片机|运放|放大/i.test(
        `${sample.type} ${dev.title}`,
      );
      checks.push({
        rule: 'R6_POLARITY_ADVISORY',
        passed: true,
        severity: 'warning',
        detail: isPolarized
          ? 'Polarized/multi-pin part: verify Pin-1 orientation via Probe-First'
          : 'Non-polarized passive part',
      });

      // R7: MPN presence
      const mpnOk = Boolean(dev.mpn && dev.mpn.trim().length > 0);
      checks.push({
        rule: 'R7_MPN_PRESENT',
        passed: mpnOk,
        severity: 'warning',
        detail: mpnOk ? `MPN=${dev.mpn}` : 'MPN not populated in library record',
      });
    }

    const ok = checks.every((c) => c.severity !== 'error' || c.passed);
    items.push({ lcsc, designators, ok, checks });
  }

  const passedCount = items.filter((i) => i.ok).length;
  const failedCount = items.length - passedCount;
  return {
    ok: failedCount === 0,
    totalLcscCount: items.length,
    passedCount,
    failedCount,
    items,
  };
}
