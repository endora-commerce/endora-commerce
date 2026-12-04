import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  type CustomerAccountCommandPort,
  type CustomerAccountRoleCommandPort,
  type MembershipPort,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
// **`dist`**, as `helpers/customer-account-ports.ts` imports this module: the
// block and the deletion have no published Command factory, so a parent runs
// the module's own, with the deps the composed port was built with.
import {
  makeBlockCustomerAccountCommand,
  makeSoftDeleteCustomerAccountCommand,
  type CustomerAccountLifecycleCommandDeps,
} from '../../../../packages/modules/customer_accounts/dist/backend/commands/customer-account-lifecycle.commands.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #1966 — what `customer_accounts`' Commands read of an Organization they
 * read on **their own transaction**, through `organizations`'
 * `PersonalOrganizationProvisionApi`: whether it is personal (the depletion
 * guard's exemption), the target of a move, and its roles. Read on another
 * pooled connection, as they were, each held a second connection while the
 * Command's transaction held the first, and none saw what that transaction
 * had written.
 *
 * Each case runs the account Command as the **child** of a test parent that has
 * just written the Organization on the same transaction:
 *
 *  (a) the parent converts a personal Organization to a company, then blocks or
 *      deletes its sole administrator — refused `409 ORG_OWNER_DEPLETION`, not
 *      waved through as a personal Organization's end;
 *  (b) the parent inserts a company with two administrators, then demotes one —
 *      which succeeds, where the role cache on another connection found no role;
 *  (c) the parent creates a company, then moves an account into it — which
 *      succeeds, where `findById` on another connection found no Organization.
 */
describe('customer_accounts Commands read the Organization on their own transaction (#1966)', () => {
  let h: BackendServerHandle;
  let bus: CommandBus;
  let lifecycleDeps: CustomerAccountLifecycleCommandDeps;
  let roleCommands: CustomerAccountRoleCommandPort;
  let membership: MembershipPort;
  const asWorker = <T>(fn: () => Promise<T>): Promise<T> => enterSystemScope('test: organization reads within', fn);

  async function sql<T>(em: EntityManager, statement: string, params: unknown[] = []): Promise<T[]> {
    return (await em.execute(statement, params)) as T[];
  }

  /** An Organization row, on `em`; its roles come from the insert trigger. */
  async function insertOrganization(em: EntityManager, personal: boolean): Promise<string> {
    const id = randomUUID();
    await sql(
      em,
      `insert into "organizations"
         ("id","name","tax_id","is_personal","status","vat_status","registered_address","path","created_at","updated_at")
       values (?, ?, ?, ?, 'active', ?, '{}'::jsonb, ?, now(), now())`,
      [
        id,
        `Reads within ${id.slice(0, 8)}`,
        personal ? null : taxIdFor(id),
        personal,
        personal ? 'vat_exempt' : 'vat_payer',
        `/${id}/`,
      ],
    );
    return id;
  }

  function taxIdFor(id: string): string {
    return `RW${id.replace(/-/g, '').slice(0, 12).toUpperCase()}`;
  }

  async function roleId(em: EntityManager, organizationId: string, kind: 'administrator' | 'member'): Promise<string> {
    const [row] = await sql<{ id: string }>(
      em,
      `select "id" from "organization_roles" where "organization_id" = ? and "kind" = ?`,
      [organizationId, kind],
    );
    return row!.id;
  }

  async function insertAccount(em: EntityManager, organizationId: string, kind: 'administrator' | 'member'): Promise<string> {
    const id = randomUUID();
    await sql(
      em,
      `insert into "customer_accounts"
         ("id","organization_id","email","password_hash","first_name","last_name","organization_role_id","created_at","updated_at")
       values (?, ?, ?, 'x', 'Ada', 'Within', ?, now(), now())`,
      [id, organizationId, `${id.slice(0, 8)}@reads-within.example`, await roleId(em, organizationId, kind)],
    );
    return id;
  }

  const committed = () => h.em().fork();

  /** A test parent whose body runs a child on its transaction; it records no entry of its own. */
  function parent(body: (em: EntityManager, run: <T>(command: Command<T>) => Promise<T>) => Promise<unknown>): Command<unknown> {
    return {
      action: 'test.organization_reads_within.parent',
      objectType: 'organization',
      objectId: randomUUID(),
      run: async ({ em, run }) => ({ result: await body(em as EntityManager, run!), skipAudit: true }),
    };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    bus = h.container.resolve<CommandBus>('commandBus');
    // The composed port's own deps — the wiring under test, not a stand-in.
    const port = h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort');
    lifecycleDeps = (port as unknown as { deps: CustomerAccountLifecycleCommandDeps }).deps;
    expect(lifecycleDeps, 'the composed customerAccountCommandPort exposes its deps').toBeDefined();
    roleCommands = h.container.resolve<CustomerAccountRoleCommandPort>('customerAccountRoleCommandPort');
    membership = h.container.resolve<MembershipPort>('membershipPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it.each([
    ['block', (id: string) => makeBlockCustomerAccountCommand(lifecycleDeps, { customerAccountId: id, reason: null })],
    ['soft delete', (id: string) => makeSoftDeleteCustomerAccountCommand(lifecycleDeps, { customerAccountId: id })],
  ] as const)(
    '(a) a %s of the sole administrator after the parent converted the Organization to a company is refused 409 ORG_OWNER_DEPLETION',
    async (_name, command) => {
      const em = committed();
      const organizationId = await insertOrganization(em, true);
      const admin = await insertAccount(em, organizationId, 'administrator');

      const outcome = asWorker(() =>
        bus.run(
          parent(async (tem, run) => {
            await sql(tem, `update "organizations" set "is_personal" = false, "tax_id" = ? where "id" = ?`, [
              taxIdFor(organizationId),
              organizationId,
            ]);
            return run(command(admin) as Command<unknown>);
          }),
        ),
      );

      await expect(outcome).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.ORG_OWNER_DEPLETION });
      const [row] = await sql<{ blocked_at: Date | null; deleted_at: Date | null }>(
        committed(),
        `select "blocked_at", "deleted_at" from "customer_accounts" where "id" = ?`,
        [admin],
      );
      expect(row).toEqual({ blocked_at: null, deleted_at: null });
    },
  );

  it('(b) demotes one of two administrators of a company the parent inserted on the same transaction', async () => {
    let organizationId = '';
    let demoted = '';
    const result = await asWorker(() =>
      bus.run(
        parent(async (tem, run) => {
          organizationId = await insertOrganization(tem, false);
          demoted = await insertAccount(tem, organizationId, 'administrator');
          await insertAccount(tem, organizationId, 'administrator');
          return run(
            roleCommands.changeRole({
              organizationId,
              customerAccountId: demoted,
              roleId: await roleId(tem, organizationId, 'member'),
            }) as Command<unknown>,
          );
        }),
      ),
    );

    expect(result).toMatchObject({ organizationId, customerAccountId: demoted });
    const [row] = await sql<{ kind: string }>(
      committed(),
      `select r."kind" from "customer_accounts" a join "organization_roles" r on r."id" = a."organization_role_id" where a."id" = ?`,
      [demoted],
    );
    expect(row!.kind).toBe('member');
  });

  it('(c) moves an account into a company the parent created on the same transaction', async () => {
    const em = committed();
    const from = await insertOrganization(em, false);
    await insertAccount(em, from, 'administrator');
    const mover = await insertAccount(em, from, 'member');
    let target = '';

    await asWorker(() =>
      bus.run(
        parent(async (tem, run) => {
          target = await insertOrganization(tem, false);
          return run(
            membership.changeCommand({ customerAccountId: mover, organizationId: target, source: 'integration' }) as unknown as Command<unknown>,
          );
        }),
      ),
    );

    const [row] = await sql<{ organization_id: string; kind: string }>(
      committed(),
      `select a."organization_id", r."kind" from "customer_accounts" a
         join "organization_roles" r on r."id" = a."organization_role_id" where a."id" = ?`,
      [mover],
    );
    expect(row).toEqual({ organization_id: target, kind: 'member' });
  });
});
