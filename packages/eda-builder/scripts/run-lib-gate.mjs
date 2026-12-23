// Universal lceda-pro invoke script: live LCSC device fetch for 7-rule library gate
const lcscIds = (__CLI__.args && __CLI__.args.lcscIds) || [];
if (!Array.isArray(lcscIds) || lcscIds.length === 0) {
  throw new Error('lcscIds array is required');
}

const raw = await eda.lib_Device.getByLcscIds(lcscIds);
const list = Array.isArray(raw) ? raw : [];
const devices = list.map((item) => ({
  lcsc: String(item.supplierId || item.lcscId || '').toUpperCase(),
  deviceUuid: String(item.uuid || ''),
  symbolUuid: String(item.symbolUuid || ''),
  footprintUuid: String(item.footprintUuid || ''),
  title: String(item.name || item.title || ''),
  mpn: item.manufacturerId ? String(item.manufacturerId) : undefined,
  category: item.category ? String(item.category) : undefined,
  footprintName: item.footprintName ? String(item.footprintName) : undefined,
  value: item.value ? String(item.value) : undefined,
}));

return { ok: true, count: devices.length, devices };
