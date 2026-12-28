import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  orphanedDeploymentAdminRegistries,
  renderDeploymentAdminRegistries,
  staleArtefactReports,
  type ArtefactPopulation,
} from '../../../scripts/generate-composer.js';

/**
 * `composer:check` and the admin registry of a deployment that was deleted (issue #1959).
 *
 * The renderer names the deployments it finds, so the committed registry of one that is
 * gone matched nothing the check compared: it stayed, importing modules that are not there,
 * until something compiled it.
 */
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

/** A tree with an admin project and two deployments, its registries on disk as a run leaves them. */
function tree(): ArtefactPopulation {
  const root = mkdtempSync(join(tmpdir(), 'orphan-registries-'));
  scratch.push(root);
  write(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - admin\n');
  write(join(root, 'admin', 'package.json'), JSON.stringify({ name: 'admin' }));
  write(
    join(root, 'admin', 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['./src/*'] } } }),
  );
  const appsRoot = join(root, 'backend', 'src', 'apps');
  for (const deployment of ['acme', 'beta']) {
    write(join(appsRoot, deployment, 'modules', `${deployment}_board`, 'admin', 'index.tsx'), 'export {};\n');
  }
  const population: ArtefactPopulation = { root, packages: [], application: null, appsRoot };
  for (const { outputPath, content } of renderDeploymentAdminRegistries(population)) write(outputPath, content);
  return population;
}

const reports = (population: ArtefactPopulation): readonly string[] =>
  staleArtefactReports(renderDeploymentAdminRegistries(population), orphanedDeploymentAdminRegistries(population));

describe('composer:check over the deployment admin registries', () => {
  it('is clean over a tree a run has just written', () => {
    expect(reports(tree())).toEqual([]);
  });

  it('reports the registry of a deployment that was deleted, with the command that removes it', () => {
    const population = tree();
    rmSync(join(population.appsRoot, 'beta'), { recursive: true });
    const orphan = join(population.root, 'admin', 'src', 'deployments', 'beta.generated.ts');
    expect(existsSync(orphan)).toBe(true);

    const [report, ...rest] = reports(population);
    expect(rest).toEqual([]);
    expect(report).toContain(`[composer] ORPHAN: ${orphan}`);
    expect(report).toContain('pnpm --filter backend run composer:generate');
  });

  it('still reports a missing and a stale registry', () => {
    const population = tree();
    const directory = join(population.root, 'admin', 'src', 'deployments');
    rmSync(join(directory, 'acme.generated.ts'));
    write(join(directory, 'beta.generated.ts'), '// edited\n');
    const found = reports(population);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain(`missing: ${join(directory, 'acme.generated.ts')}`);
    expect(found[1]).toContain(`STALE: ${join(directory, 'beta.generated.ts')}`);
  });

  it('finds no orphan in this repository', () => {
    expect(orphanedDeploymentAdminRegistries()).toEqual([]);
  });
});
