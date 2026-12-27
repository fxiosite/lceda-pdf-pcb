#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  SCHEMA_VERSION,
  parseDesignSpec,
  validateDesignSpec,
  type DesignSpec,
} from '@pdf2eda/spec-schema';
import {
  applyGate1Answers,
  extractPdfBbox,
  locateDesignatorsInPdf,
  parseBomFile,
  renderGate1Markdown,
  renderPdfPages,
} from '@pdf2eda/pdf-ingest';
import {
  buildGate2HandoffChecklist,
  planModularPlacement,
  renderGate2HandoffMarkdown,
  runE2EBuild,
} from '@pdf2eda/eda-builder';

function parseFlags(argv: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === 'string' ? val : undefined;
}

async function runIngest(flags: Record<string, string | boolean>): Promise<void> {
  const pdfPath = getStringFlag(flags, 'pdf');
  if (!pdfPath) {
    throw new Error('Missing required flag: --pdf <schematic.pdf>');
  }
  const bomPath = getStringFlag(flags, 'bom');
  const outDir = getStringFlag(flags, 'out') ?? './work/ingest-out';
  const projectName =
    getStringFlag(flags, 'name') ?? path.basename(path.dirname(path.resolve(pdfPath)));

  await mkdir(outDir, { recursive: true });

  const pdfResult = await extractPdfBbox(pdfPath);
  await writeFile(path.join(outDir, 'pdf-words.json'), JSON.stringify(pdfResult, null, 2), 'utf8');

  let renderedPages: string[] = [];
  if (flags.render === true) {
    renderedPages = await renderPdfPages(pdfPath, path.join(outDir, 'pages'), 300);
  }

  const bomResult = bomPath ? parseBomFile(bomPath) : null;
  const locationReport = bomResult
    ? locateDesignatorsInPdf(bomResult.components, pdfResult.pages)
    : null;

  const draftSpec: DesignSpec = parseDesignSpec({
    schemaVersion: SCHEMA_VERSION,
    meta: {
      projectName,
      schematicName: `SCH-${projectName}`,
      pcbName: `PCB-${projectName}`,
      sourcePdf: pdfPath,
      ...(bomPath ? { sourceBom: bomPath } : {}),
      pageCount: Math.max(1, pdfResult.pageCount),
    },
    bom: bomResult?.bom ?? [],
    components: bomResult?.components ?? [],
    nets: [],
    ncPins: [],
  });

  const report = validateDesignSpec(draftSpec);
  const specOut = path.join(outDir, 'spec.draft.json');
  const gate1Out = path.join(outDir, 'gate1-review.md');
  await writeFile(specOut, JSON.stringify(draftSpec, null, 2), 'utf8');
  await writeFile(gate1Out, renderGate1Markdown(draftSpec, report), 'utf8');

  if (locationReport) {
    await writeFile(
      path.join(outDir, 'designator-locations.json'),
      JSON.stringify(locationReport, null, 2),
      'utf8',
    );
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        projectName,
        pdfPages: pdfResult.pageCount,
        totalWords: pdfResult.totalWords,
        isVectorPdf: pdfResult.isVectorPdf,
        renderedPages: renderedPages.length,
        bomLines: bomResult?.bom.length ?? 0,
        components: bomResult?.components.length ?? 0,
        locatedInPdf: locationReport
          ? `${locationReport.locatedCount}/${locationReport.totalComponents}`
          : 'N/A',
        missingInPdf: locationReport?.missing ?? [],
        blockers: report.blockers.length,
        warnings: report.warnings.length,
        outputs: { specOut, gate1Out },
      },
      null,
      2,
    ),
  );
}

