import { describe, expect, it } from 'vitest';
import { expandDesignators, parseBomRows } from '../src/bom-parser.js';

describe('bom-parser', () => {
  it('expands comma, Chinese comma, and range designators, strips sub-units and placeholders', () => {
    expect(expandDesignators('R1,R2')).toEqual(['R1', 'R2']);
    expect(expandDesignators('C3-C6')).toEqual(['C3', 'C4', 'C5', 'C6']);
    expect(expandDesignators('R1、R2; R3')).toEqual(['R1', 'R2', 'R3']);
    expect(expandDesignators('U4（U4.1,U4.2,U4.3,U4.4）')).toEqual(['U4']);
    expect(expandDesignators('\\')).toEqual([]);
    expect(expandDesignators('---')).toEqual([]);
  });

  it('auto-detects header row after title row and parses BOM + components', () => {
    const rows = [
      ['USB简易电流表 物料清单', '', '', '', '', '', ''],
      ['编号', '器件', '位号', '数量', '封装', '值', '商品编号'],
      [1, '电阻', 'R1,R2', 2, 'R0603', '5.1kΩ', 'C23186'],
      [2, '电容', 'C3-C5', 3, 'C0603', '100nF', 'C14663'],
      [3, '按键', 'SW1', 1, 'SW-SMD', 'TS24CA', ''],
    ];

    const res = parseBomRows(rows);
    expect(res.headerRowIndex).toBe(1);
    expect(res.bom).toHaveLength(3);
    expect(res.components).toHaveLength(6);
    expect(res.components[0].lcsc).toBe('C23186');
    expect(res.components[5].lcsc).toBeNull();
    expect(res.warnings).toHaveLength(0);
  });

  it('records warning when declared qty differs from designator count', () => {
    const rows = [
      ['Designator', 'Qty', 'Footprint', 'Value', 'LCSC'],
      ['R1,R2', 3, 'R0603', '10k', 'C95204'],
    ];
    const res = parseBomRows(rows);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toContain('declared qty=3');
  });
});
