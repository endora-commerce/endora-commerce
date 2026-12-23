import type { SeoEntityType } from '@endora-commerce/contracts';
import { describe, expect, it, vi } from 'vitest';
import { DIRECTIVE_TARGETS_BATCH, checkDirectiveCells, type DirectiveCell } from './directive-cells.js';

/** Feature 220, FR-040 (`contracts/import-export-columns.md`): the directive cells of a file. */

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const PAGE = { entityType: 'category', entityId: uuid(0xabc) } as const;
const canonical = (text: string): DirectiveCell => ({ page: PAGE, field: 'canonical', text });
const robots = (text: string): DirectiveCell => ({ page: PAGE, field: 'robots', text });
const owners = (exists: (type: SeoEntityType, id: string) => boolean = () => true) =>
  vi.fn(async (type: SeoEntityType, ids: readonly string[]) => new Set(ids.filter((id) => exists(type, id))));

describe('220 — directive cells of a file', () => {
  it('reads a robots cell in any letter case, and refuses anything else', async () => {
    expect(await checkDirectiveCells([robots('noindex, Follow'), robots('INDEX, FOLLOW'), robots('noindex'), robots(' NOINDEX, FOLLOW')], owners())).toEqual([
      { ok: true, field: 'robots', value: 'NOINDEX, FOLLOW' },
      { ok: true, field: 'robots', value: 'INDEX, FOLLOW' },
      { ok: false, code: 'invalid_robots' },
      { ok: false, code: 'invalid_robots' },
    ]);
  });

  it.each([
    ['https://shop.example/en/c/drills', 'canonical_malformed'],
    ['//evil.example/x', 'canonical_unsafe_path'],
    ['/en/c/drills?page=2', 'canonical_has_query'],
    ['/api/x', 'canonical_protected_path'],
    [`/${'a'.repeat(2048)}`, 'canonical_too_long'],
    [`category:${PAGE.entityId.toUpperCase()}`, 'canonical_target_self'],
  ])('refuses the canonical cell %s as %s without asking an owner', async (text, code) => {
    const find = owners();
    expect(await checkDirectiveCells([canonical(text)], find)).toEqual([{ ok: false, code }]);
    expect(find).not.toHaveBeenCalled();
  });

  it('refuses only the cells whose page does not exist, each owner asked about its own kind', async () => {
    const find = owners((type) => type === 'product');
    const same = uuid(1);
    expect(await checkDirectiveCells([canonical(`product:${same}`), canonical(`cms_page:${same}`), canonical('self'), canonical('/en/c/drills')], find)).toEqual([
      { ok: true, field: 'canonical', value: { kind: 'entity', entityType: 'product', entityId: same } },
      { ok: false, code: 'canonical_target_missing' },
      { ok: true, field: 'canonical', value: { kind: 'self' } },
      { ok: true, field: 'canonical', value: { kind: 'path', path: '/en/c/drills' } },
    ]);
    expect(find.mock.calls).toEqual([['product', [same]], ['cms_page', [same]]]);
  });

  it('looks each target up once, in bounded batches', async () => {
    const find = owners();
    const targets = Array.from({ length: DIRECTIVE_TARGETS_BATCH + 1 }, (_, i) => canonical(`product:${uuid(i + 1)}`));
    const results = await checkDirectiveCells([...targets, ...targets], find);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(find.mock.calls.map(([, ids]) => ids.length)).toEqual([DIRECTIVE_TARGETS_BATCH, 1]);
  });
});
