import { readFileSync } from 'node:fs';
import XLSX from 'xlsx';
import type { BomItem, ComponentSpec } from '@pdf2eda/spec-schema';

export interface BomParseResult {
  bom: BomItem[];
  components: ComponentSpec[];
  warnings: string[];
  sheetName: string;
  headerRowIndex: number;
}

interface ColumnMap {
  item?: number;
  type?: number;
  designator: number;
  qty?: number;
  footprint?: number;
  value?: number;
  tolerance?: number;
  lcsc?: number;
}

const HEADER_PATTERNS: Record<keyof ColumnMap, RegExp[]> = {
  item: [/^编号$/, /^序号$/, /^item$/i, /^no\.?$/i, /^#$/],
  type: [/^器件$/, /^名称$/, /^物料名称$/, /^类别$/, /^name$/i, /^type$/i, /^description$/i],
  designator: [/位号/, /designator/i, /^ref$/i, /reference/i],
  qty: [/数量/, /^qty$/i, /quantity/i],
  footprint: [/封装/, /footprint/i, /package/i],
  value: [/^值$/, /^参数$/, /规格/, /型号/, /^value$/i, /^comment$/i],
  tolerance: [/精度/, /公差/, /tolerance/i],
  lcsc: [/商品编号/, /立创编号/, /立创料号/, /物料编号/, /lcsc/i, /supplier\s*part/i],
};

function cellToString(cell: unknown): string {
  if (cell === null || cell === undefined) return '';
  return String(cell).trim();
}

function detectHeaderRow(rows: unknown[][]): { rowIndex: number; columns: ColumnMap } | null {
  const maxScan = Math.min(rows.length, 15);
  for (let r = 0; r < maxScan; r++) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    const partial: Partial<ColumnMap> = {};
    for (let c = 0; c < row.length; c++) {
      const text = cellToString(row[c]);
      if (!text) continue;
      for (const [key, patterns] of Object.entries(HEADER_PATTERNS) as Array<
        [keyof ColumnMap, RegExp[]]
      >) {
        if (partial[key] !== undefined) continue;
        if (patterns.some((re) => re.test(text))) {
          partial[key] = c;
          break;
        }
      }
    }
    if (
      partial.designator !== undefined &&
      (partial.value !== undefined || partial.footprint !== undefined || partial.lcsc !== undefined)
    ) {
      return { rowIndex: r, columns: partial as ColumnMap };
    }
  }
  return null;
}

const PLACEHOLDER_DESIGNATOR_RE = /^[/\\\-—–_~.\s]+$|^无$|^n\/?a$/i;

/**
 * Expands designator expressions such as "R1,R2", "C3-C9", "R1、R2; R3".
 * Strips multi-part sub-unit parenthetical lists like "U4（U4.1,U4.2,U4.3,U4.4）" -> ["U4"]
 * and drops placeholder tokens like "\" or "-".
 */
export function expandDesignators(raw: string): string[] {
  const cleanedRaw = raw.trim();
  if (!cleanedRaw || PLACEHOLDER_DESIGNATOR_RE.test(cleanedRaw)) {
    return [];
  }

  // Collapse multi-unit parenthetical annotations: e.g. "U4（U4.1,U4.2,U4.3,U4.4）" -> "U4"
  const withoutSubUnits = cleanedRaw.replace(
    /([A-Za-z]+\d+)\s*[（(][^）)]+[）)]/g,
    '$1',
  );

  const tokens = withoutSubUnits
    .split(/[,，、;\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !PLACEHOLDER_DESIGNATOR_RE.test(s));

  const result: string[] = [];
  for (const tok of tokens) {
    const rangeMatch = tok.match(/^([A-Za-z]+)(\d+)\s*[-~–]\s*([A-Za-z]*)(\d+)$/);
    if (rangeMatch) {
      const [, prefixA, startStr, prefixB, endStr] = rangeMatch;
      const prefix = prefixB || prefixA;
      const start = Number.parseInt(startStr, 10);
      const end = Number.parseInt(endStr, 10);
      if (prefix === prefixA && Number.isFinite(start) && Number.isFinite(end) && end >= start && end - start <= 500) {
        for (let i = start; i <= end; i++) {
          result.push(`${prefix}${i}`);
        }
        continue;
      }
    }
    result.push(tok);
  }
  return result;
}

function normalizeLcsc(raw: string): string | null {
  const match = raw.toUpperCase().match(/\bC\d+\b/);
  return match ? match[0] : null;
}

export function parseBomRows(rows: unknown[][], sheetName = 'Sheet1'): BomParseResult {
  const detected = detectHeaderRow(rows);
  if (!detected) {
    throw new Error(`Could not detect BOM header row in sheet "${sheetName}"`);
  }

  const { rowIndex, columns } = detected;
  const bom: BomItem[] = [];
  const components: ComponentSpec[] = [];
  const warnings: string[] = [];

  let autoItem = 1;
  for (let r = rowIndex + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;

    const rawDes = cellToString(row[columns.designator]);
    if (!rawDes) continue;

    const designators = expandDesignators(rawDes);
    if (designators.length === 0) continue;

    const itemNumRaw = columns.item !== undefined ? Number.parseInt(cellToString(row[columns.item]), 10) : NaN;
    const item = Number.isFinite(itemNumRaw) && itemNumRaw >= 1 ? itemNumRaw : autoItem;
    autoItem = item + 1;

    const type =
      (columns.type !== undefined ? cellToString(row[columns.type]) : '') || 'Component';
    const footprint =
      (columns.footprint !== undefined ? cellToString(row[columns.footprint]) : '') || 'UNKNOWN';
    const value =
      (columns.value !== undefined ? cellToString(row[columns.value]) : '') || type;
    const tolerance =
      columns.tolerance !== undefined ? cellToString(row[columns.tolerance]) || undefined : undefined;
    const rawLcsc = columns.lcsc !== undefined ? cellToString(row[columns.lcsc]) : '';
    const lcsc = normalizeLcsc(rawLcsc);

    const qtyRaw = columns.qty !== undefined ? Number.parseInt(cellToString(row[columns.qty]), 10) : NaN;
    const qty = Number.isFinite(qtyRaw) && qtyRaw >= 1 ? qtyRaw : designators.length;
    if (qty !== designators.length) {
      warnings.push(
        `Row ${r + 1} (${rawDes}): declared qty=${qty} differs from expanded designator count=${designators.length}`,
      );
    }

    if (rawLcsc && !lcsc) {
      warnings.push(`Row ${r + 1} (${rawDes}): could not parse valid LCSC C-ID from "${rawLcsc}"`);
    }

    bom.push({
      item,
      type,
      designators,
      qty,
      footprint,
      value,
      ...(tolerance ? { tolerance } : {}),
      lcsc,
    });

    for (const designator of designators) {
      components.push({
        designator,
        type,
        value,
        footprint,
        lcsc,
        probeStatus: 'pending',
      });
    }
  }

  return {
    bom,
    components,
    warnings,
    sheetName,
    headerRowIndex: rowIndex,
  };
}

export function parseBomFile(filePath: string): BomParseResult {
  const buf = readFileSync(filePath);
  const workbook = XLSX.read(buf, { type: 'buffer' });
  const firstSheet = workbook.SheetNames[0];
  if (!firstSheet) {
    throw new Error(`BOM workbook "${filePath}" contains no sheets`);
  }
  const sheet = workbook.Sheets[firstSheet];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
  return parseBomRows(rows, firstSheet);
}
