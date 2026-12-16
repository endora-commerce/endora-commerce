import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminProductVisibilityPort, AdminProductVisibilityScope, MergePreviewInput } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { createCatalogAdminProductVisibility } from '../services/admin-product-visibility.js';
import { CatalogMergeParticipant } from './organization-merge-participant.js';

/**
 * Issue #2071 (spec 202, `specs/192-organization-merge/` T064) — the `catalog` participant's
 * preview counts only what its viewer may see. No viewer is the system (the runner's residue
 * sweep, `organizationDetailsPort.previewMerge`): totals. An administrator whose scope narrows
 * nothing — unrestricted, or `product_visibility_rules` off — gets the very statements the system
 * gets. A restricted one gets the counts narrowed on the product id, and `narrowed: true`; one with
 * no category gets zeros without a query. The batch itself is never narrowed: a merge moves every
 * row.
 */

const SURVIVOR = '00000000-0000-4000-8000-00000000c001';
const LOSER = '00000000-0000-4000-8000-00000000c002';
const ADMIN_USER = '00000000-0000-4000-8000-00000000c0a1';

const TOTAL_PRODUCTS_SQL = `select count(*)::int as "count" from "products" where "allowed_organization_ids" @> ?::jsonb`;
const TOTAL_SCOPES_SQL = `select count(*)::int as "count" from "product_channel_scopes" where "allowed_organization_ids" @> ?::jsonb`;

const RESTRICTED: AdminProductVisibilityScope = {
  kind: 'restricted',
  roleId: 'r',
  category: { id: 'c', name: 'PLN>0' },
  conditions: [{ currencyCode: 'PLN', threshold: 'gt_zero', generation: 1 }],
};
const UNRESTRICTED: AdminProductVisibilityScope = { kind: 'unrestricted', roleId: 'r', reason: 'unmapped' };
const NO_CATEGORY: AdminProductVisibilityScope = { kind: 'no_category', roleId: 'r' };

interface Executed {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** An `EntityManager` that records every statement; a narrowed statement counts fewer rows. */
function recordingEm(executed: Executed[]): EntityManager {
  const em = {
    fork: () => em,
    execute: async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (sql.startsWith('select count(*)')) {
        const narrowed = sql.includes('visible_product');
        const products = sql.includes('"products" where');
        return [{ count: products ? (narrowed ? 1 : 3) : narrowed ? 0 : 2 }];
      }
      return [];
    },
  };
  return em as unknown as EntityManager;
}

/** The visibility shell over a port that answers `scope` and a `sql` predicate naming its column. */
function visibilityFor(options: { scope?: AdminProductVisibilityScope; present?: boolean; asked?: string[] }) {
  const port = {
    resolveScope: async (adminUserId: string) => {
      options.asked?.push(`resolveScope:${adminUserId}`);
      if (!options.scope) throw new Error('no scope');
      return options.scope;
    },
    productPredicate: (scope: AdminProductVisibilityScope, columns: { productId: string }) => {
      options.asked?.push(`productPredicate:${columns.productId}`);
      if (scope.kind === 'no_category') return { kind: 'deny' as const };
      return { kind: 'sql' as const, fragment: { sql: `${columns.productId} in (select "id" from visible_product(?))`, params: ['PLN'] } };
    },
  } as unknown as AdminProductVisibilityPort;
  return createCatalogAdminProductVisibility({ isPresent: () => options.present ?? true, port: () => port });
}

function participant(options: { executed: Executed[]; scope?: AdminProductVisibilityScope; present?: boolean; asked?: string[]; ran?: Command<unknown>[] }) {
  const commandBus: Pick<CommandBus, 'run'> = {
    run: async <T>(command: Command<T>): Promise<T> => {
      options.ran?.push(command as Command<unknown>);
      const outcome = await command.run({ em: recordingEm(options.executed) } as never);
      return (outcome as { result: T }).result;
    },
  };
  return new CatalogMergeParticipant({
    emFactory: () => recordingEm(options.executed),
    commandBus,
    visibility: visibilityFor(options),
  });
}

const input = (viewer?: string): MergePreviewInput => ({
  hostType: 'organization',
  survivorId: SURVIVOR,
  loserId: LOSER,
  hostContext: {},
  ...(viewer !== undefined ? { viewer: { adminUserId: viewer } } : {}),
});

const TOTALS = { 'Product.allowedOrganizationIds': 3, 'ProductChannelScope.allowedOrganizationIds': 2 };

