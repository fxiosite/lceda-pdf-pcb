import { cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseProtel2 } from './sch-verify.js';
import { diffNetlists, mergeNetPorts, validateDesignSpec, type DesignSpec } from '@pdf2eda/spec-schema';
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
  evidenceDir?: string;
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
  unassignedPins?: string[];
  ncApplied: number;
  ncFailed: string[];
  ercRaw?: unknown;
  netlistRaw?: string;
  ercPassed?: boolean;
  pinNumbers?: Record<string, string>;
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
    const location = schBuild.project.path;
    return (await stat(location)).isDirectory() ? location : path.dirname(location);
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

  const runner = options.runner ?? new RealLcedaCliRunner(options.executable, options.evidenceDir);
  const sessionMgr = new LcedaSessionManager(runner);
  const placementPlan = planModularPlacement(spec);
  const generateEprj3 = options.generateEprj3 ?? true;

  if (generateEprj3 && (!spec.components.length || !spec.nets.length ||
      placementPlan.unplaced.length || placementPlan.collisionCount)) {
    throw new Error('Build requires components, nets and a complete collision-free placement plan');
  }
  const evidence = async (name: string, data: unknown) => {
    if (!options.evidenceDir) return;
    await mkdir(options.evidenceDir, { recursive: true });
    await writeFile(path.join(options.evidenceDir, name + '.json'), JSON.stringify(data, null, 2));
  };

  const validateSource = async (directory: string, extension: '.esch2' | '.epcb2') => {
    const files = (await readdir(directory, { recursive: true })).filter((f) => f.endsWith(extension));
    if (files.length !== 1) throw new Error(`Expected one ${extension} file, found ${files.length}`);
    const file = path.join(directory, files[0]);
    const info = await stat(file);
    if (!info.isFile() || !info.size) throw new Error('Invalid project artifact: ' + file);
    const result = await runner.formatValidate(file);
    if (options.runner) await evidence('format' + extension, result);
    if (!result.ok || result.value?.ok !== true || result.value.summary?.errors) {
      throw new Error(`Invalid ${file}: ${JSON.stringify(result.error ?? result.value?.problems)}`);
    }
  };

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
    if (options.runner) await evidence('library', libRes);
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
        { spec: { ...spec, nets: mergeNetPorts(spec), netPorts: [] }, anchors },
        Math.max(240_000, spec.components.length * 6_000 + 120_000),
      );
      if (options.runner) await evidence('schematic', schRes);
      schBuild = schRes.value;
      if (!schRes.ok || !schBuild?.ok || !schBuild.ercPassed || !schBuild.netlistRaw ||
          schBuild.placedCount !== spec.components.length || schBuild.placedMissingLcsc.length ||
          schBuild.missingPins.length || schBuild.unassignedPins?.length || schBuild.ncFailed.length || schBuild.ncApplied !== spec.ncPins.length) {
        throw new Error('Schematic verification failed: ' + (schRes.error?.message ??
          JSON.stringify({ missing: schBuild?.missingPins, unassigned: schBuild?.unassignedPins, nc: schBuild?.ncFailed,
            components: schBuild?.placedMissingLcsc, erc: schBuild?.ercRaw })));
      }
      const projectDir = await resolveGeneratedProjectDir(schBuild, options.projectPath);
      if (!projectDir) throw new Error('Cannot locate saved schematic');
      await validateSource(projectDir, '.esch2');
      const expected = structuredClone(spec);
      for (const net of expected.nets) {
        for (const ref of net.pins) {
          const key = ref.designator + '.' + ref.pin;
          const number = schBuild.pinNumbers?.[key];
          if (!number) throw new Error('Missing pin mapping: ' + key);
          ref.pin = number;
        }
      }
      for (const comp of expected.components) comp.resolvedPins = undefined;
      const diff = diffNetlists(expected, parseProtel2(schBuild.netlistRaw));
      await evidence('netlist-diff', diff);
      if (!diff.ok) throw new Error('Netlist mismatch: ' + JSON.stringify(diff.summary));
      log(
        `Schematic built: placed=${schBuild.placedCount}, wiredPins=${schBuild.wiredPinCount}, mergedLabels=${schBuild.mergedLabelCount ?? 'N/A'} (-${schBuild.reductionPercent ?? 0}%), directClusters=${schBuild.directWiredClusters ?? 0}, missingPins=${schBuild.missingPins.length}, nc=${schBuild.ncApplied}`,
      );

      log(`Running run-pcb-build.mjs (${placementPlan.setup.outline.widthMm}x${placementPlan.setup.outline.heightMm}mm, autoRoute=${Boolean(options.autoRoute)})...`);
      const pcbScript = path.join(SCRIPTS_DIR, 'run-pcb-build.mjs');
      const pcbRes = await runner.invoke<PcbBuildRawResult>(
        sessionId,
        pcbScript,
        { placementPlan, autoRoute: Boolean(options.autoRoute) },
        options.autoRoute ? 720_000 : 120_000,
      );
      if (options.runner) await evidence('pcb', pcbRes);
      if (!pcbRes.ok || !pcbRes.value?.ok || pcbRes.value.missingInPlan.length ||
          pcbRes.value.totalComps !== placementPlan.placements.length ||
          pcbRes.value.moved !== placementPlan.placements.length ||
          (options.autoRoute && (pcbRes.value.drcStrict !== true || pcbRes.value.ratlineCount !== 0))) {
        throw new Error(`run-pcb-build.mjs failed: ${pcbRes.error?.message ?? JSON.stringify(pcbRes.value)}`);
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
  const sourceProjectDir = sessionResult.schBuild
    ? await resolveGeneratedProjectDir(sessionResult.schBuild, options.projectPath) : undefined;
  if (sessionResult.schBuild && !sourceProjectDir) throw new Error('Cannot locate generated project');
  let indexFile: string | undefined;
  if (sourceProjectDir) {
    await validateSource(sourceProjectDir, '.epcb2');
    const indexes = (await readdir(sourceProjectDir)).filter((f) => f.endsWith('.eprj3'));
    if (indexes.length !== 1) throw new Error('Expected one project index');
    indexFile = indexes[0];
    const index = await stat(path.join(sourceProjectDir, indexFile));
    if (!index.isFile() || !index.size) throw new Error('Invalid project index');
  }

  let archivedProjectDir: string | undefined;
  let archivedEprj3File: string | undefined;

  if (sourceProjectDir && options.archiveDir) {
    const folderName = path.basename(sourceProjectDir);
    const targetSubDir = path.join(options.archiveDir, folderName);
    await mkdir(options.archiveDir, { recursive: true });
    if (path.resolve(sourceProjectDir) !== path.resolve(targetSubDir)) {
      await cp(sourceProjectDir, targetSubDir, { recursive: true, force: false, errorOnExist: true });
    }
    archivedProjectDir = targetSubDir;
    archivedEprj3File = path.join(targetSubDir, indexFile!);
    if (!(await stat(archivedEprj3File)).size) throw new Error('Archived project index empty');
  }

  if (options.openGui && (archivedEprj3File ?? sourceProjectDir)) {
    const targetToOpen = archivedEprj3File ?? path.join(sourceProjectDir!, indexFile!);
    const gui = await runner.openProject(targetToOpen, false);
    if (!gui.ok || !gui.value?.sessionId) throw new Error('GUI handoff failed');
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
