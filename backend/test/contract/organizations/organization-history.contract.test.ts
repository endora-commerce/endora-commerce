import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RecordHistoryPageSchema, type OrganizationCommandPort, type RecordHistoryPage } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import type { RecordMergeRuntime } from '@endora-commerce/platform/composition';
import type { RecordMergeService } from '@endora-commerce/platform/kernel';
import { MissingTenantContextError, withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { makeMergeStartCommand } from '../../../../packages/modules/organizations/src/backend/commands/merge-start.command.js';
import { makeUpdateOrganizationCommand } from '../../../../packages/modules/organizations/src/backend/commands/update-organization.command.js';
import { runWithTenantContext, runWithoutTenantContext, type TenantContext } from '../../../src/tenancy/tenant-context.js';
import { AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { uniqueNip } from '../../helpers/polish-tax-id.js';
import { ADMIN_COOKIES, TEST_ADMIN_ID, TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #1031 — `GET /api/v1/admin/organizations/:id/history`: an
 * Organization's own history shows the values a write changed, from the
 * module's own store, and the platform audit log goes on naming them only
 * (`specs/conventions/audit-state.md` §3, §6).
 */
const ADMIN = 'stub-admin-session';
const NO_CUSTOM_FIELDS = `stub-1031-no-cf-${randomUUID()}`;
const NO_CUSTOMERS = `stub-1031-no-customers-${randomUUID()}`;
const REP = `stub-1031-rep-${randomUUID()}`;
const DEFINITIONS_URL = '/api/v1/admin/custom-fields/definitions';

describe("an Organization's change history (#1031)", () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const TIER = `h1031_tier_${stamp}`;
  const definitions: string[] = [];
  let ownerId: string;

  async function sql<T = unknown>(statement: string, params: unknown[] = []): Promise<T> {
    return h.em().fork().getConnection().execute(statement, params) as Promise<T>;
  }

  async function organization(over: { name?: string; personal?: boolean; emails?: string[]; custom?: object } = {}): Promise<string> {
    const id = randomUUID();
    const accountId = over.personal ? randomUUID() : null;
    await sql(
      `insert into "organizations"
         ("id","name","tax_id","status","vat_status","is_personal","personal_account_id","registered_address","path",
          "custom_field_values","order_confirmation_emails","created_at","updated_at")
       values (?, ?, ?, 'active', 'vat_payer', ?, ?, '{"street":"ul. Prosta 1","city":"Łódź","postalCode":"90-001","country":"PL"}'::jsonb,
               ?, ?::jsonb, ?::jsonb, now(), now())`,
      [
        id,
        over.name ?? `H1031 Co ${id.slice(0, 6)}`,
        over.personal ? null : `PL${uniqueNip()}`,
        over.personal === true,
        accountId,
        `/${id}/`,
        JSON.stringify(over.custom ?? {}),
        JSON.stringify(over.emails ?? []),
      ],
    );
    return id;
  }

  /** The private person the personal Organization belongs to; `deleted` as the retention sweep meets them. */
  async function member(organizationId: string, deleted = false): Promise<string> {
    const [org] = await sql<Array<{ personal_account_id: string }>>('select "personal_account_id" from "organizations" where "id" = ?', [organizationId]);
    await sql(
      `insert into "customer_accounts" ("id","organization_id","email","password_hash","first_name","last_name","created_at","updated_at","deleted_at")
       values (?, ?, ?, 'x', 'Jan', 'Kowalski', now(), now(), ${deleted ? 'now()' : 'null'})`,
      [org!.personal_account_id, organizationId, `h1031-${randomUUID()}@example.test`],
    );
    return org!.personal_account_id;
  }

  const call = (method: 'GET' | 'PATCH' | 'POST', url: string, payload?: object, cookie = ADMIN) =>
    h.app.inject({ method, url, cookies: { b2b_session: cookie }, ...(payload ? { payload } : {}) });

  async function patch(id: string, payload: object): Promise<void> {
    const res = await call('PATCH', `/api/v1/admin/organizations/${id}`, payload);
    expect(res.statusCode, res.body).toBe(200);
  }

  const historyUrl = (id: string, query = '') => `/api/v1/admin/organizations/${id}/history${query}`;

  async function history(id: string, cookie = ADMIN, query = ''): Promise<RecordHistoryPage> {
    const res = await call('GET', historyUrl(id, query), undefined, cookie);
    expect(res.statusCode, res.body).toBe(200);
    return RecordHistoryPageSchema.parse(res.json());
  }

  const rowsOf = (id: string) =>
    sql<Array<{ before: Record<string, unknown>; after: Record<string, unknown> }>>(
      'select "before", "after" from "organization_value_changes" where "organization_id" = ? order by "at"',
      [id],
    );

  const cradle = () =>
    h.container.cradle as unknown as {
      commandBus: CommandBus;
      recordMergeService: RecordMergeService;
      recordMergeRuntime: RecordMergeRuntime;
      personalOrganizationPort: { anonymizeIfOrphaned(id: string): Promise<unknown> };
    };

  beforeAll(async () => {
    h = await setupBackendServer();
    const defined = await call('POST', DEFINITIONS_URL, {
      entityType: 'organization',
      key: TIER,
      labelDefault: 'Tier',
      label: {},
      valueType: 'text',
      required: false,
      audience: 'internal',
      sortOrder: 0,
      config: {},
      carryTo: [],
      options: [],
    });
    expect(defined.statusCode, defined.body).toBe(201);
    definitions.push(defined.json().data?.id ?? defined.json().id);

    await withSystemScope('1031: administrators without the reach or a permission', async () => {
      const em = h.em().fork();
      const role = (code: string, permissions: string[]) => em.create(AdminRole, { code: `${code}_${stamp}`, name: code, permissions });
      const noCustomFields = role('h1031_customers', ['customers:read']);
      const noCustomers = role('h1031_orders', ['orders:read', 'audit_log:read']);
      let repRole = await em.findOne(AdminRole, { code: 'sales_representative' });
      if (!repRole) repRole = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: ['customers:read'] });
      else if (!repRole.permissions.includes('customers:read')) repRole.permissions = [...repRole.permissions, 'customers:read'];
      await em.persist([noCustomFields, noCustomers, repRole]).flush();
      const user = (adminRoleId: string, label: string) =>
        em.create(AdminUser, { email: `h1031-${label}-${stamp}@scope.local`, passwordHash: 'x'.repeat(60), adminRoleId, firstName: 'H1031', lastName: label });
      const a = user(noCustomFields.id, 'no-cf');
      const b = user(noCustomers.id, 'none');
      const rep = user(repRole.id, 'rep');
      const owner = user(repRole.id, 'owner');
      await em.persist([a, b, rep, owner]).flush();
      ownerId = owner.id;
      ADMIN_COOKIES[NO_CUSTOM_FIELDS] = { adminUserId: a.id };
      ADMIN_COOKIES[NO_CUSTOMERS] = { adminUserId: b.id };
      ADMIN_COOKIES[REP] = { adminUserId: rep.id };
    });
  });

  afterAll(async () => {
    for (const id of definitions) {
      await h.app.inject({ method: 'DELETE', url: `${DEFINITIONS_URL}/${id}`, cookies: { b2b_session: ADMIN } });
    }
    delete ADMIN_COOKIES[NO_CUSTOM_FIELDS];
    delete ADMIN_COOKIES[NO_CUSTOMERS];
    delete ADMIN_COOKIES[REP];
    await teardownBackendServer(h);
  });

  it('shows what an edit changed with its values, and who made it; the audit log names it and holds no value', async () => {
    const id = await organization({ name: `S1031-OLD-${stamp}`, emails: [`s1031-old-${stamp}@example.test`], custom: { [TIER]: `S1031-GOLD-${stamp}` } });
    await patch(id, {
      name: `S1031-NEW-${stamp}`,
      vatStatus: 'vat_exempt',
      orderConfirmationEmails: [`s1031-new-${stamp}@example.test`],
      customFieldValues: { [TIER]: `S1031-PLATINUM-${stamp}` },
    });

    const page = await history(id);
    expect(page.data).toHaveLength(1);
    expect(page.data[0]).toMatchObject({ action: 'organization.admin_patch', actor: { kind: 'admin', id: TEST_ADMIN_ID } });
    expect(page.data[0]!.before).toEqual({
      name: `S1031-OLD-${stamp}`,
      status: 'active',
      vatStatus: 'vat_payer',
      customFieldValues: { [TIER]: `S1031-GOLD-${stamp}` },
    });
    expect(page.data[0]!.after).toEqual({
      name: `S1031-NEW-${stamp}`,
      status: 'active',
      vatStatus: 'vat_exempt',
      // Employees' addresses: named, and stored nowhere but on the record.
      changedFields: ['orderConfirmationEmails'],
      customFieldValues: { [TIER]: `S1031-PLATINUM-${stamp}` },
    });

    expect(JSON.stringify(await rowsOf(id))).not.toMatch(/orderConfirmationEmails|s1031-(old|new)/);

    const audit = await call('GET', `/api/v1/admin/audit-log?objectType=organization&objectId=${id}`);
    expect(audit.statusCode, audit.body).toBe(200);
    const [entry] = audit.json().data as Array<Record<string, Record<string, unknown>>>;
    expect(entry!['stateAfter']).toMatchObject({
      changedFields: ['name', 'orderConfirmationEmails', 'vatStatus'],
      changedCustomFields: [TIER],
      valueChangeId: expect.any(String),
    });
    expectNoAuditValues([entry as never], [`S1031-OLD-${stamp}`, `S1031-NEW-${stamp}`, `s1031-old`, `s1031-new`, 'S1031-GOLD', 'S1031-PLATINUM']);
  });

  it('neither shows nor names a custom field to a reader without custom_fields:read', async () => {
    const id = await organization({ custom: { [TIER]: 'gold' } });
    await patch(id, { name: 'H1031 Renamed', customFieldValues: { [TIER]: 'platinum' } });
    const page = await history(id, NO_CUSTOM_FIELDS);
    expect(page.data[0]!.after).toMatchObject({ name: 'H1031 Renamed' });
    expect(JSON.stringify(page)).not.toContain(TIER);
    expect(JSON.stringify(page)).not.toMatch(/customField|changedCustomFields|gold|platinum/i);
  });

  it('is the page’s: 403 without its permission, and the same 404 out of reach as for an unknown id', async () => {
    const id = await organization();
    await sql('insert into "organization_sales_rep_assignments" ("id","organization_id","admin_user_id","created_at") values (?, ?, ?, now())', [
      randomUUID(),
      id,
      ownerId,
    ]);
    expect((await call('GET', historyUrl(id), undefined, NO_CUSTOMERS)).statusCode).toBe(403);
    const hidden = await call('GET', historyUrl(id), undefined, REP);
    const unknown = await call('GET', historyUrl(randomUUID()), undefined, REP);
    expect(hidden.statusCode).toBe(404);
    expect(unknown.statusCode).toBe(404);
    expect(hidden.json().error.message).toBe(unknown.json().error.message);
  });

  it('reads the value before under the row’s lock: two edits at once make one chain', async () => {
    const id = await organization({ name: 'H1031 Start' });
    await Promise.all([patch(id, { name: 'H1031 One' }), patch(id, { name: 'H1031 Two' })]);
    const rows = await rowsOf(id);
    expect(rows).toHaveLength(2);
    const byBefore = new Map(rows.map((row) => [row.before['name'], row.after['name']]));
    const first = byBefore.get('H1031 Start') as string;
    const second = byBefore.get(first) as string;
    expect([first, second].sort()).toEqual(['H1031 One', 'H1031 Two']);
  });

  it('leaves neither a row nor an entry when the write is refused', async () => {
    const id = await organization();
    const command = {
      action: 'organization.h1031_refused',
      objectType: 'organization',
      objectId: id,
      run: async ({ run }: { run: (child: Command<unknown>) => Promise<unknown> }) => {
        await run(makeUpdateOrganizationCommand({ validateCountry: async () => {} }, { organizationId: id, patch: { name: 'H1031 Never' } }));
        throw new Error('h1031 refused');
      },
    } as unknown as Command<unknown>;
    const admin: TenantContext = { mode: 'all', actor: { kind: 'admin', id: TEST_ADMIN_ID } };
    await expect(runWithTenantContext(admin, () => cradle().commandBus.run(command))).rejects.toThrow('h1031 refused');
    expect(await rowsOf(id)).toEqual([]);
    expect((await history(id)).data).toEqual([]);
  });

  it('serves an entry from before the store as the names it carries, and pages by cursor', async () => {
    const id = await organization();
    await sql(
      `insert into "audit_log_entries" ("id","acted_at","action","object_type","object_id","state_before","state_after")
       values (?, now() - interval '1 day', 'organization.admin_patch', 'organization', ?, '{"status":"active"}'::jsonb, ?::jsonb)`,
      [randomUUID(), id, JSON.stringify({ status: 'active', changedFields: ['name'], changedCustomFields: [], adminUserId: ownerId })],
    );
    await patch(id, { name: 'H1031 Later' });
    const first = await history(id, ADMIN, '?limit=1');
    expect(first.pagination).toMatchObject({ hasMore: true, limit: 1 });
    const second = await history(id, ADMIN, `?limit=1&cursor=${first.pagination.cursor}`);
    expect(second).toMatchObject({ truncated: false, pagination: { hasMore: false } });
    // Names only, and nothing the history does not show: no other record's id.
    expect(second.data[0]!.after).toEqual({ status: 'active', changedFields: ['name'], changedCustomFields: [] });
    expect((await call('GET', historyUrl(id, '?cursor=nonsense'))).statusCode).toBe(400);
  });

  /** The states an edit recorded before names-only recording (#470): the whole Organization, either side. */
  async function wholeRecordEntry(id: string): Promise<void> {
    const whole = (over: object) => ({
      id,
      name: 'Jan Kowalski',
      legalName: 'Jan Kowalski Handel',
      taxId: null,
      status: 'active',
      vatStatus: 'vat_payer',
      isPersonal: true,
      registeredAddress: { street: 'ul. Tajna 7', city: 'Łódź', postalCode: '90-001', country: 'PL' },
      orderConfirmationEmails: ['jan.kowalski@h1031.example'],
      fulfilmentStrategy: null,
      fulfilmentStrategyWarehouseOrder: null,
      blockedReason: 'S1031-REASON',
      customFieldValues: { [TIER]: 'S1031-PRIVATE' },
      ...over,
    });
    await sql(
      `insert into "audit_log_entries" ("id","acted_at","action","object_type","object_id","state_before","state_after")
       values (?, now() - interval '2 days', 'organization.create', 'organization', ?, null, ?::jsonb),
              (?, now() - interval '1 day', 'organization.admin_patch', 'organization', ?, ?::jsonb, ?::jsonb)`,
      [
        randomUUID(),
        id,
        JSON.stringify(whole({})),
        randomUUID(),
        id,
        JSON.stringify(whole({})),
        JSON.stringify(whole({ name: 'Jan Nowak', orderConfirmationEmails: ['jan.nowak@h1031.example'], customFieldValues: { [TIER]: 'S1031-PRIVATE-2' } })),
      ],
    );
  }
  const PRIVATE = /Kowalski|Nowak|Tajna|S1031-(PRIVATE|REASON)|h1031\.example/i;

  it('serves only the names of an entry that holds values itself, recorded before names-only recording', async () => {
    const id = await organization();
    await wholeRecordEntry(id);
    const page = await history(id);
    expect(JSON.stringify(page)).not.toMatch(PRIVATE);
    expect(page.data.map((entry) => [entry.action, entry.before, entry.after])).toEqual([
      [
        'organization.admin_patch',
        { status: 'active', isPersonal: true },
        { status: 'active', isPersonal: true, changedFields: ['name', 'orderConfirmationEmails'], changedCustomFields: [TIER] },
      ],
      ['organization.create', null, { status: 'active', isPersonal: true }],
    ]);
    expect(JSON.stringify(await history(id, NO_CUSTOM_FIELDS))).not.toContain(TIER);
  });

  it('takes a port write as before the store: another Organization’s scope is accepted, no scope at all is refused', async () => {
    const id = await organization({ name: 'H1031 Parent' });
    const port = h.container.resolve<OrganizationCommandPort>('organizationCommandPort');
    const elsewhere: TenantContext = { mode: 'single-org', organizationId: await organization(), customerAccountId: null, actor: { kind: 'api_key', id: randomUUID() } };
    await runWithTenantContext(elsewhere, async () => {
      await port.update(id, { name: 'H1031 Parent renamed' });
      await port.setCustomFieldValues(id, (current) => Promise.resolve({ ...current, [TIER]: 'silver' }));
    });
    expect((await rowsOf(id)).map((row) => row.after)).toEqual([{ name: 'H1031 Parent renamed' }, { customFieldValues: { [TIER]: 'silver' } }]);

    // The Command Bus asks for a scope before the Command runs, and did before the store existed.
    await runWithoutTenantContext(async () => {
      await expect(port.update(id, { name: 'H1031 Never' })).rejects.toThrow(MissingTenantContextError);
      await expect(port.setCustomFieldValues(id, (current) => Promise.resolve(current))).rejects.toThrow(MissingTenantContextError);
    });
    expect(await rowsOf(id)).toHaveLength(2);
  });

  it('stores a buyer’s own change, and says that a customer made it', async () => {
    const id = await organization({ custom: { [TIER]: 'gold' } });
    const port = h.container.resolve<OrganizationCommandPort>('organizationCommandPort');
    const buyer: TenantContext = { mode: 'single-org', organizationId: id, customerAccountId: TEST_CUSTOMER_ID, actor: { kind: 'customer', id: TEST_CUSTOMER_ID } };
    await runWithTenantContext(buyer, () => port.setCustomFieldValues(id, (current) => Promise.resolve({ ...current, [TIER]: 'silver' })));
    expect(await rowsOf(id)).toEqual([{ before: { customFieldValues: { [TIER]: 'gold' } }, after: { customFieldValues: { [TIER]: 'silver' } } }]);
    expect((await history(id)).data).toMatchObject([
      { action: 'organization.set_custom_field_values', actor: { kind: 'customer', id: null, name: null }, after: { customFieldValues: { [TIER]: 'silver' } } },
    ]);
  });

  it('deletes a private person’s rows when the organization is anonymised', async () => {
    const id = await organization({ personal: true, name: 'Jan Kowalski' });
    const accountId = await member(id, true);
    await patch(id, { name: 'Jan Nowak' });
    expect(await rowsOf(id)).toHaveLength(1);
    await withSystemScope('1031: the retention sweep', () => cradle().personalOrganizationPort.anonymizeIfOrphaned(accountId));
    const [org] = await sql<Array<{ name: string }>>('select "name" from "organizations" where "id" = ?', [id]);
    expect(org!.name).not.toBe('Jan Nowak');
    expect(await rowsOf(id)).toEqual([]);
  });

  it('starts a converted company’s history without the private person’s values', async () => {
    const id = await organization({ personal: true, name: 'Jan Kowalski' });
    await member(id);
    await wholeRecordEntry(id);
    await patch(id, { name: 'Jan Nowak' });
    const res = await call('POST', `/api/v1/admin/organizations/${id}/convert-to-company`, {
      name: 'Nowak sp. z o.o.',
      taxId: `PL${uniqueNip()}`,
      registeredAddress: { street: 'ul. Nowa 1', city: 'Gdynia', postalCode: '81-001', country: 'PL' },
      vatStatus: 'vat_payer',
    });
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect(await rowsOf(id)).toEqual([]);
    const page = await history(id);
    const converted = page.data.find((entry) => entry.action === 'organization.convert_to_company');
    expect(converted).toMatchObject({ before: { isPersonal: true }, after: { isPersonal: false, changedFields: expect.arrayContaining(['name']) } });
    expect(JSON.stringify(page)).not.toMatch(/Kowalski|Jan Nowak|Tajna|S1031-(PRIVATE|REASON)|h1031\.example/i);
    // The old entry is still there, by name.
    expect(page.data.filter((entry) => entry.action === 'organization.admin_patch')).toHaveLength(2);
  });

  it('records the old and the new tax ID of a correction', async () => {
    const id = await organization();
    const [org] = await sql<Array<{ tax_id: string }>>('select "tax_id" from "organizations" where "id" = ?', [id]);
    const next = `PL${uniqueNip()}`;
    const res = await call('POST', `/api/v1/admin/organizations/${id}/change-tax-id`, { taxId: next });
    expect(res.statusCode, res.body).toBeLessThan(300);
    const [entry] = (await history(id)).data.filter((row) => row.action === 'organization.tax_id.change');
    expect(entry).toMatchObject({ before: { taxId: org!.tax_id }, after: { taxId: next } });
  });

  it('merges: what the survivor takes over is its own row; the archived loser keeps its history, read only', async () => {
    const survivor = await organization({ name: 'H1031 Survivor', emails: ['a@h1031.example'] });
    const loser = await organization({ name: 'H1031 Loser', emails: ['b@h1031.example'] });
    await patch(loser, { name: 'H1031 Loser renamed' });
    const admin: TenantContext = { mode: 'all', actor: { kind: 'admin', id: TEST_ADMIN_ID } };
    const record = await runWithTenantContext(admin, () =>
      cradle().commandBus.run(
        makeMergeStartCommand(
          { recordMerge: () => cradle().recordMergeService },
          {
            mergeId: randomUUID(),
            survivorId: survivor,
            loserId: loser,
            fieldChoices: { name: 'loser' },
            customFieldChoices: {},
            source: null,
            participantCounts: {},
          },
        ),
      ),
    );
    await cradle().recordMergeService.announce(record.id);
    expect(await h.recordMergeRuntime.run(record.id)).toBe('completed');

    expect(await rowsOf(survivor)).toEqual([
      {
        before: { name: 'H1031 Survivor' },
        after: { name: 'H1031 Loser renamed' },
      },
    ]);
    const finalized = (await history(survivor)).data.find((entry) => entry.action === 'organization.merge.finalize');
    expect(finalized).toMatchObject({ before: { name: 'H1031 Survivor' }, after: { name: 'H1031 Loser renamed', changedFields: ['orderConfirmationEmails'] } });

    expect(await rowsOf(loser)).toHaveLength(1);
    const kept = (await history(loser)).data.find((entry) => entry.action === 'organization.admin_patch');
    expect(kept).toMatchObject({ before: { name: 'H1031 Loser' }, after: { name: 'H1031 Loser renamed' } });
  });
});
