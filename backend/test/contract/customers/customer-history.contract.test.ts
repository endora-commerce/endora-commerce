import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  RecordHistoryPageSchema,
  type CustomerAccountCommandPort,
  type CustomerAccountReadPort,
  type RecordHistoryPage,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
// From `dist`, as the server runs it: `src` would register a second `CustomerAccount`.
import { makeUpdateCustomerAccountProfileCommand } from '../../../../packages/modules/customer_accounts/dist/backend/commands/customer-account-profile.commands.js';
import { runWithTenantContext, type TenantContext } from '../../../src/tenancy/tenant-context.js';
import { AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { uniqueNip } from '../../helpers/polish-tax-id.js';
import { ADMIN_COOKIES, TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3627 — `GET /api/v1/admin/customers/:id/history`: a customer's own history shows the names
 * and custom fields a write changed, from `customer_accounts`' own store, and the platform audit
 * log goes on naming them only (`specs/conventions/audit-state.md` §3, §6).
 */
const ADMIN = 'stub-admin-session';
const NO_CUSTOM_FIELDS = `stub-3627-no-cf-${randomUUID()}`;
const NO_CUSTOMERS = `stub-3627-no-customers-${randomUUID()}`;
const REP = `stub-3627-rep-${randomUUID()}`;
const DEFINITIONS_URL = '/api/v1/admin/custom-fields/definitions';
const CUTOFF = new Date(Date.now() - 365 * 24 * 3600 * 1000);

describe("a customer's change history (#3627)", () => {
  let h: BackendServerHandle;
  let accounts: CustomerAccountCommandPort;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const TIER = `h3627_tier_${stamp}`;
  const definitions: string[] = [];
  let repId: string;
  let ownerId: string;

  async function sql<T = unknown>(statement: string, params: unknown[] = []): Promise<T> {
    return h.em().fork().getConnection().execute(statement, params) as Promise<T>;
  }

  /** A company, in the reach of `representative`. */
  async function organization(representative: string): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "organizations" ("id","name","tax_id","status","vat_status","registered_address","path","created_at","updated_at")
       values (?, ?, ?, 'active', 'vat_payer', '{"street":"ul. Prosta 1","city":"Łódź","postalCode":"90-001","country":"PL"}'::jsonb, ?, now(), now())`,
      [id, `H3627 Co ${id.slice(0, 6)}`, `PL${uniqueNip()}`, `/${id}/`],
    );
    await sql('insert into "organization_sales_rep_assignments" ("id","organization_id","admin_user_id","created_at") values (?, ?, ?, now())', [
      randomUUID(),
      id,
      representative,
    ]);
    return id;
  }

  async function customer(organizationId: string, over: { custom?: object; deletedDaysAgo?: number } = {}): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "customer_accounts"
         ("id","organization_id","email","password_hash","first_name","last_name","custom_field_values","organization_role_id","deleted_at","created_at","updated_at")
       values (?, ?, ?, 'x', 'Jan', 'Kowalski', ?::jsonb,
               (select "id" from "organization_roles" where "organization_id" = ? and "kind" = 'member' limit 1),
               ${over.deletedDaysAgo === undefined ? 'null' : `now() - interval '${over.deletedDaysAgo} days'`}, now(), now())`,
      [id, organizationId, `h3627-${id}@example.test`, JSON.stringify(over.custom ?? {}), organizationId],
    );
    return id;
  }

  const admin: TenantContext = { mode: 'all', actor: { kind: 'admin', id: TEST_ADMIN_ID } };
  const asAdmin = <T>(work: () => Promise<T>): Promise<T> => runWithTenantContext(admin, work);
  const call = (method: 'GET' | 'PATCH' | 'POST' | 'PUT', url: string, payload?: object, cookie = ADMIN) =>
    h.app.inject({ method, url, cookies: { b2b_session: cookie }, ...(payload ? { payload } : {}) });
  const historyUrl = (id: string, query = '') => `/api/v1/admin/customers/${id}/history${query}`;

  async function history(id: string, cookie = ADMIN, query = ''): Promise<RecordHistoryPage> {
    const res = await call('GET', historyUrl(id, query), undefined, cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    return RecordHistoryPageSchema.parse(res.json());
  }

  const rowsOf = (id: string) =>
    sql<Array<{ before: Record<string, unknown>; after: Record<string, unknown> }>>(
      'select "before", "after" from "customer_account_value_changes" where "customer_account_id" = ? order by "at"',
      [id],
    );

  const entry = (id: string, action: string, before: object | null, after: object | null, daysAgo: number) =>
    sql(
      `insert into "audit_log_entries" ("id","acted_at","action","object_type","object_id","state_before","state_after")
       values (?, now() - interval '${daysAgo} days', ?, 'customer_account', ?, ?::jsonb, ?::jsonb)`,
      [randomUUID(), action, id, before && JSON.stringify(before), after && JSON.stringify(after)],
    );

  beforeAll(async () => {
    h = await setupBackendServer();
    accounts = h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort');
    const defined = await call('POST', DEFINITIONS_URL, {
      entityType: 'customer',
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

    await withSystemScope('3627: administrators without the reach or a permission', async () => {
      const em = h.em().fork();
      const role = (code: string, permissions: string[]) => em.create(AdminRole, { code: `${code}_${stamp}`, name: code, permissions });
      const noCustomFields = role('h3627_customers', ['customers:read']);
      const noCustomers = role('h3627_orders', ['orders:read', 'audit_log:read']);
      let repRole = await em.findOne(AdminRole, { code: 'sales_representative' });
      if (!repRole) repRole = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: ['customers:read'] });
      repRole.permissions = [...new Set([...repRole.permissions, 'customers:read', 'custom_fields:read'])];
      await em.persist([noCustomFields, noCustomers, repRole]).flush();
      const user = (adminRoleId: string, label: string) =>
        em.create(AdminUser, { email: `h3627-${label}-${stamp}@scope.local`, passwordHash: 'x'.repeat(60), adminRoleId, firstName: 'H3627', lastName: label });
      const a = user(noCustomFields.id, 'no-cf');
      const b = user(noCustomers.id, 'none');
      const rep = user(repRole.id, 'rep');
      const owner = user(repRole.id, 'owner');
      await em.persist([a, b, rep, owner]).flush();
      repId = rep.id;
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

  it('shows the names and custom fields an edit changed, names the e-mail address only, and the audit log holds no value', async () => {
    const id = await customer(await organization(repId), { custom: { [TIER]: `S3627-GOLD-${stamp}` } });
    await asAdmin(() => accounts.updateProfile(id, { firstName: `S3627-NEW-${stamp}`, email: `s3627-new-${stamp}@example.test` }));
    const patched = await call('PATCH', `/api/v1/admin/customers/${id}/custom-fields`, { [TIER]: `S3627-SILVER-${stamp}` });
    expect(patched.statusCode, patched.body).toBe(200);

    for (const page of [await history(id), await history(id, REP)]) {
      expect(page.data.map(({ action, before, after }) => ({ action, before, after }))).toEqual([
        {
          action: 'customer.custom_fields.update',
          before: { customFieldValues: { [TIER]: `S3627-GOLD-${stamp}` } },
          after: { customFieldValues: { [TIER]: `S3627-SILVER-${stamp}` } },
        },
        {
          action: 'customer_account.update_profile',
          before: { firstName: 'Jan' },
          after: { firstName: `S3627-NEW-${stamp}`, changedFields: ['email'] },
        },
      ]);
      expect(page.data[1]!.actor).toMatchObject({ kind: 'admin', id: TEST_ADMIN_ID });
    }
    expect(JSON.stringify(await rowsOf(id))).not.toMatch(/email|@example/);

    const audit = await call('GET', '/api/v1/admin/audit-log');
    expect(audit.statusCode, audit.body).toBe(200);
    const entries = (audit.json().data as Array<Record<string, Record<string, unknown>>>).filter((one) => (one['objectId'] as unknown) === id);
    expect(entries.map((one) => [one['objectId'], one['action']])).toEqual([
      [id, 'customer.custom_fields.update'],
      [id, 'customer_account.update_profile'],
    ]);
    for (const one of entries) expect(one['stateAfter']).toMatchObject({ valueChangeId: expect.any(String) });
    expectNoAuditValues(entries as never, [`S3627-NEW-${stamp}`, `s3627-new-${stamp}@example.test`, 'S3627-GOLD', 'S3627-SILVER', 'Kowalski']);
  });

  it('neither shows nor names a custom field to a reader without custom_fields:read', async () => {
    const id = await customer(await organization(repId), { custom: { [TIER]: 'gold' } });
    await asAdmin(() => accounts.setCustomFieldValues(id, (current) => Promise.resolve({ ...current, [TIER]: 'platinum' })));
    const page = await history(id, NO_CUSTOM_FIELDS);
    expect(page.data).toHaveLength(1);
    expect(JSON.stringify(page)).not.toContain(TIER);
    expect(JSON.stringify(page)).not.toMatch(/customField|changedCustomFields|gold|platinum/i);
  });

  it('is the page’s: 403 without its permission, and the same 404 out of reach as for an unknown id', async () => {
    const id = await customer(await organization(ownerId));
    expect((await call('GET', historyUrl(id), undefined, NO_CUSTOMERS)).statusCode).toBe(403);
    const hidden = await call('GET', historyUrl(id), undefined, REP);
    const unknown = await call('GET', historyUrl(randomUUID()), undefined, REP);
    expect(hidden.statusCode).toBe(404);
    expect(unknown.statusCode).toBe(404);
    expect(hidden.json().error).toMatchObject({ code: unknown.json().error.code, message: unknown.json().error.message });
    expect((await call('GET', historyUrl(id, '?cursor=nonsense'))).statusCode).toBe(400);
  });

  it('after a move, a reader of limited reach sees the earlier fields by name only; a reader without a limit sees the values', async () => {
    const id = await customer(await organization(ownerId), { custom: { [TIER]: 'gold' } });
    await asAdmin(() => accounts.updateProfile(id, { firstName: 'Janina' }));
    await asAdmin(() => accounts.setCustomFieldValues(id, (current) => Promise.resolve({ ...current, [TIER]: 'silver' })));
    const target = await organization(repId);
    const moved = await call('POST', `/api/v1/admin/customers/${id}/organization`, { organizationId: target });
    expect(moved.statusCode, moved.body).toBeLessThan(300);
    await asAdmin(() => accounts.updateProfile(id, { lastName: 'Nowak' }));

    const statesOf = (page: RecordHistoryPage, action: string) =>
      page.data.filter((one) => one.action === action).map(({ before, after }) => [before, after]);
    const limited = await history(id, REP);
    expect(statesOf(limited, 'customer_account.update_profile')).toEqual([
      [{ lastName: 'Kowalski' }, { lastName: 'Nowak' }],
      [null, { changedFields: ['firstName'] }],
    ]);
    expect(statesOf(limited, 'customer.custom_fields.update')).toEqual([[null, { changedCustomFields: [TIER] }]]);
    expect(JSON.stringify(limited)).not.toMatch(/Janina|gold|silver/);
    // Who made the earlier change and when stay; the other company is not named.
    expect(limited.data.every(({ actor, actedAt }) => actor.id === TEST_ADMIN_ID && actedAt !== '')).toBe(true);
    const move = limited.data.find(({ action }) => action.startsWith('customer_account.organization'));
    expect(move?.after).toEqual({ changedFields: expect.arrayContaining(['organizationId']) });

    const unlimited = await history(id);
    expect(statesOf(unlimited, 'customer_account.update_profile')).toEqual([
      [{ lastName: 'Kowalski' }, { lastName: 'Nowak' }],
      [{ firstName: 'Jan' }, { firstName: 'Janina' }],
    ]);
    expect(statesOf(unlimited, 'customer.custom_fields.update')).toEqual([
      [{ customFieldValues: { [TIER]: 'gold' } }, { customFieldValues: { [TIER]: 'silver' } }],
    ]);
  });

  it('leaves neither a row nor an entry when the write is refused', async () => {
    const id = await customer(await organization(repId));
    const command = {
      action: 'customer_account.h3627_refused',
      objectType: 'customer_account',
      objectId: id,
      run: async ({ run }: { run: (child: Command<unknown>) => Promise<unknown> }) => {
        await run(makeUpdateCustomerAccountProfileCommand({ customerAccountId: id, patch: { firstName: 'Never' }, toRecord: (row) => row as never }) as Command<unknown>);
        throw new Error('h3627 refused');
      },
    } as unknown as Command<unknown>;
    const bus = (h.container.cradle as unknown as { commandBus: CommandBus }).commandBus;
    await expect(asAdmin(() => bus.run(command))).rejects.toThrow('h3627 refused');
    expect(await rowsOf(id)).toEqual([]);
    expect((await history(id)).data).toEqual([]);
  });

  it('reads the value before under the row’s lock: two edits at once make one chain', async () => {
    const id = await customer(await organization(repId));
    await asAdmin(() => Promise.all([accounts.updateProfile(id, { firstName: 'One' }), accounts.updateProfile(id, { firstName: 'Two' })]));
    const byBefore = new Map((await rowsOf(id)).map((row) => [row.before['firstName'], row.after['firstName']]));
    const first = byBefore.get('Jan') as string;
    expect([first, byBefore.get(first)].sort()).toEqual(['One', 'Two']);
  });

  it('serves no value an old entry holds, no reason of a support session, and pages by cursor', async () => {
    const id = await customer(await organization(repId));
    const whole = (over: object) => ({ id, email: 'jan@h3627.example', firstName: 'S3627-OLD', lastName: 'Kowalski', blockReason: 'S3627-REASON', customFieldValues: { [TIER]: 'S3627-CF' }, ...over });
    await entry(id, 'customer_account.update_profile', whole({}), whole({ firstName: 'S3627-OLDER', email: 'j@h3627.example', customFieldValues: {} }), 3);
    await entry(id, 'impersonation.start', null, { reason: 'S3627-TICKET', adminUserId: ownerId }, 2);
    await entry(id, 'mfa.recovery_code_used', null, { codesLeft: 3, ip: '192.0.2.7' }, 1);
    const page = await history(id);
    expect(page.data.map(({ action, before, after }) => [action, before, after])).toEqual([
      ['mfa.recovery_code_used', null, {}],
      ['impersonation.start', null, {}],
      ['customer_account.update_profile', {}, { changedFields: ['email', 'firstName'], changedCustomFields: [TIER] }],
    ]);
    expect(JSON.stringify(page)).not.toMatch(/S3627-|h3627\.example|192\.0\.2/);
    const first = await history(id, ADMIN, '?limit=2');
    expect(first.pagination).toMatchObject({ hasMore: true, limit: 2 });
    const second = await history(id, ADMIN, `?limit=2&cursor=${first.pagination.cursor}`);
    expect(second.data).toHaveLength(1);
    expect(second).toMatchObject({ truncated: false, pagination: { hasMore: false } });
  });

  it('names the group, says who blocked the account and whether a reason was given, never the reason', async () => {
    const id = await customer(await organization(repId));
    const groupId = randomUUID();
    await sql('insert into "customer_groups" ("id","code","name","created_at","updated_at") values (?, ?, ?, now(), now())', [groupId, `h3627_${stamp}`, `H3627 Group ${stamp}`]);
    await asAdmin(() => accounts.setCustomerGroup(id, { customerGroupId: groupId }));
    await asAdmin(() => accounts.block(id, { reason: 'S3627-BLOCK' }));
    const [blocked, grouped] = (await history(id)).data;
    expect(grouped).toMatchObject({ action: 'customer_account.group_assigned', after: { customerGroup: { name: `H3627 Group ${stamp}` } } });
    expect(JSON.stringify(grouped)).not.toContain(groupId);
    expect(blocked).toMatchObject({ action: 'customer_account.blocked', after: { hasBlockReason: true } });
    expect(JSON.stringify(blocked)).not.toContain('S3627-BLOCK');
  });

  it('a save that changes no value leaves neither a row nor an entry', async () => {
    const id = await customer(await organization(repId), { custom: { [TIER]: 'gold' } });
    await asAdmin(() => accounts.updateProfile(id, { firstName: 'Jan', lastName: 'Kowalski' }));
    await asAdmin(() => accounts.setCustomFieldValues(id, async (current) => ({ ...current, [TIER]: 'gold' })));
    expect(await rowsOf(id)).toEqual([]);
    expect((await history(id)).data).toEqual([]);
  });

  it('while its custom fields are being saved, a record that references the account is still written', async () => {
    const id = await customer(await organization(repId));
    await asAdmin(() =>
      accounts.setCustomFieldValues(id, async (current) => {
        await h
          .em()
          .fork()
          .transactional(async (em) => {
            await em.execute(`set local lock_timeout = '2s'`);
            await em.execute(
              `insert into "customer_account_value_changes" ("id","customer_account_id","before","after","at") values (?, ?, '{}'::jsonb, '{}'::jsonb, now())`,
              [randomUUID(), id],
            );
          });
        return { ...current, [TIER]: 'gold' };
      }),
    );
    expect(await rowsOf(id)).toHaveLength(2);
  });

  it('deletes the values when the account is anonymised; a row found later puts it back on the list, once', async () => {
    const reads = h.container.resolve<CustomerAccountReadPort>('customerAccountReadPort');
    const id = await customer(await organization(repId));
    await asAdmin(() => accounts.updateProfile(id, { lastName: 'Nowak' }));
    await asAdmin(() => accounts.setCustomFieldValues(id, async (current) => ({ ...current, [TIER]: 'h3627-gold' })));
    expect(await rowsOf(id)).toHaveLength(2);
    await sql(`update "customer_accounts" set "deleted_at" = now() - interval '400 days' where "id" = ?`, [id]);
    const sweep = <T>(work: () => Promise<T>) => withSystemScope('3627: the retention sweep', work);
    const due = async () => (await sweep(() => reads.listDueForAnonymization(CUTOFF))).some((account) => account.id === id);
    expect(await due()).toBe(true);
    await sweep(() => accounts.anonymize(id));
    expect(await rowsOf(id)).toEqual([]);
    expect(await due()).toBe(false);
    expect(JSON.stringify(await history(id))).not.toMatch(/Kowalski|Nowak|h3627-gold/);

    await sql(
      `insert into "customer_account_value_changes" ("id","customer_account_id","before","after","at") values (?, ?, '{"lastName":"Kowalski"}'::jsonb, '{"lastName":"Nowak"}'::jsonb, now())`,
      [randomUUID(), id],
    );
    expect(await due()).toBe(true);
    await sweep(() => accounts.anonymize(id));
    expect(await rowsOf(id)).toEqual([]);
    expect(await due()).toBe(false);
  });
});
