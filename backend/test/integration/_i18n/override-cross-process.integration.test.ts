import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MikroORM, type EntityManager } from '@mikro-orm/postgresql';
import { Redis } from 'ioredis';
import { registryCache } from '@endora-commerce/platform/composition';
import mikroOrmConfig from '../../../src/db/mikro-orm.config.js';
import {
  composeI18n,
  deleteOverrides,
  insertOverride,
  redisReady,
  type ComposedI18n,
  type I18nManifestEntryFixture,
} from '../../helpers/i18n-override-composition.js';

/**
 * Spec 206, T012 (FR-050, FR-051, research R8.1 / R8.2) — an override written
 * in one backend process is answered by another without a restart, and no
 * translated string reads the database.
 *
 * Two `_i18n` compositions (`composeI18n`), each over its **own** ORM and its
 * own Redis connections, stand in for two processes: A is where a WP-3
 * Command commits, B is any other API or worker process. They share the
 * database and the Redis server, and nothing else.
 *
 * The write is what a Command will do after its commit: the row, the revision
 * sequence bumped (`insertOverride`), then
 * `translationSnapshotStore.publishChange(...)` on A, which drops A's own entry
 * and publishes `{ surface, namespace, language, salesChannelId, revision }`
 * on `b2b:_i18n:translations-changed`. B's subscriber drops what the message
 * names, and emits `i18n.translations.changed` `{ surface, language, scope }`
 * on B's EventBus for the caches derived from translated text (FR-055).
 *
 * B's ORM logs every statement into `queriesB`, so "no SQL per `translate()`"
 * is counted rather than inferred.
 *
 * The degraded path: with B's subscriber down, the snapshot falls back to a
 * 5 s TTL (`custom-field-definitions-cache.ts`' figure). With the subscriber
 * up there is **no** TTL — a warm snapshot is served until a message says
 * otherwise.
 */

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE_MODULE_PATH = resolve(here, '../../fixtures/_i18n_overrides/wording_module');
const MODULE_ID = 'i18n_ovr_xproc';
const CHANNEL = 'b2b:_i18n:translations-changed';
const CH_A = '6a7e0f4e-6c39-4d63-9b8c-2f0e7b1a0001';

const manifests = (): readonly I18nManifestEntryFixture[] => [
  {
    manifest: { id: MODULE_ID, i18n: { bundlesDir: 'i18n' } },
    filePath: join(FIXTURE_MODULE_PATH, 'manifest.ts'),
    origin: 'core',
  },
];

interface TranslatePort {
  translate(
    moduleId: string,
    key: string,
    language: string,
    params?: Record<string, string | number>,
    options?: { readonly channel?: string | null },
  ): Promise<string>;
}

interface SnapshotStorePort {
  publishChange(change: {
    surface: 'platform';
    namespace: string;
    language: string;
    salesChannelId: string | null;
    revision: number;
  }): Promise<void>;
}

interface Cradle {
  readonly adminI18nService: TranslatePort;
  readonly translationSnapshotStore: SnapshotStorePort;
}

const redisUrl = (): string => process.env['REDIS_URL'] ?? 'redis://localhost:6379';
const newRedis = (): Redis => new Redis(redisUrl(), { maxRetriesPerRequest: null });

let ormA: MikroORM;
let ormB: MikroORM;
const queriesB: string[] = [];
const connections: Redis[] = [];
let processA: ComposedI18n;
let processB: ComposedI18n;
let subscriberB: Redis;

async function currentRevision(em: EntityManager): Promise<number> {
  const rows = (await em.execute(`select last_value from translation_overrides_revision_seq`)) as Array<{
    last_value: string | number;
  }>;
  return Number(rows[0]!.last_value);
}

/** Resolve when `subscriber` has been handed a message naming this file's namespace. */
function delivered(subscriber: Redis, predicate: (payload: Record<string, unknown>) => boolean): Promise<void> {
  return new Promise((resolveDelivered) => {
    const listener = (channel: string, message: string): void => {
      if (channel !== CHANNEL) return;
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(message) as Record<string, unknown>;
      } catch {
        return;
      }
      if (payload['namespace'] !== MODULE_ID || !predicate(payload)) return;
      subscriber.off('message', listener);
      resolveDelivered();
    };
    subscriber.on('message', listener);
  });
}

async function composeProcess(orm: MikroORM): Promise<{ composed: ComposedI18n; subscriber: Redis }> {
  const publisher = newRedis();
  const subscriber = newRedis();
  connections.push(publisher, subscriber);
  await Promise.all([redisReady(publisher), redisReady(subscriber)]);
  const composed = await composeI18n({
    em: () => orm.em.fork() as EntityManager,
    redis: publisher,
    redisSubscriber: subscriber,
    manifests,
  });
  return { composed, subscriber };
}

