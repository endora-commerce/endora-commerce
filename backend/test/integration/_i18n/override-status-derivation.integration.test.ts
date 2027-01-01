import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MikroORM, type EntityManager } from '@mikro-orm/postgresql';
import { Redis } from 'ioredis';
import { registryCache } from '@endora-commerce/platform/composition';
import { I18nService, OverrideStatusDeriver } from '@endora-commerce/mod-i18n/backend';
import mikroOrmConfig from '../../../src/db/mikro-orm.config.js';
import {
  composeI18n,
  deleteOverrides,
  insertOverride,
  redisReady,
  type I18nManifestEntryFixture,
} from '../../helpers/i18n-override-composition.js';

/**
 * Spec 206, T015 (FR-040, FR-041, FR-042, research R6) — status derivation
 * against real `translation_bundles` and `translation_overrides` rows.
 *
 * Every override records the sha256 of what it inherited when it was saved.
 * After anything that can move that text the status column is re-derived and
 * **written** (one `update … where id = any(?)` per status, system actor):
 *
 *   - after a bundle change — the boot reconcile, the composed module's
 *     one-module reconcile (`adminI18nReconciler.install`) and `i18n:reload`
 *     (`reloadAll`). `module:install` is not one of them: its lifecycle
 *     participant refreshes the bundles only, and the statuses follow at the
 *     next boot or `i18n:reload` (spec 206 FR-041, amended — issue #2483);
 *   - after an instance override write, for the channel overrides beneath it
 *     (`OverrideStatusDeriver.run({ namespace, key, language })`, which WP-3's
 *     Commands call after commit);
 *   - a channel that no longer exists → `orphaned`.
 *
 * The fixture module ships two versions of its bundles:
 *
 *   | key            | v1 → v2                                   | override saved against v1 | expected        |
 *   | order.title    | unchanged                                 | "Zlecenie"                | current         |
 *   | order.shipped  | reworded, same placeholder                | "… {number}"              | base_changed    |
 *   | order.greeting | `{name}` → `{firstName}`                  | "Cześć, {name}"           | incompatible    |
 *   | order.lines    | plural group → plain message              | plural forms              | incompatible    |
 *   | order.terms    | removed                                   | "Zobacz <link>…</link>"   | orphaned        |
 *
 * `OverrideStatusDeriver` is built directly in the first block, over
 * `{ em, channelExists }`; the second block drives the same derivation through
 * the composed module's own reconcile paths.
 */

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(here, '../../fixtures/_i18n_overrides');
const V1 = join(FIXTURES, 'wording_module');
const V2 = join(FIXTURES, 'wording_module_v2');
const MODULE_ID = 'i18n_ovr_status';
const CH_LIVE = '6a7e0f4e-6c39-4d63-9b8c-2f0e7b1a0011';
const CH_GONE = '6a7e0f4e-6c39-4d63-9b8c-2f0e7b1a0012';

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
/** `baseHashOf` for a plural group — canonical JSON, forms sorted by category. */
const hashForms = (forms: Record<string, string>): string =>
  sha256(JSON.stringify(Object.fromEntries(Object.entries(forms).sort(([a], [b]) => a.localeCompare(b)))));

let orm: MikroORM;

const em = (): EntityManager => orm.em.fork() as EntityManager;

async function statuses(): Promise<Record<string, string>> {
  const rows = (await em().execute(
    `select "key", "language", coalesce("sales_channel_id"::text, 'instance') as "scope", "status" ` +
      `from "translation_overrides" where "namespace" = ?`,
    [MODULE_ID],
  )) as Array<{ key: string; language: string; scope: string; status: string }>;
  return Object.fromEntries(
    rows.map((row) => [`${row.key}|${row.language}|${row.scope === 'instance' ? 'instance' : row.scope}`, row.status]),
  );
}

async function installBundles(modulePath: string): Promise<void> {
  await new I18nService({ em }).installBundlesForModule(MODULE_ID, modulePath, 'i18n', em());
}