async function runCheckSpec(
  positional: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  const specPath = positional[0];
  if (!specPath) throw new Error('Usage: pdf2eda check-spec <design-spec.json> [--out-md <file>]');
  const raw = JSON.parse(await readFile(specPath, 'utf8')) as unknown;
  const spec = parseDesignSpec(raw);
  const report = validateDesignSpec(spec);

  const outMd = getStringFlag(flags, 'out-md');
  if (outMd) {
    await writeFile(outMd, renderGate1Markdown(spec, report), 'utf8');
  }
  console.log(JSON.stringify(report, null, 2));
  if (!report.canProceedToBuild) {
    process.exitCode = 2;
  }
}

async function runApprove(
  positional: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  const specPath = positional[0];
  const answersPath = getStringFlag(flags, 'answers');
  if (!specPath || !answersPath) {
    throw new Error('Usage: pdf2eda approve <design-spec.json> --answers <answers.json> [--out <file>]');
  }
  const spec = parseDesignSpec(JSON.parse(await readFile(specPath, 'utf8')) as unknown);
  const answers = JSON.parse(await readFile(answersPath, 'utf8')) as Record<string, string>;
  const { updatedSpec, report } = applyGate1Answers(spec, answers);

  const outPath = getStringFlag(flags, 'out') ?? specPath.replace(/\.json$/, '.locked.json');
  await writeFile(outPath, JSON.stringify(updatedSpec, null, 2), 'utf8');
  console.log(
    JSON.stringify(
      {
        outPath,
        canProceedToBuild: report.canProceedToBuild,
        remainingBlockers: report.blockers.length,
        remainingWarnings: report.warnings.length,
        resolvedCount: report.resolvedQuestions.length,
      },
      null,
      2,
    ),
  );
  if (!report.canProceedToBuild) {
    process.exitCode = 2;
  }
}

async function runPlanPcb(
  positional: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  const specPath = positional[0];
  if (!specPath) throw new Error('Usage: pdf2eda plan-pcb <design-spec.json> [--out <dir>]');
  const outDir = getStringFlag(flags, 'out') ?? path.dirname(path.resolve(specPath));
  await mkdir(outDir, { recursive: true });

  const spec = parseDesignSpec(JSON.parse(await readFile(specPath, 'utf8')) as unknown);
  const placementPlan = planModularPlacement(spec);
  const checklist = buildGate2HandoffChecklist(spec);
  const handoffMd = renderGate2HandoffMarkdown(spec, checklist, placementPlan);

  const planOut = path.join(outDir, 'pcb-plan.json');
  const handoffOut = path.join(outDir, 'handoff-checklist.md');
  await writeFile(planOut, JSON.stringify(placementPlan, null, 2), 'utf8');
  await writeFile(handoffOut, handoffMd, 'utf8');

  console.log(
    JSON.stringify(
      {
        ok: placementPlan.unplaced.length === 0 && placementPlan.collisionCount === 0,
        projectName: spec.meta.projectName,
        boardOutline: `${placementPlan.setup.outline.widthMm}x${placementPlan.setup.outline.heightMm}mm`,
        placedCount: placementPlan.placements.length,
        unplacedCount: placementPlan.unplaced.length,
        collisionCount: placementPlan.collisionCount,
        handoffItems: checklist.length,
        outputs: { planOut, handoffOut },
      },
      null,
      2,
    ),
  );
}

