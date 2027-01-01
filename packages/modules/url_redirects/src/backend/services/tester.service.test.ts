import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import type { UrlRedirectTestRun as UrlRedirectTestRunShape } from '@endora-commerce/contracts';
import type { UrlRedirectTestRun } from '../entities/url-redirect-test-run.entity.js';
import type { AdminUserRecord } from '@endora-commerce/contracts';
import { createAdminNameReader, type AdminNameReader } from './admin-names.js';
import { TesterService, type TesterServiceDeps } from './tester.service.js';

/**
 * `specs/213-url-redirects/` T160 — a tester run answers its author's name beside the id. The name
 * is read after the read or after the Command commits, one read per call; the Command's result and
 * its audit state carry the id only.
 */

const CHANNEL = '00000000-0000-4000-8000-0000000160c1';
const ADA = '00000000-0000-4000-8000-0000000160d1';
const BOB = '00000000-0000-4000-8000-0000000160d2';
const OWN = 'https://staging.example.com';

function run(n: number, createdByAdminUserId: string, status: UrlRedirectTestRun['status'] = 'completed'): UrlRedirectTestRun {
  return {
    id: `00000000-0000-4000-8000-0000000160e${n}`,
    salesChannelId: CHANNEL,
    baseUrl: OWN,
    baseKind: 'own_origin',
    status,
    total: 1,
    passed: 1,
    failed: 0,
    errored: 0,
    createdByAdminUserId,
    createdAt: new Date('2026-12-20T10:00:00.000Z'),
    finishedAt: null,
    expiresAt: new Date('2027-01-03T10:00:00.000Z'),
  } as UrlRedirectTestRun;
}

const NAMES: Record<string, string> = { [ADA]: 'Ada Lovelace' };
const reader = () => vi.fn<AdminNameReader>(async (ids) => new Map(ids.flatMap((id) => (NAMES[id] === undefined ? [] : [[id, NAMES[id]!] as const]))));

function service(em: Partial<EntityManager>, adminNames: AdminNameReader) {
  const results: unknown[] = [];
  const deps = {
    channels: async () => [{ id: CHANNEL, languages: ['en'], defaultLanguage: 'en', prefixDefaultLanguage: false, active: true, anonymousAccess: true }],
    maps: { publicMap: vi.fn(), lazySet: vi.fn() },
    formerKeys: async () => new Map(),
    // The real Command, run on the stubbed em: what it hands back is what is recorded.
    commandBus: {
      run: async <T,>(command: Command<T>): Promise<T> => {
        const outcome = await command.run({ em } as never);
        results.push(outcome);
        return (outcome as { result: T }).result;
      },
    },
    emFactory: () => em as EntityManager,
    dispatch: vi.fn(async () => undefined),
    settings: {
      getMany: async (codes: readonly string[]) =>
        new Map(codes.map((code) => [code, code === 'sales_channels.storefront_url' ? { ok: true, value: `${OWN}/en/` } : { ok: true, value: '' }])),
    },
    check: async () => ({ ok: true }),
    env: () => undefined,
    adminNames,
  } as unknown as TesterServiceDeps;
  return { tester: new TesterService(deps), results };
}

describe('TesterService — administrator names (213 T160)', () => {
  it('list and get resolve names with one read each', async () => {
    const runs = [run(1, ADA), run(2, BOB), run(3, ADA)];
    const em = {
      find: vi.fn(async (entity: { name: string }) => (entity.name === 'UrlRedirectTestRun' ? runs : [])),
      findOne: vi.fn(async () => runs[0]),
    } as unknown as Partial<EntityManager>;
    const adminNames = reader();
    const { tester } = service(em, adminNames);

    const list = await tester.list();
    expect(adminNames).toHaveBeenCalledTimes(1);
    expect(list.map((r) => [r.createdByAdminUserId, r.createdByName])).toEqual([
      [ADA, 'Ada Lovelace'],
      [BOB, null],
      [ADA, 'Ada Lovelace'],
    ]);

    adminNames.mockClear();
    const detail = await tester.get(runs[0]!.id, { offset: 0, limit: 10 });
    expect(adminNames).toHaveBeenCalledTimes(1);
    expect(detail.run).toMatchObject({ createdByAdminUserId: ADA, createdByName: 'Ada Lovelace' });
  });

  it('startLive and cancel answer createdByName, and the Command result carries none', async () => {
    let stored: UrlRedirectTestRun | null = null;
    const em = {
      execute: vi.fn(async () => [{ mine: 0, all: 0 }]),
      create: vi.fn((_entity: unknown, data: Partial<UrlRedirectTestRun>) => {
        stored = { passed: 0, failed: 0, errored: 0, finishedAt: null, ...data } as UrlRedirectTestRun;
        return stored;
      }),
      flush: vi.fn(async () => undefined),
      findOne: vi.fn(async () => stored),
    } as unknown as Partial<EntityManager>;
    // The real reader over a stubbed port, so the e-mail is a value that could reach the Command.
    const findByIds = vi.fn(async (ids: readonly string[]) =>
      ids.filter((id) => id === ADA).map((id) => ({ id, firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' }) as AdminUserRecord),
    );
    const adminNames = createAdminNameReader({ isPresent: () => true, admins: { findByIds } });
    const { tester, results } = service(em, adminNames);

    const started = await tester.startLive({ channelId: CHANNEL, baseUrl: OWN, rows: [{ url: '/old' }], adminUserId: ADA });
    expect(started).toMatchObject({ createdByAdminUserId: ADA, createdByName: 'Ada Lovelace', status: 'queued' });

    const cancelled = await tester.cancel(started.id);
    expect(cancelled).toMatchObject({ createdByAdminUserId: ADA, createdByName: 'Ada Lovelace', status: 'cancelled' });
    expect(findByIds).toHaveBeenCalledTimes(2);

    // What the Commands recorded: the id, never a name or an e-mail — neither in the result nor in the audit state.
    expect(results).toHaveLength(2);
    for (const outcome of results as Array<{ result: UrlRedirectTestRunShape; before?: unknown; after?: unknown }>) {
      expect(outcome.result).not.toHaveProperty('createdByName');
      expect(outcome.result.createdByAdminUserId).toBe(ADA);
      const recorded = JSON.stringify([outcome.result, outcome.before ?? null, outcome.after ?? null]);
      expect(recorded).not.toContain('Ada Lovelace');
      expect(recorded).not.toContain('ada@example.com');
    }
  });
});
