import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MikroORM, type EntityManager } from '@mikro-orm/postgresql';
import { Redis } from 'ioredis';
import { registryCache } from '@endora-commerce/platform/composition';
import { I18nService } from '@endora-commerce/mod-i18n/backend';
import mikroOrmConfig from '../../../src/db/mikro-orm.config.js';
import {
  composeI18n,
  deleteOverrides,
  insertOverride,
  redisReady,
  type I18nManifestEntryFixture,
} from '../../helpers/i18n-override-composition.js';

/**
 * Spec 206 WP-9, T091 (FR-071) — the renames run on every reconcile path of
 * the composed module, not only on `module:install`: the boot reconcile and
 * `i18n:reload` (`reloadAll`). The Command Bus is a recording stand-in that
 * runs each Command in a transaction; the audited run through the real bus is
 * `key-renames.integration.test.ts`.
 */

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(here, '../../fixtures/_i18n_renames');
const V1 = join(FIXTURES, 'rename_module');
const V2 = join(FIXTURES, 'rename_module_v2');
const MODULE_ID = 'i18n_rename_reconcile';

let orm: MikroORM;
const em = (): EntityManager => orm.em.fork() as EntityManager;

async function keys(): Promise<string[]> {
  const rows = (await em().execute(`select "key" from "translation_overrides" where "namespace" = ? order by "key"`, [MODULE_ID])) as Array<{
    key: string;
  }>;
  return rows.map((row) => row.key);
}

beforeAll(async () => {
  registryCache.__setEnabledForTesting(['_i18n', MODULE_ID]);
  orm = await MikroORM.init(await mikroOrmConfig());
}, 60_000);

beforeEach(async () => {
  await deleteOverrides(em(), [MODULE_ID]);
  await em().execute(`delete from "translation_bundles" where "module_id" = ?`, [MODULE_ID]);
  await new I18nService({ em }).installBundlesForModule(MODULE_ID, V1, 'i18n', em());
  await insertOverride(em(), { namespace: MODULE_ID, key: 'old.title', language: 'pl', forms: { other: 'Zlecenie' } });
});

afterAll(async () => {
  await deleteOverrides(em(), [MODULE_ID]).catch(() => undefined);
  await em().execute(`delete from "translation_bundles" where "module_id" = ?`, [MODULE_ID]).catch(() => undefined);
  await orm?.close(true);
});

describe('renames on the reconcile paths of the composed module', () => {
  const connections: Redis[] = [];
  let modulePath = V1;
  const actions: string[] = [];

  const manifests = (): readonly I18nManifestEntryFixture[] => [
    { manifest: { id: MODULE_ID, i18n: { bundlesDir: 'i18n' } }, filePath: join(modulePath, 'manifest.ts'), origin: 'core' },
  ];

  /** Runs each Command in its own transaction, as the bus does, and records its action. */
  const commandBus = {
    run: async <T>(command: { action: string; run: (ctx: { em: EntityManager; actor: unknown }) => Promise<{ result: T }> }): Promise<T> => {
      actions.push(command.action);
      return em().transactional(async (tx) => (await command.run({ em: tx as EntityManager, actor: { kind: 'system' } })).result);
    },
  };

  async function compose(): Promise<Awaited<ReturnType<typeof composeI18n>>> {
    const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
    const publisher = new Redis(redisUrl, { maxRetriesPerRequest: null });
    const subscriber = new Redis(redisUrl, { maxRetriesPerRequest: null });
    connections.push(publisher, subscriber);
    await Promise.all([redisReady(publisher), redisReady(subscriber)]);
    return composeI18n({ em, redis: publisher, redisSubscriber: subscriber, manifests, commandBus });
  }

  afterAll(() => {
    for (const connection of connections) connection.disconnect();
  });

  it('moves the override at the boot reconcile', async () => {
    actions.length = 0;
    modulePath = V2;
    const composed = await compose();
    try {
      expect(await keys()).toEqual(['order.title']);
      expect(actions).toEqual(['i18n.translation_override.renamed']);
    } finally {
      await composed.close();
    }
  }, 60_000);

  it('moves the override at i18n:reload', async () => {
    actions.length = 0;
    modulePath = V1;
    const composed = await compose();
    try {
      expect(await keys()).toEqual(['old.title']);
      modulePath = V2;
      await composed.cradle<{ adminI18nReconciler: { reloadAll(): Promise<unknown> } }>().adminI18nReconciler.reloadAll();
      expect(await keys()).toEqual(['order.title']);
      expect(actions).toEqual(['i18n.translation_override.renamed']);
    } finally {
      await composed.close();
    }
  }, 60_000);
});
