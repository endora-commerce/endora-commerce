import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MikroORM, type EntityManager } from '@mikro-orm/postgresql';
import { Redis } from 'ioredis';
import type { LanguageRecord, TranslationBundleEntries } from '@endora-commerce/contracts';
import { registryCache } from '@endora-commerce/platform/composition';
import { inProcessCaches } from '@endora-commerce/platform/kernel';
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
 * Spec 206, T017 (FR-062, Principle XVII) and the presence half of T014
 * (FR-005) — overrides follow the presence of what they belong to.
 *
 *   - A module that is **off** keeps its override rows — untouched, still
 *     `current`, not `orphaned` (off is not uninstalled) — and they are not
 *     served for its keys: its readers get the shipped default, in
 *     `translate()` and in the admin bundle alike. Back on → applied again,
 *     with nothing re-entered.
 *   - An **overlay** module's override files (layer 3) apply only while that
 *     overlay is on; off → the layer is gone and the owner's bundle answers.
 *
 * Presence moves the way it does in production: the registry cache's two axes
 * change (here through its test seam) and the platform's module-state
 * notification drops every layer registered with
 * `invalidateOnModuleStateChange: true` (`inProcessCaches`, D-174) — the
 * registration `plan.md` § Cache design asks `_i18n` for.
 */

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(here, '../../fixtures/_i18n_overrides');
const MODULE_ID = 'i18n_ovr_offstate';
const OVERLAY_ID = 'i18n_ovr_wording_overlay';

const manifests = (): readonly I18nManifestEntryFixture[] => [
  {
    manifest: { id: MODULE_ID, i18n: { bundlesDir: 'i18n' } },
    filePath: join(FIXTURES, 'wording_module', 'manifest.ts'),
    origin: 'core',
  },
  {
    manifest: { id: OVERLAY_ID, i18n: { bundlesDir: 'i18n', overridesDir: 'overrides' } },
    filePath: join(FIXTURES, 'wording_overlay', 'manifest.ts'),
    origin: 'overlay',
  },
];