/** Every override of the table above, saved against v1. */
async function seedOverridesAgainstV1(): Promise<void> {
  const e = em();
  await insertOverride(e, {
    namespace: MODULE_ID,
    key: 'order.title',
    language: 'pl',
    forms: { other: 'Zlecenie' },
    baseHash: sha256('Zamówienie'),
  });
  await insertOverride(e, {
    namespace: MODULE_ID,
    key: 'order.shipped',
    language: 'pl',
    forms: { other: 'Wysłaliśmy zamówienie {number}' },
    baseHash: sha256('Zamówienie {number} zostało wysłane'),
  });
  await insertOverride(e, {
    namespace: MODULE_ID,
    key: 'order.greeting',
    language: 'pl',
    forms: { other: 'Cześć, {name}' },
    baseHash: sha256('Dzień dobry, {name}'),
  });
  await insertOverride(e, {
    namespace: MODULE_ID,
    key: 'order.lines',
    language: 'pl',
    shape: 'plural',
    forms: { one: '{count} rzecz', few: '{count} rzeczy', many: '{count} rzeczy', other: '{count} rzeczy' },
    baseHash: hashForms({
      one: '{count} pozycja',
      few: '{count} pozycje',
      many: '{count} pozycji',
      other: '{count} pozycji',
    }),
  });
  await insertOverride(e, {
    namespace: MODULE_ID,
    key: 'order.terms',
    language: 'pl',
    forms: { other: 'Zobacz <link>regulamin</link>' },
    baseHash: sha256('Przeczytaj <link>regulamin</link>'),
  });
  // A language no module ships: its fingerprint is the English text.
  await insertOverride(e, {
    namespace: MODULE_ID,
    key: 'order.shipped',
    language: 'de',
    forms: { other: 'Bestellung {number} wurde versandt' },
    baseHash: sha256('Order {number} was shipped'),
  });
  // Channel overrides inherit the effective instance text ("Zlecenie").
  for (const salesChannelId of [CH_LIVE, CH_GONE]) {
    await insertOverride(e, {
      namespace: MODULE_ID,
      key: 'order.title',
      language: 'pl',
      salesChannelId,
      forms: { other: `Zlecenie ${salesChannelId === CH_LIVE ? 'live' : 'gone'}` },
      baseHash: sha256('Zlecenie'),
    });
  }
}

const channelExists = async (ids: readonly string[]): Promise<ReadonlySet<string>> =>
  new Set(ids.filter((id) => id === CH_LIVE));

beforeAll(async () => {
  registryCache.__setEnabledForTesting(['_i18n', MODULE_ID]);
  orm = await MikroORM.init(await mikroOrmConfig());
}, 60_000);

beforeEach(async () => {
  await deleteOverrides(em(), [MODULE_ID]);
  await em().execute(`delete from "translation_bundles" where "module_id" = ?`, [MODULE_ID]);
  await installBundles(V1);
  await seedOverridesAgainstV1();
});

afterAll(async () => {
  await deleteOverrides(em(), [MODULE_ID]).catch(() => undefined);
  await em().execute(`delete from "translation_bundles" where "module_id" = ?`, [MODULE_ID]).catch(() => undefined);
  await orm?.close(true);
});

