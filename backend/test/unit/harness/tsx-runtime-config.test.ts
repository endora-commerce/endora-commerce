/**
 * `backend/tsconfig.json` is the configuration every `tsx` process in this
 * member runs with, so it must include every file such a process loads
 * (issue #2198; `specs/conventions/building-packages.md`, D-164 paragraph;
 * `specs/190-overlay-full-modules/` D-303).
 *
 * `tsx` reads one tsconfig per process — `tsconfig.json` from the working
 * directory — and applies it **only to the files that config's
 * `include`/`exclude` match**. A file outside it is transpiled with esbuild's
 * defaults, which lower a decorator with the standard (TC39) semantics, while
 * every MikroORM decorator here is the legacy one. When the overlay tree was
 * excluded from `tsconfig.json` (#1847), every `tsx` entry point run with
 * `DEPLOYMENT=example` — `module:status`, `module:install`, `migration:up`,
 * `pnpm cli` — died in `initOrm` on the first overlay entity:
 * `TypeError: Cannot read properties of undefined (reading 'constructor')` at
 * `__decorateElement`, esbuild's standard-decorator helper.
 *
 * Two halves, because they fail for different reasons:
 *
 * - the **behaviour**: spawn this member's own `tsx`, from `backend/`, with no
 *   `--tsconfig`, on a probe that imports every overlay entity and every overlay
 *   `backend.ts` — exactly what a lifecycle script's schema discovery does;
 * - the **population**: every TypeScript file under `src/` (an overlay admin
 *   layer excepted — it is browser code, the admin's program) and `scripts/` is
 *   a file of the parsed configuration, which sets `experimentalDecorators`.
 *   This is the half that names the next file to fall out, before anything
 *   decorated is written in it.
 *
 * No services: it runs in `test:unit:fast`.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const BACKEND = fileURLToPath(new URL('../../../', import.meta.url));
const TSX = join(BACKEND, 'node_modules', '.bin', 'tsx');
const RUNTIME_CONFIG = join(BACKEND, 'tsconfig.json');

function typeScriptFilesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...typeScriptFilesUnder(path));
    else if (/\.(ts|tsx|mts|cts)$/.test(entry.name)) out.push(path);
  }
  return out;
}

function posix(path: string): string {
  return path.split(sep).join('/');
}

/** Every overlay entity file and every overlay `backend.ts`, tests left out. */
function overlayServerUnits(): string[] {
  return typeScriptFilesUnder(join(BACKEND, 'src', 'apps'))
    .map((file) => ({ file, rel: posix(relative(BACKEND, file)) }))
    .filter(
      ({ rel }) =>
        !rel.endsWith('.test.ts') &&
        (/^src\/apps\/[^/]+\/modules\/[^/]+\/entities\/[^/]+\.ts$/.test(rel) ||
          /^src\/apps\/[^/]+\/modules\/[^/]+\/backend\.ts$/.test(rel)),
    )
    .map(({ file }) => file)
    .sort();
}

/** The files a `tsx` process in this member may load from its own tree. */
function runtimePopulation(): string[] {
  const files = [
    ...typeScriptFilesUnder(join(BACKEND, 'src')),
    ...typeScriptFilesUnder(join(BACKEND, 'scripts')),
  ];
  return files
    .filter((file) => !/^src\/apps\/[^/]+\/modules\/[^/]+\/admin\//.test(posix(relative(BACKEND, file))))
    .sort();
}

describe('the runtime configuration tsx applies (issue #2198)', () => {
  it('loads every overlay entity and overlay backend.ts with legacy decorators under plain tsx', () => {
    const units = overlayServerUnits();
    expect(units.some((file) => file.includes(`${sep}entities${sep}`))).toBe(true);
    expect(units.some((file) => file.endsWith(`${sep}backend.ts`))).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), 'tsx-runtime-config-'));
    try {
      const probe = join(dir, 'probe.mts');
      writeFileSync(
        probe,
        units.map((file) => `await import(${JSON.stringify(pathToFileURL(file).href)});`).join('\n') +
          `\nconsole.log('loaded ${units.length}');\n`,
      );
      const { TSX_TSCONFIG_PATH: _ignored, ...env } = process.env;
      const run = spawnSync(TSX, [probe], { cwd: BACKEND, env, encoding: 'utf8', timeout: 120_000 });
      expect(
        { status: run.status, stderr: run.stderr.split('\n').slice(0, 8).join('\n') },
        'a decorated overlay file tsx loaded outside backend/tsconfig.json',
      ).toEqual({ status: 0, stderr: '' });
      expect(run.stdout).toContain(`loaded ${units.length}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 150_000);

  it('includes every file under src/ (overlay admin layers excepted) and scripts/, with legacy decorators', () => {
    const parsed = ts.getParsedCommandLineOfConfigFile(RUNTIME_CONFIG, {}, {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
      },
    });
    expect(parsed).toBeDefined();
    expect(parsed!.options.experimentalDecorators).toBe(true);

    const included = new Set(parsed!.fileNames.map((file) => posix(file)));
    const misses = runtimePopulation()
      .filter((file) => !included.has(posix(file)))
      .map((file) => `not-in-runtime-config ${posix(relative(BACKEND, file))}`);
    expect(misses).toEqual([]);
  });
});