const activeLanguages = (): LanguageRecord[] => [
  {
    code: 'de-DE',
    label: 'German',
    nativeLabel: 'Deutsch',
    isRtl: false,
    fallbackCode: null,
    isDefault: false,
    isActive: true,
    sortOrder: 3,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
];

interface Cradle {
  readonly adminI18nService: {
    translate(moduleId: string, key: string, language: string, params?: Record<string, string | number>): Promise<string>;
    getMergedBundleForLanguage(language: string): Promise<{ bundles: Record<string, TranslationBundleEntries> }>;
  };
  readonly adminI18nReconciler: { reloadAll(): Promise<unknown> };
  readonly translationSnapshotStore: {
    publishChange(change: {
      surface: 'platform';
      namespace: string;
      language: string;
      salesChannelId: string | null;
      revision: number;
    }): Promise<void>;
  };
}

let orm: MikroORM;
let composed: ComposedI18n;
const connections: Redis[] = [];

async function setPresence(deactivated: readonly string[]): Promise<void> {
  registryCache.__setEnabledForTesting(['_i18n', MODULE_ID, OVERLAY_ID], { deactivated });
  await inProcessCaches.invalidateForModuleStateChange();
}

async function overrideRows(): Promise<Array<{ key: string; status: string; forms: Record<string, string> }>> {
  const em = orm.em.fork() as EntityManager;
  return (await em.execute(
    `select "key", "status", "forms" from "translation_overrides" where "namespace" = ? order by "key"`,
    [MODULE_ID],
  )) as Array<{ key: string; status: string; forms: Record<string, string> }>;
}

const svc = (): Cradle['adminI18nService'] => composed.cradle<Cradle>().adminI18nService;

beforeAll(async () => {
  registryCache.__setEnabledForTesting(['_i18n', MODULE_ID, OVERLAY_ID]);
  orm = await MikroORM.init(await mikroOrmConfig());
  const em = orm.em.fork() as EntityManager;
  await deleteOverrides(em, [MODULE_ID]);

  const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
  const publisher = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const subscriber = new Redis(redisUrl, { maxRetriesPerRequest: null });
  connections.push(publisher, subscriber);
  await Promise.all([redisReady(publisher), redisReady(subscriber)]);

  composed = await composeI18n({
    em: () => orm.em.fork() as EntityManager,
    redis: publisher,
    redisSubscriber: subscriber,
    manifests,
    activeLanguages,
  });

  await insertOverride(em, {
    namespace: MODULE_ID,
    key: 'order.greeting',
    language: 'pl',
    forms: { other: 'Cześć, {name}' },
    // Saved against what it inherits now, so a re-derivation finds it current
    // (`baseHashOf`, pinned in `override-status.test.ts`).
    baseHash: createHash('sha256').update('Dzień dobry, {name}', 'utf8').digest('hex'),
  });
  await composed.cradle<Cradle>().translationSnapshotStore.publishChange({
    surface: 'platform',
    namespace: MODULE_ID,
    language: 'pl',
    salesChannelId: null,
    revision: 0,
  });
}, 120_000);

afterAll(async () => {
  const em = orm.em.fork() as EntityManager;
  await deleteOverrides(em, [MODULE_ID]).catch(() => undefined);
  await em.execute(`delete from "translation_bundles" where "module_id" in (?, ?)`, [MODULE_ID, OVERLAY_ID]).catch(() => undefined);
  registryCache.__setEnabledForTesting(['_i18n']);
  await composed?.close();
  for (const connection of connections) connection.disconnect();
  await orm?.close(true);
});

describe('a module that is off keeps its overrides and does not serve them (FR-062)', () => {
  it('serves the instance override while the module is on — translate() and the admin bundle', async () => {
    await setPresence([]);
    expect(await svc().translate(MODULE_ID, 'order.greeting', 'pl', { name: 'Ada' })).toBe('Cześć, Ada');
    const merged = await svc().getMergedBundleForLanguage('pl');
    expect(merged.bundles[MODULE_ID]?.['order.greeting']).toBe('Cześć, {name}');
  });

  it('serves the shipped default while the module is off', async () => {
    await setPresence([MODULE_ID]);
    expect(await svc().translate(MODULE_ID, 'order.greeting', 'pl', { name: 'Ada' })).toBe('Dzień dobry, Ada');
    const merged = await svc().getMergedBundleForLanguage('pl');
    expect(merged.bundles[MODULE_ID]?.['order.greeting']).not.toBe('Cześć, {name}');
  });

  it('keeps the row while off — untouched and current, through a bundle reload', async () => {
    await setPresence([MODULE_ID]);
    await composed.cradle<Cradle>().adminI18nReconciler.reloadAll();
    expect(await overrideRows()).toEqual([
      { key: 'order.greeting', status: 'current', forms: { other: 'Cześć, {name}' } },
    ]);
  });

  it('applies the override again once the module is back on, with nothing re-entered', async () => {
    await setPresence([MODULE_ID]);
    expect(await svc().translate(MODULE_ID, 'order.greeting', 'pl', { name: 'Ada' })).toBe('Dzień dobry, Ada');
    await setPresence([]);
    expect(await svc().translate(MODULE_ID, 'order.greeting', 'pl', { name: 'Ada' })).toBe('Cześć, Ada');
  });
});

describe("an overlay's override files apply only while the overlay is on (FR-005, FR-062)", () => {
  it('lays the overlay file over the owner bundle (layer 3), also for a language no module ships', async () => {
    await setPresence([]);
    expect(await svc().translate(MODULE_ID, 'order.title', 'pl')).toBe('Zlecenie (overlay)');
    expect(await svc().translate(MODULE_ID, 'order.title', 'de')).toBe('Auftrag (overlay)');
    const merged = await svc().getMergedBundleForLanguage('pl');
    expect(merged.bundles[MODULE_ID]?.['order.title']).toBe('Zlecenie (overlay)');
  });

  it('keeps the overlay text out of the owner\'s translation_bundles row', async () => {
    const em = orm.em.fork() as EntityManager;
    const rows = (await em.execute(
      `select "entries" from "translation_bundles" where "module_id" = ? and "language_code" = 'pl'`,
      [MODULE_ID],
    )) as Array<{ entries: Record<string, string> }>;
    expect(rows[0]?.entries['order.title']).toBe('Zamówienie');
  });

  it('drops the layer when the overlay is switched off, and restores it when switched on', async () => {
    await setPresence([OVERLAY_ID]);
    expect(await svc().translate(MODULE_ID, 'order.title', 'pl')).toBe('Zamówienie');
    // The module's own instance override is unaffected by the overlay's state.
    expect(await svc().translate(MODULE_ID, 'order.greeting', 'pl', { name: 'Ada' })).toBe('Cześć, Ada');
    await setPresence([]);
    expect(await svc().translate(MODULE_ID, 'order.title', 'pl')).toBe('Zlecenie (overlay)');
  });
});