async function runBuild(
  positional: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  const specPath = positional[0];
  if (!specPath) {
    throw new Error('Usage: pdf2eda build <design-spec.json> [--project <project.eprj3>] [--bin <lceda-pro>]');
  }
  const projectPath = getStringFlag(flags, 'project');
  const executable = getStringFlag(flags, 'bin');
  const autoRoute = flags.autoroute === true;
  const generateEprj3 = flags['lib-only'] !== true;
  const openGui = flags['open-gui'] === true;
  const outDir = getStringFlag(flags, 'out') ?? path.dirname(path.resolve(specPath));
  const archiveDir = generateEprj3 ? path.join(outDir, 'project') : undefined;
  const pdfLocationsPath =
    getStringFlag(flags, 'locations') ?? path.join(outDir, 'designator-locations.json');
  const spec = parseDesignSpec(JSON.parse(await readFile(specPath, 'utf8')) as unknown);
  const summary = await runE2EBuild(spec, {
    projectPath,
    executable,
    autoRoute,
    generateEprj3,
    archiveDir,
    evidenceDir: path.join(outDir, 'evidence', String(Date.now())),
    openGui,
    pdfLocationsPath,
  });

  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, 'lib-gate-report.json'), JSON.stringify(summary.libGate, null, 2), 'utf8');
  await writeFile(path.join(outDir, 'pcb-plan.json'), JSON.stringify(summary.placementPlan, null, 2), 'utf8');
  await writeFile(path.join(outDir, 'handoff-checklist.md'), summary.handoffMarkdown, 'utf8');
  if (summary.schBuild) {
    await writeFile(path.join(outDir, 'sch-build-result.json'), JSON.stringify(summary.schBuild, null, 2), 'utf8');
  }
  if (summary.pcbBuild) {
    await writeFile(path.join(outDir, 'pcb-build-result.json'), JSON.stringify(summary.pcbBuild, null, 2), 'utf8');
  }
  console.log(
    JSON.stringify(
      {
        ok: summary.ok,
        projectPath: summary.projectPath ?? '(bare headless session)',
        archivedProjectDir: summary.archivedProjectDir,
        archivedEprj3File: summary.archivedEprj3File,
        libGate: {
          ok: summary.libGate.ok,
          totalLcscCount: summary.libGate.totalLcscCount,
          passedCount: summary.libGate.passedCount,
          failedCount: summary.libGate.failedCount,
        },
        schBuild: summary.schBuild
          ? {
              placedCount: summary.schBuild.placedCount,
              wiredPinCount: summary.schBuild.wiredPinCount,
              mergedLabelCount: summary.schBuild.mergedLabelCount,
              reductionPercent: summary.schBuild.reductionPercent,
              directWiredClusters: summary.schBuild.directWiredClusters,
              missingPins: summary.schBuild.missingPins,
              ncApplied: summary.schBuild.ncApplied,
              ncFailed: summary.schBuild.ncFailed,
            }
          : undefined,
        pcbBuild: summary.pcbBuild
          ? {
              totalComps: summary.pcbBuild.totalComps,
              moved: summary.pcbBuild.moved,
              lineCount: summary.pcbBuild.lineCount,
              viaCount: summary.pcbBuild.viaCount,
              ratlineCount: summary.pcbBuild.ratlineCount,
              drcStrict: summary.pcbBuild.drcStrict,
              drcDetailCount: summary.pcbBuild.drcDetailCount,
            }
          : undefined,
        placedCount: summary.placementPlan.placements.length,
        collisionCount: summary.placementPlan.collisionCount,
      },
      null,
      2,
    ),
  );
  if (!summary.ok) process.exitCode = 2;
}

async function main(): Promise<void> {
  const [, , cmd, ...rest] = process.argv;
  const { positional, flags } = parseFlags(rest);

  switch (cmd) {
    case 'ingest':
      await runIngest(flags);
      break;
    case 'check-spec':
      await runCheckSpec(positional, flags);
      break;
    case 'approve':
      await runApprove(positional, flags);
      break;
    case 'plan-pcb':
      await runPlanPcb(positional, flags);
      break;
    case 'build':
      await runBuild(positional, flags);
      break;
    default:
      console.log(`pdf2eda CLI (schema v${SCHEMA_VERSION})`);
      console.log('Commands:');
      console.log('  pdf2eda ingest --pdf <sch.pdf> [--bom <bom.xlsx>] [--out <dir>] [--render]');
      console.log('  pdf2eda check-spec <design-spec.json> [--out-md <gate1-review.md>]');
      console.log('  pdf2eda approve <design-spec.json> --answers <answers.json> [--out <locked.json>]');
      console.log('  pdf2eda plan-pcb <design-spec.json> [--out <dir>]');
      console.log('  pdf2eda build <design-spec.json> --project <project.eprj3> [--bin <lceda-pro>]');
      break;
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
