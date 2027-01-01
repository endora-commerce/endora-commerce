import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS as ACCOUNTS,
  defineModuleErrorCodes,
  toHookableActionDeclaration,
  type CustomerAccountCreateHookData,
} from '@endora-commerce/contracts';
import { CommandBus, CommandHookRefusal, type CommandHookEntry } from '@endora-commerce/platform/commands';
import { AuditLogService } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { customerAccountCommandsFor, personalOrganizationProvisionFor } from '../../helpers/customer-account-ports.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { TEST_BUYER_SELF_SERVICE_GRANTS } from '../../helpers/sales-channels-service.js';
import { TEST_ADMIN_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
// **`dist`, not `src`**, as `customer-account-ports.ts` explains: these
// value-import the module's code beside the entity the ORM registered.
import { prepareCustomerAccountCreate } from '../../../../packages/modules/customer_accounts/dist/backend/commands/customer-account-create.command.js';
import { makeRegisterSocialCommand } from '../../../../packages/modules/customer_accounts/dist/backend/commands/customer-account-register-social.command.js';
import { toCustomerAccountRecord } from '../../../../packages/modules/customer_accounts/dist/backend/services/customer-account-ports.js';

/**
 * `customer_accounts`' hookable actions on Postgres (`specs/193-admin-form-extensions/`
 * FR-110, `contracts/hookable-writers.md` §1). A hook module (`acme_erp`,
 * registered here as a deployment's overlay would) takes part in real writes
 * of `customerAccountCommandPort`, on a Command Bus whose hook registry holds
 * its hooks:
 *
 *  - for `customer_account.create`, `customer_account.update_profile` and
 *    `customer.custom_fields.update`, the `command_outbox` row exists only once
 *    the write has committed — not on another connection while the
 *    `beforeCommit` hook runs — and carries list-1 data; a veto leaves no row
 *    change, no new account, no entry and no outbox row;
 *  - issue #2023 — the two self-registrations, `customer_account.register_standalone`
 *    (`createStandalone`) and `customer_account.register_social` (the federated
 *    sign-in), run `customer_account.create` as their child, so its hooks run
 *    on them too, and a veto rolls back the account and its personal
 *    Organization together.
 */

const HOOK_MODULE = 'acme_erp';
const ACME = defineModuleErrorCodes(['ACME_ERP_REFUSED']);
const PASSWORD = 'correct horse battery staple';

type Ref = (typeof ACCOUNTS)[keyof typeof ACCOUNTS];

describe('customer_accounts hookable actions on Postgres (193 FR-110, #2023)', () => {
  let h: BackendServerHandle;
  let memberRoleId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    memberRoleId = await predefinedRoleIdOf(h.orm.em.fork(), TEST_ORGANIZATION_ID, 'member');
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /** Reads on a connection of their own: only what has committed. */
  const committed = () => h.orm.em.fork().getConnection();

  async function outboxRowsFor(objectId: string): Promise<Array<{ action: string; data: Record<string, unknown> }>> {
    return (await committed().execute(
      `select "action", "data" from "command_outbox" where "object_id" = ? and "hook_module" = ? order by "sequence"`,
      [objectId, HOOK_MODULE],
    )) as Array<{ action: string; data: Record<string, unknown> }>;
  }

  /** The actions recorded for an object, sorted: a root and its child record in one transaction. */
  async function auditActionsFor(objectId: string): Promise<string[]> {
    const rows = (await committed().execute(`select "action" from "audit_log_entries" where "object_id" = ?`, [
      objectId,
    ])) as Array<{ action: string }>;
    return rows.map((row) => row.action).sort();
  }

  async function accountRow(where: { id: string } | { email: string }): Promise<Record<string, unknown> | undefined> {
    const [column, value] = 'id' in where ? ['id', where.id] : ['email', where.email];
    const [row] = (await committed().execute(
      `select "id", "email", "first_name", "last_name", "organization_id", "custom_field_values", "password_set_at", "email_verified_at" ` +
        `from "customer_accounts" where "${column}" = ?`,
      [value],
    )) as Array<Record<string, unknown>>;
    return row;
  }

  async function personalOrganizationsOf(customerAccountId: string): Promise<number> {
    const [row] = (await committed().execute(
      `select count(*)::int as n from "organizations" where "personal_account_id" = ?`,
      [customerAccountId],
    )) as Array<{ n: number }>;
    return row!.n;
  }

  /** `customerAccountCommandPort` on a bus with `acme_erp`'s hooks on all three actions. */
  function compose(options: { veto?: boolean } = {}) {
    const calls: Array<{ action: string; objectId: string; data: unknown; extension: unknown; rowsMeanwhile: number }> = [];
    const before = (ref: Ref): CommandHookEntry => ({
      id: `check-${ref.action.replace(/[._]+/g, '-')}`,
      on: ref,
      phase: 'beforeCommit',
      handler: async (ctx) => {
        const [meanwhile] = (await committed().execute(
          `select count(*)::int as n from "command_outbox" where "object_id" = ? and "hook_module" = ? and "action" = ?`,
          [ctx.objectId, HOOK_MODULE, ctx.action],
        )) as Array<{ n: number }>;
        calls.push({ action: ctx.action, objectId: ctx.objectId, data: ctx.data, extension: ctx.extension, rowsMeanwhile: meanwhile!.n });
        if (options.veto) throw new CommandHookRefusal(409, ACME.ACME_ERP_REFUSED, 'The ERP refuses this write.');
      },
    });
    const after = (ref: Ref): CommandHookEntry => ({
      id: `sync-${ref.action.replace(/[._]+/g, '-')}`,
      on: ref,
      phase: 'afterCommit',
      handler: async () => undefined,
    });
    const refs = [ACCOUNTS.create, ACCOUNTS.updateProfile, ACCOUNTS.customFieldsUpdate];
    const hooks = sealedCommandHookRegistry({
      hookableActions: Object.values(ACCOUNTS).map((ref) => ({ moduleId: 'customer_accounts', ...toHookableActionDeclaration(ref) })),
      moduleDependencies: { [HOOK_MODULE]: ['customer_accounts'] },
      hooks: [{ moduleId: HOOK_MODULE, entries: [...refs.map(before), ...refs.map(after)] }],
    });
    const events = new EventBus();
    const audit = new AuditLogService(() => h.orm.em.fork());
    const bus = new CommandBus(h.orm, audit, events, { hooks, buyerSelfServiceGrants: TEST_BUYER_SELF_SERVICE_GRANTS });
    const port = customerAccountCommandsFor(() => h.orm.em.fork(), audit, { commandBus: bus, events });
    return { calls, bus, port };
  }

  const asAdmin = <T>(fn: () => Promise<T>): Promise<T> =>
    withSystemScopeActingFor(TEST_ADMIN_ID, 'customer_accounts integration test: hookable actions', fn);

  const email = () => `s2023-${randomUUID()}@example.test`;

  async function member(port: ReturnType<typeof compose>['port']) {
    return asAdmin(() =>
      port.create({
        email: email(),
        password: PASSWORD,
        firstName: 'Ada',
        lastName: 'Lovelace',
        organizationId: TEST_ORGANIZATION_ID,
        organizationRoleId: memberRoleId,
      }),
    );
  }

  const LIST_1_KEYS = ['changedCustomFields', 'changedFields', 'customerAccountId', 'organizationId'];

  describe('the three hookable actions', () => {
    it('customer_account.create: the outbox row exists only at commit, with list-1 data', async () => {
      const { calls, port } = compose();
      const address = email();
      const created = await asAdmin(() =>
        port.create(
          { email: address, password: PASSWORD, firstName: 'Ada', lastName: 'Lovelace', organizationId: TEST_ORGANIZATION_ID, organizationRoleId: memberRoleId },
          { extensions: { [HOOK_MODULE]: { code: 'E-1' } } },
        ),
      );

      expect(calls.map((call) => [call.action, call.objectId, call.extension, call.rowsMeanwhile])).toEqual([
        ['customer_account.create', created.id, { code: 'E-1' }, 0],
      ]);
      const rows = await outboxRowsFor(created.id);
      expect(rows).toEqual([
        {
          action: 'customer_account.create',
          data: {
            customerAccountId: created.id,
            organizationId: TEST_ORGANIZATION_ID,
            changedFields: ['email', 'firstName', 'lastName', 'organizationId', 'organizationRoleId'],
            changedCustomFields: [],
          },
        },
      ]);
      expect(Object.keys(rows[0]!.data).sort()).toEqual(LIST_1_KEYS);
      expect(JSON.stringify(rows)).not.toContain(address);
    });

    it('customer_account.update_profile: the outbox row exists only at commit, with list-1 data', async () => {
      const { calls, port } = compose();
      const account = await member(port);
      await asAdmin(() => port.updateProfile(account.id, { firstName: 'Augusta' }));

      const update = calls.filter((call) => call.action === 'customer_account.update_profile');
      expect(update.map((call) => [call.objectId, call.rowsMeanwhile])).toEqual([[account.id, 0]]);
      const rows = (await outboxRowsFor(account.id)).filter((row) => row.action === 'customer_account.update_profile');
      expect(rows).toEqual([
        {
          action: 'customer_account.update_profile',
          data: { customerAccountId: account.id, organizationId: TEST_ORGANIZATION_ID, changedFields: ['firstName'], changedCustomFields: [] },
        },
      ]);
      expect(JSON.stringify(rows)).not.toContain('Augusta');
    });

    it('customer.custom_fields.update: the outbox row exists only at commit, with list-1 data', async () => {
      const { calls, port } = compose();
      const account = await member(port);
      await asAdmin(() => port.setCustomFieldValues(account.id, async (current) => ({ ...current, tier: 'S2023-GOLD' })));

      const update = calls.filter((call) => call.action === 'customer.custom_fields.update');
      expect(update.map((call) => [call.objectId, call.rowsMeanwhile])).toEqual([[account.id, 0]]);
      const rows = (await outboxRowsFor(account.id)).filter((row) => row.action === 'customer.custom_fields.update');
      expect(rows).toEqual([
        {
          action: 'customer.custom_fields.update',
          data: { customerAccountId: account.id, organizationId: TEST_ORGANIZATION_ID, changedFields: [], changedCustomFields: ['tier'] },
        },
      ]);
      expect(JSON.stringify(rows)).not.toContain('S2023-GOLD');
    });

    it('a veto on each leaves no row change, no new account, no entry and no outbox row', async () => {
      const account = await member(compose().port);
      const before = await accountRow({ id: account.id });
      const entries = await auditActionsFor(account.id);
      const outbox = await outboxRowsFor(account.id);
      const { calls, port } = compose({ veto: true });
      const address = email();

      await expect(
        asAdmin(() =>
          port.create({
            email: address,
            password: PASSWORD,
            firstName: 'Ada',
            lastName: 'Lovelace',
            organizationId: TEST_ORGANIZATION_ID,
            organizationRoleId: memberRoleId,
          }),
        ),
      ).rejects.toMatchObject({ statusCode: 409, code: 'ACME_ERP_REFUSED' });
      await expect(asAdmin(() => port.updateProfile(account.id, { firstName: 'Vetoed' }))).rejects.toMatchObject({
        code: 'ACME_ERP_REFUSED',
      });
      await expect(
        asAdmin(() => port.setCustomFieldValues(account.id, async (current) => ({ ...current, tier: 'vetoed' }))),
      ).rejects.toMatchObject({ code: 'ACME_ERP_REFUSED' });

      expect(calls.map((call) => call.action)).toEqual([
        'customer_account.create',
        'customer_account.update_profile',
        'customer.custom_fields.update',
      ]);
      const vetoedId = calls[0]!.objectId;
      expect(await accountRow({ email: address })).toBeUndefined();
      expect(await auditActionsFor(vetoedId)).toEqual([]);
      expect(await outboxRowsFor(vetoedId)).toEqual([]);
      expect(await accountRow({ id: account.id })).toEqual(before);
      expect(await auditActionsFor(account.id)).toEqual(entries);
      expect(await outboxRowsFor(account.id)).toEqual(outbox);
    });
  });

  describe('the self-registrations run customer_account.create as a child (#2023)', () => {
    it('createStandalone: the create hook runs at the child, and its outbox row names the personal Organization', async () => {
      const { calls, port } = compose();
      const address = email();
      const created = await withSystemScope('test: a sign-up connector', () =>
        port.createStandalone({ email: address, password: PASSWORD, firstName: 'Solo', lastName: 'Buyer' }),
      );

      expect(calls.map((call) => [call.action, call.objectId, call.rowsMeanwhile])).toEqual([['customer_account.create', created.id, 0]]);
      expect((calls[0]!.data as CustomerAccountCreateHookData).customerAccount).toMatchObject({
        id: created.id,
        email: address,
        organizationId: created.organizationId,
      });
      expect(created.organizationId).not.toBe(TEST_ORGANIZATION_ID);
      expect(await personalOrganizationsOf(created.id)).toBe(1);
      expect(await outboxRowsFor(created.id)).toEqual([
        {
          action: 'customer_account.create',
          data: {
            customerAccountId: created.id,
            organizationId: created.organizationId,
            changedFields: ['email', 'firstName', 'lastName', 'organizationId', 'organizationRoleId'],
            changedCustomFields: [],
          },
        },
      ]);
      expect(await auditActionsFor(created.id)).toEqual(['customer_account.create', 'customer_account.register_standalone']);
    });

    it('createStandalone: a create hook that refuses writes no account, no personal Organization and no entry', async () => {
      const { calls, port } = compose({ veto: true });
      const address = email();

      await expect(
        withSystemScope('test: a sign-up connector', () =>
          port.createStandalone({ email: address, password: PASSWORD, firstName: 'Solo', lastName: 'Buyer' }),
        ),
      ).rejects.toMatchObject({ statusCode: 409, code: 'ACME_ERP_REFUSED' });

      expect(calls.map((call) => call.action)).toEqual(['customer_account.create']);
      const id = calls[0]!.objectId;
      expect(await accountRow({ email: address })).toBeUndefined();
      expect(await personalOrganizationsOf(id)).toBe(0);
      expect(await auditActionsFor(id)).toEqual([]);
      expect(await outboxRowsFor(id)).toEqual([]);
    });

    async function registerSocial(bus: CommandBus, address: string) {
      const seam = personalOrganizationProvisionFor(() => h.orm.em.fork());
      const account = await prepareCustomerAccountCreate(
        { email: address, password: randomUUID() + randomUUID(), firstName: '', lastName: '', emailVerified: true },
        { toRecord: (row) => toCustomerAccountRecord(row, false), personalMembership: () => seam },
        { passwordChosen: false },
      );
      const [channel] = (await committed().execute(`select "id" from "sales_channels" order by "code" limit 1`)) as Array<{ id: string }>;
      return withSystemScope('test: a federated sign-in', () =>
        bus.run(
          makeRegisterSocialCommand(
            {
              personalOrganizations: seam,
              buyerSelfService: TEST_BUYER_SELF_SERVICE_GRANTS.grant('customer_accounts', 'customer_account.register_social'),
            },
            { account, email: address, salesChannelId: channel!.id },
          ),
        ),
      );
    }

    it('register_social: the create hook runs at the child, on an account with no password on record', async () => {
      const { calls, bus } = compose();
      const address = email();
      const created = await registerSocial(bus, address);

      expect(calls.map((call) => [call.action, call.objectId, call.rowsMeanwhile])).toEqual([['customer_account.create', created.id, 0]]);
      expect((calls[0]!.data as CustomerAccountCreateHookData).customerAccount).toMatchObject({
        id: created.id,
        email: address,
        organizationId: created.organizationId,
      });
      expect(await personalOrganizationsOf(created.id)).toBe(1);
      const row = await accountRow({ id: created.id });
      expect(row).toMatchObject({ first_name: '', last_name: '', password_set_at: null });
      expect(row!['email_verified_at']).not.toBeNull();
      expect((await outboxRowsFor(created.id)).map((outbox) => [outbox.action, outbox.data['organizationId']])).toEqual([
        ['customer_account.create', created.organizationId],
      ]);
      expect(await auditActionsFor(created.id)).toEqual(['customer_account.create', 'customer_account.register_social']);
    });

    it('register_social: a create hook that refuses writes no account, no personal Organization and no entry', async () => {
      const { calls, bus } = compose({ veto: true });
      const address = email();

      await expect(registerSocial(bus, address)).rejects.toMatchObject({ statusCode: 409, code: 'ACME_ERP_REFUSED' });

      expect(calls.map((call) => call.action)).toEqual(['customer_account.create']);
      const id = calls[0]!.objectId;
      expect(await accountRow({ email: address })).toBeUndefined();
      expect(await personalOrganizationsOf(id)).toBe(0);
      expect(await auditActionsFor(id)).toEqual([]);
      expect(await outboxRowsFor(id)).toEqual([]);
    });
  });
});
