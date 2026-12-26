import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  type OrganizationCommandPort,
  type OrganizationDetailsPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogEntry, SalesChannel, hashPassword, type EntityExtensionReads } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';

import { SET_ERP_KEY_ACTION, setErpKeyCommand } from '../../../src/apps/example/modules/example_erp_keys/hooks/fill-erp-key.js';
import {
  EXAMPLE_ERP_KEYS_ERROR_CODES,
  EXAMPLE_ERP_KEYS_HOST,
} from '../../../src/apps/example/modules/example_erp_keys/manifest.js';
import type { ExampleErpKeysPort } from '../../../src/apps/example/modules/example_erp_keys/ports.js';
import { runWithTenantContext, type TenantContext } from '../../../src/tenancy/tenant-context.js';
import { deploymentDatabase, type DeploymentDatabase } from '../../helpers/deployment-database.js';
import { expectModuleAbsent, withModuleOff } from '../../helpers/off-state.js';
import { AdminUser } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { uniqueNip } from '../../helpers/polish-tax-id.js';

/**
 * `example_erp_keys`, the reference overlay, through a composed server on the
 * deployment's own database (`specs/190-overlay-full-modules/` US8, FR-095,
 * T120, T123 C-4; `specs/conventions/module-activation.md` item 6).
 *
 * The module keeps one external ERP key per Organization in a side table it
 * declares on `organizations.Organization` (`specs/187-side-table-extensions/`).
 * A server-side caller — an ERP import — creates an Organization through
 * `organizationCommandPort.create` with `extensions.example_erp_keys.erpKey`;
 * the module's `beforeCommit` hook writes the side row inside that Command, so
 * a refused key rolls the whole create back. A reader asks
 * `organizationDetailsPort` for `include: ['extensions.example_erp_keys']`.
 *
 * As `overlay-notes-fixture-off-state.test.ts` sets out, the server runs on the
 * deployment's template (`deploymentDatabase`), selected in-process before the
 * server opens its ORM: the run's bare-core database has no such table.
 */
const DEPLOYMENT = 'example';
const MODULE_ID = 'example_erp_keys';
const KEYS = '/api/v1/admin/example-erp-keys/keys';
const ADMIN = { b2b_session: 'stub-admin-session' };
/** Seeded with `orders:read` only — no `example_erp_keys:read`. */
const RESTRICTED = { b2b_session: 'stub-restricted-admin-session' };
const INCLUDE = { include: ['extensions.example_erp_keys' as const] };
/** Off on the operator axis, and absent on the platform axis (`module-activation.md` item 6). */
const OFF_AXES = ['deactivated', 'platform-unavailable'] as const;

let database: DeploymentDatabase;
let h: BackendServerHandle;
let organizations: OrganizationCommandPort;
let details: OrganizationDetailsPort;
let channel: string;
const restore: Record<string, string | undefined> = {};
const stamp = Date.now().toString().slice(-8);

/** The organization with an ERP key, and one without. */
let keyed: string;
let unkeyed: string;
const KEY = `SAP-${stamp}`;

const taxId = (): string => `PL${uniqueNip()}`;
const asImport = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('test: ERP key import', fn);
const inOrganization = (organizationId: string): TenantContext => ({
  mode: 'single-org',
  organizationId,
  actor: { kind: 'admin', id: 'example-erp-keys-test' },
});

function input(name: string) {
  return {
    name,
    taxId: taxId(),
    registeredAddress: { street: 'ul. Magazynowa 4', city: 'Gdańsk', postalCode: '80-001', country: 'PL' },
    salesChannelIds: [channel] as [string],
    status: 'active' as const,
  };
}

async function refusal(promise: Promise<unknown>): Promise<{ statusCode: number; code: string }> {
  try {
    await promise;
  } catch (error) {
    const e = error as { statusCode?: number; code?: string };
    return { statusCode: e.statusCode ?? 0, code: e.code ?? String(error) };
  }
  throw new Error('expected a refusal');
}

const port = (): ExampleErpKeysPort => h.container.resolve<ExampleErpKeysPort>('exampleErpKeysPort');

