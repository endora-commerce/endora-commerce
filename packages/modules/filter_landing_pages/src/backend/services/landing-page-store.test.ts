import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import { createLandingPageReadStore, landingPagesOfCategories } from './landing-page-store.js';

/**
 * `specs/218-filter-landing-pages/` T020 / T025 — the Page Builder documents are lazy columns
 * (data-model §2): the index's page read and the subscribers' read never select them; only the
 * resolve's content read asks for them, through `populate`.
 */
function recordingEm() {
  const statements: string[] = [];
  const findOne = vi.fn(async () => ({ introContent: { root: {} }, footerContent: null }));
  const em = {
    getConnection: () => ({
      execute: async (sql: string) => {
        statements.push(sql);
        return [];
      },
    }),
    findOne,
  } as unknown as EntityManager;
  return { em, statements, findOne };
}

describe('landing page reads and the lazy documents', () => {
  it('the index\'s page read and the subscribers\' read select neither document', async () => {
    const { em, statements } = recordingEm();
    await createLandingPageReadStore(() => em).pages('21800000-0000-4000-8000-0000000000c1');
    await landingPagesOfCategories(() => em, ['21800000-0000-4000-8000-0000000000a1']);
    expect(statements).toHaveLength(2);
    for (const sql of statements) expect(sql).not.toMatch(/intro_content|footer_content/);
  });

  it('the resolve\'s content read populates both documents', async () => {
    const { em, findOne } = recordingEm();
    expect(await createLandingPageReadStore(() => em).content('v1')).toEqual({ introContent: { root: {} }, footerContent: null });
    expect(findOne).toHaveBeenCalledWith(expect.anything(), { id: 'v1' }, { populate: ['introContent', 'footerContent'] });
  });
});
