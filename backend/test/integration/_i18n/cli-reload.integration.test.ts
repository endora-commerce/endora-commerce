import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MikroORM, type EntityManager } from '@mikro-orm/postgresql';
import { Redis } from 'ioredis';
import { registryCache } from '@endora-commerce/platform/composition';
import { cliCommands } from '@endora-commerce/mod-i18n';
import { I18nService } from '@endora-commerce/mod-i18n/backend';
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
 * Spec 206 (FR-041, FR-071) — `pnpm --filter backend run i18n:reload`, the
 * `_i18n reload` CLI command, is a bundle reload like the boot reconcile and
 * `POST /api/v1/admin/i18n/reload`, and runs the same path:
 *
 *   - the overrides follow the module's `renames.json` (FR-071), each move a
 *     `i18n.translation_override.renamed` Command;
 *   - the override statuses are re-derived (FR-041): an override whose English
 *     base changed is `base_changed`, and the editor serves its `previousBase`;
 *   - every process drops its translation snapshots (`publishReset`).
 *
 * The command body runs as the host runs it: the manifest's `cliCommands`
 * entry, handed the module's composed `ModuleContext`, with the composition's
 * resolved registry on the cradle. The Command Bus is a recording stand-in that
 * runs each Command in a transaction, as in `key-renames-reconcile`.
 */

const here = dirname(fileURLToPath(import.meta.url));
const WORDING_V1 = resolve(here, '../../fixtures/_i18n_overrides/wording_module');
const WORDING_V2 = resolve(here, '../../fixtures/_i18n_overrides/wording_module_v2');
const RENAME_V1 = resolve(here, '../../fixtures/_i18n_renames/rename_module');
const RENAME_V2 = resolve(here, '../../fixtures/_i18n_renames/rename_module_v2');
const WORDING_ID = 'i18n_cli_reload_wording';
const RENAME_ID = 'i18n_cli_reload_rename';

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

let orm: MikroORM;
const em = (): EntityManager => orm.em.fork() as EntityManager;

let wordingPath = WORDING_V1;
let renamePath = RENAME_V1;
const manifests = (): readonly I18nManifestEntryFixture[] => [
  { manifest: { id: WORDING_ID, i18n: { bundlesDir: 'i18n' } }, filePath: join(wordingPath, 'manifest.ts'), origin: 'core' },
  { manifest: { id: RENAME_ID, i18n: { bundlesDir: 'i18n' } }, filePath: join(renamePath, 'manifest.ts'), origin: 'core' },
];

const actions: string[] = [];
const commandBus = {
  run: async <T>(command: { action: string; run: (ctx: { em: EntityManager; actor: unknown }) => Promise<{ result: T }> }): Promise<T> => {
    actions.push(command.action);
    return em().transactional(async (tx) => (await command.run({ em: tx as EntityManager, actor: { kind: 'system' } })).result);
  },
};

async function overrideRow(namespace: string, key: string): Promise<{ key: string; status: string } | undefined> {
  const rows = (await em().execute(
    `select "key", "status" from "translation_overrides" where "namespace" = ? and "key" = ? and "sales_channel_id" is null`,
    [namespace, key],
  )) as Array<{ key: string; status: string }>;
  return rows[0];
}

async function renameKeys(): Promise<string[]> {
  const rows = (await em().execute(`select "key" from "translation_overrides" where "namespace" = ? order by "key"`, [
    RENAME_ID,
  ])) as Array<{ key: string }>;
  return rows.map((row) => row.key);
}

