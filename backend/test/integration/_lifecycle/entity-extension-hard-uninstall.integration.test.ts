import { Redis } from 'ioredis';
import type { EntityManager } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defineModuleManifest } from '@endora-commerce/contracts';
import { AuditLogService, ModuleRegistration } from '@endora-commerce/platform/composition';
import {
  ENTITY_EXTENSION_HOSTS,
  EntityExtensionDriftError,
  activeEntityExtensionContext,
  migrateUpVerified,
  verifyEntityExtensions,
  type EntityExtensionReport,
} from '@endora-commerce/platform/db';
import {
  ModuleDepGraph,
  ModuleLifecycleOrchestrator,
  type LoadedManifestRegistry,
} from '@endora-commerce/platform/lifecycle';

import { manifest as acmeLinksManifest } from '../../fixtures/installed-packages/mod-acme-links/lib/manifest.js';
import { openAcmeLinksInstance, type AcmeLinksInstance } from '../../helpers/acme-links-instance.js';

/**
 * Issue #1982 — the side-table verifier skips a hard-uninstalled package
 * (`specs/187-side-table-extensions/` FR-062).
 *
 * The fixture package `mod-acme-links` declares two side tables. A hard
 * uninstall runs its `down()`, which drops both, and deletes its registration
 * row — while the package is still discovered, so its declaration still
 * resolves. The next boot's verifier must accept that, not refuse it with
 * `table-missing`. A soft uninstall keeps the row and the tables, and is judged
 * as before: a table lost under it is still refused. And a package that is
 * merely not installed yet — no row, nothing applied — is still held to P2 – P4
 * at `migrate` (#2056 review): only `table-missing` is ever exempt.
 */
const MODULE_ID = 'acme_links';
const INIT = 'Migration20261201T100000AcmeLinksInit';
const ORG_REFS = 'acme_links_organization_refs';
const ORDER_NOTES = 'acme_links_order_notes';

let instance: AcmeLinksInstance;
let redis: Redis;
let orchestrator: ModuleLifecycleOrchestrator;

const em = (): EntityManager => instance.orm.em.fork();

/** The read-only call `composeApp` makes at boot. */
function boot(): Promise<EntityExtensionReport> {
  return verifyEntityExtensions(
    (sql, params = []) => em().getConnection().execute(sql, params, 'all') as Promise<Record<string, unknown>[]>,
    activeEntityExtensionContext(),
    () => {},
  );
}

async function tablesPresent(): Promise<{ refs: string | null; notes: string | null }> {
  const [present] = await instance.query<{ refs: string | null; notes: string | null }>(
    `select to_regclass($1)::text as refs, to_regclass($2)::text as notes`,
    [ORG_REFS, ORDER_NOTES],
  );
  return present!;
}

beforeAll(async () => {
  instance = await openAcmeLinksInstance();
  redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
  const manifest = defineModuleManifest(acmeLinksManifest as never);
  const registry: LoadedManifestRegistry = {
    modules: new Map([[MODULE_ID, { manifest, filePath: '<fixture mod-acme-links>' }]]) as never,
    graph: new ModuleDepGraph([manifest]),
    participants: [],
  };
  orchestrator = new ModuleLifecycleOrchestrator({
    orm: instance.orm,
    redis,
    em,
    auditLog: new AuditLogService(em),
    registry,
    migrationOwnership: instance.migrationOwnership,
  });
}, 180_000);

afterAll(async () => {
  redis?.disconnect();
  await instance?.dispose();
});

