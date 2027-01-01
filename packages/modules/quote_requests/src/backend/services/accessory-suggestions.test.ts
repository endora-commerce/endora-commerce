import { describe, expect, it } from 'vitest';
import {
  quoteAccessorySuggestionsSchema,
  type AdminLineCheckOperator,
  type CatalogAccessoryLinkRow,
  type CatalogProductRecord,
} from '@endora-commerce/contracts';
import { createAccessorySuggestions, type AccessorySuggestionsDeps } from './accessory-suggestions.js';

/**
 * `specs/208-quote-line-editing/` T044/T045 (R-10; `contracts/quote-line-api.md` §4; FR-017–019; Q-13,
 * S2) — what the accessory suggestions answer, over fakes of the ports they read. Hidden source ids are
 * dropped **before** links are read; hidden, inactive, archived and deleted targets are left out.
 */
const OP: AdminLineCheckOperator = { kind: 'admin', adminUserId: '00000000-0000-4000-8000-0000000000a9' };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [S1, S2, S3, HIDDEN_SRC] = [id(1), id(2), id(3), id(4)];
const [A1, A2, A3, INACTIVE, ARCHIVED, DELETED, HIDDEN_ACC, NESTED] = [id(11), id(12), id(13), id(14), id(15), id(16), id(17), id(18)];

const product = (pid: string, over: Partial<CatalogProductRecord> = {}): CatalogProductRecord =>
  ({ id: pid, sku: `SKU-${pid.slice(-2)}`, slug: `slug-${pid.slice(-2)}`, name: `Name ${pid.slice(-2)}`, status: 'active', archivedAt: null, deletedAt: null, ...over }) as CatalogProductRecord;

const PRODUCTS = new Map<string, CatalogProductRecord>([
  [A1, product(A1)],
  [A2, product(A2)],
  [A3, product(A3)],
  [INACTIVE, product(INACTIVE, { status: 'inactive' })],
  [ARCHIVED, product(ARCHIVED, { archivedAt: new Date() })],
  [DELETED, product(DELETED, { deletedAt: new Date() })],
  [HIDDEN_ACC, product(HIDDEN_ACC)],
  [NESTED, product(NESTED)],
]);

const link = (source: string, target: string, position: number): CatalogAccessoryLinkRow => ({
  id: `${source}-${target}`,
  sourceProductId: source,
  targetProductId: target,
  position,
});
// The port answers by position across every source, as the real one does.
const LINKS: CatalogAccessoryLinkRow[] = [
  link(S2, A3, 0),
  link(S1, A2, 0),
  link(S1, A1, 1),
  link(S2, A1, 1),
  link(S1, INACTIVE, 2),
  link(S1, ARCHIVED, 3),
  link(S1, DELETED, 4),
  link(S1, HIDDEN_ACC, 5),
  link(A1, NESTED, 0),
  link(HIDDEN_SRC, A3, 0),
];

function harness(opts: { hidden?: readonly string[]; fail?: boolean } = {}) {
  const hidden = new Set(opts.hidden ?? [HIDDEN_SRC, HIDDEN_ACC]);
  const calls = { visible: [] as string[][], links: [] as string[][], products: [] as string[][] };
  const deps: AccessorySuggestionsDeps = {
    visibility: {
      async visibleLines(operator, lines) {
        expect(operator).toBe(OP);
        if (opts.fail) throw new Error('visibility unavailable');
        calls.visible.push(lines.map((l) => l.productId));
        lines.forEach((l) => expect(l.variantId).toBeNull());
        return lines.map((l) => !hidden.has(l.productId));
      },
    },
    catalogProducts: {
      async listAccessoryLinksBySourceIds(ids) {
        calls.links.push([...ids]);
        return LINKS.filter((l) => ids.includes(l.sourceProductId));
      },
      async findByIds(ids) {
        calls.products.push([...ids]);
        return ids.flatMap((pid) => (PRODUCTS.has(pid) ? [PRODUCTS.get(pid)!] : []));
      },
    },
  };
  return { service: createAccessorySuggestions(deps), calls };
}

describe('accessory suggestions (spec 208 T044, T045)', () => {
  it('lists a shared accessory once, suggested by both, ordered by first suggester then position', async () => {
    const { service } = harness();
    const reply = await service.suggest(OP, [S1, S2]);
    expect(quoteAccessorySuggestionsSchema.parse(reply)).toEqual(reply);
    expect(reply.suggestions.map((s) => [s.product.id, s.suggestedBy])).toEqual([
      [A2, [S1]],
      [A1, [S1, S2]],
      [A3, [S2]],
    ]);
    expect(reply.suggestions[0]!.product).toEqual({ id: A2, sku: 'SKU-12', name: 'Name 12', slug: 'slug-12' });
  });

  it('request order decides: S2 first puts its accessories first', async () => {
    const { service } = harness();
    const reply = await service.suggest(OP, [S2, S1]);
    expect(reply.suggestions.map((s) => [s.product.id, s.suggestedBy])).toEqual([
      [A3, [S2]],
      [A1, [S2, S1]],
      [A2, [S1]],
    ]);
  });

  it('leaves out inactive, archived, deleted and hidden accessories', async () => {
    const { service } = harness();
    const ids = (await service.suggest(OP, [S1])).suggestions.map((s) => s.product.id);
    expect(ids).toEqual([A2, A1]);
  });

  it('one level only: an accessory’s own accessories are not listed', async () => {
    const { service, calls } = harness();
    const ids = (await service.suggest(OP, [S1])).suggestions.map((s) => s.product.id);
    expect(ids).not.toContain(NESTED);
    expect(calls.links).toEqual([[S1]]);
  });

  it('a product with no accessories gives an empty list', async () => {
    const { service } = harness();
    expect(await service.suggest(OP, [S3])).toEqual({ suggestions: [] });
  });

  it('a hidden source is dropped before links are read and never appears in suggestedBy', async () => {
    const { service, calls } = harness();
    const reply = await service.suggest(OP, [HIDDEN_SRC, S2]);
    expect(calls.links).toEqual([[S2]]);
    expect(reply.suggestions.flatMap((s) => s.suggestedBy)).not.toContain(HIDDEN_SRC);
    expect(reply.suggestions.map((s) => s.product.id)).toEqual([A3, A1]);
  });

  it('only hidden sources: no link, product or target visibility read', async () => {
    const { service, calls } = harness();
    expect(await service.suggest(OP, [HIDDEN_SRC])).toEqual({ suggestions: [] });
    expect(calls.links).toEqual([]);
    expect(calls.products).toEqual([]);
    expect(calls.visible).toEqual([[HIDDEN_SRC]]);
  });

  it('the targets are vetted for visibility; duplicate request ids count once; port calls stay constant', async () => {
    const { service, calls } = harness();
    await service.suggest(OP, [S1, S2, S1.toUpperCase()]);
    expect(calls.visible).toHaveLength(2);
    expect(calls.visible[0]).toEqual([S1, S2]);
    expect(calls.visible[1]).toEqual(expect.arrayContaining([A1, A2, A3, HIDDEN_ACC]));
    expect(calls.visible[1]).not.toContain(INACTIVE);
    expect(calls.links).toHaveLength(1);
    expect(calls.products).toHaveLength(1);
  });

  it('a visibility failure rejects the read', async () => {
    const { service } = harness({ fail: true });
    await expect(service.suggest(OP, [S1])).rejects.toThrow('visibility unavailable');
  });
});
