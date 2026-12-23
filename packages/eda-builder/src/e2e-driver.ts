import { cp, mkdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDesignSpec, type DesignSpec } from '@pdf2eda/spec-schema';
import { evaluateLibGate, type FetchedLcscDevice, type LibGateReport } from './lib-gate.js';
import { buildGate2HandoffChecklist, renderGate2HandoffMarkdown } from './handoff.js';
import {
  mapPdfLocationsToSchematicCoords,
  type PdfLayoutInput,
  type SchematicAnchor,
} from './net-merger.js';
import { planModularPlacement, type ModularPlacementPlan } from './pcb-route.js';
import { LcedaSessionManager, RealLcedaCliRunner, type LcedaCliRunner } from './session.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(__dirname, '../scripts');

export interface E2EBuildOptions {
  projectPath?: string;
  runner?: LcedaCliRunner;
  executable?: string;
  /** If true, generates full .eprj3 schematic + PCB in LCEDA-Pro (default: true) */
  generateEprj3?: boolean;
  /** If true, invokes LCEDA-Pro built-in auto-router (can take 2-5 min on dense boards) */
  autoRoute?: boolean;
  /** Destination directory to archive the generated .eprj3 project folder into */
  archiveDir?: string;
  /** If true, opens the archived .eprj3 in a visible LCEDA-Pro GUI window after build */
  openGui?: boolean;
  /** Optional path to designator-locations.json for PDF-guided schematic module layout */
  pdfLocationsPath?: string;
}

export interface SchBuildRawResult {
  ok: boolean;
  project?: { uuid?: string; friendlyName?: string; path?: string };
  placedCount: number;
  placedMissingLcsc: string[];
  wiredPinCount: number;
  mergedLabelCount?: number;
  reductionPercent?: number;
  directWiredClusters?: number;
  missingPins: string[];
  ncApplied: number;
  ncFailed: string[];
  ercRaw?: unknown;
  netlistRaw?: unknown;
}

export interface PcbBuildRawResult {
  ok: boolean;
  totalComps: number;
  moved: number;
  missingInPlan: string[];
  stage1DrcCount: unknown;
  routeRes?: unknown;
  lineCount: number;
  viaCount: number;
  ratlineCount: unknown;
  drcStrict: unknown;
  drcDetailCount: unknown;
  drcDetailSample?: unknown;
}

