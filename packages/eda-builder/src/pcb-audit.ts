/** Read-only measurements of saved JLCEDA Pro 4.1.140 PCB records, in mil. */
export function auditPcbSource(text: string) {
  let active = false;
  let boards = 0;
  const objects = new Map<string, { type: string; body: Record<string, unknown> }>();
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const separator = line.indexOf('||');
    if (separator < 0) throw new Error('Missing record separator at line ' + (index + 1));
    const { type, id } = JSON.parse(line.slice(0, separator));
    const data = line.slice(separator + 2).replace(/\|$/, '');
    if (type === 'DOCHEAD') {
      active = JSON.parse(data).docType === 'PCB';
      if (active) boards++;
      continue;
    }
    if (!active || !['LINE', 'VIA', 'COMPONENT', 'POLY', 'POUR'].includes(type)) continue;
    const key = JSON.stringify([type, id]);
    const body = data && JSON.parse(data);
    if (!body) objects.delete(key);
    else objects.set(key, { type, body });
  }
  if (boards !== 1) throw new Error('Expected one PCB document');
  const nets = new Map<string, { topMm: number; bottomMm: number; vias: number; tracks: number }>();
  let minWidth = Infinity;
  let minVia = Infinity;
  let minHole = Infinity;
  let components = 0;
  let locked = 0;
  let outlineLocked = false;
  const pours = new Set<number>();
  function number(value: unknown) {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid PCB measurement');
    return value;
  }
  for (const { type, body } of objects.values()) {
    if (type === 'COMPONENT') {
      components++;
      if (body.locked) locked++;
    }
    if (type === 'POLY' && body.layerId === 11 && body.locked) outlineLocked = true;
    if (type === 'POUR' && body.netName === 'GND') pours.add(number(body.layerId));
    if (type !== 'LINE' && type !== 'VIA') continue;
    if (type === 'LINE' && body.layerId !== 1 && body.layerId !== 2) continue;
    const name = String(body.netName ?? '');
    const net = nets.get(name) ?? { topMm: 0, bottomMm: 0, vias: 0, tracks: 0 };
    nets.set(name, net);
    if (type === 'LINE') {
      const length = Math.hypot(number(body.endX) - number(body.startX), number(body.endY) - number(body.startY));
      if (!length) continue;
      net[body.layerId === 1 ? 'topMm' : 'bottomMm'] += length * 0.0254;
      net.tracks++;
      minWidth = Math.min(minWidth, number(body.width));
    } else {
      minVia = Math.min(minVia, number(body.viaDiameter));
      minHole = Math.min(minHole, number(body.holeDiameter));
      net.vias++;
    }
  }
  const entries = [...nets.values()];
  return {
    components, locked, outlineLocked, groundLayers: [...pours].sort(),
    minWidthMil: Number.isFinite(minWidth) ? minWidth : null,
    minViaMil: Number.isFinite(minVia) ? minVia : null,
    minHoleMil: Number.isFinite(minHole) ? minHole : null,
    totalMm: entries.reduce((s, n) => s + n.topMm + n.bottomMm, 0),
    vias: entries.reduce((s, n) => s + n.vias, 0),
    nets: Object.fromEntries(nets),
  };
}
