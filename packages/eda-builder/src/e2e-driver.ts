import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDesignSpec, type DesignSpec } from '@pdf2eda/spec-schema';
import { evaluateLibGate, type FetchedLcscDevice, type LibGateReport } from './lib-gate.js';
import { buildGate2HandoffChecklist, renderGate2HandoffMarkdown } from './handoff.js';
import { planModularPlacement, type ModularPlacementPlan } from './pcb-route.js';
import { LcedaSessionManager, RealLcedaCliRunner, type LcedaCliRunner } from './session.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(__dirname, '../scripts');

export interface E2EBuildOptions {
  projectPath?: string;
  runner?: LcedaCliRunner;
  executable?: string;
}

export interface E2EBuildSummary {
  ok: boolean;
  projectPath?: string;
  libGate: LibGateReport;
  placementPlan: ModularPlacementPlan;
  handoffMarkdown: string;
}

/**
 * Universal E2E driver for `pdf2eda build`:
 * 1) Enforces Gate 1 (`validateDesignSpec` must have 0 unresolved blockers)
 * 2) Opens a guarded headless `lceda-pro` session (`--destroy` guaranteed in finally)
 * 3) Runs live 7-rule LCSC BOM Library Gate via `run-lib-gate.mjs`
 * 4) Computes collision-free modular PCB placement plan + Gate 2 Handoff Checklist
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

  const uniqueLcscIds = Array.from(
    new Set(spec.components.map((c) => c.lcsc).filter((id): id is string => Boolean(id))),
  );

  const libGate = await sessionMgr.withHeadlessSession(options.projectPath, async (sessionId) => {
    const libScript = path.join(SCRIPTS_DIR, 'run-lib-gate.mjs');
    const res = await runner.invoke<{ ok: boolean; devices: FetchedLcscDevice[] }>(
      sessionId,
      libScript,
      { lcscIds: uniqueLcscIds },
      120_000,
    );
    if (!res.ok || !res.value?.ok) {
      throw new Error(`run-lib-gate.mjs failed: ${res.error?.message ?? 'unknown error'}`);
    }
    return evaluateLibGate(spec, res.value.devices);
  });

  const placementPlan = planModularPlacement(spec);
  const checklist = buildGate2HandoffChecklist(spec);
  const handoffMarkdown = renderGate2HandoffMarkdown(spec, checklist, placementPlan);

  return {
    ok: libGate.ok && placementPlan.unplaced.length === 0 && placementPlan.collisionCount === 0,
    projectPath: options.projectPath,
    libGate,
    placementPlan,
    handoffMarkdown,
  };
}
