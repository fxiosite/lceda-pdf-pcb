// Universal lceda-pro invoke script: live LCSC device fetch for 7-rule library gate
const lcscIds = (__CLI__.args && __CLI__.args.lcscIds) || [];
if (!Array.isArray(lcscIds) || lcscIds.length === 0) {
  throw new Error('lcscIds array is required');
}

const raw = await eda.lib_Device.getByLcscIds(lcscIds);
const list = Array.isArray(raw) ? raw : raw ? Object.values(raw).flat() : [];

const mapItem = (item) => {
  const props = item.otherProperty || {};
  const lcsc = String(
    item.supplierPart ||
      item.supplierId ||
      item.lcscId ||
      props['Supplier Part'] ||
      '',
  ).toUpperCase();
  return {
    lcsc,
    deviceUuid: String(item.uuid || ''),
    symbolUuid: String(item.symbolUuid || props.Symbol || item.symbol?.uuid || ''),
    footprintUuid: String(item.footprintUuid || props.Footprint || item.footprint?.uuid || ''),
    title: String(item.name || item.title || props['LCSC Part Name'] || ''),
    mpn:
      String(
        item.manufacturerPart ||
          item.manufacturerId ||
          props['Manufacturer Part'] ||
          '',
      ) || undefined,
    category: String(item.category || props.Type || item.description || '') || undefined,
    footprintName:
      String(
        item.footprintName ||
          item.footprint?.name ||
          props['Supplier Footprint'] ||
          '',
      ) || undefined,
    value:
      String(
        props.Value ||
          item.value ||
          props['LCSC Part Name'] ||
          item.description ||
          '',
      ) || undefined,
  };
};

const devices = list.filter(Boolean).map(mapItem).filter((d) => d.lcsc.length > 0);
const foundSet = new Set(devices.map((d) => d.lcsc));

// Per-ID fallback for any LCSC ID missed by batch query
for (const reqId of lcscIds) {
  const upper = String(reqId).toUpperCase();
  if (foundSet.has(upper)) continue;
  const singleRaw = await eda.lib_Device.getByLcscIds([upper]);
  const singleList = Array.isArray(singleRaw)
    ? singleRaw
    : singleRaw
      ? Object.values(singleRaw).flat()
      : [];
  for (const item of singleList.filter(Boolean)) {
    const mapped = mapItem(item);
    if (!mapped.lcsc) mapped.lcsc = upper;
    devices.push(mapped);
    foundSet.add(mapped.lcsc);
  }
}

return { ok: true, count: devices.length, devices };