beforeAll(async () => {
  registryCache.__setEnabledForTesting(['_i18n', MODULE_ID]);
  const config = await mikroOrmConfig();
  ormA = await MikroORM.init(config);
  ormB = await MikroORM.init({ ...config, debug: ['query'], logger: (message: string) => queriesB.push(message) });
  await deleteOverrides(ormA.em.fork() as EntityManager, [MODULE_ID]);
  ({ composed: processA } = await composeProcess(ormA));
  ({ composed: processB, subscriber: subscriberB } = await composeProcess(ormB));
}, 120_000);

beforeEach(async () => {
  await deleteOverrides(ormA.em.fork() as EntityManager, [MODULE_ID]);
  // Both processes start each case from what the table says now: the instance
  // snapshot and the one channel delta the cases use. Published by each process
  // itself, so neither depends on the other's message arriving in time.
  const revision = await currentRevision(ormA.em.fork() as EntityManager);
  for (const p of [processA, processB]) {
    for (const salesChannelId of [null, CH_A]) {
      await p.cradle<Cradle>().translationSnapshotStore.publishChange({
        surface: 'platform',
        namespace: MODULE_ID,
        language: 'pl',
        salesChannelId,
        revision,
      });
    }
  }
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  const em = ormA.em.fork() as EntityManager;
  await deleteOverrides(em, [MODULE_ID]).catch(() => undefined);
  await em.execute(`delete from "translation_bundles" where "module_id" = ?`, [MODULE_ID]).catch(() => undefined);
  await processA?.close();
  await processB?.close();
  for (const connection of connections) connection.disconnect();
  await ormA?.close(true);
  await ormB?.close(true);
});

describe('an override written in one process is answered by another (FR-050)', () => {
  it('B answers an instance override A committed, without a restart', async () => {
    const b = processB.cradle<Cradle>().adminI18nService;
    expect(await b.translate(MODULE_ID, 'order.title', 'pl')).toBe('Zamówienie');

    const emA = ormA.em.fork() as EntityManager;
    await insertOverride(emA, { namespace: MODULE_ID, key: 'order.title', language: 'pl', forms: { other: 'Zlecenie' } });
    const arrived = delivered(subscriberB, (p) => p['salesChannelId'] === null && p['language'] === 'pl');
    await processA.cradle<Cradle>().translationSnapshotStore.publishChange({
      surface: 'platform',
      namespace: MODULE_ID,
      language: 'pl',
      salesChannelId: null,
      revision: await currentRevision(emA),
    });
    await arrived;

    // A dropped its own entry on publish; B dropped it on the message.
    expect(await processA.cradle<Cradle>().adminI18nService.translate(MODULE_ID, 'order.title', 'pl')).toBe('Zlecenie');
    await vi.waitFor(async () => expect(await b.translate(MODULE_ID, 'order.title', 'pl')).toBe('Zlecenie'), {
      timeout: 2_000,
    });
  }, 30_000);

  it('B announces the change on its own EventBus with the scope, for derived caches (FR-055)', async () => {
    const seen: unknown[] = [];
    const off = processB.eventBus.on('i18n.translations.changed', (payload: unknown) => {
      seen.push(payload);
    });
    try {
      const emA = ormA.em.fork() as EntityManager;
      await insertOverride(emA, { namespace: MODULE_ID, key: 'order.title', language: 'pl', forms: { other: 'Zlecenie' } });
      await insertOverride(emA, {
        namespace: MODULE_ID,
        key: 'order.title',
        language: 'pl',
        salesChannelId: CH_A,
        forms: { other: 'Zlecenie kanału' },
      });
      const instanceArrived = delivered(subscriberB, (p) => p['salesChannelId'] === null);
      const channelArrived = delivered(subscriberB, (p) => p['salesChannelId'] === CH_A);
      const store = processA.cradle<Cradle>().translationSnapshotStore;
      const revision = await currentRevision(emA);
      await store.publishChange({ surface: 'platform', namespace: MODULE_ID, language: 'pl', salesChannelId: null, revision });
      await store.publishChange({ surface: 'platform', namespace: MODULE_ID, language: 'pl', salesChannelId: CH_A, revision });
      await Promise.all([instanceArrived, channelArrived]);
      await vi.waitFor(() =>
        expect(seen).toEqual(
          expect.arrayContaining([
            { surface: 'platform', language: 'pl', scope: 'instance' },
            { surface: 'platform', language: 'pl', scope: 'channel' },
          ]),
        ),
      );
    } finally {
      off();
    }
  }, 30_000);

  it("B answers a channel override for that channel only, the instance text without one", async () => {
    const b = processB.cradle<Cradle>().adminI18nService;
    expect(await b.translate(MODULE_ID, 'order.title', 'pl', {}, { channel: CH_A })).toBe('Zamówienie');

    const emA = ormA.em.fork() as EntityManager;
    await insertOverride(emA, {
      namespace: MODULE_ID,
      key: 'order.title',
      language: 'pl',
      salesChannelId: CH_A,
      forms: { other: 'Zlecenie kanału A' },
    });
    const arrived = delivered(subscriberB, (p) => p['salesChannelId'] === CH_A);
    await processA.cradle<Cradle>().translationSnapshotStore.publishChange({
      surface: 'platform',
      namespace: MODULE_ID,
      language: 'pl',
      salesChannelId: CH_A,
      revision: await currentRevision(emA),
    });
    await arrived;

    await vi.waitFor(
      async () => expect(await b.translate(MODULE_ID, 'order.title', 'pl', {}, { channel: CH_A })).toBe('Zlecenie kanału A'),
      { timeout: 2_000 },
    );
    expect(await b.translate(MODULE_ID, 'order.title', 'pl', {}, { channel: null })).toBe('Zamówienie');
    expect(await b.translate(MODULE_ID, 'order.title', 'pl')).toBe('Zamówienie');
  }, 30_000);
});

