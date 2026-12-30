import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  checkEntityNullComparisons,
  type EntityNullComparisonResult,
} from '../../../scripts/check-entity-null-comparisons.js';
import { entityNullOver, ROW_ENTITY } from '../../helpers/entity-null-comparisons-check-fixture.js';

/**
 * Companion test for `check-entity-null-comparisons.ts` (issue #3257).
 *
 * Every fixture is source text handed to the whole analysis, program included,
 * so a checker that stops finding the declaration behind a property turns the
 * red cases green. The accepted forms stand beside a sibling that goes red.
 */
const HERE = fileURLToPath(new URL('.', import.meta.url));

const over = (body: string, more: Readonly<Record<string, string>> = {}): EntityNullComparisonResult =>
  entityNullOver(body, more);
const texts = (body: string, more?: Readonly<Record<string, string>>): string[] =>
  over(body, more).violations.map((found) => found.text);

describe('check-entity-null-comparisons refuses a comparison with null alone', () => {
  it.each([
    ['=== null', 'if (row.groupId === null) use(row);', 'row.groupId === null'],
    ['!== null', 'use(row.groupId !== null ? 1 : 0);', 'row.groupId !== null'],
    ['null on the left', 'use(null === row.groupId);', 'null === row.groupId'],
    ['an optional chain', 'use(maybe?.groupId !== null);', 'maybe?.groupId !== null'],
    ['a property read by name', "use(row['groupId'] === null);", "row['groupId'] === null"],
  ])('%s', (_name, body, expected) => {
    expect(texts(body)).toEqual([expected]);
  });

  it('names the entity, the property and the line', () => {
    const [found] = over('use(row);\nuse(row.groupId === null);').violations;
    expect(found?.property).toBe('Row.groupId');
    expect(found?.line).toBe(4);
  });

  it('through Pick<> and a type parameter', () => {
    expect(texts("function f<S extends Pick<Row, 'groupId'>>(s: S) { return s.groupId !== null; }\nuse(f);")).toEqual([
      's.groupId !== null',
    ]);
  });

  it('on an entity that another package publishes as types only', () => {
    const more = { 'other/dist/thing.entity.d.ts': 'export declare class Thing { note: string | null; }' };
    expect(
      texts("import type { Thing } from './other/dist/thing.entity.js';\nexport const f = (t: Thing) => t.note === null;", more),
    ).toEqual(['t.note === null']);
  });

  it('when the condition tests another property for undefined', () => {
    expect(texts('use(row.groupId !== null && row.title !== undefined);')).toEqual(['row.groupId !== null']);
  });

  it('when undefined is tested outside the condition', () => {
    expect(texts('if (row.groupId !== undefined) use(row.groupId !== null);')).toEqual(['row.groupId !== null']);
  });
});

describe('check-entity-null-comparisons accepts', () => {
  it.each([
    ['== null', 'use(row.groupId == null);'],
    ['!= null', 'use(row.groupId != null);'],
    ['?? null before the comparison', 'use((row.groupId ?? null) === null);'],
    ['undefined tested beside it', 'use(row.groupId === null || row.groupId === undefined);'],
    ['undefined tested first', 'use(row.groupId !== undefined && row.groupId !== null);'],
    ['undefined tested deeper in the condition', 'use(row.title !== "" && (row.groupId !== null && (row.groupId !== undefined)));'],
    ['typeof beside it', "use(typeof row.groupId !== 'undefined' && row.groupId !== null);"],
    ['undefined tested over an optional chain', 'use(maybe?.groupId !== null && maybe?.groupId !== undefined);'],
  ])('%s', (_name, body) => {
    expect(texts(body)).toEqual([]);
  });

  it('a property of the same name that no entity declares, and still counts it as read', () => {
    const result = over('const wire: { groupId: string | null } = { groupId: null };\nuse(wire.groupId === null);');
    expect(result.violations).toEqual([]);
    expect(result.sites).toBe(1);
  });
});

describe('check-entity-null-comparisons does not guess', () => {
  it('names the imports that resolve to nothing when a compared property has no type', () => {
    const result = over("import type { Gone } from '@acme/not-built';\nexport const f = (g: Gone) => g.note === null;");
    expect(result.unresolvedImports).toEqual(['@acme/not-built']);
  });

  it('says nothing of an import that no compared property depends on', () => {
    const result = over("import type { Gone } from '@acme/not-built';\nexport type G = Gone;\nuse(row.groupId == null);\nuse(row.title === null);");
    expect(result.unresolvedImports).toEqual([]);
  });

  it('reads nothing out of no file', () => {
    expect(checkEntityNullComparisons({ sources: new Map([[`${HERE}a.ts`, ROW_ENTITY]]), options: {} }).sites).toBe(0);
  });
});