async function paletteActions(cookies: Record<string, string>): Promise<string[]> {
  const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/admin-actions?language=en', cookies });
  expect(res.statusCode, res.body).toBe(200);
  const body = res.json() as { data: { data: { actionId: string; moduleId: string }[] } };
  return body.data.data.filter((action) => action.moduleId === MODULE_ID).map((action) => action.actionId);
}

beforeAll(async () => {
  database = await deploymentDatabase(DEPLOYMENT);
  for (const name of ['DEPLOYMENT', 'DATABASE_URL']) restore[name] = process.env[name];
  process.env['DEPLOYMENT'] = DEPLOYMENT;
  process.env['DATABASE_URL'] = database.url;
  h = await setupBackendServer({ deployment: DEPLOYMENT });
  organizations = h.container.resolve<OrganizationCommandPort>('organizationCommandPort');
  details = h.container.resolve<OrganizationDetailsPort>('organizationDetailsPort');
  channel = (await h.em().fork().findOneOrFail(SalesChannel, { code: 'default' })).id;

  keyed = (
    await asImport(() =>
      organizations.create(input(`ERP keyed ${stamp}`), { extensions: { [MODULE_ID]: { erpKey: ` ${KEY.toLowerCase()} ` } } }),
    )
  ).id;
  unkeyed = (await asImport(() => organizations.create(input(`ERP unkeyed ${stamp}`)))).id;
}, 180_000);

