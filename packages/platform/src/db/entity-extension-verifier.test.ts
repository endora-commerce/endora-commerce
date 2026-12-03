import { describe, expect, it } from 'vitest';
import { ENTITY_EXTENSION_HOSTS } from '../kernel/schema-extensions/extensible-hosts.js';
import type { ResolvedEntityExtension } from '../kernel/entity-extensions/declarations.js';
import type { EntityExtensionContext, EntityExtensionTableOwner } from '../kernel/entity-extensions/context.js';
import { EntityExtensionDriftError } from '../kernel/entity-extensions/errors.js';
import {
  ENTITY_EXTENSION_UNDECLARED_POLICY,
  inspectEntityExtensions,
  verifyEntityExtensions,
} from './entity-extension-verifier.js';

/**
 * `specs/187-side-table-extensions/contracts/verification-rules.md` §4 – §5
 * (FR-020 – FR-023, FR-030 – FR-031) — the physical rules over the rows of the
 * one catalog query, with the database stood in for by a function. The same
 * rules against PostgreSQL are `backend/test/integration/db/entity-extension-verifier.test.ts`.
 */

interface Row {
  table_name: string;
  pk_name: string;
  fk_name: string;
  host_table: string;
  on_delete: string;
  references_host_pk: boolean;
}

function row(table: string, host: string, overrides: Partial<Row> = {}): Row {
  return {
    table_name: table,
    pk_name: `${table}_pkey`,
    fk_name: `${table}_fk`,
    host_table: host,
    on_delete: 'c',
    references_host_pk: true,
    ...overrides,
  };
}

function extension(entity: string, table: string, moduleId = 'acme_links'): ResolvedEntityExtension {
  return { moduleId, origin: 'package', declaration: { entity, table }, host: ENTITY_EXTENSION_HOSTS.get(entity)! };
}

const owner = (moduleId: string | null, className: string, origin: EntityExtensionTableOwner['origin'] = 'package') => ({
  moduleId,
  origin: moduleId === null ? null : origin,
  className,
});

/**
 * `registered` is the module ids with a `module_registrations` row — only a
 * row's presence counts, never its state — and `applied` the migration names in
 * `mikro_orm_migrations`. `'all'` (the default) answers every asked id: an
 * installed, migrated package, which is what every test outside #1982's
 * describes.
 */
