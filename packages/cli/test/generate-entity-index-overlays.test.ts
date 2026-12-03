/**
 * `endora generate` and the overlay half of the test entity index when no
 * deployment is selected (issue #1944, item 1; `specs/190-overlay-full-modules/`
 * T104, FR-058).
 *
 * The index names the **selected** deployment's overlay modules — `.env`'s
 * `DEPLOYMENT`, else the one directory under `apps/`. With several deployments and
 * none selected, or a `DEPLOYMENT` naming no directory, there is no selected one,
 * and the run used to leave every overlay entity out without a word. It still
 * leaves them out — refusing would break the single-command flow of an instance
 * that uses no overlay — but it names each skipped deployment and its modules, as
 * an `omitted` line. Every case runs over an instance on disk (issue #130).
 */
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { generateReport, runGenerate } from '../src/generate/index.js';
import { cleanInstances, instance, write } from './support/overlay-instance.js';

afterEach(cleanInstances);

const ENTITY = `import { Entity, PrimaryKey } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

@GlobalEntity()
@Entity({ tableName: 'notes' })
export class Note {
  @PrimaryKey({ type: 'uuid' })
  id!: string;
}
`;

/** An overlay module of `deployment` that owns a table. */
function entityOverlay(root: string, deployment: string, id: string): void {
  const dir = join(root, 'apps', deployment, 'modules', id);
  write(join(dir, 'manifest.ts'), `export const manifest = { id: '${id}', version: '1.0.0', dependencies: [] };\n`);
  write(join(dir, 'backend.ts'), "import { Note } from './entities/note.entity.js';\nexport const entities = [Note];\n");
  write(join(dir, 'entities', 'note.entity.ts'), ENTITY);
}

/** An overlay module with no entity: nothing of it belongs in the index. */
function plainOverlay(root: string, deployment: string, id: string): void {
  const dir = join(root, 'apps', deployment, 'modules', id);
  write(join(dir, 'manifest.ts'), `export const manifest = { id: '${id}', version: '1.0.0', dependencies: [] };\n`);
  write(join(dir, 'backend.ts'), 'export function registerModule(): void {}\n');
}

const skippedNotice = (omitted: readonly string[]): readonly string[] =>
  omitted.filter((reason) => reason.includes('test entity index'));

describe('endora generate — overlay entities with no deployment selected (#1944)', () => {
  it('several deployments and no DEPLOYMENT: names each skipped deployment and its modules', async () => {
    const root = instance({ deployments: ['acme', 'beta', 'gamma'], env: null });
    entityOverlay(root, 'acme', 'acme_notes');
    entityOverlay(root, 'beta', 'beta_notes');
    entityOverlay(root, 'beta', 'beta_more_notes');
    plainOverlay(root, 'gamma', 'gamma_plain');

    const result = await runGenerate({ cwd: root, dryRun: true });

    const notices = skippedNotice(result.omitted);
    expect(notices).toHaveLength(1);
    const [notice] = notices;
    expect(notice).toContain('acme (acme_notes)');
    expect(notice).toContain('beta (beta_more_notes, beta_notes)');
    // A deployment none of whose modules owns a table loses nothing.
    expect(notice).not.toContain('gamma');
    expect(notice).toContain('sets no DEPLOYMENT');
    expect(notice).toContain('DEPLOYMENT=<one of them>');
    // The index is still rendered, and names none of them.
    const index = result.artefacts.find((artefact) => artefact.path.endsWith('entities.generated.ts'));
    expect(index?.content).not.toContain('acme_notes');
    // And the run says so, on the line the command prints.
    expect(generateReport(result).filter((line) => line.startsWith('omitted ') && line.includes('acme (acme_notes)'))).toHaveLength(1);
  });

  it('a DEPLOYMENT naming no directory: names what it skipped, and the value', async () => {
    const root = instance({ deployments: ['acme'], env: 'DEPLOYMENT=staging\n' });
    entityOverlay(root, 'acme', 'acme_notes');

    const [notice, ...rest] = skippedNotice((await runGenerate({ cwd: root, dryRun: true })).omitted);
    expect(rest).toEqual([]);
    expect(notice).toContain('acme (acme_notes)');
    expect(notice).toContain('DEPLOYMENT=staging');
    expect(notice).toContain('apps/staging/');
  });

  it('no notice when the skipped deployments own no table', async () => {
    const root = instance({ deployments: ['acme', 'beta'], env: null });
    plainOverlay(root, 'acme', 'acme_plain');
    expect(skippedNotice((await runGenerate({ cwd: root, dryRun: true })).omitted)).toEqual([]);
  });

  it('no notice when a deployment is selected, and its overlay entities are in the index', async () => {
    const root = instance({ deployments: ['acme', 'beta'], env: 'DEPLOYMENT=acme\n' });
    entityOverlay(root, 'acme', 'acme_notes');
    entityOverlay(root, 'beta', 'beta_notes');

    const result = await runGenerate({ cwd: root, dryRun: true });
    expect(skippedNotice(result.omitted)).toEqual([]);
    const index = result.artefacts.find((artefact) => artefact.path.endsWith('entities.generated.ts'));
    expect(index?.content).toContain('acme_notes');
    expect(index?.content).not.toContain('beta_notes');
  });

  it('no notice for the one deployment on disk, selected without a DEPLOYMENT', async () => {
    const root = instance({ deployments: ['acme'], env: null });
    entityOverlay(root, 'acme', 'acme_notes');
    const result = await runGenerate({ cwd: root, dryRun: true });
    expect(skippedNotice(result.omitted)).toEqual([]);
    expect(
      result.artefacts.find((artefact) => artefact.path.endsWith('entities.generated.ts'))?.content,
    ).toContain('acme_notes');
  });
});