afterAll(async () => {
  if (h) await teardownBackendServer(h);
  for (const [name, value] of Object.entries(restore)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await database?.drop();
});

describe('example_erp_keys fills its side table from a hook on organization.create [integration]', () => {
  it('stored the normalised key inside the create, and named the field — never the value — in the core entry', async () => {
    expect(await asImport(() => port().keyOf(keyed))).toBe(KEY);
    const [entry] = await h.em().fork().find(AuditLogEntry, { action: 'organization.create', objectId: keyed });
    expect(entry?.stateAfter).toMatchObject({ extensions: { [MODULE_ID]: { changedFields: ['erpKey'] } } });
    expect(JSON.stringify(entry?.stateAfter)).not.toContain(KEY);
    // The module's own write is its own Command, with its own entry (Principle XIII).
    const own = await h.em().fork().find(AuditLogEntry, { action: 'example_erp_keys.key.set', objectId: keyed });
    expect(own.map((row) => row.stateAfter)).toEqual([{ changedFields: ['erpKey'] }]);
  });

  it('left a create without the extension untouched', async () => {
    expect(await asImport(() => port().keyOf(unkeyed))).toBeNull();
  });

  it('refuses a key another organization holds, case-insensitively, and the whole create rolls back', async () => {
    const duplicate = input(`ERP duplicate ${stamp}`);
    const answer = await refusal(
      asImport(() => organizations.create(duplicate, { extensions: { [MODULE_ID]: { erpKey: KEY.toLowerCase() } } })),
    );
    expect(answer).toEqual({ statusCode: 409, code: EXAMPLE_ERP_KEYS_ERROR_CODES.KEY_TAKEN });
    expect(await asImport(() => details.findByTaxId(duplicate.taxId))).toEqual([]);
  });

  it('refuses a malformed key with its own 422 before the Organization commits', async () => {
    const malformed = input(`ERP malformed ${stamp}`);
    const answer = await refusal(
      asImport(() => organizations.create(malformed, { extensions: { [MODULE_ID]: { erpKey: 'two words' } } })),
    );
    expect(answer).toEqual({ statusCode: 422, code: EXAMPLE_ERP_KEYS_ERROR_CODES.KEY_INVALID });
    expect(await asImport(() => details.findByTaxId(malformed.taxId))).toEqual([]);
  });
});

describe('the extension attribute, read through the organizations read port (T123 C-4)', () => {
  it('attaches the value under extensions.example_erp_keys when include names the module', async () => {
    const [withKey, withoutKey] = await asImport(() => details.findByIds([keyed, unkeyed], INCLUDE));
    const byId = new Map([withKey, withoutKey].map((record) => [record!.id, record!]));
    expect(byId.get(keyed)?.extensions).toEqual({ [MODULE_ID]: { erpKey: KEY } });
    expect(byId.get(unkeyed)?.extensions).toEqual({ [MODULE_ID]: null });
  });

  it('answers exactly as core does without include', async () => {
    const record = await asImport(() => details.findById(keyed));
    expect(record).not.toBeNull();
    expect(record).not.toHaveProperty('extensions');
  });
});

/**
 * Issue #2078 — the module serves its loader on the Organization admin reads
 * (`?extensions=example_erp_keys`) under its own `example_erp_keys:read`. No
 * reads service is swapped in: this is the one the test root composed, so it
 * fails if a root stops passing its permission checker (every holder would lose
 * the key) or its permission vocabulary (the seal would refuse the module).
 */
describe('the key on the Organization admin reads, under example_erp_keys:read (#2078)', () => {
  const READER = '00000000-0000-4000-8000-000000207811';
  const KEY_READER = '00000000-0000-4000-8000-000000207812';
  const READER_SESSION = { b2b_session: 'stub-2078-erp-org-reader-session' };
  const KEY_READER_SESSION = { b2b_session: 'stub-2078-erp-key-reader-session' };
  const detail = (cookies: Record<string, string>, id: string) =>
    h.app.inject({ method: 'GET', url: `/api/v1/admin/organizations/${id}?extensions=${MODULE_ID}`, cookies });
  const list = (cookies: Record<string, string>) =>
    h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/organizations?q=${encodeURIComponent(`ERP `)}&pageSize=100&extensions=${MODULE_ID}`,
      cookies,
    });

  beforeAll(async () => {
    const em = h.em();
    for (const [code, id, permissions] of [
      ['erp_org_reader_2078', READER, ['customers:read']],
      ['erp_key_reader_2078', KEY_READER, ['customers:read', 'example_erp_keys:read']],
    ] as const) {
      const role = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/admin-roles/${code}`,
        cookies: ADMIN,
        payload: { code, name: code, permissions: [...permissions] },
      });
      expect(role.statusCode, role.body).toBe(200);
      em.create(AdminUser, {
        id,
        email: `${code}-${stamp}@example.test`,
        passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
        firstName: 'Erp',
        lastName: 'Reader',
        adminRoleId: (role.json() as { data: { id: string } }).data.id,
        status: 'active',
      });
    }
    await em.flush();
    ADMIN_COOKIES[READER_SESSION.b2b_session] = { adminUserId: READER };
    ADMIN_COOKIES[KEY_READER_SESSION.b2b_session] = { adminUserId: KEY_READER };
  });

  afterAll(() => {
    delete ADMIN_COOKIES[READER_SESSION.b2b_session];
    delete ADMIN_COOKIES[KEY_READER_SESSION.b2b_session];
  });

  it('serves the key, on the detail and the list, to an administrator holding the read code', async () => {
    const res = await detail(KEY_READER_SESSION, keyed);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data.extensions).toStrictEqual({ [MODULE_ID]: { erpKey: KEY } });

    const listed = await list(KEY_READER_SESSION);
    expect(listed.statusCode, listed.body).toBe(200);
    const byId = new Map((listed.json().data as Array<{ id: string; extensions: unknown }>).map((record) => [record.id, record.extensions]));
    expect(byId.get(keyed)).toEqual({ [MODULE_ID]: { erpKey: KEY } });
    // A served module with no value for a record answers `null` (D-300.25).
    expect(byId.get(unkeyed)).toEqual({ [MODULE_ID]: null });
  });

  it('omits the key, on the detail and the list, for an administrator who may only read organizations', async () => {
    const res = await detail(READER_SESSION, keyed);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data.extensions).toStrictEqual({});
    expect(res.body).not.toContain(KEY);

    const listed = await list(READER_SESSION);
    expect(listed.statusCode, listed.body).toBe(200);
    const records = listed.json().data as Array<{ id: string; extensions: unknown }>;
    expect(records.map((record) => record.id)).toEqual(expect.arrayContaining([keyed, unkeyed]));
    for (const record of records) expect(record.extensions).toStrictEqual({});
    expect(listed.body).not.toContain(KEY);
  });
});