describe('no database read per translated string (FR-051)', () => {
  it('answers a warm process from memory — zero statements over many lookups', async () => {
    const b = processB.cradle<Cradle>().adminI18nService;
    // Warm both languages and a channel delta.
    await b.translate(MODULE_ID, 'order.title', 'pl');
    await b.translate(MODULE_ID, 'order.title', 'en');
    await b.translate(MODULE_ID, 'order.title', 'pl', {}, { channel: CH_A });
    // The counter works: building the snapshots above was logged.
    expect(queriesB.length).toBeGreaterThan(0);

    queriesB.length = 0;
    for (let i = 0; i < 25; i += 1) {
      await b.translate(MODULE_ID, 'order.shipped', 'pl', { number: `ZAM/${i}` });
      await b.translate(MODULE_ID, 'order.greeting', 'en', { name: 'Ada' });
      await b.translate(MODULE_ID, 'order.unknown', 'pl');
      await b.translate(MODULE_ID, 'order.title', 'pl', {}, { channel: CH_A });
    }
    expect(queriesB).toEqual([]);
  }, 30_000);

  it('keeps serving the warm snapshot past 5 s while the subscriber is up — no TTL without a reason', async () => {
    const b = processB.cradle<Cradle>().adminI18nService;
    expect(await b.translate(MODULE_ID, 'order.title', 'pl')).toBe('Zamówienie');
    // A row lands with no announcement — nothing a healthy process should act on.
    await insertOverride(ormA.em.fork() as EntityManager, {
      namespace: MODULE_ID,
      key: 'order.title',
      language: 'pl',
      forms: { other: 'Zlecenie bez komunikatu' },
    });
    queriesB.length = 0;
    await new Promise((r) => setTimeout(r, 6_000));
    expect(await b.translate(MODULE_ID, 'order.title', 'pl')).toBe('Zamówienie');
    expect(queriesB).toEqual([]);
  }, 30_000);
});

describe('degraded mode: the subscriber is down (FR-050, "within a few seconds")', () => {
  it('picks the row up within the 5 s TTL when no message can arrive', async () => {
    const { composed: processC, subscriber: subscriberC } = await composeProcess(ormB);
    try {
      const c = processC.cradle<Cradle>().adminI18nService;
      expect(await c.translate(MODULE_ID, 'order.title', 'pl')).toBe('Zamówienie');

      // The subscriber connection goes away; the process stays up.
      subscriberC.disconnect();

      const emA = ormA.em.fork() as EntityManager;
      await insertOverride(emA, {
        namespace: MODULE_ID,
        key: 'order.title',
        language: 'pl',
        forms: { other: 'Zlecenie po TTL' },
      });
      await processA.cradle<Cradle>().translationSnapshotStore.publishChange({
        surface: 'platform',
        namespace: MODULE_ID,
        language: 'pl',
        salesChannelId: null,
        revision: await currentRevision(emA),
      });

      const started = Date.now();
      await vi.waitFor(async () => expect(await c.translate(MODULE_ID, 'order.title', 'pl')).toBe('Zlecenie po TTL'), {
        timeout: 9_000,
        interval: 250,
      });
      expect(Date.now() - started).toBeLessThan(9_000);
    } finally {
      await processC.close();
    }
  }, 40_000);
});