function fakeDatabase(
  rows: readonly Row[],
  existing: readonly string[] = [],
  registered: 'all' | readonly string[] = 'all',
  applied: 'all' | readonly string[] = 'all',
) {
  const statements: { sql: string; params: unknown[] }[] = [];
  const has = (set: 'all' | readonly string[], id: string): boolean => set === 'all' || set.includes(id);
  const exec = async (sql: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => {
    statements.push({ sql, params });
    if (sql.includes('pg_constraint')) return rows as unknown as Record<string, unknown>[];
    if (sql.includes('to_regclass')) return [{ present: existing.includes(String(params[0])) ? params[0] : null }];
    if (sql.includes('module_registrations')) {
      // `[...modules, ...migrations]`, in that order, as the verifier binds them.
      const split = params.length - migrationCount(sql);
      return [
        ...params.slice(0, split).map(String).filter((id) => has(registered, id)).map((name) => ({ kind: 'registered', name })),
        ...params.slice(split).map(String).filter((name) => has(applied, name)).map((name) => ({ kind: 'applied', name })),
      ];
    }
    throw new Error(`unexpected statement: ${sql}`);
  };
  return { exec, statements };
}

/** How many placeholders the statement's `mikro_orm_migrations` half binds. */
function migrationCount(sql: string): number {
  const half = sql.slice(sql.indexOf('mikro_orm_migrations'));
  return half.split('?').length - 1;
}

const declared = extension('organizations.Organization', 'acme_links_organization_refs');
const context = (
  extensions: readonly ResolvedEntityExtension[],
  tables: ReadonlyArray<readonly [string, EntityExtensionTableOwner]> = [],
): EntityExtensionContext => ({ extensions, tables: new Map(tables) });

describe('the policy constant (OR-8)', () => {
  it("is 'refuse' from 0.114.0, the release after the one that shipped the declaration — a reviewed change", () => {
    expect(ENTITY_EXTENSION_UNDECLARED_POLICY).toBe('refuse');
  });

  it('refuses an undeclared side table a composed module maps when no policy is injected (FR-031)', async () => {
    const db = fakeDatabase([row('legacy_order_flags', 'orders')]);
    const lines: string[] = [];
    const refusal = verifyEntityExtensions(
      db.exec,
      context([], [['legacy_order_flags', owner('legacy_flags', 'LegacyOrderFlag', 'overlay')]]),
      (line) => lines.push(line),
    );
    await expect(refusal).rejects.toBeInstanceOf(EntityExtensionDriftError);
    await expect(refusal).rejects.toMatchObject({
      findings: [
        expect.objectContaining({
          rule: 'undeclared-entity-extension',
          moduleId: 'legacy_flags',
          table: 'legacy_order_flags',
          host: 'orders.Order',
          detail: expect.stringContaining("add extends: [{ entity: 'orders.Order', table: 'legacy_order_flags' }]"),
        }),
      ],
    });
    await expect(refusal).rejects.toMatchObject({
      findings: [expect.objectContaining({ detail: expect.not.stringContaining('from the next release') })],
    });
    expect(lines).toEqual([]);
  });

  it('still only warns about an unowned side table when no policy is injected', async () => {
    const db = fakeDatabase([row('legacy_order_flags', 'orders')]);
    const lines: string[] = [];
    const report = await verifyEntityExtensions(db.exec, context([]), (line) => lines.push(line));
    expect(report.findings).toEqual([]);
    expect(lines).toEqual([expect.stringContaining('unowned-entity-extension')]);
  });
});

describe('inspectEntityExtensions — the success path is one statement (FR-023)', () => {
  it('issues exactly one catalog query over the nine host tables, and nothing else, with nothing declared', async () => {
    const db = fakeDatabase([]);
    const report = await inspectEntityExtensions(db.exec, context([]));
    expect(report.queries).toBe(1);
    expect(db.statements).toHaveLength(1);
    expect(db.statements[0]!.params.slice().sort()).toEqual(
      [...ENTITY_EXTENSION_HOSTS.values()].map((host) => host.table).sort(),
    );
    expect(report.findings).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.rows).toEqual([]);
  });

  it('verifies a declared table in the same one statement, and lists it', async () => {
    const db = fakeDatabase([row('acme_links_organization_refs', 'organizations')]);
    const report = await inspectEntityExtensions(
      db.exec,
      context([declared], [['acme_links_organization_refs', owner('acme_links', 'AcmeLinksOrganizationRef')]]),
    );
    expect(db.statements).toHaveLength(1);
    expect(report.findings).toEqual([]);
    expect(report.rows).toEqual([
      {
        kind: 'entity-extension',
        moduleId: 'acme_links',
        origin: 'package',
        host: 'organizations.Organization',
        hostTable: 'organizations',
        table: 'acme_links_organization_refs',
        constraint: 'acme_links_organization_refs_fk',
        status: 'verified',
      },
    ]);
  });
});

