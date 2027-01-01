import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { FormerAddress, FormerAddressPage, UrlAddressSource, UrlRedirectListQuery } from '@endora-commerce/contracts';
import { FORMER_PAGES_PER_REQUEST, HEALTH_SCAN_WINDOW, RuleService, type RuleServiceDeps } from './rule.service.js';
import type { CompileSnapshot } from './rule-standing.js';
import type { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';

/**
 * `specs/213-url-redirects/` review of #2755 (PR-5a), nits 1 and 2 — the two list reads that scan
 * more than they answer, each bounded per request and continued by its cursor:
 *
 * - a `health` filter reads the last compile once per request, so the health a row answers is the
 *   one it was filtered by, and reads at most {@link HEALTH_SCAN_WINDOW} candidate rows;
 * - `origin=product|blog` asks the owners' sources for at most {@link FORMER_PAGES_PER_REQUEST}
 *   pages, however selective `q` or `targetEntityId` is.
 */

const CHANNEL = '21300000-0000-4000-8000-0000000000c1';
const COMPILED_AT = new Date(Date.UTC(2026, 11, 18, 9));
const BEFORE = new Date(Date.UTC(2026, 11, 1));

function ruleRow(index: number): UrlRedirectRule {
  const source = `/r-${String(index).padStart(6, '0')}`;
  return {
    id: `21300000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    salesChannelId: CHANNEL,
    languageCode: null,
    matchType: 'exact',
    sourcePath: source,
    sourcePathFolded: source,
    sourceQuery: null,
    sourceQueryKey: '',
    sourceDisplay: source,
    queryHandling: 'ignore',
    applies: 'always',
    statusCode: 301,
    targetKind: 'path',
    targetPath: '/to',
    targetUrl: null,
    targetEntityType: null,
    targetEntityId: null,
    keepRemainder: false,
    enabled: true,
    origin: 'manual',
    importId: null,
    note: null,
    hitCount: '0',
    lastHitAt: null,
    naturalKeyHash: source,
    version: 1,
    createdAt: BEFORE,
    updatedAt: BEFORE,
  } as UrlRedirectRule;
}

const listQuery = (overrides: Partial<UrlRedirectListQuery>): UrlRedirectListQuery => ({
  sort: 'createdAt',
  order: 'desc',
  limit: 50,
  ...overrides,
});

/** An entity manager over rows in memory: a candidate read pages by offset, a page read takes ids. */
function memoryEm(rows: readonly UrlRedirectRule[], reads: number[]): () => EntityManager {
  const em = {
    find: async (_entity: unknown, where: Record<string, unknown>, options?: { limit?: number; offset?: number }) => {
      const ids = (where['id'] as { $in?: string[] } | undefined)?.$in;
      if (ids !== undefined) return rows.filter((row) => ids.includes(row.id));
      const offset = options?.offset ?? 0;
      const out = rows.slice(offset, options?.limit === undefined ? undefined : offset + options.limit);
      reads.push(out.length);
      return out;
    },
  };
  return () => em as unknown as EntityManager;
}

function service(overrides: Partial<RuleServiceDeps>): RuleService {
  return new RuleService({
    emFactory: memoryEm([], []),
    commandBus: {} as RuleServiceDeps['commandBus'],
    validator: {} as RuleServiceDeps['validator'],
    registry: { lookup: () => null, list: () => [] },
    channels: async () => [],
    snapshots: async () => new Map(),
    defaultChannelId: async () => null,
    ...overrides,
  });
}

function snapshot(publicIds: Iterable<string>, lazyIds: Iterable<string>): CompileSnapshot {
  return { active: true, compiledAt: COMPILED_AT, publicIds: new Set(publicIds), lazyIds: new Set(lazyIds), warnings: new Map(), languages: { urlLanguages: [], aliases: [] } };
}

describe('RuleService.list — the health filter (review of #2755, nit 1)', () => {
  it('reads the last compile once per request, so each row answers the health it was filtered by', async () => {
    const rows = [ruleRow(1), ruleRow(2), ruleRow(3)];
    const ids = rows.map((row) => row.id);
    let calls = 0;
    // A compile lands between two reads: the first puts every rule in the public map, the second in the lazy set.
    const snapshots: RuleServiceDeps['snapshots'] = async () => {
      calls += 1;
      return new Map([[CHANNEL, calls === 1 ? snapshot(ids, []) : snapshot([], ids)]]);
    };
    const rules = service({ emFactory: memoryEm(rows, []), snapshots });
    const page = await rules.list(listQuery({ channelId: CHANNEL, health: 'in_force' }), { adminUserId: null });
    expect(calls).toBe(1);
    expect(page.data.map((row) => row.id)).toEqual(ids);
    expect(page.data.every((row) => row.health === 'in_force' && row.tier === 'public')).toBe(true);
  });

  it(`reads at most ${HEALTH_SCAN_WINDOW} candidate rows a request and continues by the cursor`, async () => {
    const total = HEALTH_SCAN_WINDOW * 2 + 1_500;
    const rows = Array.from({ length: total }, (_, index) => ruleRow(index));
    // Only the rows past two full windows are in force; the rest are lazy.
    const inForce = rows.slice(HEALTH_SCAN_WINDOW * 2 + 1_000).map((row) => row.id);
    const lazy = rows.slice(0, HEALTH_SCAN_WINDOW * 2 + 1_000).map((row) => row.id);
    const reads: number[] = [];
    const rules = service({ emFactory: memoryEm(rows, reads), snapshots: async () => new Map([[CHANNEL, snapshot(inForce, lazy)]]) });

    const seen: string[] = [];
    const pages: number[] = [];
    let cursor: string | undefined;
    for (let request = 0; request < 50; request++) {
      reads.length = 0;
      const page = await rules.list(listQuery({ channelId: CHANNEL, health: 'in_force', limit: 200, ...(cursor === undefined ? {} : { cursor }) }), {
        adminUserId: null,
      });
      // One candidate read a request, of the window and the one row that says whether more follow.
      expect(reads).toHaveLength(1);
      expect(reads[0]).toBeLessThanOrEqual(HEALTH_SCAN_WINDOW + 1);
      pages.push(page.data.length);
      seen.push(...page.data.map((row) => row.id));
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    // The first two windows hold no match: each answers an empty page with a cursor to go on.
    expect(pages.slice(0, 2)).toEqual([0, 0]);
    expect(seen).toEqual(inForce);
  });

  it('answers a filled page with a cursor at the next candidate, losing and repeating none', async () => {
    const rows = Array.from({ length: 30 }, (_, index) => ruleRow(index));
    const even = rows.filter((_, index) => index % 2 === 0).map((row) => row.id);
    const odd = rows.filter((_, index) => index % 2 === 1).map((row) => row.id);
    const rules = service({ emFactory: memoryEm(rows, []), snapshots: async () => new Map([[CHANNEL, snapshot(even, odd)]]) });
    const first = await rules.list(listQuery({ channelId: CHANNEL, health: 'in_force', limit: 4 }), { adminUserId: null });
    expect(first.data.map((row) => row.id)).toEqual(even.slice(0, 4));
    expect(first.nextCursor).not.toBeNull();
    const second = await rules.list(listQuery({ channelId: CHANNEL, health: 'in_force', limit: 20, cursor: first.nextCursor as string }), {
      adminUserId: null,
    });
    expect(second.data.map((row) => row.id)).toEqual(even.slice(4));
    expect(second.nextCursor).toBeNull();
  });
});

describe('RuleService.list — the former keys (review of #2755, nit 2)', () => {
  const ENTITY = '21300000-0000-4000-8000-0000000000e1';
  const OTHER = '21300000-0000-4000-8000-0000000000e2';

  function formerSource(items: readonly FormerAddress[], calls: number[]): Pick<UrlAddressSource, 'entityType' | 'formerAddresses'> {
    return {
      entityType: 'product',
      formerAddresses: async (_channelId: string | null, cursor: string | null, limit: number): Promise<FormerAddressPage> => {
        calls.push(1);
        const start = cursor === null ? 0 : Number(cursor);
        const next = start + limit;
        return { items: items.slice(start, next), next: next < items.length ? String(next) : null };
      },
    };
  }

  function formerKey(index: number, entityId: string): FormerAddress {
    return {
      entityType: 'product',
      entityId,
      salesChannelId: CHANNEL,
      languageCode: 'en',
      logicalPath: `/p/key-${index}`,
      createdAt: BEFORE.toISOString(),
    };
  }

  it(`asks the owner for at most ${FORMER_PAGES_PER_REQUEST} pages a request, and returns the cursor to go on`, async () => {
    // A selective filter: only the last three of many former keys are the entity asked for.
    const total = 200 * FORMER_PAGES_PER_REQUEST * 2 + 600;
    const items = Array.from({ length: total }, (_, index) => formerKey(index, index >= total - 3 ? ENTITY : OTHER));
    const calls: number[] = [];
    const source = formerSource(items, calls);
    const rules = service({
      registry: { lookup: () => null, list: () => [{ source: source as UrlAddressSource, contributorModuleId: 'catalog' }] } as unknown as RuleServiceDeps['registry'],
    });

    const found: string[] = [];
    const answered: number[] = [];
    let cursor: string | undefined;
    for (let request = 0; request < 20; request++) {
      calls.length = 0;
      const page = await rules.list(
        listQuery({ origin: 'product', channelId: CHANNEL, targetEntityId: ENTITY, ...(cursor === undefined ? {} : { cursor }) }),
        { adminUserId: null },
      );
      expect(calls.length).toBeLessThanOrEqual(FORMER_PAGES_PER_REQUEST);
      answered.push(page.data.length);
      found.push(...page.data.map((row) => row.source));
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    expect(answered.slice(0, 2)).toEqual([0, 0]);
    expect(found).toEqual([`/p/key-${total - 3}`, `/p/key-${total - 2}`, `/p/key-${total - 1}`]);
  });

  it('still stops at a full page within the pages it may ask for', async () => {
    const items = Array.from({ length: 700 }, (_, index) => formerKey(index, ENTITY));
    const calls: number[] = [];
    const source = formerSource(items, calls);
    const rules = service({
      registry: { lookup: () => null, list: () => [{ source: source as UrlAddressSource, contributorModuleId: 'catalog' }] } as unknown as RuleServiceDeps['registry'],
    });
    const first = await rules.list(listQuery({ origin: 'product', channelId: CHANNEL, limit: 150 }), { adminUserId: null });
    expect(first.data).toHaveLength(150);
    expect(calls).toHaveLength(1);
    const second = await rules.list(listQuery({ origin: 'product', channelId: CHANNEL, limit: 200, cursor: first.nextCursor as string }), {
      adminUserId: null,
    });
    expect(second.data.map((row) => row.source)).toEqual(items.slice(150, 350).map((item) => item.logicalPath));
  });

  it('lists the keys as off while their owner redirects none of them, and filters by it (issue #3207)', async () => {
    const calls: number[] = [];
    let redirects = false;
    const source = { ...formerSource([formerKey(1, ENTITY)], calls), redirectsFormerKeys: () => redirects };
    const rules = service({
      registry: { lookup: () => null, list: () => [{ source: source as UrlAddressSource, contributorModuleId: 'catalog' }] } as unknown as RuleServiceDeps['registry'],
    });
    const read = async (extra: Partial<UrlRedirectListQuery> = {}) =>
      (await rules.list(listQuery({ origin: 'product', channelId: CHANNEL, ...extra }), { adminUserId: null })).data.map((row) => [row.enabled, row.health]);
    const off = [[false, 'kept_by_owner_inactive']];
    expect(await read()).toEqual(off);
    expect(await read({ enabled: false })).toEqual(off);
    expect(await read({ health: 'kept_by_owner_inactive' })).toEqual(off);
    expect(await read({ enabled: true })).toEqual([]);
    expect(await read({ health: 'kept_by_owner' })).toEqual([]);
    redirects = true;
    expect(await read()).toEqual([[true, 'kept_by_owner']]);
    expect(await read({ enabled: false })).toEqual([]);
    expect(await read({ health: 'kept_by_owner_inactive' })).toEqual([]);
  });
});