describe('a read inside the Command transaction that wrote the side row (187 T048)', () => {
  /** Thrown to roll the Command back once it has asserted what it could see. */
  class RollBack extends Error {}

  it('sees the uncommitted row through include on the transaction’s em; the read port, on a manager of its own, does not', async () => {
    const reads = h.container.resolve<EntityExtensionReads>('entityExtensionReads');
    const bus = h.container.resolve<CommandBus>('commandBus');
    const id = randomUUID();
    const key = `TX-${stamp}`;
    const seen: { inside?: unknown; throughPort?: unknown } = {};

    const outcome = await refusal(
      asImport(() =>
        bus.run({
          action: 'test.organization_with_erp_key',
          objectType: 'organization',
          objectId: id,
          async run({ em, run }) {
            // The host row first, on the transaction — as `organization.create`
            // has flushed its Organization by the time its hooks run.
            await em.execute(
              `insert into "organizations"
                 ("id","name","tax_id","status","vat_status","registered_address","path","created_at","updated_at")
               values (?, ?, ?, 'active', 'vat_payer', '{}'::jsonb, ?, now(), now())`,
              [id, `ERP in-transaction ${stamp}`, taxId(), `/${id}/`],
            );
            // The side row through the hook's own write, as a child Command on the same transaction.
            if (run === undefined) throw new Error('the bus built this context, so it runs children');
            await run(setErpKeyCommand(id, key));
            // A later step of the same Command, reading on its em.
            seen.inside = await reads.attach(EXAMPLE_ERP_KEYS_HOST, [{ id }], INCLUDE, em);
            // The published port forks a manager of its own (FR-054: "on the
            // port's entity manager"), outside this transaction.
            seen.throughPort = await details.findById(id, INCLUDE);
            throw new RollBack('roll the Command back');
          },
        }),
      ),
    );

    expect(outcome.code).toContain('roll the Command back');
    expect(seen.inside).toEqual([{ id, extensions: { [MODULE_ID]: { erpKey: key } } }]);
    expect(seen.throughPort).toBeNull();
    // Rolled back: neither row, nor the child Command's audit entry, survives.
    expect(await asImport(() => details.findById(id))).toBeNull();
    expect(await asImport(() => port().keyOf(id))).toBeNull();
    expect(await h.em().fork().count(AuditLogEntry, { objectId: id })).toBe(0);
  });
});

describe('another organization cannot see the key (Principle XI)', () => {
  it('the port answers the owner and "not found" to anyone else', async () => {
    expect(await runWithTenantContext(inOrganization(keyed), () => port().keyOf(keyed))).toBe(KEY);
    expect(await runWithTenantContext(inOrganization(keyed), () => port().organizationIdOf(KEY))).toBe(keyed);
    expect(await runWithTenantContext(inOrganization(unkeyed), () => port().keyOf(keyed))).toBeNull();
    expect(await runWithTenantContext(inOrganization(unkeyed), () => port().organizationIdOf(KEY))).toBeNull();
  });

  it('the loader reads in the caller’s scope: a host record another organization may read carries no key', async () => {
    // `Organization` is a global entity, so the host read answers; the side
    // table is organization-scoped, so the loader — handed the record, never a
    // wider scope — finds nothing for it.
    const record = await runWithTenantContext(inOrganization(unkeyed), () => details.findById(keyed, INCLUDE));
    expect(record?.id).toBe(keyed);
    expect(record?.extensions).toEqual({ [MODULE_ID]: null });
  });
});