/** Run `_i18n reload` as the host does; answers the exit code and every line written. */
async function runCliReload(composed: ComposedI18n): Promise<{ code: number; out: string[]; err: string[] }> {
  const command = cliCommands.find((candidate) => candidate.name === 'reload');
  if (!command) throw new Error('`_i18n` declares no `reload` command');
  const out: string[] = [];
  const err: string[] = [];
  const code = await command.run({
    ctx: composed.context,
    argv: [],
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out, err };
}

const connections: Redis[] = [];

async function compose(): Promise<ComposedI18n> {
  const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
  const publisher = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const subscriber = new Redis(redisUrl, { maxRetriesPerRequest: null });
  connections.push(publisher, subscriber);
  await Promise.all([redisReady(publisher), redisReady(subscriber)]);
  return composeI18n({
    em,
    redis: publisher,
    redisSubscriber: subscriber,
    manifests,
    commandBus,
  });
}

async function cleanUp(): Promise<void> {
  await deleteOverrides(em(), [WORDING_ID, RENAME_ID]);
  await em().execute(`delete from "translation_bundles" where "module_id" in (?, ?)`, [WORDING_ID, RENAME_ID]);
}

beforeAll(async () => {
  registryCache.__setEnabledForTesting(['_i18n', WORDING_ID, RENAME_ID]);
  orm = await MikroORM.init(await mikroOrmConfig());
}, 60_000);

beforeEach(async () => {
  await cleanUp();
  wordingPath = WORDING_V1;
  renamePath = RENAME_V1;
  actions.length = 0;
  await new I18nService({ em }).installBundlesForModule(WORDING_ID, WORDING_V1, 'i18n', em());
  await new I18nService({ em }).installBundlesForModule(RENAME_ID, RENAME_V1, 'i18n', em());
  // Saved against v1's English "Order {number} was shipped".
  const id = await insertOverride(em(), {
    namespace: WORDING_ID,
    key: 'order.shipped',
    language: 'en',
    forms: { other: 'Your order {number} is on its way' },
    baseHash: sha256('Order {number} was shipped'),
  });
  await em().execute(`update "translation_overrides" set "base_forms_at_save" = ?::jsonb where "id" = ?`, [
    JSON.stringify({ other: 'Order {number} was shipped' }),
    id,
  ]);
  await insertOverride(em(), { namespace: RENAME_ID, key: 'old.title', language: 'pl', forms: { other: 'Zlecenie' } });
});

afterAll(async () => {
  for (const connection of connections) connection.disconnect();
  await cleanUp().catch(() => undefined);
  await orm?.close(true);
});

describe('`_i18n reload` (i18n:reload) runs the full reconcile path', () => {
  it('re-derives the status of an override whose English base changed (FR-041)', async () => {
    const composed = await compose();
    try {
      expect((await overrideRow(WORDING_ID, 'order.shipped'))?.status).toBe('current');
      wordingPath = WORDING_V2;
      const { code } = await runCliReload(composed);
      expect(code).toBe(0);
      expect((await overrideRow(WORDING_ID, 'order.shipped'))?.status).toBe('base_changed');
      const entry = await composed
        .cradle<{
          translationCatalogue: {
            entry(query: { surface: 'platform'; namespace: string; key: string; scope: 'instance' }): Promise<{
              perLanguage: Record<string, { previousBase?: unknown }>;
            } | null>;
          };
        }>()
        .translationCatalogue.entry({ surface: 'platform', namespace: WORDING_ID, key: 'order.shipped', scope: 'instance' });
      expect(entry?.perLanguage['en']?.previousBase).toEqual({ other: 'Order {number} was shipped' });
    } finally {
      await composed.close();
    }
  }, 60_000);

  it("moves an operator's override along the module's renames.json (FR-071)", async () => {
    const composed = await compose();
    try {
      expect(await renameKeys()).toEqual(['old.title']);
      actions.length = 0;
      renamePath = RENAME_V2;
      const { code } = await runCliReload(composed);
      expect(code).toBe(0);
      expect(await renameKeys()).toEqual(['order.title']);
      expect(actions).toEqual(['i18n.translation_override.renamed']);
    } finally {
      await composed.close();
    }
  }, 60_000);

  it('tells every process to drop its translation snapshots', async () => {
    const composed = await compose();
    try {
      const store = composed.cradle<{ translationSnapshotStore: { publishReset(): Promise<void> } }>().translationSnapshotStore;
      const publishReset = vi.spyOn(store, 'publishReset');
      const { code, out } = await runCliReload(composed);
      expect(code).toBe(0);
      expect(out.at(-1)).toMatch(/^\[i18n reload\] done — installed=\d+ skipped=\d+ failed=0$/);
      expect(publishReset).toHaveBeenCalled();
    } finally {
      await composed.close();
    }
  }, 60_000);
});
