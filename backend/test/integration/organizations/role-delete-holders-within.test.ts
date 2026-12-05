import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
// **`dist`**, as `customer_accounts/organization-reads-within.test.ts` imports its
// module: the deletion has no published Command factory, so a parent runs the
// module's own, with the deps the composed role service was built with.
import {
  makeDeleteOrganizationRoleCommand,
  type DeleteOrganizationRoleCommandDeps,
} from '../../../../packages/modules/organizations/dist/backend/commands/organization-role-delete.command.js';
import { entityManagerRoleStore } from '../../../../packages/modules/organizations/dist/backend/services/organization-role-store.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #2241 — `organization_role.delete` reads the role's holders through
 * `customerAccountRoleCommandPort.holdersOfWithin`, on **its own transaction**.
 * Read through `holdersOf`, on another pooled connection, the read held a
 * second connection while the Command's transaction held the Organization
 * `for update`, and it could not see what that transaction had written.
 *
 * Each case runs the deletion as the **child** of a test parent that has just
 * given an account the role on the same transaction, so only a read on that
 * transaction finds the holder:
 *
 *  (a) with a replacement, the holder is moved — where the read on another
 *      connection found nobody and the role row's delete failed its foreign key;
 *  (b) without one, the deletion is refused `422
 *      ORGANIZATION_ROLE_REPLACEMENT_REQUIRED` — where the read on another
 *      connection waved it through to the same foreign-key failure.
 */
describe('organization_role.delete reads the holders on its own transaction (#2241)', () => {
  let h: BackendServerHandle;
  let bus: CommandBus;
  let deleteDeps: DeleteOrganizationRoleCommandDeps;
  const asWorker = <T>(fn: () => Promise<T>): Promise<T> => enterSystemScope('test: role delete holders within', fn);

  async function sql<T>(em: EntityManager, statement: string, params: unknown[] = []): Promise<T[]> {
    return (await em.execute(statement, params)) as T[];
  }

  const committed = () => h.em().fork();

  /** A company Organization, committed; its predefined roles come from the insert trigger. */
  async function company(): Promise<string> {
    const id = randomUUID();
    await sql(
      committed(),
      `insert into "organizations"
         ("id","name","tax_id","status","vat_status","registered_address","path","created_at","updated_at")
       values (?, 'Role delete holders within', ?, 'active', 'vat_payer', '{}'::jsonb, ?, now(), now())`,
      [id, `HW${id.replace(/-/g, '').slice(0, 12).toUpperCase()}`, `/${id}/`],
    );
    return id;
  }

  async function predefinedRole(organizationId: string, kind: 'administrator' | 'member'): Promise<string> {
    const [row] = await sql<{ id: string }>(
      committed(),
      `select "id" from "organization_roles" where "organization_id" = ? and "kind" = ?`,
      [organizationId, kind],
    );
    return row!.id;
  }

  /** A committed custom role, at version 1. */
  async function customRole(organizationId: string): Promise<string> {
    const id = randomUUID();
    const name = `Holders within ${id.slice(0, 8)}`;
    await sql(
      committed(),
      `insert into "organization_roles"
         ("id","organization_id","kind","name","name_normalized","permissions","version","created_at","updated_at")
       values (?, ?, 'custom', ?, ?, '{}', 1, now(), now())`,
      [id, organizationId, name, name.toLowerCase()],
    );
    return id;
  }

  /** An account holding `organizationRoleId`, on `em`. */
  async function insertAccount(em: EntityManager, organizationId: string, organizationRoleId: string): Promise<string> {
    const id = randomUUID();
    await sql(
      em,
      `insert into "customer_accounts"
         ("id","organization_id","email","password_hash","first_name","last_name","organization_role_id","created_at","updated_at")
       values (?, ?, ?, 'x', 'Ada', 'Within', ?, now(), now())`,
      [id, organizationId, `${id.slice(0, 8)}@role-delete-holders-within.example`, organizationRoleId],
    );
    return id;
  }

  /** A test parent whose body runs a child on its transaction; it records no entry of its own. */
  function parent(body: (em: EntityManager, run: <T>(command: Command<T>) => Promise<T>) => Promise<unknown>): Command<unknown> {
    return {
      action: 'test.role_delete_holders_within.parent',
      objectType: 'organization',
      objectId: randomUUID(),
      run: async ({ em, run }) => ({ result: await body(em as EntityManager, run!), skipAudit: true }),
    };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    bus = h.container.resolve<CommandBus>('commandBus');
    // The composed role service's own deps — the wiring under test, not a stand-in.
    const service = h.container.resolve<{ deps: Pick<DeleteOrganizationRoleCommandDeps, 'catalogue'> & { customerAccountRoles: DeleteOrganizationRoleCommandDeps['accounts'] } }>(
      'organizationRoleService',
    );
    expect(service.deps, 'the composed organizationRoleService exposes its deps').toBeDefined();
    deleteDeps = { catalogue: service.deps.catalogue, store: entityManagerRoleStore, accounts: service.deps.customerAccountRoles };
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('(a) moves a holder the parent gave the role on the same transaction to the replacement', async () => {
    const organizationId = await company();
    const roleId = await customRole(organizationId);
    const memberRoleId = await predefinedRole(organizationId, 'member');
    let holder = '';

    const result = await asWorker(() =>
      bus.run(
        parent(async (tem, run) => {
          holder = await insertAccount(tem, organizationId, roleId);
          return run(
            makeDeleteOrganizationRoleCommand(deleteDeps, {
              organizationId,
              roleId,
              expectedVersion: 1,
              replacementRoleId: memberRoleId,
            }) as Command<unknown>,
          );
        }),
      ),
    );

    expect(result).toEqual({ reassignedMembers: 1, reassignedInvitations: 0 });
    const [account] = await sql<{ organization_role_id: string }>(
      committed(),
      `select "organization_role_id" from "customer_accounts" where "id" = ?`,
      [holder],
    );
    expect(account!.organization_role_id).toBe(memberRoleId);
    expect(await sql(committed(), `select 1 from "organization_roles" where "id" = ?`, [roleId])).toHaveLength(0);
  });

  it('(b) refuses 422 ORGANIZATION_ROLE_REPLACEMENT_REQUIRED for a role the parent gave a holder on the same transaction', async () => {
    const organizationId = await company();
    const roleId = await customRole(organizationId);

    const outcome = asWorker(() =>
      bus.run(
        parent(async (tem, run) => {
          await insertAccount(tem, organizationId, roleId);
          return run(makeDeleteOrganizationRoleCommand(deleteDeps, { organizationId, roleId, expectedVersion: 1 }) as Command<unknown>);
        }),
      ),
    );

    await expect(outcome).rejects.toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.ORGANIZATION_ROLE_REPLACEMENT_REQUIRED,
    });
    expect(await sql(committed(), `select 1 from "organization_roles" where "id" = ?`, [roleId])).toHaveLength(1);
  });
});
