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

/** Protel2 uses bracketed component records and parenthesized net records. */
export function parseProtel2(text: string): ActualNetlist {
  const lines = text.trim().split(/\r?\n/).map((line) => line.trim());
  if (lines[0] === 'PROTEL NETLIST 2.0') lines.shift();
  const components: string[] = [];
  const nets: ActualNetlist['nets'] = [];
  for (let i = 0; i < lines.length; i++) {
    const start = lines[i];
    if (!start) continue;
    if (start !== '[' && start !== '(') throw new Error('Invalid Protel2 record: ' + start);
    const end = lines.indexOf(start === '[' ? ']' : ')', i + 1);
    if (end < 0 || !lines[i + 1] || end <= i + 1) throw new Error('Incomplete Protel2 record');
    const name = lines[i + 1];
    if (start === '[') {
      const designator = name === 'DESIGNATOR' ? lines[i + 2] : name;
      if (!designator || designator === ']') throw new Error('Missing Protel2 designator');
      components.push(designator);
    } else {
      const pins = lines.slice(i + 2, end).filter(Boolean).map((line) => {
        // JLCEDA appends the device description and electrical type.
        const token = line.split(/\s+/, 1)[0];
        const separator = token.lastIndexOf('-');
        if (separator <= 0 || separator === token.length - 1) throw new Error('Invalid pin: ' + line);
        return token.slice(0, separator) + '.' + token.slice(separator + 1);
      });
      nets.push({ name, pins });
    }
    i = end;
  }
  if (!components.length) throw new Error('Empty Protel2 component list');
  return { components, nets };
}
