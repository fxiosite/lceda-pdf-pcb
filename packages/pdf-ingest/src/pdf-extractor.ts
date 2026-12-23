import { execFile } from 'node:child_process';
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ComponentSpec } from '@pdf2eda/spec-schema';

const execFileAsync = promisify(execFile);

export interface PdfWordBox {
  page: number;
  text: string;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

export interface PdfPageWords {
  page: number;
  width: number;
  height: number;
  words: PdfWordBox[];
}

export interface PdfExtractResult {
  pageCount: number;
  totalWords: number;
  isVectorPdf: boolean;
  pages: PdfPageWords[];
}

export interface DesignatorLocationReport {
  locatedCount: number;
  totalComponents: number;
  found: Record<string, PdfWordBox[]>;
  missing: string[];
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num: string) => String.fromCharCode(Number.parseInt(num, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

/**
 * Pure parser for `pdftotext -bbox` XHTML output.
 */
export function parsePdfTextBboxXml(xml: string): PdfPageWords[] {
  const pages: PdfPageWords[] = [];
  const pageRegex = /<page\s+width="([^"]+)"\s+height="([^"]+)">([\s\S]*?)<\/page>/g;
  const wordRegex =
    /<word\s+xMin="([^"]+)"\s+yMin="([^"]+)"\s+xMax="([^"]+)"\s+yMax="([^"]+)">([\s\S]*?)<\/word>/g;

  let pageMatch: RegExpExecArray | null;
  let pageNumber = 1;
  while ((pageMatch = pageRegex.exec(xml)) !== null) {
    const width = Number.parseFloat(pageMatch[1]);
    const height = Number.parseFloat(pageMatch[2]);
    const body = pageMatch[3];
    const words: PdfWordBox[] = [];

    let wordMatch: RegExpExecArray | null;
    while ((wordMatch = wordRegex.exec(body)) !== null) {
      const text = decodeXmlEntities(wordMatch[5]).trim();
      if (!text) continue;
      words.push({
        page: pageNumber,
        text,
        xMin: Number.parseFloat(wordMatch[1]),
        yMin: Number.parseFloat(wordMatch[2]),
        xMax: Number.parseFloat(wordMatch[3]),
        yMax: Number.parseFloat(wordMatch[4]),
      });
    }

    pages.push({ page: pageNumber, width, height, words });
    pageNumber++;
  }
  return pages;
}

function buildExecEnv(): NodeJS.ProcessEnv {
  const currentPath = process.env.PATH ?? '';
  const extra = ['/opt/homebrew/bin', '/usr/local/bin'];
  const merged = [...extra, ...currentPath.split(':').filter(Boolean)];
  return { ...process.env, PATH: Array.from(new Set(merged)).join(':') };
}

export async function extractPdfBbox(pdfPath: string): Promise<PdfExtractResult> {
  const { stdout } = await execFileAsync('pdftotext', ['-bbox', pdfPath, '-'], {
    env: buildExecEnv(),
    maxBuffer: 20 * 1024 * 1024,
  });
  const pages = parsePdfTextBboxXml(stdout);
  const totalWords = pages.reduce((sum, p) => sum + p.words.length, 0);
  return {
    pageCount: pages.length,
    totalWords,
    isVectorPdf: totalWords >= 10,
    pages,
  };
}

export async function renderPdfPages(
  pdfPath: string,
  outDir: string,
  dpi = 300,
): Promise<string[]> {
  await mkdir(outDir, { recursive: true });
  const prefix = path.join(outDir, 'page');
  await execFileAsync('pdftoppm', ['-png', '-r', String(dpi), pdfPath, prefix], {
    env: buildExecEnv(),
    maxBuffer: 10 * 1024 * 1024,
  });
  const entries = await readdir(outDir);
  return entries
    .filter((f) => f.startsWith('page-') && f.endsWith('.png'))
    .sort()
    .map((f) => path.join(outDir, f));
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function locateDesignatorsInPdf(
  components: ComponentSpec[],
  pages: PdfPageWords[],
): DesignatorLocationReport {
  const wordsByText = new Map<string, PdfWordBox[]>();
  const allWords: PdfWordBox[] = [];
  for (const page of pages) {
    for (const w of page.words) {
      const key = w.text.trim();
      const list = wordsByText.get(key) ?? [];
      list.push(w);
      wordsByText.set(key, list);
      allWords.push(w);
    }
  }

  const found: Record<string, PdfWordBox[]> = {};
  const missing: string[] = [];

  for (const comp of components) {
    const exact = wordsByText.get(comp.designator);
    if (exact && exact.length > 0) {
      found[comp.designator] = exact;
      continue;
    }

    // Fallback: multi-unit sub-part labels in schematic PDF (e.g. U8 -> U8.1 / U8.2 / U8A / U8B)
    const subUnitRe = new RegExp(`^${escapeRegExp(comp.designator)}(?:\\.\\d+|[A-D])$`);
    const subMatches = allWords.filter((w) => subUnitRe.test(w.text.trim()));
    if (subMatches.length > 0) {
      found[comp.designator] = subMatches;
    } else {
      missing.push(comp.designator);
    }
  }

  return {
    locatedCount: Object.keys(found).length,
    totalComponents: components.length,
    found,
    missing,
  };
}
