import { mergeNetPorts } from './netlist-diff.js';
import type { DesignSpec, Gate1Question } from './schema.js';

export interface ValidateSpecOptions {
  /** If true, unresolved symbolic pins (e.g. X1.OSC_IN) are promoted to blockers */
  requireResolvedPins?: boolean;
  /** If true, single-pin dangling nets are promoted to blockers */
  strictDanglingNet?: boolean;
}

export interface SpecValidationReport {
  ok: boolean;
  canProceedToBuild: boolean;
  blockers: Gate1Question[];
  warnings: Gate1Question[];
  resolvedQuestions: Gate1Question[];
  stats: {
    bomLineCount: number;
    componentCount: number;
    netCount: number;
    ncPinCount: number;
    symbolOverrideCount: number;
  };
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = Array.from({ length: n + 1 }, (_, j) => j);
  const curr = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

/**
 * Returns true if two net names with edit distance 1 are expected electrical pairs
 * (e.g. USB_D+ / USB_D-, CC1 / CC2, PA1 / PA2, IN+ / IN-, CLK_P / CLK_N).
 */
function isExpectedNetPair(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diffIdx = -1;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      if (diffIdx !== -1) return false;
      diffIdx = i;
    }
  }
  if (diffIdx === -1) return true;
  const ca = a[diffIdx];
  const cb = b[diffIdx];
  // Differential polarity +/- or P/N
  if ((ca === '+' && cb === '-') || (ca === '-' && cb === '+')) return true;
  if (
    diffIdx === a.length - 1 &&
    ((ca === 'P' && cb === 'N') || (ca === 'N' && cb === 'P'))
  ) {
    return true;
  }
  // Indexed channel sequence (e.g. CC1/CC2, PA1/PA2, PB6/PB7)
  if (/^\d$/.test(ca) && /^\d$/.test(cb)) return true;
  return false;
}

function isMechanicalMountingPart(comp: DesignSpec['components'][number]): boolean {
  if (/^(SCREW|MOUNT|HOLE|MH)\d*$/i.test(comp.designator)) return true;
  if (/螺丝|安装孔|定位孔|mounting/i.test(`${comp.type} ${comp.footprint} ${comp.value}`)) return true;
  return false;
}