describe('P1 – P4 — a declared table the database does not carry as declared', () => {
  it('P1 table-missing, disambiguated by to_regclass on the failure path only', async () => {
    const db = fakeDatabase([]);
    const report = await inspectEntityExtensions(db.exec, context([declared]));
    expect(report.findings).toEqual([
      expect.objectContaining({ rule: 'table-missing', moduleId: 'acme_links', table: 'acme_links_organization_refs' }),
    ]);
    expect(report.findings[0]!.detail).toContain('migrate up');
    expect(report.queries).toBe(2);
  });

  it('P2 foreign-key-missing when the table exists with no foreign key equal to its primary key', async () => {
    const db = fakeDatabase([], ['acme_links_organization_refs']);
    const report = await inspectEntityExtensions(db.exec, context([declared]));
    expect(report.findings.map((finding) => finding.rule)).toEqual(['foreign-key-missing']);
    expect(report.rows[0]?.status).toBe('violation:foreign-key-missing');
  });

  it('P3 foreign-key-missing when the key references another host, saying which', async () => {
    const db = fakeDatabase([row('acme_links_organization_refs', 'orders')]);
    const [finding] = (await inspectEntityExtensions(db.exec, context([declared]))).findings;
    expect(finding?.rule).toBe('foreign-key-missing');
    expect(finding?.detail).toContain('"orders"');
    expect(finding?.detail).toContain('"organizations"');
  });

  it('P3 foreign-key-missing when the key references a column other than the host primary key', async () => {
    const db = fakeDatabase([row('acme_links_organization_refs', 'organizations', { references_host_pk: false })]);
    const [finding] = (await inspectEntityExtensions(db.exec, context([declared]))).findings;
    expect(finding?.rule).toBe('foreign-key-missing');
    expect(finding?.detail).toContain('not its primary key');
  });

  it('P4 foreign-key-not-cascade, naming the delete action', async () => {
    const db = fakeDatabase([row('acme_links_organization_refs', 'organizations', { on_delete: 'r' })]);
    const [finding] = (await inspectEntityExtensions(db.exec, context([declared]))).findings;
    expect(finding?.rule).toBe('foreign-key-not-cascade');
    expect(finding?.detail).toContain('on delete restrict');
    expect(finding?.detail).toContain('on delete cascade');
  });

  it('reports every finding of a run together, and throws them as one EntityExtensionDriftError', async () => {
    const orderNotes = extension('orders.Order', 'acme_links_order_notes');
    const db = fakeDatabase([row('acme_links_order_notes', 'orders', { on_delete: 'a' })]);
    const error = await verifyEntityExtensions(db.exec, context([declared, orderNotes]), () => {}).catch(
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(EntityExtensionDriftError);
    expect((error as EntityExtensionDriftError).findings.map((finding) => finding.rule).sort()).toEqual([
      'foreign-key-not-cascade',
      'table-missing',
    ]);
  });
});

describe('table-missing is exempt for a package whose schema is absent by design (issues #1982, #2056)', () => {
  // `uninstall --hard` ran the package's `down()`, which dropped its side
  // tables, and deleted its registration row; the package is still discovered,
  // so its declaration still resolves. The exemption needs both facts: no
  // registration row **and** none of its owned migrations recorded.
  const INIT = 'Migration20261201T100000AcmeLinksInit';
  const orderNotes = extension('orders.Order', 'acme_links_order_notes');
  const ownership = {
    migrationNamesFor: (moduleId: string) => (moduleId === 'acme_links' ? [INIT] : moduleId === 'acme_crm' ? [] : null),
    coveredModuleIds: new Set(['acme_links', 'acme_crm']),
  };
  const owned = (
    extensions: readonly ResolvedEntityExtension[],
    tables: ReadonlyArray<readonly [string, EntityExtensionTableOwner]> = [],
  ): EntityExtensionContext => ({ ...context(extensions, tables), ownership });

  it('accepts a missing table of a package with no row and no applied migration, still listing it', async () => {
    const db = fakeDatabase([], [], [], []);
    const report = await verifyEntityExtensions(db.exec, owned([declared, orderNotes]), () => {});
    expect(report.findings).toEqual([]);
    expect(report.rows.map((listed) => `${listed.table}:${listed.status}`)).toEqual([
      'acme_links_order_notes:violation:table-missing',
      'acme_links_organization_refs:violation:table-missing',
    ]);
    const lookups = db.statements.filter((statement) => statement.sql.includes('module_registrations'));
    expect(lookups).toHaveLength(1);
    expect(lookups[0]!.sql).toContain('mikro_orm_migrations');
  });

  it('refuses it when its migration is recorded — package added and migrated, never installed', async () => {
    const db = fakeDatabase([], [], [], [INIT]);
    await expect(verifyEntityExtensions(db.exec, owned([declared]), () => {})).rejects.toMatchObject({
      findings: [expect.objectContaining({ rule: 'table-missing', moduleId: 'acme_links' })],
    });
  });

  it('any registration row is judged, whatever its state (soft uninstall and off are non-destructive)', async () => {
    const db = fakeDatabase([], [], ['acme_links'], []);
    await expect(verifyEntityExtensions(db.exec, owned([declared]), () => {})).rejects.toMatchObject({
      name: 'EntityExtensionDriftError',
      findings: [expect.objectContaining({ rule: 'table-missing', moduleId: 'acme_links' })],
    });
  });

  it('fails closed without the migration ownership, or with a module it owns no migration of', async () => {
    const unknown = fakeDatabase([], [], [], []);
    await expect(verifyEntityExtensions(unknown.exec, context([declared]), () => {})).rejects.toMatchObject({
      findings: [expect.objectContaining({ rule: 'table-missing' })],
    });
    expect(unknown.statements.some((statement) => statement.sql.includes('module_registrations'))).toBe(false);
    const none = fakeDatabase([], [], [], []);
    const crm = extension('organizations.Organization', 'acme_crm_org_flags', 'acme_crm');
    await expect(verifyEntityExtensions(none.exec, owned([crm]), () => {})).rejects.toMatchObject({
      findings: [expect.objectContaining({ rule: 'table-missing', moduleId: 'acme_crm' })],
    });
  });

  it.each([
    ['P2', [] as Row[], ['acme_links_order_notes'], 'foreign-key-missing'],
    ['P3', [row('acme_links_order_notes', 'organizations')], [], 'foreign-key-missing'],
    ['P4', [row('acme_links_order_notes', 'orders', { on_delete: 'r' })], [], 'foreign-key-not-cascade'],
  ] as const)('%s is still refused for a package with no row and no applied migration', async (_rule, rows, existing, rule) => {
    const db = fakeDatabase(rows, existing, [], []);
    await expect(verifyEntityExtensions(db.exec, owned([orderNotes]), () => {})).rejects.toMatchObject({
      findings: [expect.objectContaining({ rule, moduleId: 'acme_links', table: 'acme_links_order_notes' })],
    });
  });

  it('U1 is still refused under refuse for a package with no row', async () => {
    const db = fakeDatabase([row('acme_links_order_notes', 'orders')], [], [], []);
    await expect(
      verifyEntityExtensions(
        db.exec,
        owned([], [['acme_links_order_notes', owner('acme_links', 'AcmeLinksOrderNote')]]),
        () => {},
        { policy: 'refuse' },
      ),
    ).rejects.toMatchObject({ findings: [expect.objectContaining({ rule: 'undeclared-entity-extension' })] });
  });

  it.each(['core', 'overlay'] as const)('a %s module is never exempt — the boot converges it back to installed', async (origin) => {
    const db = fakeDatabase([], [], [], []);
    await expect(verifyEntityExtensions(db.exec, owned([{ ...declared, origin }]), () => {})).rejects.toMatchObject({
      findings: [expect.objectContaining({ rule: 'table-missing' })],
    });
    expect(db.statements.some((statement) => statement.sql.includes('module_registrations'))).toBe(false);
  });

  it('asks nothing of the registry on the success path (FR-023)', async () => {
    const db = fakeDatabase([row('acme_links_organization_refs', 'organizations')], [], [], []);
    await inspectEntityExtensions(db.exec, owned([declared]));
    expect(db.statements).toHaveLength(1);
  });
});

describe('U1 / U2 — a side table nobody declared (FR-030, FR-031)', () => {
  const undeclared = row('legacy_order_flags', 'orders');

  it('U1 under warn: one warn line naming the module, the table and the entry to add — not a refusal', async () => {
    const db = fakeDatabase([undeclared]);
    const lines: string[] = [];
    const report = await verifyEntityExtensions(
      db.exec,
      context([], [['legacy_order_flags', owner('legacy_flags', 'LegacyOrderFlag', 'overlay')]]),
      (line) => lines.push(line),
      { policy: 'warn' },
    );
    expect(report.findings).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('undeclared-entity-extension');
    expect(lines[0]).toContain('module "legacy_flags" (overlay)');
    expect(lines[0]).toContain('"legacy_order_flags"');
    expect(lines[0]).toContain("extends: [{ entity: 'orders.Order', table: 'legacy_order_flags' }]");
    expect(report.rows).toEqual([expect.objectContaining({ moduleId: 'legacy_flags', status: 'undeclared' })]);
  });

  it('U1 under refuse: a refusal', async () => {
    const db = fakeDatabase([undeclared]);
    await expect(
      verifyEntityExtensions(
        db.exec,
        context([], [['legacy_order_flags', owner('legacy_flags', 'LegacyOrderFlag')]]),
        () => {},
        { policy: 'refuse' },
      ),
    ).rejects.toMatchObject({
      name: 'EntityExtensionDriftError',
      findings: [expect.objectContaining({ rule: 'undeclared-entity-extension', moduleId: 'legacy_flags' })],
    });
  });

  it.each(['warn', 'refuse'] as const)('U2 under %s: a table no composed module maps is a warning only', async (policy) => {
    const db = fakeDatabase([undeclared]);
    const lines: string[] = [];
    const report = await verifyEntityExtensions(db.exec, context([]), (line) => lines.push(line), { policy });
    expect(report.findings).toEqual([]);
    expect(lines).toEqual([expect.stringContaining('unowned-entity-extension')]);
    expect(report.rows).toEqual([expect.objectContaining({ moduleId: null, origin: null, status: 'unowned' })]);
  });

  it("never reports a 1:1 table the host's own module keeps (ordinary ownership, E4)", async () => {
    const db = fakeDatabase([row('order_totals', 'orders')]);
    const lines: string[] = [];
    const report = await verifyEntityExtensions(
      db.exec,
      context([], [['order_totals', owner('orders', 'OrderTotal', 'core')]]),
      (line) => lines.push(line),
      { policy: 'refuse' },
    );
    expect(lines).toEqual([]);
    expect(report.rows).toEqual([]);
  });

  it('treats a run with no discovered table facts as unowned — it can warn, never refuse', async () => {
    const db = fakeDatabase([undeclared]);
    const report = await verifyEntityExtensions(db.exec, { extensions: [], tables: null }, () => {}, {
      policy: 'refuse',
    });
    expect(report.findings).toEqual([]);
    expect(report.rows[0]?.status).toBe('unowned');
  });
});
