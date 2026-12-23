import type { DesignSpec } from '@pdf2eda/spec-schema';

export interface ProbedPinGeometry {
  number: string;
  name?: string;
  x: number;
  y: number;
  side?: 'left' | 'right' | 'top' | 'bottom';
}

export interface ComponentProbePayload {
  designator: string;
  anchorX: number;
  anchorY: number;
  pins: ProbedPinGeometry[];
}

export interface GridSnapAdjustment {
  designator: string;
  dx: number;
  dy: number;
  reason: string;
}

export interface ProbeResolutionResult {
  updatedSpec: DesignSpec;
  gridAdjustments: GridSnapAdjustment[];
  unresolvedSymbolicPins: Array<{ netName: string; designator: string; pin: string }>;
}

/**
 * Detects half-grid offsets (e.g. ±5 / ±15 in 10-mil schematic units) so anchors
 * can be shifted to keep all pins on the 10-mil grid (eliminates NETOBJECTONGRID warnings).
 */
export function computeGridSnapAdjustment(probe: ComponentProbePayload, gridStep = 10): GridSnapAdjustment | null {
  if (probe.pins.length === 0) return null;
  const offX = probe.pins.filter((p) => Math.abs(Math.round(p.x)) % gridStep !== 0);
  const offY = probe.pins.filter((p) => Math.abs(Math.round(p.y)) % gridStep !== 0);

  if (offX.length === 0 && offY.length === 0) return null;

  const sampleX = offX[0]?.x ?? 0;
  const sampleY = offY[0]?.y ?? 0;
  const remX = ((Math.round(sampleX) % gridStep) + gridStep) % gridStep;
  const remY = ((Math.round(sampleY) % gridStep) + gridStep) % gridStep;
  const dx = remX === 0 ? 0 : remX <= gridStep / 2 ? -remX : gridStep - remX;
  const dy = remY === 0 ? 0 : remY <= gridStep / 2 ? -remY : gridStep - remY;

  return {
    designator: probe.designator,
    dx,
    dy,
    reason: `Off-grid pins detected (offX=${offX.length}, offY=${offY.length}); shift anchor by (${dx}, ${dy})`,
  };
}

/**
 * Applies Probe-First pin geometry back into DesignSpec:
 * - populates `component.resolvedPins` and marks `probeStatus = 'resolved'`
 * - resolves symbolic pin references (e.g. `X1.OSC_IN`) to physical pin numbers
 * - computes 10-mil grid snap adjustments
 */
export function applyPinProbeResults(
  spec: DesignSpec,
  probes: ComponentProbePayload[],
): ProbeResolutionResult {
  const updatedSpec: DesignSpec = structuredClone(spec);
  const probeMap = new Map(probes.map((p) => [p.designator, p]));
  const gridAdjustments: GridSnapAdjustment[] = [];
  const unresolvedSymbolicPins: Array<{ netName: string; designator: string; pin: string }> = [];

  for (const comp of updatedSpec.components) {
    const probe = probeMap.get(comp.designator);
    if (!probe) continue;

    const adj = computeGridSnapAdjustment(probe);
    if (adj) gridAdjustments.push(adj);

    const resolvedPins: Record<string, { number: string; name?: string; x?: number; y?: number }> = {};
    for (const pin of probe.pins) {
      resolvedPins[pin.number] = {
        number: pin.number,
        ...(pin.name ? { name: pin.name } : {}),
        x: pin.x + (adj?.dx ?? 0),
        y: pin.y + (adj?.dy ?? 0),
      };
      if (pin.name && !resolvedPins[pin.name]) {
        resolvedPins[pin.name] = resolvedPins[pin.number];
      }
    }

    comp.resolvedPins = resolvedPins;
    comp.probeStatus = 'resolved';
    if (comp.pinCount === undefined) {
      comp.pinCount = probe.pins.length;
    }
  }

  // Resolve symbolic pin tokens in nets
  const compMap = new Map(updatedSpec.components.map((c) => [c.designator, c]));
  for (const net of updatedSpec.nets) {
    for (const ref of net.pins) {
      if (ref.pinRefType !== 'symbolic') continue;
      const comp = compMap.get(ref.designator);
      const match = comp?.resolvedPins?.[ref.pin];
      if (match) {
        ref.pin = match.number;
        ref.pinRefType = 'numeric';
      } else {
        unresolvedSymbolicPins.push({
          netName: net.name,
          designator: ref.designator,
          pin: ref.pin,
        });
      }
    }
  }

  return { updatedSpec, gridAdjustments, unresolvedSymbolicPins };
}