export function validateDesignSpec(
  spec: DesignSpec,
  options: ValidateSpecOptions = {},
): SpecValidationReport {
  const generated: Gate1Question[] = [];
  const existingResolutions = new Map<string, string>();

  for (const q of spec.humanReview.gate1OpenQuestions) {
    if (q.resolution) {
      existingResolutions.set(q.id, q.resolution);
      existingResolutions.set(`${q.category}::${q.target}`, q.resolution);
    }
  }

  const pushQuestion = (q: Omit<Gate1Question, 'resolution'>) => {
    const res =
      existingResolutions.get(q.id) ??
      existingResolutions.get(`${q.category}::${q.target}`) ??
      null;
    generated.push({ ...q, resolution: res });
  };

  // 1. BOM <-> Components conservation
  const bomDesignators = new Set<string>();
  for (const item of spec.bom) {
    if (item.qty !== item.designators.length) {
      pushQuestion({
        id: `BOM_QTY_${item.item}`,
        severity: 'blocker',
        category: 'BOM_MISMATCH',
        target: `BOM#${item.item}`,
        message: `BOM line #${item.item} declares qty=${item.qty} but lists ${item.designators.length} designators`,
      });
    }
    for (const d of item.designators) {
      if (bomDesignators.has(d)) {
        pushQuestion({
          id: `BOM_DUP_${d}`,
          severity: 'blocker',
          category: 'BOM_MISMATCH',
          target: d,
          message: `Duplicate designator "${d}" found in BOM`,
        });
      }
      bomDesignators.add(d);
    }
  }

  const compMap = new Map<string, DesignSpec['components'][number]>();
  for (const comp of spec.components) {
    if (compMap.has(comp.designator)) {
      pushQuestion({
        id: `COMP_DUP_${comp.designator}`,
        severity: 'blocker',
        category: 'BOM_MISMATCH',
        target: comp.designator,
        message: `Duplicate component "${comp.designator}" in components[]`,
      });
    }
    compMap.set(comp.designator, comp);

    if (!bomDesignators.has(comp.designator)) {
      pushQuestion({
        id: `COMP_NOT_IN_BOM_${comp.designator}`,
        severity: 'blocker',
        category: 'BOM_MISMATCH',
        target: comp.designator,
        message: `Component "${comp.designator}" exists in components[] but is missing from bom[]`,
      });
    }

    // 2. Missing LCSC part number check (mechanical mounting holes like SCREW1..4 are exempt)
    if (comp.lcsc === null && !isMechanicalMountingPart(comp)) {
      pushQuestion({
        id: `MISSING_LCSC_${comp.designator}`,
        severity: 'blocker',
        category: 'MISSING_LCSC',
        target: comp.designator,
        message: `Component "${comp.designator}" (${comp.value} / ${comp.footprint}) has no LCSC C-ID`,
      });
    }
  }

  for (const d of bomDesignators) {
    if (!compMap.has(d)) {
      pushQuestion({
        id: `BOM_NOT_IN_COMP_${d}`,
        severity: 'blocker',
        category: 'BOM_MISMATCH',
        target: d,
        message: `BOM designator "${d}" is missing from components[]`,
      });
    }
  }

  // 3. Pin conservation, conflict, and symbolic pin checks
  const physical = (des: string, pin: string) => compMap.get(des)?.resolvedPins?.[pin]?.number ?? pin;
  const owners = new Map<string, string>();
  for (const net of mergeNetPorts(spec)) {
    for (const ref of net.pins) {
      const key = ref.designator + '.' + physical(ref.designator, ref.pin);
      const owner = owners.get(key);
      if (owner && owner !== net.name) {
        generated.push({
          id: 'NET_CONFLICT_' + key, category: 'PIN_CONFLICT', severity: 'blocker',
          target: key, resolution: null,
          message: `Pin ${key} belongs to independent nets ${owner} and ${net.name}`,
        });
      }
      owners.set(key, net.name);
    }
  }
  const connectedPinsByComp = new Map<string, Set<string>>();
  const ncPinsByComp = new Map<string, Set<string>>();
  const portConnectedNets = new Set<string>();
  for (const port of spec.netPorts) {
    portConnectedNets.add(port.fromNet);
    portConnectedNets.add(port.toNet);
  }

  for (const net of spec.nets) {
    const uniqueNetPins = new Set<string>();
    for (const ref of net.pins) {
      if (!compMap.has(ref.designator)) {
        pushQuestion({
          id: `NET_UNKNOWN_COMP_${net.name}_${ref.designator}`,
          severity: 'blocker',
          category: 'BOM_MISMATCH',
          target: `${ref.designator}.${ref.pin}`,
          message: `Net "${net.name}" references unknown component "${ref.designator}"`,
        });
      }

      if (ref.pinRefType === 'symbolic' && !compMap.get(ref.designator)?.resolvedPins?.[ref.pin]) {
        pushQuestion({
          id: `SYMBOLIC_PIN_${ref.designator}_${ref.pin}`,
          severity: options.requireResolvedPins ? 'blocker' : 'warning',
          category: 'SYMBOLIC_PIN_UNRESOLVED',
          target: `${ref.designator}.${ref.pin}`,
          message: `Symbolic pin "${ref.designator}.${ref.pin}" in net "${net.name}" requires Probe-First numeric resolution`,
        });
      }

      const key = `${ref.designator}.${physical(ref.designator, ref.pin)}`;
      uniqueNetPins.add(key);

      let set = connectedPinsByComp.get(ref.designator);
      if (!set) {
        set = new Set<string>();
        connectedPinsByComp.set(ref.designator, set);
      }
      set.add(physical(ref.designator, ref.pin));
    }

    // 4. Single-pin dangling net detection
    if (uniqueNetPins.size < 2 && !portConnectedNets.has(net.name)) {
      pushQuestion({
        id: `SINGLE_PIN_NET_${net.name}`,
        severity: options.strictDanglingNet ? 'blocker' : 'warning',
        category: 'SINGLE_PIN_NET',
        target: net.name,
        message: `Net "${net.name}" has only ${uniqueNetPins.size} pin and no NetPort alias`,
      });
    }
  }

  for (const nc of spec.ncPins) {
    if (!compMap.has(nc.designator)) {
      pushQuestion({
        id: `NC_UNKNOWN_COMP_${nc.designator}_${nc.pin}`,
        severity: 'blocker',
        category: 'BOM_MISMATCH',
        target: `${nc.designator}.${nc.pin}`,
        message: `NC pin "${nc.designator}.${nc.pin}" references unknown component "${nc.designator}"`,
      });
    }

    const pin = physical(nc.designator, nc.pin);
    const comp = compMap.get(nc.designator);
    if (comp && /^[RCL]\d+$/i.test(comp.designator) && (comp.pinCount ?? 2) === 2 && !nc.reason?.trim()) {
      generated.push({
        id: `PASSIVE_NC_${nc.designator}_${pin}`, category: 'PIN_UNACCOUNTED', severity: 'blocker',
        target: `${nc.designator}.${pin}`, resolution: null,
        message: `Verify ${nc.designator}.${pin} against the schematic. Restore its net or document intentional NC in ncPins[].reason.`,
      });
    }
    const connected = connectedPinsByComp.get(nc.designator);
    if (connected?.has(pin)) {
      generated.push({
        resolution: null,
        id: `PIN_CONFLICT_${nc.designator}_${nc.pin}`,
        severity: 'blocker',
        category: 'PIN_CONFLICT',
        target: `${nc.designator}.${nc.pin}`,
        message: `Pin "${nc.designator}.${nc.pin}" is both connected in a net and marked as NC`,
      });
    }

    let set = ncPinsByComp.get(nc.designator);
    if (!set) {
      set = new Set<string>();
      ncPinsByComp.set(nc.designator, set);
    }
    if (set.has(pin)) {
      generated.push({
        id: `DUPLICATE_NC_${nc.designator}_${pin}`, category: 'PIN_CONFLICT', severity: 'blocker',
        target: `${nc.designator}.${pin}`, resolution: null,
        message: `Duplicate NC declaration for ${nc.designator}.${pin}`,
      });
    }
    set.add(pin);
  }

  // BOM-only drafts have no nets yet. Check standard two-terminal parts once wiring starts.
  for (const comp of spec.components) {
    const inferred = spec.nets.length && /^[RCL]\d+$/i.test(comp.designator) ? 2 : undefined;
    const expected = comp.pinCount ?? inferred;
    if (expected !== undefined) {
      const connCount = connectedPinsByComp.get(comp.designator)?.size ?? 0;
      const ncCount = ncPinsByComp.get(comp.designator)?.size ?? 0;
      const accounted = new Set([
        ...(connectedPinsByComp.get(comp.designator) ?? []),
        ...(ncPinsByComp.get(comp.designator) ?? []),
      ]).size;
      if (accounted !== expected) {
        generated.push({
          resolution: null,
          id: `PIN_UNACCOUNTED_${comp.designator}`,
          severity: 'blocker',
          category: 'PIN_UNACCOUNTED',
          target: comp.designator,
          message: `Component "${comp.designator}" expects ${expected} pins, but accounted=${accounted} (connected=${connCount}, nc=${ncCount})`,
        });
      }
    }
  }

  // 5. Similar net name typo detection (named nets only)
  const namedNets = spec.nets.filter((n) => !n.unnamed).map((n) => n.name);
  for (let i = 0; i < namedNets.length; i++) {
    for (let j = i + 1; j < namedNets.length; j++) {
      const a = namedNets[i];
      const b = namedNets[j];
      if (a.length >= 3 && b.length >= 3 && levenshtein(a, b) === 1 && !isExpectedNetPair(a, b)) {
        pushQuestion({
          id: `SIMILAR_NET_${a}_${b}`,
          severity: 'warning',
          category: 'SIMILAR_NET_NAME',
          target: `${a} <-> ${b}`,
          message: `Named nets "${a}" and "${b}" differ by 1 character; verify this is not a cross-block typo`,
        });
      }
    }
  }

  // Preserve any user-authored open questions that were not auto-generated
  const autoIds = new Set(generated.map((q) => q.id));
  for (const userQ of spec.humanReview.gate1OpenQuestions) {
    if (!autoIds.has(userQ.id)) {
      generated.push(userQ);
    }
  }

  const resolvedQuestions = generated.filter((q) => q.resolution !== null);
  const unresolved = generated.filter((q) => q.resolution === null);
  const blockers = unresolved.filter((q) => q.severity === 'blocker');
  const warnings = unresolved.filter((q) => q.severity === 'warning');

  return {
    ok: blockers.length === 0 && warnings.length === 0,
    canProceedToBuild: blockers.length === 0,
    blockers,
    warnings,
    resolvedQuestions,
    stats: {
      bomLineCount: spec.bom.length,
      componentCount: spec.components.length,
      netCount: spec.nets.length,
      ncPinCount: spec.ncPins.length,
      symbolOverrideCount: spec.symbolOverrides.length,
    },
  };
}
