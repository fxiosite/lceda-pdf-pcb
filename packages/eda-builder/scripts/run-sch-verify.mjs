// Universal lceda-pro invoke script: schematic ERC + Netlist export for Triple Gate
const strict = Boolean(__CLI__.args && __CLI__.args.strict);

await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
const ercRaw = await eda.sch_Drc.check(true, false, true);
const netlistRaw = await eda.sch_Netlist.getNetlist();

return {
  ok: true,
  strict,
  ercRaw,
  netlistRaw,
};
