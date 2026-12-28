import { describe, expect, it } from 'vitest';
import {
  pickerTargetId,
  canonicalFieldProblem,
  canonicalKindOf,
  noindexCanonicalConflict,
  robotsChoiceKey,
} from './directives.js';

/**
 * `specs/220-page-robots-canonical/` T019 — the pure half of the directive editors: which kind a
 * stored cell is, the problem the field shows inline before a save, and when the "no effect while
 * noindex" warning applies (FR-004, FR-006).
 */
const PAGE = { entityType: 'category' as const, entityId: '33333333-3333-4333-8333-333333333301' };
const PRODUCT = '22222222-2222-4222-8222-222222222201';

describe('canonicalKindOf', () => {
  it.each([
    [null, 'inherit'],
    ['self', 'self'],
    [`product:${PRODUCT}`, 'product'],
    [`category:${PRODUCT}`, 'category'],
    [`cms_page:${PRODUCT}`, 'cms_page'],
    ['/en/c/drills', 'path'],
    // A cell the field cannot read is shown as a path, so the operator sees it and its problem.
    ['nonsense', 'path'],
  ])('%s is %s', (cell, kind) => {
    expect(canonicalKindOf(cell)).toBe(kind);
  });
});

describe('canonicalFieldProblem', () => {
  it.each([
    ['/en/c/drills', null],
    ['self', null],
    [null, null],
    ['//evil.test/x', 'unsafe_path'],
    ['/c/x?page=2', 'has_query'],
    ['https://shop.test/c/x', 'malformed'],
    [`category:${PAGE.entityId}`, 'target_self'],
    [`product:${PAGE.entityId}`, null],
  ])('%s → %s', (cell, problem) => {
    expect(canonicalFieldProblem(cell, PAGE)).toBe(problem);
  });
});

describe('noindexCanonicalConflict', () => {
  it.each([
    ['NOINDEX, FOLLOW', `product:${PRODUCT}`, true],
    ['NOINDEX, NOFOLLOW', '/en/c/drills', true],
    ['NOINDEX, FOLLOW', 'self', false],
    ['NOINDEX, FOLLOW', null, false],
    ['INDEX, NOFOLLOW', `product:${PRODUCT}`, false],
    [null, `product:${PRODUCT}`, false],
  ] as const)('%s with %s → %s', (robots, canonical, conflict) => {
    expect(noindexCanonicalConflict(robots, canonical)).toBe(conflict);
  });
});

describe('robotsChoiceKey', () => {
  it('names a bundle key for each token, and inherit for none', () => {
    expect(robotsChoiceKey('INDEX, FOLLOW')).toBe('directives.robots.choice.indexFollow');
    expect(robotsChoiceKey('NOINDEX, FOLLOW')).toBe('directives.robots.choice.noindexFollow');
    expect(robotsChoiceKey('INDEX, NOFOLLOW')).toBe('directives.robots.choice.indexNofollow');
    expect(robotsChoiceKey('NOINDEX, NOFOLLOW')).toBe('directives.robots.choice.noindexNofollow');
    expect(robotsChoiceKey(null)).toBe('directives.robots.choice.inherit');
  });
});

describe('pickerTargetId (220 PR-2)', () => {
  const ID = '22222222-2222-4222-8222-222222222201';
  it('is the stored target only for a picker of its own kind', () => {
    expect(pickerTargetId(`product:${ID}`, 'product')).toBe(ID);
    expect(pickerTargetId(`product:${ID}`, 'category')).toBeNull();
    expect(pickerTargetId('/en/c/x', 'category')).toBeNull();
    expect(pickerTargetId(null, 'product')).toBeNull();
  });
});
