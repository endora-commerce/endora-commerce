/**
 * `endora generate` warns about an overlay module's Organization or Project
 * reference that no `merge.participates` declares (issue #1984). It warns and
 * exits 0: everything but a merge works without the declaration.
 */
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { main } from '../src/bin/endora.js';
import { generateFindingsRefusal, generateReport, runGenerate } from '../src/generate/index.js';
import { cleanInstances, instance, write } from './support/overlay-instance.js';

afterEach(cleanInstances);

const MODULE = join('apps', 'acme', 'modules', 'acme_rating');

const NOTE = `import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
@Entity({ tableName: 'acme_rating_notes' })
export class RatingNote {
  @PrimaryKey() id!: string;
  @Property() organizationId!: string;
}
`;
/** A side table whose key is not called after the Organization. */
const RATING = `import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
@Entity({ tableName: 'acme_ratings' })
export class Rating {
  @PrimaryKey() company!: string;
  @Property() score!: number;
}
`;

function overlay(root: string, manifest: string, entities: Record<string, string>): void {
  write(join(root, MODULE, 'manifest.ts'), manifest);
  write(join(root, MODULE, 'backend.ts'), 'export function registerModule(): void {}\n');
  for (const [name, text] of Object.entries(entities)) write(join(root, MODULE, 'entities', `${name}.entity.ts`), text);
}

const lines = async (root: string): Promise<string[]> => {
  const result = await runGenerate({ cwd: root });
  expect(generateFindingsRefusal(result)).toBeNull();
  return generateReport(result).filter((line) => line.includes('[merge-participation]'));
};

describe('endora generate — an overlay module’s undeclared merge references', () => {
  it('names the module, the entity, the property and the declaration to write, and exits 0', async () => {
    const root = instance();
    overlay(
      root,
      `const TABLE = 'acme_ratings';
export const manifest = { id: 'acme_rating', version: '1.0.0', dependencies: [], extends: [{ entity: 'organizations.Organization', table: TABLE }] };
`,
      { note: NOTE, rating: RATING },
    );
    const found = await lines(root);
    expect(found).toHaveLength(2);
    expect(found.join('\n')).toContain('apps/acme/modules/acme_rating/manifest.ts: acme_rating does not say what an Organization merge does with RatingNote.organizationId');
    expect(found.join('\n')).toContain("references: [{ entity: 'RatingNote', property: 'organizationId', disposition: 're_point' }]");
    // One row per Organization: both sides may hold one, so the advice is not a plain re-point.
    expect(found.join('\n')).toContain("references: [{ entity: 'Rating', property: 'company', disposition: 'survivor_wins_fill_gaps' }]");

    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      expect(await main(['generate'], root)).toBe(0);
    } finally {
      stdout.mockRestore();
    }
  });

  it('is silent once every reference is declared, a constant of the file included', async () => {
    const root = instance();
    overlay(
      root,
      `const DISPOSITION = 'kept' as const;
export const manifest = {
  id: 'acme_rating', version: '1.0.0', dependencies: [],
  extends: [{ entity: 'organizations.Organization', table: 'acme_ratings' }],
  merge: { participates: [{ host: 'organization', key: 'acme_rating', references: [
    { entity: 'RatingNote', property: 'organizationId', disposition: DISPOSITION },
    { entity: 'Rating', property: 'company', disposition: DISPOSITION },
  ] }] },
};
`,
      { note: NOTE, rating: RATING },
    );
    expect(await lines(root)).toEqual([]);
  });

  it('says so when it cannot read a declaration, rather than calling it missing', async () => {
    const root = instance();
    overlay(
      root,
      `import { PARTICIPATES } from './merge.js';
export const manifest = { id: 'acme_rating', version: '1.0.0', dependencies: [], merge: { participates: PARTICIPATES } };
`,
      { note: NOTE },
    );
    const found = await lines(root);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('could not be read');
  });

  it('says nothing about an overlay module that holds no reference', async () => {
    const root = instance();
    overlay(root, "export const manifest = { id: 'acme_rating', version: '1.0.0', dependencies: [] };\n", {});
    expect(await lines(root)).toEqual([]);
  });
});
