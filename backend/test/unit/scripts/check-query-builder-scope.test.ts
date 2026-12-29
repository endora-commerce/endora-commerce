import { describe, expect, it } from 'vitest';

import { checkQueryBuilderScope, type QueryBuilderFinding } from '../../../scripts/check-query-builder-scope.js';

/**
 * Companion test for `check-query-builder-scope.ts`. Every fixture is source text
 * handed to the whole analysis; each accepted form stands beside one that is not.
 */
const CLASSIFICATIONS = new Map<string, readonly string[]>([
  ['Order', ['OrgScoped']],
  ['Address', ['CustomerScoped']],
  ['Country', ['GlobalEntity']],
  ['Line', ['TransitivelyScoped']],
]);

const over = (body: string): { sites: number; findings: readonly QueryBuilderFinding[] } =>
  checkQueryBuilderScope({
    sources: new Map([['reader.ts', `async function read(em) {\n${body}\n}\n`]]),
    classifications: CLASSIFICATIONS,
  });
const found = (body: string): string[] => over(body).findings.map(({ kind, entity }) => `${kind} ${entity}`.trim());

describe('check-query-builder-scope refuses', () => {
  it.each([
    ['a builder run in one chain', "return em.createQueryBuilder(Order, 'o').where({}).getResultList();", 'unfiltered Order'],
    ['a customer-scoped entity', "return em.createQueryBuilder(Address, 'a').execute();", 'unfiltered Address'],
    ['the short name', "return em.qb(Order, 'o').getResultList();", 'unfiltered Order'],
    ['an entity it does not know', "return em.createQueryBuilder(Elsewhere, 'e').execute();", 'unfiltered Elsewhere'],
    ['a builder held and run without the filters', "const qb = em.createQueryBuilder(Order, 'o');\nreturn qb.getCount();", 'unfiltered Order'],
    [
      'filters applied after the statement ran',
      "const qb = em.createQueryBuilder(Order, 'o');\nconst rows = await qb.getResultList();\nawait qb.applyFilters();\nreturn rows;",
      'unfiltered Order',
    ],
    [
      'filters that nobody waits for',
      "const qb = em.createQueryBuilder(Order, 'o');\nqb.applyFilters();\nreturn qb.getResultList();",
      'unfiltered Order',
    ],
    [
      'filters applied to another builder',
      "const qb = em.createQueryBuilder(Order, 'o');\nawait other.applyFilters();\nreturn qb.getResultList();",
      'unfiltered Order',
    ],
    ['a builder handed on', "return run(em.createQueryBuilder(Order, 'o'));", 'unfiltered Order'],
    [
      'a reason without words',
      "// unfiltered-query-builder:\nreturn em.createQueryBuilder(Order, 'o').execute();",
      'empty-reason Order',
    ],
    [
      'a reason above a builder that needs none',
      "// unfiltered-query-builder: the worker's page.\nreturn em.createQueryBuilder(Country, 'c').execute();",
      'reason-without-need',
    ],
    ['a reason above nothing', '// unfiltered-query-builder: the statement is gone.\nreturn [];', 'reason-without-need'],
  ])('%s', (_name, body, expected) => {
    expect(found(body)).toEqual([expected]);
  });

  it('a reason that stands above another statement', () => {
    expect(
      found("// unfiltered-query-builder: the worker's page.\nconst page = 1;\nreturn em.createQueryBuilder(Order, 'o').execute();"),
    ).toEqual(['unfiltered Order', 'reason-without-need']);
  });

  it('names the line of the builder', () => {
    expect(over("const a = 1;\nreturn em.createQueryBuilder(Order, 'o').execute();").findings[0]?.line).toBe(3);
  });
});

describe('check-query-builder-scope accepts', () => {
  it.each([
    [
      'filters applied before the statement runs',
      "const qb = em.createQueryBuilder(Order, 'o').where({});\nawait qb.applyFilters();\nreturn qb.getResultList();",
    ],
    [
      'filters applied, then more conditions',
      "const qb = em.createQueryBuilder(Order, 'o');\nawait qb.applyFilters();\nqb.andWhere({});\nreturn qb.execute();",
    ],
    ['a reason above the statement', "// unfiltered-query-builder: the worker's page.\nconst rows = await em.createQueryBuilder(Order, 'o').execute();\nreturn rows;"],
    ['a reason in a block comment', "/* unfiltered-query-builder: the worker's page. */\nreturn em.createQueryBuilder(Order, 'o').execute();"],
    ['an entity without a tenant filter', "return em.createQueryBuilder(Country, 'c').execute();"],
    ['an entity scoped through its parent, which carries no filter', "return em.createQueryBuilder(Line, 'l').execute();"],
  ])('%s', (_name, body) => {
    const result = over(body);
    expect(result.findings).toEqual([]);
    expect(result.sites).toBe(1);
  });

  it('a comment that only mentions the marker', () => {
    expect(found('// See `unfiltered-query-builder` in the check.\nreturn [];')).toEqual([]);
  });
});
