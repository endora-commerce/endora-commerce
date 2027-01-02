import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ModuleAction } from '../../helpers/package-entities.js';
import { dirname } from 'node:path';
import { MikroORM, type EntityManager } from '@mikro-orm/postgresql';
import mikroOrmConfig from '../../../src/db/mikro-orm.config.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { I18nService } from '@endora-commerce/mod-i18n/backend';
import { TranslationBundle } from '../../helpers/package-entities.js';
import { AdminActionsReconciler } from '../../../../packages/modules/admin_actions/src/backend/services/admin-actions-reconciler.js';
import { AdminActionsService } from '../../../../packages/modules/admin_actions/src/backend/services/admin-actions-service.js';
import type { PermissionService } from '../../../../packages/modules/admin_roles/src/backend/services/permission-service.js';
import { manifest as catalogManifest } from '../../../../packages/modules/catalog/src/manifest.js';
import { manifest as importExportManifest } from '../../../../packages/modules/import_export/src/manifest.js';
import { manifest as inventoryManifest } from '../../../../packages/modules/inventory/src/manifest.js';
import { manifest as quoteRequestsManifest } from '../../../../packages/modules/quote_requests/src/manifest.js';
import { manifest as cmsManifest } from '../../../../packages/modules/cms/src/manifest.js';
import { manifest as blogManifest } from '../../../../packages/modules/blog/src/manifest.js';
import { manifest as megamenuManifest } from '@endora-commerce/mod-megamenu';
import { manifest as salesChannelsManifest } from '../../../../packages/modules/sales_channels/src/manifest.js';
import { manifest as settingsManifest } from '../../../../packages/modules/settings/src/manifest.js';

/**
 * End-to-end integration test that wires the REAL I18nService into the
 * AdminActionsService and asserts every seeded action's labelKey
 * resolves to an actual translated string in BOTH supported languages
 * — never the raw-key placeholder. Exists specifically to catch the
 * "labelKey carries an unwanted module prefix" failure mode where the
 * resolver looks up `bundles[moduleId][key]` and misses because the
 * key was stored with the module prefixed onto it.
 *
 * The bundle filesystem is the source of truth: each module's
 * `i18n/{lang}.json` is loaded into `translation_bundles` via the real
 * I18nService, then the AdminActionsService translates each manifest's
 * label/description keys.
 */

/**
 * A module's own directory, the way the platform answers it.
 *
 * This was `resolve(HERE, '../../../src/modules', id)` — the convention
 * `manifest-locations.ts` exists to replace. It gave a confident wrong answer
 * the day `blog` became a workspace package (feature 080, T040b):
 * `installBundlesForModule` was handed a directory that does not exist, the
 * loader read that as *"this module ships no translatable strings"*, and every
 * one of `blog`'s palette labels came back as its raw key — which is precisely
 * the failure this file was written to catch, arriving through the test's own
 * path derivation instead of through the resolver.
 *
 * `dirname(entry.filePath)` is what the `_i18n` boot reconciler joins
 * `bundlesDir` to, so this seeds from the same place production reads.
 */
function moduleDirectoryOf(moduleId: string): string {
  const entry = REGISTERED_MANIFESTS.find((candidate) => candidate.manifest.id === moduleId);
  if (entry === undefined) {
    throw new Error(`[i18n-resolution] '${moduleId}' is not a registered module`);
  }
  return dirname(entry.filePath);
}

interface SeededModule {
  id: string;
  manifest: typeof catalogManifest;
}

const SEEDED: ReadonlyArray<SeededModule> = [
  { id: 'catalog', manifest: catalogManifest },
  { id: 'import_export', manifest: importExportManifest },
  { id: 'inventory', manifest: inventoryManifest },
  { id: 'quote_requests', manifest: quoteRequestsManifest },
  { id: 'cms', manifest: cmsManifest },
  { id: 'blog', manifest: blogManifest },
  { id: 'megamenu', manifest: megamenuManifest },
  { id: 'sales_channels', manifest: salesChannelsManifest },
  { id: 'settings', manifest: settingsManifest },
];

const MODULE_IDS = SEEDED.map((m) => m.id);

/**
 * Every `(moduleId, actionId)` pair the seeded manifests declare, sorted.
 *
 * The two cases below asserted `visible.length` against a literal `10` — a count
 * of a derived fact, copied into this file, which the manifests moved past the
 * day `catalog` gained three palette entries (feature 091's batch 15) and
 * `sales_channels` a second one. It is 14 today and will be something else
 * tomorrow, and the literal answered "how many were there when this was
 * written" rather than "did every declared action come back".
 *
 * The pairs rather than the count, because that is what the guard is for: the
 * count exists so an empty list cannot pass the placeholder sweep vacuously,
 * and comparing the pairs says the same thing while also naming an action that
 * went missing.
 */
const DECLARED_PAIRS = SEEDED.flatMap((m) =>
  (m.manifest.actions ?? []).map((action) => `${m.id}:${action.id}`),
).sort();