describe('a never-installed package at migrate (#2056 review)', () => {
  const RESTRICT = 'acme_links_restrict_probe';

  afterAll(async () => {
    await instance.query(`drop table if exists "${RESTRICT}"`);
  });

  it('refuses a present but restrict-keyed side table of a package with no row, and rolls the run back', async () => {
    expect(await em().findOne(ModuleRegistration, { moduleId: MODULE_ID })).toBeNull();
    await instance.query(
      `create table "${RESTRICT}" ("organization_id" uuid primary key references "organizations" ("id") on delete restrict)`,
    );
    const active = activeEntityExtensionContext();
    const error = await migrateUpVerified(instance.orm, undefined, () => {}, () => {}, {
      context: {
        ...active,
        extensions: [
          ...active.extensions,
          {
            moduleId: MODULE_ID,
            origin: 'package',
            declaration: { entity: 'organizations.Organization', table: RESTRICT },
            host: ENTITY_EXTENSION_HOSTS.get('organizations.Organization')!,
          },
        ],
      },
    }).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(EntityExtensionDriftError);
    expect((error as EntityExtensionDriftError).findings).toEqual([
      expect.objectContaining({ rule: 'foreign-key-not-cascade', moduleId: MODULE_ID, table: RESTRICT }),
    ]);
    const [recorded] = await instance.query<{ n: number }>(
      `select count(*)::int as n from mikro_orm_migrations where name = $1`,
      [INIT],
    );
    expect(recorded?.n).toBe(0);
    expect(await tablesPresent()).toEqual({ refs: null, notes: null });
  });
});

describe('the side-table verifier over a package that is uninstalled (issue #1982)', () => {
  beforeAll(async () => {
    // Installed: its migration applied and verified, its registration row written.
    await migrateUpVerified(instance.orm, undefined, () => {}, () => {});
    await instance.query(
      `insert into module_registrations ("module_id", "state", "version", "installed_at", "last_state_change_at")
       values ($1, 'installed', '1.0.0', now(), now())`,
      [MODULE_ID],
    );
  }, 180_000);

  it('a soft uninstall keeps the row and the tables, and a table lost under it is still refused', async () => {
    expect((await orchestrator.uninstall(MODULE_ID, { hard: false })).revertedMigrations).toEqual([]);
    expect((await em().findOne(ModuleRegistration, { moduleId: MODULE_ID }))?.state).toBe('uninstalled');
    expect(await tablesPresent()).toEqual({ refs: ORG_REFS, notes: ORDER_NOTES });

    await instance.query(`alter table "${ORDER_NOTES}" rename to "acme_links_order_notes_moved"`);
    try {
      const error = await boot().catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(EntityExtensionDriftError);
      expect((error as EntityExtensionDriftError).findings).toEqual([
        expect.objectContaining({ rule: 'table-missing', moduleId: MODULE_ID, table: ORDER_NOTES }),
      ]);
    } finally {
      await instance.query(`alter table "acme_links_order_notes_moved" rename to "${ORDER_NOTES}"`);
    }
    // Back to installed, for the hard uninstall below.
    await instance.query(`update module_registrations set "state" = 'installed' where "module_id" = $1`, [MODULE_ID]);
  });

  it('a hard uninstall reverts its migration, drops both side tables and deletes its row', async () => {
    expect((await orchestrator.uninstall(MODULE_ID, { hard: true })).revertedMigrations).toEqual([INIT]);
    expect(await tablesPresent()).toEqual({ refs: null, notes: null });
    expect(await em().findOne(ModuleRegistration, { moduleId: MODULE_ID })).toBeNull();
  });

  it('its declaration still resolves, because the package is still discovered', () => {
    expect(
      activeEntityExtensionContext()
        .extensions.filter((extension) => extension.moduleId === MODULE_ID)
        .map((extension) => extension.declaration.table)
        .sort(),
    ).toEqual([ORDER_NOTES, ORG_REFS]);
  });

  it('and the next boot passes: its table-missing is exempt, still listed, and every other side table is verified', async () => {
    const report = await boot();
    expect(report.findings).toEqual([]);
    expect(report.rows.map((row) => `${row.table}:${row.status}`).sort()).toEqual([
      `${ORDER_NOTES}:violation:table-missing`,
      `${ORG_REFS}:violation:table-missing`,
      'quote_request_account_policies:verified',
      'quote_request_customer_erasures:verified',
      'quote_request_org_policies:verified',
    ]);
  });
});
