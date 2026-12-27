import type { DesignSpec, NetSpec } from './schema.js';

export interface ActualNet {
  name: string;
  /** Pin identifiers in "<DESIGNATOR>.<PIN>" format (e.g. "U2.11", "R1.1") */
  pins: string[];
}

export interface ActualNetlist {
  components?: string[];
  nets: ActualNet[];
}

export interface MatchedNetEntry {
  expectedNames: string[];
  actualName: string;
  pinCount: number;
}

export interface MismatchedNetEntry {
  expectedNames: string[];
  actualName: string;
  missingPins: string[];
  extraPins: string[];
}

export interface NetlistDiffReport {
  ok: boolean;
  summary: {
    expectedMergedNetCount: number;
    actualNetCount: number;
    matchedCount: number;
    mismatchedCount: number;
    missingNetCount: number;
    extraNetCount: number;
  };
  matchedNets: MatchedNetEntry[];
  mismatchedNets: MismatchedNetEntry[];
  missingNets: Array<{ expectedNames: string[]; pins: string[] }>;
  extraNets: Array<{ actualName: string; pins: string[] }>;
  missingComponents: string[];
  extraComponents: string[];
}

class DisjointSet {
  private parent = new Map<string, string>();

  find(x: string): string {
    if (!this.parent.has(x)) this.parent.set(x, x);
    const p = this.parent.get(x)!;
    if (p !== x) {
      const root = this.find(p);
      this.parent.set(x, root);
      return root;
    }
    return x;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
}

interface CanonicalNet {
  names: string[];
  pins: string[];
  pinSet: Set<string>;
  signature: string;
}

function netGroups(spec: DesignSpec): DisjointSet {
  const dsu = new DisjointSet();
  for (const net of spec.nets) {
    dsu.find(net.name);
  }
  for (const port of spec.netPorts) {
    dsu.union(port.fromNet, port.toNet);
  }

  return dsu;
}

export function mergeNetPorts(spec: DesignSpec): NetSpec[] {
  const dsu = netGroups(spec);
  const groups = new Map<string, NetSpec>();
  for (const net of spec.nets) {
    const root = dsu.find(net.name);
    const group = groups.get(root);
    if (!group) {
      groups.set(root, { ...net, pins: [...net.pins] });
      continue;
    }
    if (group.unnamed && !net.unnamed || net.isGround || net.isPower) group.name = net.name;
    group.unnamed &&= net.unnamed;
    group.isPower ||= net.isPower;
    group.isGround ||= net.isGround;
    group.pins.push(...net.pins);
  }
  return [...groups.values()];
}

function buildExpectedMergedNets(spec: DesignSpec): CanonicalNet[] {
  const dsu = netGroups(spec);
  const compMap = new Map(spec.components.map((c) => [c.designator, c]));

  const groups = new Map<string, { names: Set<string>; pins: Set<string> }>();
  for (const net of spec.nets) {
    const root = dsu.find(net.name);
    let grp = groups.get(root);
    if (!grp) {
      grp = { names: new Set<string>(), pins: new Set<string>() };
      groups.set(root, grp);
    }
    grp.names.add(net.name);
    for (const ref of net.pins) {
      const comp = compMap.get(ref.designator);
      const resolvedPin = comp?.resolvedPins?.[ref.pin]?.number ?? ref.pin;
      grp.pins.add(`${ref.designator}.${resolvedPin}`);
    }
  }

  const result: CanonicalNet[] = [];
  for (const grp of groups.values()) {
    const sortedPins = Array.from(grp.pins).sort();
    result.push({
      names: Array.from(grp.names).sort(),
      pins: sortedPins,
      pinSet: grp.pins,
      signature: sortedPins.join('|'),
    });
  }
  return result;
}

function jaccardOverlap(a: Set<string>, b: Set<string>): number {
  let intersection = 0;
  for (const x of a) {
    if (b.has(x)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Compares expected DesignSpec netlist (with NetPort merging & pin-set canonicalization)
 * against an actual EDA-exported netlist. Works seamlessly with unnamed nets ($1N...).
 */
export function diffNetlists(spec: DesignSpec, actual: ActualNetlist): NetlistDiffReport {
  const expectedMerged = buildExpectedMergedNets(spec);
  const actualNormalized: CanonicalNet[] = actual.nets.map((n) => {
    const pinSet = new Set(n.pins);
    const sortedPins = Array.from(pinSet).sort();
    return {
      names: [n.name],
      pins: sortedPins,
      pinSet,
      signature: sortedPins.join('|'),
    };
  });

  // 1. Exact pin-set signature matching (name-agnostic!)
  const actualBySig = new Map<string, CanonicalNet[]>();
  for (const act of actualNormalized) {
    const list = actualBySig.get(act.signature) ?? [];
    list.push(act);
    actualBySig.set(act.signature, list);
  }

  const matchedNets: MatchedNetEntry[] = [];
  const unmatchedExpected: CanonicalNet[] = [];

  for (const exp of expectedMerged) {
    const bucket = actualBySig.get(exp.signature);
    if (bucket && bucket.length > 0) {
      const matched = bucket.shift()!;
      matchedNets.push({
        expectedNames: exp.names,
        actualName: matched.names[0],
        pinCount: exp.pins.length,
      });
    } else {
      unmatchedExpected.push(exp);
    }
  }

  const unmatchedActual: CanonicalNet[] = [];
  for (const bucket of actualBySig.values()) {
    unmatchedActual.push(...bucket);
  }

  // 2. Greedy maximum-overlap pairing for mismatched nets so diagnostics are crystal clear
  const mismatchedNets: MismatchedNetEntry[] = [];
  const usedActualIdx = new Set<number>();
  const remainingExpected: CanonicalNet[] = [];

  for (const exp of unmatchedExpected) {
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < unmatchedActual.length; i++) {
      if (usedActualIdx.has(i)) continue;
      const score = jaccardOverlap(exp.pinSet, unmatchedActual[i].pinSet);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx !== -1 && bestScore > 0) {
      usedActualIdx.add(bestIdx);
      const act = unmatchedActual[bestIdx];
      const missingPins = exp.pins.filter((p) => !act.pinSet.has(p));
      const extraPins = act.pins.filter((p) => !exp.pinSet.has(p));
      mismatchedNets.push({
        expectedNames: exp.names,
        actualName: act.names[0],
        missingPins,
        extraPins,
      });
    } else {
      remainingExpected.push(exp);
    }
  }

  const remainingActual = unmatchedActual.filter((_, idx) => !usedActualIdx.has(idx));

  // 3. Optional component set diff
  const missingComponents: string[] = [];
  const extraComponents: string[] = [];
  if (actual.components) {
    const expCompSet = new Set(spec.components.map((c) => c.designator));
    const actCompSet = new Set(actual.components);
    for (const d of expCompSet) {
      if (!actCompSet.has(d)) missingComponents.push(d);
    }
    for (const d of actCompSet) {
      if (!expCompSet.has(d)) extraComponents.push(d);
    }
    missingComponents.sort();
    extraComponents.sort();
  }

  const ok =
    mismatchedNets.length === 0 &&
    remainingExpected.length === 0 &&
    remainingActual.length === 0 &&
    missingComponents.length === 0 &&
    extraComponents.length === 0;

  return {
    ok,
    summary: {
      expectedMergedNetCount: expectedMerged.length,
      actualNetCount: actualNormalized.length,
      matchedCount: matchedNets.length,
      mismatchedCount: mismatchedNets.length,
      missingNetCount: remainingExpected.length,
      extraNetCount: remainingActual.length,
    },
    matchedNets,
    mismatchedNets,
    missingNets: remainingExpected.map((e) => ({ expectedNames: e.names, pins: e.pins })),
    extraNets: remainingActual.map((a) => ({ actualName: a.names[0], pins: a.pins })),
    missingComponents,
    extraComponents,
  };
}
