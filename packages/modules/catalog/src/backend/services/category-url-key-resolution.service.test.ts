import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { CategoryUrlKeyResolutionService, type CategoryResolveContext } from './category-url-key-resolution.service.js';

/**
 * Feature 214 (T025/T026; `contracts/storefront-api.md` §2; research R-4, R-14) — the resolve's
 * read budget, which a contract test cannot see: a key no category can hold is refused before any
 * read, a key outside the grammar costs the one legacy read before the case fold, and one inside
 * it costs one statement.
 */

const CHANNEL = '00000000-0000-4000-8000-00000000c001';
const CATEGORY = '00000000-0000-4000-8000-00000000a001';

const ctx: CategoryResolveContext = {
  resolvedChannel: { id: CHANNEL, code: 'web', defaultLanguage: 'pl-PL', languages: ['pl-PL', 'en-US'], prefixDefaultLanguage: true },
  preferredLanguage: 'pl-PL',
};

function emWith(answers: unknown[][] = []): { em: EntityManager; execute: ReturnType<typeof vi.fn> } {
  const queue = [...answers];
  const execute = vi.fn(async () => queue.shift() ?? []);
  return { em: { execute } as unknown as EntityManager, execute };
}

/** Issue #2680 — the channel rule's accessor; the fake em answers whatever the statement asks. */
const membership = {
  entityIdsInChannelSubquery: () => ({ sql: 'select "category_id" from "sales_channel_categories" where "sales_channel_id" = ?', params: [CHANNEL] }),
};

async function notFound(promise: Promise<unknown>): Promise<void> {
  await expect(promise).rejects.toMatchObject({ statusCode: 404, code: ERROR_CODES.CATEGORY_NOT_FOUND });
}

describe('CategoryUrlKeyResolutionService — what each key costs', () => {
  it.each([
    ['empty', ''],
    ['over 160 code points', 'ą'.repeat(161)],
    ['a slash', 'a/b'],
    ['a control character', 'a\u0000b'],
  ])('%s: 404 with no read', async (_label, key) => {
    const { em, execute } = emWith();
    await notFound(new CategoryUrlKeyResolutionService(() => em, membership).resolve(key, ctx));
    expect(execute).not.toHaveBeenCalled();
  });

  it('160 code points are still read', async () => {
    const { em, execute } = emWith();
    await notFound(new CategoryUrlKeyResolutionService(() => em, membership).resolve('a'.repeat(160), ctx));
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('a key in the grammar that nobody holds: 404 after one read', async () => {
    const { em, execute } = emWith();
    await notFound(new CategoryUrlKeyResolutionService(() => em, membership).resolve('nobody', ctx));
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('outside the grammar, with no legacy spelling and no fold into the grammar: 404 after one read', async () => {
    const { em, execute } = emWith();
    await notFound(new CategoryUrlKeyResolutionService(() => em, membership).resolve('Nobody_x.html', ctx));
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('a recorded legacy spelling answers from its one read, before any case fold', async () => {
    const { em, execute } = emWith([[{ id: CATEGORY, slug: 'akcesoria-2', reachable: true, open: true, rows: [] }]]);
    const answer = await new CategoryUrlKeyResolutionService(() => em, membership).resolve('Akcesoria', ctx);
    expect(answer).toEqual({ kind: 'redirect', key: 'akcesoria-2', languageCode: 'pl-PL', path: '/pl/c/akcesoria-2', permanent: true });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['switched off', { reachable: true, open: false }],
    ['unreachable', { reachable: false, open: true }],
  ])('a matched legacy spelling %s is 404 from its one read, with no case fold (R-21)', async (_label, state) => {
    const { em, execute } = emWith([[{ id: CATEGORY, slug: 'akcesoria-2', rows: [], ...state }], [{ id: 'other', slug: 'akcesoria', reachable: true, rows: [] }]]);
    await notFound(new CategoryUrlKeyResolutionService(() => em, membership).resolve('Akcesoria', ctx));
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('a case variant of a current key: the legacy read, then the folded key\'s read, then a 308', async () => {
    const { em, execute } = emWith([[], [{ id: CATEGORY, slug: 'drills', reachable: true, rows: [] }]]);
    const answer = await new CategoryUrlKeyResolutionService(() => em, membership).resolve('Drills', ctx);
    expect(answer).toEqual({ kind: 'redirect', key: 'drills', languageCode: 'pl-PL', path: '/pl/c/drills', permanent: true });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('an unreachable holder answers the absent key\'s 404', async () => {
    const { em } = emWith([[{ id: CATEGORY, slug: 'drills', reachable: false, rows: [] }]]);
    await notFound(new CategoryUrlKeyResolutionService(() => em, membership).resolve('drills', ctx));
  });

  it('the requested language tag picks L: en is en-US, an unoffered tag is the default', async () => {
    const rows = [{ languageCode: 'en-US', key: 'drills-en' }];
    const holder = [{ id: CATEGORY, slug: 'drills', reachable: true, rows }];
    expect(await new CategoryUrlKeyResolutionService(() => emWith([holder]).em, membership).resolve('drills', ctx, 'en')).toEqual({
      kind: 'redirect',
      key: 'drills-en',
      languageCode: 'en-US',
      path: '/en/c/drills-en',
      permanent: true,
    });
    expect(await new CategoryUrlKeyResolutionService(() => emWith([holder]).em, membership).resolve('drills', ctx, 'fr-FR')).toMatchObject({
      kind: 'category',
      key: 'drills',
    });
  });
});

describe('CategoryUrlKeyResolutionService — the channel rule (#2680)', () => {
  it('refuses to resolve without the channel-membership port, rather than skip the rule', async () => {
    const { em } = emWith([]);
    await expect(new CategoryUrlKeyResolutionService(() => em).resolve('drills', ctx)).rejects.toThrow(
      /channel-membership port is not wired/,
    );
  });
});