describe('the admin surface', () => {
  it('lists the keys, looked up by a key typed in any case', async () => {
    const res = await h.app.inject({ method: 'GET', url: `${KEYS}?erpKey=${encodeURIComponent(KEY.toLowerCase())}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: unknown[] }).data).toEqual([
      { organizationId: keyed, organizationName: `ERP keyed ${stamp}`, erpKey: KEY },
    ]);
  });

  it('pages the whole list by key with the repository cursor contract, never stopping silently at a cap', async () => {
    const second = (
      await asImport(() =>
        organizations.create(input(`ERP keyed second ${stamp}`), { extensions: { [MODULE_ID]: { erpKey: `${KEY}-2` } } }),
      )
    ).id;
    type Page = { data: { organizationId: string; erpKey: string }[]; pagination: { cursor: string | null; hasMore: boolean; limit: number } };
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let pages = 0; pages < 50; pages++) {
      const url = `${KEYS}?limit=1${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`;
      const res = await h.app.inject({ method: 'GET', url, cookies: ADMIN });
      expect(res.statusCode, res.body).toBe(200);
      const page = res.json() as Page;
      expect(page.pagination.limit).toBe(1);
      expect(page.data.length).toBeLessThanOrEqual(1);
      seen.push(...page.data.map((row) => row.erpKey));
      if (!page.pagination.hasMore) {
        expect(page.pagination.cursor).toBeNull();
        break;
      }
      cursor = page.pagination.cursor;
      expect(cursor).not.toBeNull();
    }
    // Both keys, in key order, each exactly once — across pages of one row.
    expect(seen.filter((key) => key.startsWith(KEY))).toEqual([KEY, `${KEY}-2`]);
    expect(new Set(seen).size).toBe(seen.length);
    expect(await asImport(() => port().keyOf(second))).toBe(`${KEY}-2`);
  });

  it('answers 400 to a cursor it did not issue, and to a page size over its cap', async () => {
    const forged = await h.app.inject({ method: 'GET', url: `${KEYS}?cursor=${encodeURIComponent('not a cursor!')}`, cookies: ADMIN });
    expect(forged.statusCode, forged.body).toBe(400);
    const oversized = await h.app.inject({ method: 'GET', url: `${KEYS}?limit=1000`, cookies: ADMIN });
    expect(oversized.statusCode, oversized.body).toBe(400);
  });

  it('refuses an administrator without example_erp_keys:read', async () => {
    const res = await h.app.inject({ method: 'GET', url: KEYS, cookies: RESTRICTED });
    expect(res.statusCode, res.body).toBe(403);
  });

  it('advertises its palette action to an administrator holding the permission, and hides it from one who does not (XVI)', async () => {
    expect(await paletteActions(ADMIN)).toEqual(['open-example-erp-keys']);
    expect(await paletteActions(RESTRICTED)).toEqual([]);
  });
});

describe('example_erp_keys while it is off [integration]', () => {
  it('is absent from every surface while off, on both axes, and restored after', async () => {
    await expectModuleAbsent(h, MODULE_ID, {
      routes: [{ url: KEYS, cookies: ADMIN }],
      adminPresence: { cookies: ADMIN },
    });
  });

  it.each(OFF_AXES)('withdraws its palette action, its hook and its extension attribute while %s — and keeps its rows', async (axis) => {
    await withModuleOff(MODULE_ID, axis, async () => {
      expect(await paletteActions(ADMIN)).toEqual([]);
      // No present module claims the key: refused as if the module were never installed.
      const off = input(`ERP while off ${stamp}`);
      expect(
        await refusal(asImport(() => organizations.create(off, { extensions: { [MODULE_ID]: { erpKey: 'OFF-1' } } }))),
      ).toMatchObject({ statusCode: 422, code: ERROR_CODES.COMMAND_EXTENSION_UNCLAIMED });
      expect(await asImport(() => details.findByTaxId(off.taxId))).toEqual([]);
      // A read naming it answers as core does: the key is absent, not null.
      const record = await asImport(() => details.findById(keyed, INCLUDE));
      expect(record).not.toHaveProperty('extensions');
    });
    // Off is not uninstall: the key written before is still there.
    expect(await asImport(() => port().keyOf(keyed))).toBe(KEY);
    expect(await paletteActions(ADMIN)).toEqual(['open-example-erp-keys']);
  });

  it('leaves organizations’ answers and audit rows byte-identical on, off and absent (187 FR-061, T049)', async () => {
    const on = await organizationsFootprint('on');
    const deactivated = await withModuleOff(MODULE_ID, 'deactivated', () => organizationsFootprint('deactivated'));
    const absent = await withModuleOff(MODULE_ID, 'platform-unavailable', () => organizationsFootprint('absent'));
    expect(deactivated).toBe(on);
    expect(absent).toBe(on);
  });

  it('switched on again, its rows, its loader and its hook are all back', async () => {
    const [record] = await asImport(() => details.findByIds([keyed], INCLUDE));
    expect(record?.extensions).toEqual({ [MODULE_ID]: { erpKey: KEY } });
    const again = (
      await asImport(() =>
        organizations.create(input(`ERP on again ${stamp}`), { extensions: { [MODULE_ID]: { erpKey: `${KEY}-AGAIN` } } }),
      )
    ).id;
    expect((await asImport(() => details.findById(again, INCLUDE)))?.extensions).toEqual({
      [MODULE_ID]: { erpKey: `${KEY}-AGAIN` },
    });
    const own = await h.em().fork().find(AuditLogEntry, { action: SET_ERP_KEY_ACTION, objectId: again });
    expect(own).toHaveLength(1);
  });
});

/**
 * What `organizations` answers and records, with every value that differs by
 * construction between two runs — ids, timestamps, the created
 * Organization's name and tax ID — replaced by a placeholder, so two
 * footprints compare as strings: byte-identical or not (187 FR-061).
 *
 * The create carries no extension, the reads no `include`: the module's hook
 * runs while it is on and returns at once, and no core path reads its table.
 */
async function organizationsFootprint(label: string): Promise<string> {
  const create = input(`ERP footprint ${label} ${stamp}`);
  const created = await asImport(() => organizations.create(create));
  const audit = (await h.em().fork().find(AuditLogEntry, { objectId: created.id }, { orderBy: { actedAt: 'asc' } })).map(
    (entry) => ({
      action: entry.action,
      objectType: entry.objectType,
      objectId: entry.objectId,
      actorAdminUserId: entry.actorAdminUserId ?? null,
      impersonatedCustomerAccountId: entry.impersonatedCustomerAccountId ?? null,
      actorCustomerAccountId: entry.actorCustomerAccountId ?? null,
      stateBefore: entry.stateBefore ?? null,
      stateAfter: entry.stateAfter ?? null,
      ipAddress: entry.ipAddress ?? null,
      userAgent: entry.userAgent ?? null,
      requestId: entry.requestId ?? null,
    }),
  );
  const keyedRecord = await asImport(() => details.findById(keyed));
  const http = async (id: string): Promise<unknown> => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/organizations/${id}`, cookies: ADMIN });
    return { status: res.statusCode, body: res.body };
  };
  const footprint = {
    created,
    audit,
    reads: {
      findById: keyedRecord,
      findByIds: await asImport(() => details.findByIds([keyed, unkeyed])),
      searchByName: await asImport(() => details.searchByName(`ERP keyed ${stamp}`, 10)),
      findByTaxId: await asImport(() => details.findByTaxId(keyedRecord?.taxId ?? '')),
    },
    http: { keyed: await http(keyed), created: await http(created.id) },
  };
  return placeholders(JSON.stringify(footprint), [
    [create.taxId, '<created-tax-id>'],
    [create.name, '<created-name>'],
  ]);
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})/g;

/** Literal values first, then every uuid numbered by first appearance, then every timestamp. */
function placeholders(text: string, literals: readonly (readonly [string, string])[]): string {
  let out = text;
  for (const [value, placeholder] of literals) out = out.split(value).join(placeholder);
  const numbered = new Map<string, string>();
  out = out.replace(UUID, (uuid) => {
    const known = numbered.get(uuid.toLowerCase()) ?? `<uuid-${numbered.size + 1}>`;
    numbered.set(uuid.toLowerCase(), known);
    return known;
  });
  return out.replace(ISO_TIMESTAMP, '<timestamp>');
}
