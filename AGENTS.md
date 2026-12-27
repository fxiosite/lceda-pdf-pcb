# Repository Guidelines

## Project Structure

This pnpm workspace converts schematic PDFs and optional bills of materials (BOMs) into reviewed design specifications and JLCEDA Pro projects. Each package keeps its implementation in `src/`.

- `packages/pdf-ingest/` extracts PDF data, parses BOMs, and prepares Gate 1 review questions.
- `packages/spec-schema/` defines and validates `DesignSpec` and compares netlists.
- `packages/eda-builder/` drives JLCEDA Pro, verifies schematics, and prepares PCB layouts and handoff reports.
- `packages/cli/src/index.ts` connects these stages through the `pdf2eda` CLI.

Consult `docs/architecture.md` for the workflow and `docs/spec-schema.md` for the data model. Keep local reference PDFs and BOMs in `ref-doc/`. Leave generated archives, session files, and contents of `work/` and `output/` out of Git.

## Build and Development

Use Node.js 20 or newer and pnpm. Run commands from the repository root.

1. `pnpm install` installs workspace dependencies.
2. `pnpm build` compiles packages into their respective `dist/` directories. Build before testing a fresh checkout because workspace imports resolve to compiled files.
3. `pnpm typecheck` checks all packages without emitting files.
4. `pnpm test` runs the Vitest suite once.

After building, run `node packages/cli/dist/index.js check-spec work/design-spec.json` to validate a local specification. Substitute your own file path.

## Coding Style

Use strict TypeScript with NodeNext modules, two-space indentation, single quotes, and semicolons. Include `.js` extensions in relative imports. Use kebab-case filenames, camelCase functions and variables, and PascalCase types. Follow the surrounding code for formatting. The workspace defines no lint or format script.

## Testing

Place tests under `packages/<package>/test/` and name them after the module, such as `net-merger.test.ts`. Run a focused check with `pnpm exec vitest run packages/eda-builder/test/net-merger.test.ts`. Add regression cases for changed behavior. No coverage threshold is configured.

## Commits and Pull Requests

Follow the history’s `type(scope): summary` convention, for example `fix(eda-builder): preserve net labels during merge`. Omit the scope for repository-wide changes.

Describe the affected workflow, link relevant issues, and list checks performed. For layout changes, include before-and-after screenshots and indicate whether you verified the result in JLCEDA Pro.
