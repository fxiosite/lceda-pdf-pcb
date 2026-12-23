import { describe, expect, it } from 'vitest';
import { locateDesignatorsInPdf, parsePdfTextBboxXml } from '../src/pdf-extractor.js';

const SAMPLE_BBOX_XML = `<!DOCTYPE html>
<html><body><doc>
  <page width="841.89" height="595.28">
    <word xMin="100.5" yMin="50.0" xMax="120.0" yMax="60.0">R1</word>
    <word xMin="100.5" yMin="62.0" xMax="125.0" yMax="72.0">5.1k</word>
    <word xMin="200.0" yMin="120.0" xMax="230.0" yMax="130.0">U2</word>
    <word xMin="240.0" yMin="120.0" xMax="290.0" yMax="130.0">USB_D&amp;P</word>
  </page>
</doc></body></html>`;

describe('pdf-extractor', () => {
  it('parses pdftotext -bbox XML and decodes entities', () => {
    const pages = parsePdfTextBboxXml(SAMPLE_BBOX_XML);
    expect(pages).toHaveLength(1);
    expect(pages[0].width).toBeCloseTo(841.89);
    expect(pages[0].words).toHaveLength(4);
    expect(pages[0].words[3].text).toBe('USB_D&P');
  });

  it('locates BOM designators in extracted PDF words and reports missing ones', () => {
    const pages = parsePdfTextBboxXml(SAMPLE_BBOX_XML);
    const report = locateDesignatorsInPdf(
      [
        { designator: 'R1', type: 'Res', value: '5.1k', footprint: 'R0603', lcsc: 'C23186', probeStatus: 'pending' },
        { designator: 'U2', type: 'MCU', value: 'STM32', footprint: 'LQFP-48', lcsc: 'C8734', probeStatus: 'pending' },
        { designator: 'C99', type: 'Cap', value: '100nF', footprint: 'C0603', lcsc: 'C14663', probeStatus: 'pending' },
      ],
      pages,
    );
    expect(report.locatedCount).toBe(2);
    expect(report.missing).toEqual(['C99']);
  });
});
