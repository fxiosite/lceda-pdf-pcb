import {
  diffNetlists,
  type ActualNetlist,
  type DesignSpec,
  type NetlistDiffReport,
} from '@pdf2eda/spec-schema';
import type { CliEnvelope, FormatValidateValue } from './session.js';

export interface ErcResult {
  fatalErrors: number;
  errors: number;
  warnings: number;
  details?: string[];
}

export interface TripleGateInput {
  spec: DesignSpec;
  erc: ErcResult;
  actualNetlist: ActualNetlist;
  formatValidate: CliEnvelope<FormatValidateValue>;
  strictWarnings?: boolean;
}

export interface TripleGateReport {
  ok: boolean;
  gates: {
    erc: { passed: boolean; fatalErrors: number; errors: number; warnings: number };
    netlistDiff: { passed: boolean; report: NetlistDiffReport };
    formatValidate: { passed: boolean; errorCount: number; message: string };
  };
}

/**
 * Evaluates the mandatory schematic Triple Gate:
 * - Gate A: ERC (0 fatal, 0 error; optionally 0 warning)
 * - Gate B: 100% pin-set Netlist Diff against DesignSpec truth
 * - Gate C: Official `format validate` (strictly checks inner `value.ok === true`)
 */
export function evaluateTripleGate(input: TripleGateInput): TripleGateReport {
  const ercPassed =
    input.erc.fatalErrors === 0 &&
    input.erc.errors === 0 &&
    (!input.strictWarnings || input.erc.warnings === 0);

  const netlistReport = diffNetlists(input.spec, input.actualNetlist);

  // CRITICAL: top-level `ok` from `lceda-pro format validate` can be true even when `value.ok` is false!
  const fvPassed = Boolean(input.formatValidate.ok && input.formatValidate.value?.ok === true);
  const fvErrors = input.formatValidate.value?.summary?.errors ?? (fvPassed ? 0 : 1);
  const fvMsg = fvPassed
    ? 'Official format validate passed (value.ok === true)'
    : `format validate failed: errors=${fvErrors}`;

  return {
    ok: ercPassed && netlistReport.ok && fvPassed,
    gates: {
      erc: {
        passed: ercPassed,
        fatalErrors: input.erc.fatalErrors,
        errors: input.erc.errors,
        warnings: input.erc.warnings,
      },
      netlistDiff: {
        passed: netlistReport.ok,
        report: netlistReport,
      },
      formatValidate: {
        passed: fvPassed,
        errorCount: fvErrors,
        message: fvMsg,
      },
    },
  };
}