describe('OverrideStatusDeriver.run — the four statuses, written to the table (R6)', () => {
  it('finds every override current against the bundles it was saved against — except a deleted channel', async () => {
    await new OverrideStatusDeriver({ em, channelExists }).run();
    expect(await statuses()).toEqual({
      'order.title|pl|instance': 'current',
      'order.shipped|pl|instance': 'current',
      'order.greeting|pl|instance': 'current',
      'order.lines|pl|instance': 'current',
      'order.terms|pl|instance': 'current',
      'order.shipped|de|instance': 'current',
      [`order.title|pl|${CH_LIVE}`]: 'current',
      [`order.title|pl|${CH_GONE}`]: 'orphaned',
    });
  });

  it('classifies every override after the module upgrade to v2', async () => {
    await installBundles(V2);
    await new OverrideStatusDeriver({ em, channelExists }).run();
    expect(await statuses()).toEqual({
      'order.title|pl|instance': 'current',
      'order.shipped|pl|instance': 'base_changed',
      'order.greeting|pl|instance': 'incompatible',
      'order.lines|pl|instance': 'incompatible',
      'order.terms|pl|instance': 'orphaned',
      'order.shipped|de|instance': 'base_changed',
      [`order.title|pl|${CH_LIVE}`]: 'current',
      [`order.title|pl|${CH_GONE}`]: 'orphaned',
    });
  });

  it('returns a status back to current when the inherited text returns (e.g. a module downgrade)', async () => {
    const deriver = new OverrideStatusDeriver({ em, channelExists });
    await installBundles(V2);
    await deriver.run();
    await installBundles(V1);
    await deriver.run();
    expect((await statuses())['order.shipped|pl|instance']).toBe('current');
    expect((await statuses())['order.greeting|pl|instance']).toBe('current');
  });

  it('re-derives the channel overrides beneath an instance write', async () => {
    const deriver = new OverrideStatusDeriver({ em, channelExists });
    await deriver.run();
    // What a WP-3 `.set` Command does to the instance row, then the call it makes after commit.
    await em().execute(
      `update "translation_overrides" set "forms" = ?::jsonb, "revision" = "revision" + 1, "updated_at" = now() ` +
        `where "namespace" = ? and "key" = 'order.title' and "language" = 'pl' and "sales_channel_id" is null`,
      [JSON.stringify({ other: 'Zlecenie nowe' }), MODULE_ID],
    );
    await deriver.run({ namespace: MODULE_ID, key: 'order.title', language: 'pl' });
    const after = await statuses();
    expect(after[`order.title|pl|${CH_LIVE}`]).toBe('base_changed');
    // A scoped run touches only that key.
    expect(after['order.shipped|pl|instance']).toBe('current');
  });

  // Review of #2448 — the run reads unlocked, then writes. A channel row saved
  // in between (a `.set` Command, which writes status `current` and moves the
  // revision) must not be stamped with the status the run derived from its old
  // base: each write is a compare-and-set on the revision it read.
  it('does not stamp a status over a row saved while the run was deriving it', async () => {
    await new OverrideStatusDeriver({ em, channelExists }).run();
    await em().execute(
      `update "translation_overrides" set "forms" = ?::jsonb, "revision" = "revision" + 1, "updated_at" = now() ` +
        `where "namespace" = ? and "key" = 'order.title' and "language" = 'pl' and "sales_channel_id" is null`,
      [JSON.stringify({ other: 'Zlecenie nowe' }), MODULE_ID],
    );
    const racing = new OverrideStatusDeriver({
      em,
      // Called between the run's read and its write: the operator saves the
      // channel row over the new instance text meanwhile.
      channelExists: async (ids) => {
        await em().execute(
          `update "translation_overrides" set "revision" = "revision" + 1, "status" = 'current' ` +
            `where "namespace" = ? and "key" = 'order.title' and "language" = 'pl' and "sales_channel_id" = ?`,
          [MODULE_ID, CH_LIVE],
        );
        return channelExists(ids);
      },
    });
    const result = await racing.run({ namespace: MODULE_ID, key: 'order.title', language: 'pl' });
    expect((await statuses())[`order.title|pl|${CH_LIVE}`]).toBe('current');
    expect(result.changed.base_changed ?? 0).toBe(0);
  });

  it('never deletes an override, whatever its status', async () => {
    await installBundles(V2);
    await new OverrideStatusDeriver({ em, channelExists }).run();
    expect(Object.keys(await statuses())).toHaveLength(8);
  });
});

describe('the composed module re-derives after every bundle change (FR-041)', () => {
  const connections: Redis[] = [];
  let modulePath = V1;

  const manifests = (): readonly I18nManifestEntryFixture[] => [
    { manifest: { id: MODULE_ID, i18n: { bundlesDir: 'i18n' } }, filePath: join(modulePath, 'manifest.ts'), origin: 'core' },
  ];

  async function compose(): Promise<Awaited<ReturnType<typeof composeI18n>>> {
    const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
    const publisher = new Redis(redisUrl, { maxRetriesPerRequest: null });
    const subscriber = new Redis(redisUrl, { maxRetriesPerRequest: null });
    connections.push(publisher, subscriber);
    await Promise.all([redisReady(publisher), redisReady(subscriber)]);
    return composeI18n({ em, redis: publisher, redisSubscriber: subscriber, manifests });
  }

  interface ReconcilerCradle {
    readonly adminI18nReconciler: {
      install(args: { moduleId: string; modulePath: string; bundlesDir: string }): Promise<unknown>;
      reloadAll(): Promise<unknown>;
    };
  }

  afterAll(() => {
    for (const connection of connections) connection.disconnect();
  });

  it('after the boot reconcile', async () => {
    modulePath = V2;
    const composed = await compose();
    try {
      const after = await statuses();
      expect(after['order.shipped|pl|instance']).toBe('base_changed');
      expect(after['order.terms|pl|instance']).toBe('orphaned');
    } finally {
      await composed.close();
    }
  }, 60_000);

  it('after i18n:reload', async () => {
    modulePath = V1;
    const composed = await compose();
    try {
      expect((await statuses())['order.shipped|pl|instance']).toBe('current');
      modulePath = V2;
      await composed.cradle<ReconcilerCradle>().adminI18nReconciler.reloadAll();
      expect((await statuses())['order.greeting|pl|instance']).toBe('incompatible');
    } finally {
      await composed.close();
    }
  }, 60_000);

  it('after adminI18nReconciler.install of one module', async () => {
    modulePath = V1;
    const composed = await compose();
    try {
      await composed
        .cradle<ReconcilerCradle>()
        .adminI18nReconciler.install({ moduleId: MODULE_ID, modulePath: V2, bundlesDir: 'i18n' });
      expect((await statuses())['order.lines|pl|instance']).toBe('incompatible');
    } finally {
      await composed.close();
    }
  }, 60_000);
});