export interface E2EBuildSummary {
  ok: boolean;
  projectPath?: string;
  archivedProjectDir?: string;
  archivedEprj3File?: string;
  libGate: LibGateReport;
  schBuild?: SchBuildRawResult;
  pcbBuild?: PcbBuildRawResult;
  placementPlan: ModularPlacementPlan;
  handoffMarkdown: string;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function resolveGeneratedProjectDir(
  schBuild?: SchBuildRawResult,
  explicitPath?: string,
): Promise<string | undefined> {
  if (schBuild?.project?.path && (await pathExists(schBuild.project.path))) {
    return schBuild.project.path;
  }
  if (schBuild?.project?.friendlyName) {
    const defaultDir = path.join(
      os.homedir(),
      'Documents',
      'LCEDA-Pro',
      'projects',
      schBuild.project.friendlyName,
    );
    if (await pathExists(defaultDir)) return defaultDir;
  }
  if (explicitPath && (await pathExists(explicitPath))) {
    return path.dirname(explicitPath);
  }
  return undefined;
}

/**
 * Universal E2E driver for `pdf2eda build`:
 * 1) Enforces Gate 1 (`validateDesignSpec` must have 0 unresolved blockers)
 * 2) Opens a guarded headless `lceda-pro` session (`--destroy` guaranteed in finally)
 * 3) Runs live 7-rule LCSC BOM Library Gate (`run-lib-gate.mjs`)
 * 4) If `generateEprj3 !== false`, runs `run-sch-build.mjs` + `run-pcb-build.mjs` to emit `.eprj3`
 * 5) Generates Gate 2 Handoff Checklist (`handoff-checklist.md`)
 */
export async function runE2EBuild(
  spec: DesignSpec,
  options: E2EBuildOptions,
): Promise<E2EBuildSummary> {
  const gate1 = validateDesignSpec(spec);
  if (!gate1.canProceedToBuild) {
    throw new Error(
      `Gate 1 blocked build: ${gate1.blockers.length} unresolved blocker(s). Run "pdf2eda check-spec" and "pdf2eda approve" first.`,
    );
  }

  const runner = options.runner ?? new RealLcedaCliRunner(options.executable);
  const sessionMgr = new LcedaSessionManager(runner);
  const placementPlan = planModularPlacement(spec);
  const generateEprj3 = options.generateEprj3 ?? true;

  const uniqueLcscIds = Array.from(
    new Set(spec.components.map((c) => c.lcsc).filter((id): id is string => Boolean(id))),
  );

  const sessionResult = await sessionMgr.withHeadlessSession(options.projectPath, async (sessionId) => {
    const t0 = Date.now();
    const log = (msg: string) => console.error(`[pdf2eda +${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

    log(`Session opened (${sessionId}). Running 7-rule LCSC library gate (${uniqueLcscIds.length} IDs)...`);
    const libScript = path.join(SCRIPTS_DIR, 'run-lib-gate.mjs');
    const libRes = await runner.invoke<{ ok: boolean; devices: FetchedLcscDevice[] }>(
      sessionId,
      libScript,
      { lcscIds: uniqueLcscIds },
      120_000,
    );
    if (!libRes.ok || !libRes.value?.ok) {
      throw new Error(`run-lib-gate.mjs failed: ${libRes.error?.message ?? 'unknown error'}`);
    }
    const libGate = evaluateLibGate(spec, libRes.value.devices);
    log(`Library gate done: ${libGate.passedCount}/${libGate.totalLcscCount} passed.`);

    let schBuild: SchBuildRawResult | undefined;
    let pcbBuild: PcbBuildRawResult | undefined;

    if (generateEprj3 && libGate.ok) {
      let anchors: SchematicAnchor[] = [];
      if (options.pdfLocationsPath && (await pathExists(options.pdfLocationsPath))) {
        const locJson = JSON.parse(await readFile(options.pdfLocationsPath, 'utf8')) as PdfLayoutInput;
        anchors = mapPdfLocationsToSchematicCoords(spec, locJson);
        log(`Mapped ${anchors.length} component anchors from PDF coordinates.`);
      }

      log(`Running run-sch-build.mjs (${spec.components.length} components, ${spec.nets.length} nets, node-merging enabled)...`);
      const schScript = path.join(SCRIPTS_DIR, 'run-sch-build.mjs');
      const schRes = await runner.invoke<SchBuildRawResult>(
        sessionId,
        schScript,
        { spec, anchors },
        180_000,
      );
      if (!schRes.ok || !schRes.value?.ok) {
        throw new Error(`run-sch-build.mjs failed: ${schRes.error?.message ?? 'unknown error'}`);
      }
      schBuild = schRes.value;
      log(
        `Schematic built: placed=${schBuild.placedCount}, wiredPins=${schBuild.wiredPinCount}, mergedLabels=${schBuild.mergedLabelCount ?? 'N/A'} (-${schBuild.reductionPercent ?? 0}%), directClusters=${schBuild.directWiredClusters ?? 0}, missingPins=${schBuild.missingPins.length}, nc=${schBuild.ncApplied}`,
      );

      log(`Running run-pcb-build.mjs (${placementPlan.setup.outline.widthMm}x${placementPlan.setup.outline.heightMm}mm, autoRoute=${Boolean(options.autoRoute)})...`);
      const pcbScript = path.join(SCRIPTS_DIR, 'run-pcb-build.mjs');
      const pcbRes = await runner.invoke<PcbBuildRawResult>(
        sessionId,
        pcbScript,
        { placementPlan, autoRoute: Boolean(options.autoRoute) },
        options.autoRoute ? 300_000 : 120_000,
      );
      if (!pcbRes.ok || !pcbRes.value?.ok) {
        throw new Error(`run-pcb-build.mjs failed: ${pcbRes.error?.message ?? 'unknown error'}`);
      }
      pcbBuild = pcbRes.value;
      log(
        `PCB built: moved=${pcbBuild.moved}/${pcbBuild.totalComps}, lines=${pcbBuild.lineCount}, vias=${pcbBuild.viaCount}, ratlines=${String(pcbBuild.ratlineCount)}, drcStrict=${String(pcbBuild.drcStrict)}`,
      );
    }

    return { libGate, schBuild, pcbBuild };
  });

  const checklist = buildGate2HandoffChecklist(spec);
  const handoffMarkdown = renderGate2HandoffMarkdown(spec, checklist, placementPlan);
  const sourceProjectDir = await resolveGeneratedProjectDir(sessionResult.schBuild, options.projectPath);

  let archivedProjectDir: string | undefined;
  let archivedEprj3File: string | undefined;

  if (sourceProjectDir && options.archiveDir) {
    const folderName = path.basename(sourceProjectDir);
    const targetSubDir = path.join(options.archiveDir, folderName);
    await mkdir(targetSubDir, { recursive: true });
    await cp(sourceProjectDir, targetSubDir, { recursive: true, force: true });
    archivedProjectDir = targetSubDir;
    const friendly = sessionResult.schBuild?.project?.friendlyName ?? folderName;
    const candidate = path.join(targetSubDir, `${friendly}.eprj3`);
    if (await pathExists(candidate)) archivedEprj3File = candidate;
  }

  if (options.openGui && (archivedEprj3File ?? sourceProjectDir)) {
    const targetToOpen = archivedEprj3File ?? sourceProjectDir!;
    await runner.openProject(targetToOpen, false);
  }

  const resolvedProjectPath = archivedEprj3File ?? sourceProjectDir ?? options.projectPath;

  const ok =
    sessionResult.libGate.ok &&
    placementPlan.unplaced.length === 0 &&
    placementPlan.collisionCount === 0 &&
    (!generateEprj3 ||
      (Boolean(sessionResult.schBuild?.ok) && Boolean(sessionResult.pcbBuild?.ok)));

  return {
    ok,
    projectPath: resolvedProjectPath,
    archivedProjectDir,
    archivedEprj3File,
    libGate: sessionResult.libGate,
    schBuild: sessionResult.schBuild,
    pcbBuild: sessionResult.pcbBuild,
    placementPlan,
    handoffMarkdown,
  };
}