describe('admin_actions i18n resolution (integration, real I18nService)', () => {
  let orm: MikroORM;
  let em: EntityManager;

  beforeAll(async () => {
    orm = await MikroORM.init(await mikroOrmConfig());
    em = orm.em.fork() as EntityManager;
    await cleanup(em);
    await seedRegistrations(em);
    await seedActions(em);
    await seedBundles(em);
  }, 60_000);

  afterAll(async () => {
    await cleanup(em);
    await orm.close(true);
  });

  /**
   * `reach` is the reader's customer reach (issue #3964): a seeded action with
   * `audience: 'all-customers'` (inventory's `stock-settlement`) is served only
   * to an administrator whose reach is `kind: 'all'`, so the cases that walk
   * every declared action pass it, as `composition.ts` derives it from
   * `orgConstraintFor()`.
   */
  function buildService(reach?: { kind: 'all' | 'some' }): AdminActionsService {
    const i18nService = new I18nService({ em: () => em });
    const permStub: Pick<PermissionService, 'listPermissions'> = {
      listPermissions: async (): Promise<string[]> => ['*'],
    };
    return new AdminActionsService({
      em: () => em,
      i18nService,
      permissionService: permStub as PermissionService,
      ...(reach === undefined ? {} : { seesEveryCustomer: (): boolean => reach.kind === 'all' }),
    });
  }

  for (const language of ['en', 'pl'] as const) {
    it(`every seeded action resolves to a non-placeholder label in ${language}`, async () => {
      const service = buildService({ kind: 'all' });
      const result = await service.listVisibleForOperator({
        language,
        adminUserId: 'admin',
      });
      const visible = result.actions.filter((a) => MODULE_IDS.includes(a.moduleId));
      expect(visible.map((a) => `${a.moduleId}:${a.actionId}`).sort()).toEqual(DECLARED_PAIRS);
      for (const action of visible) {
        // The placeholder shape returned by the resolver when a key is
        // missing is `${moduleId}.${key}`. Asserting the label is NOT
        // any string of that shape catches the prefix-mismatch bug
        // exhaustively.
        expect(
          action.label,
          `${action.moduleId}/${action.actionId} label is the raw-key placeholder in ${language}: ${action.label}`,
        ).not.toMatch(/^[a-z_]+\.actions\./);
        expect(action.label.length).toBeGreaterThan(0);
      }
    });

    it(`every seeded action with a descriptionKey resolves to a non-placeholder description in ${language}`, async () => {
      const service = buildService({ kind: 'all' });
      const result = await service.listVisibleForOperator({
        language,
        adminUserId: 'admin',
      });
      const visible = result.actions.filter((a) => MODULE_IDS.includes(a.moduleId));
      for (const action of visible) {
        if (action.description == null) continue;
        expect(
          action.description,
          `${action.moduleId}/${action.actionId} description is the raw-key placeholder in ${language}: ${action.description}`,
        ).not.toMatch(/^[a-z_]+\.actions\./);
        expect(action.description.length).toBeGreaterThan(0);
      }
    });
  }

  it('Polish operators see Polish labels (sample: catalog/new-product)', async () => {
    const service = buildService();
    const result = await service.listVisibleForOperator({
      language: 'pl',
      adminUserId: 'admin',
    });
    const newProduct = result.actions.find(
      (a) => a.moduleId === 'catalog' && a.actionId === 'new-product',
    );
    expect(newProduct?.label).toBe('Nowy produkt');
  });

  it('English operators see English labels (sample: catalog/new-product)', async () => {
    const service = buildService();
    const result = await service.listVisibleForOperator({
      language: 'en',
      adminUserId: 'admin',
    });
    const newProduct = result.actions.find(
      (a) => a.moduleId === 'catalog' && a.actionId === 'new-product',
    );
    expect(newProduct?.label).toBe('New product');
  });
});

async function seedRegistrations(em: EntityManager): Promise<void> {
  const now = new Date();
  for (const moduleId of MODULE_IDS) {
    await em.execute(
      `insert into "module_registrations" ("module_id", "state", "version", "installed_at", "last_state_change_at")
       values (?, 'installed', '1.0.0', ?, ?)
       on conflict ("module_id") do update
         set "state" = 'installed', "last_state_change_at" = excluded."last_state_change_at"`,
      [moduleId, now, now],
    );
  }
}

async function seedActions(em: EntityManager): Promise<void> {
  const reconciler = new AdminActionsReconciler({ em: () => em });
  for (const m of SEEDED) {
    await reconciler.installForModule({
      moduleId: m.id,
      actions: m.manifest.actions ?? [],
    });
  }
}

async function seedBundles(em: EntityManager): Promise<void> {
  const i18nService = new I18nService({ em: () => em });
  for (const m of SEEDED) {
    await i18nService.installBundlesForModule(m.id, moduleDirectoryOf(m.id), 'i18n');
  }
}

async function cleanup(em: EntityManager): Promise<void> {
  for (const moduleId of MODULE_IDS) {
    await em.nativeDelete(ModuleAction, { moduleId });
    await em.nativeDelete(TranslationBundle, { moduleId });
  }
}