describe('CatalogMergeParticipant.preview — counts as the viewer sees them (issue #2071)', () => {
  it('without a viewer counts every product, with the statements it always ran, and asks nobody', async () => {
    const executed: Executed[] = [];
    const asked: string[] = [];
    const preview = await participant({ executed, scope: RESTRICTED, asked }).preview(input());
    expect(preview).toEqual({ counts: TOTALS, conflicts: [], warnings: [], refusals: [] });
    expect(executed.map((e) => e.sql).sort()).toEqual([TOTAL_PRODUCTS_SQL, TOTAL_SCOPES_SQL].sort());
    expect(executed.every((e) => e.params.length === 1 && e.params[0] === JSON.stringify([LOSER]))).toBe(true);
    expect(asked).toEqual([]);
  });

  it('for an unrestricted administrator, and with product_visibility_rules off, answers exactly what the system gets', async () => {
    for (const options of [{ scope: UNRESTRICTED }, { scope: RESTRICTED, present: false }]) {
      const executed: Executed[] = [];
      const asked: string[] = [];
      const preview = await participant({ executed, asked, ...options }).preview(input(ADMIN_USER));
      expect(preview).toEqual({ counts: TOTALS, conflicts: [], warnings: [], refusals: [] });
      expect('narrowed' in preview).toBe(false);
      expect(executed.map((e) => e.sql).sort()).toEqual([TOTAL_PRODUCTS_SQL, TOTAL_SCOPES_SQL].sort());
      expect(asked.some((a) => a.startsWith('productPredicate'))).toBe(false);
    }
  });

  it('for a restricted administrator counts only visible products, on the product id of each table, and says it narrowed', async () => {
    const executed: Executed[] = [];
    const asked: string[] = [];
    const preview = await participant({ executed, scope: RESTRICTED, asked }).preview(input(ADMIN_USER));
    expect(preview).toEqual({
      counts: { 'Product.allowedOrganizationIds': 1, 'ProductChannelScope.allowedOrganizationIds': 0 },
      conflicts: [],
      warnings: [],
      refusals: [],
      narrowed: true,
    });
    expect(asked).toContain(`resolveScope:${ADMIN_USER}`);
    const products = executed.find((e) => e.sql.includes('from "products"'))!;
    const scopes = executed.find((e) => e.sql.includes('from "product_channel_scopes"'))!;
    expect(products.sql).toContain('"products"."id" in (select "id" from visible_product(?))');
    expect(products.params).toEqual([JSON.stringify([LOSER]), 'PLN']);
    expect(scopes.sql).toContain('"product_channel_scopes"."product_id" in (select "id" from visible_product(?))');
    expect(scopes.params).toEqual([JSON.stringify([LOSER]), 'PLN']);
  });

  it('for an administrator with no category counts zero without a query, and says it narrowed', async () => {
    const executed: Executed[] = [];
    const preview = await participant({ executed, scope: NO_CATEGORY }).preview(input(ADMIN_USER));
    expect(preview).toEqual({
      counts: { 'Product.allowedOrganizationIds': 0, 'ProductChannelScope.allowedOrganizationIds': 0 },
      conflicts: [],
      warnings: [],
      refusals: [],
      narrowed: true,
    });
    expect(executed).toEqual([]);
  });
});

describe('CatalogMergeParticipant.applyBatch — never narrowed (issue #2071)', () => {
  it('moves rows with no visibility clause and asks the visibility module nothing', async () => {
    const executed: Executed[] = [];
    const asked: string[] = [];
    const ran: Command<unknown>[] = [];
    const answer = await participant({ executed, scope: RESTRICTED, asked, ran }).applyBatch({
      mergeId: '00000000-0000-4000-8000-00000000c003',
      hostType: 'organization',
      survivorId: SURVIVOR,
      loserId: LOSER,
      hostContext: {},
      batchSize: 10,
    });
    expect(answer).toEqual({ moved: 0 });
    expect(ran.map((command) => command.action)).toEqual(['catalog.product.merge_reassign']);
    expect(executed.length).toBeGreaterThan(0);
    expect(executed.some((e) => e.sql.includes('visible_product'))).toBe(false);
    expect(asked).toEqual([]);
  });
});

describe('CatalogMergeParticipant.countsNarrowedFor — a merge record read by a restricted administrator (issue #2071)', () => {
  it('is true for a scope that narrows, false for one that does not and with product_visibility_rules off', async () => {
    const ask = (options: { scope?: AdminProductVisibilityScope; present?: boolean }) =>
      participant({ executed: [], ...options }).countsNarrowedFor({ adminUserId: ADMIN_USER });
    expect(await ask({ scope: RESTRICTED })).toBe(true);
    expect(await ask({ scope: NO_CATEGORY })).toBe(true);
    expect(await ask({ scope: UNRESTRICTED })).toBe(false);
    expect(await ask({ scope: RESTRICTED, present: false })).toBe(false);
  });

  it('reads no row: the answer is about the reader, not the merge', async () => {
    const executed: Executed[] = [];
    await participant({ executed, scope: RESTRICTED }).countsNarrowedFor({ adminUserId: ADMIN_USER });
    expect(executed).toEqual([]);
  });
});
