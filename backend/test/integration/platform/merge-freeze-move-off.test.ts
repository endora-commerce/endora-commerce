import { randomUUID } from 'node:crypto';
import type { EntityName } from '@mikro-orm/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT,
  recordMergeScopeReason,
  type MembershipPort,
  type RecordMergeHostType,
} from '@endora-commerce/contracts';
import type { RecordMergeService } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { runWithTenantContext, type TenantContext } from '../../../src/tenancy/tenant-context.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import {
  composedOrganizationParticipant,
  insertCompanyOrganization,
  insertOrganizationPair,
} from '../../helpers/organization-merge-conformance.js';
// The process's frozen set, at the platform's build output as the server loads
// it (the precedent is `helpers/channel-bridges.ts`); it is not on the tenancy
// barrel. Cleared after each case so no freeze outlives the case that set it.
import { mergeFreezeState } from '../../../../packages/platform/dist/tenancy/merge-freeze.js';

/**
 * Issue #2294 (`specs/192-organization-merge/research-2294.md` D2, D5) — the
 * freeze also holds a write that moves a row **out of** the frozen loser.
 * FR-004's subject is the loser, not the value a write sets: a row moved off
 * it mid-merge escapes its participant's disposition, its audit entry with the
 * merge id and the finalize sweep. Over a real composition and a real
 * MikroORM flush, so the change set's true `originalEntity` keys are what the
 * reference guard reads, for an `@OrgScoped` row moved through its owner's
 * port, `@OrgScoped` and `@GlobalEntity` rows moved by an ORM flush, and a
 * polymorphic reference to the Project host. The merge's own move and writes
 * that leave no frozen record behind are unaffected.
 */
describe('the merge freeze refuses a move off the frozen loser (#2294)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterEach(() => {
    mergeFreezeState.clear();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const admin: TenantContext = { mode: 'all', actor: { kind: 'admin', id: TEST_ADMIN_ID } };
  const asAdmin = <T>(fn: () => Promise<T>): Promise<T> => runWithTenantContext(admin, fn);

  const cradle = () =>
    h.container.cradle as unknown as {
      membershipPort: MembershipPort;
      recordMergeService: RecordMergeService;
    };

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;

  async function column(table: string, name: string, id: string): Promise<unknown> {
    const [found] = await sql<Array<Record<string, unknown>>>(`select "${name}" from "${table}" where "id" = ?`, [id]);
    return found![name];
  }

  /** A running merge of `loserId` into `survivorId`, recorded and announced as the start route does (the loser frozen). */
  async function beginRunning(hostType: RecordMergeHostType, ids: { survivorId: string; loserId: string }) {
    const record = await h
      .em()
      .fork()
      .transactional((tx) =>
        cradle().recordMergeService.begin(tx as never, {
          hostType,
          survivorId: ids.survivorId,
          loserId: ids.loserId,
          fieldChoices: {},
          customFieldChoices: {},
          actor: { kind: 'system', actorAdminUserId: null, impersonatedCustomerAccountId: null },
          source: null,
        }),
      );
    await cradle().recordMergeService.announce(record.id);
    expect(mergeFreezeState.isFrozen(hostType, ids.loserId)).toBe(true);
    return record;
  }

  /** The composed entity class named `className` — the test names an entity as the manifest declares it. */
  function entityClass(className: string): EntityName<object> {
    const meta = [...h.em().getMetadata().getAll().values()].find((candidate) => candidate.className === className);
    if (meta === undefined) throw new Error(`no composed entity ${className}`);
    return meta.class as EntityName<object>;
  }

  /** Load one row of `entity` and change it in one ORM flush, as an operator's write does. */
  async function flushChange(entity: string, id: string, patch: Record<string, unknown>, run = asAdmin): Promise<void> {
    await run(async () => {
      const em = h.em().fork();
      const row = await em.findOneOrFail(entityClass(entity), { id } as never);
      em.assign(row, patch as never);
      await em.flush();
    });
  }

  async function memberRole(organizationId: string): Promise<string> {
    const [role] = await sql<Array<{ id: string }>>(
      `select "id" from "organization_roles" where "organization_id" = ? and "kind" = 'member'`,
      [organizationId],
    );
    return role!.id;
  }

  async function account(organizationId: string): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "customer_accounts" ("id","organization_id","email","password_hash","first_name","last_name","organization_role_id","created_at","updated_at")
       values (?, ?, ?, 'x', 'Move', 'Off', ?, now(), now())`,
      [id, organizationId, `move-off-${id}@example.test`, await memberRole(organizationId)],
    );
    return id;
  }

  async function address(organizationId: string): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "addresses" ("id","organization_id","kind","recipient_name","street","city","postal_code","country","created_at","updated_at")
       values (?, ?, 'delivery', 'Move Off', 'ul. Prosta 1', 'Łódź', '90-001', 'PL', now(), now())`,
      [id, organizationId],
    );
    return id;
  }

  async function quoteRequest(organizationId: string): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "quote_requests" ("id","organization_id","customer_account_id","business_id","currency","status","created_at","updated_at")
       values (?, ?, ?, ?, 'PLN', 'Pending', now(), now())`,
      [id, organizationId, await account(organizationId), `MOVE-OFF-${id.slice(0, 13)}`],
    );
    return id;
  }

  async function webhook(organizationId: string): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "webhooks" ("id","name","url","secret","organization_id","created_at","updated_at")
       values (?, 'move-off', 'https://example.test/hook', 'secret', ?, now(), now())`,
      [id, organizationId],
    );
    return id;
  }

  async function projectTask(projectId: string): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "tasks" ("id","number","title","created_by_admin_user_id","context_type","context_id","created_at","updated_at")
       values (?, ?, 'Move off', ?, 'project', ?, now(), now())`,
      [id, `MO-${id.slice(0, 13)}`, TEST_ADMIN_ID, projectId],
    );
    return id;
  }

  async function changesOfAccount(id: string): Promise<number> {
    const [row] = await sql<Array<{ n: string }>>(
      `select count(*) as n from "audit_log_entries" where "action" = 'customer_account.organization.change' and "object_id" = ?`,
      [id],
    );
    return Number(row!.n);
  }

  describe('CustomerAccount.organizationId (@OrgScoped, members phase), through the membership port', () => {
    it('refuses moving an account off the frozen loser, in the modes move and detach_to_personal, with nothing written or announced', async () => {
      const ids = await insertOrganizationPair(h);
      const third = await insertCompanyOrganization(h, 'Third');
      const moved = await account(ids.loserId);
      const merge = await beginRunning('organization', ids);
      const announced: unknown[] = [];
      const off = h.eventBus.on(CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT, (payload) => {
        announced.push(payload);
      });
      try {
        for (const to of [ids.survivorId, third]) {
          await expect(
            asAdmin(() =>
              cradle().membershipPort.changeOrganization({ customerAccountId: moved, organizationId: to, source: 'integration' }),
            ),
          ).rejects.toMatchObject({ statusCode: 409, code: 'RECORD_MERGE_IN_PROGRESS', details: { mergeId: merge.id } });
        }
        await expect(
          asAdmin(() => cradle().membershipPort.detachToPersonal({ customerAccountId: moved, source: 'integration' })),
        ).rejects.toMatchObject({ statusCode: 409, code: 'RECORD_MERGE_IN_PROGRESS', details: { mergeId: merge.id } });
      } finally {
        off();
      }
      expect(await column('customer_accounts', 'organization_id', moved)).toBe(ids.loserId);
      expect(await changesOfAccount(moved)).toBe(0);
      expect(announced).toEqual([]);
    }, 60_000);

    it('moves the account when no merge runs', async () => {
      const ids = await insertOrganizationPair(h);
      const moved = await account(ids.loserId);
      const result = await asAdmin(() =>
        cradle().membershipPort.changeOrganization({ customerAccountId: moved, organizationId: ids.survivorId, source: 'integration' }),
      );
      expect(result).toMatchObject({ changed: true, mode: 'move', toOrganizationId: ids.survivorId });
      expect(await column('customer_accounts', 'organization_id', moved)).toBe(ids.survivorId);
    }, 60_000);

    it('lets the merge’s own participant move the loser’s accounts, as many as its preview counted', async () => {
      const ids = await insertOrganizationPair(h);
      await account(ids.loserId);
      await account(ids.loserId);
      const merge = await beginRunning('organization', ids);
      const participant = composedOrganizationParticipant(h, 'customer_accounts', 'organization-members');
      const [loserMember, survivorMember] = [await memberRole(ids.loserId), await memberRole(ids.survivorId)];
      const input = {
        mergeId: merge.id,
        hostType: 'organization' as const,
        survivorId: ids.survivorId,
        loserId: ids.loserId,
        hostContext: { roleMap: { [loserMember]: survivorMember } },
        batchSize: 50,
      };
      const inMerge = <T>(call: () => Promise<T>) => withSystemScope(recordMergeScopeReason(merge.id), call);
      const preview = await inMerge(() => participant.preview(input));
      expect(preview.counts['CustomerAccount.organizationId']).toBe(2);
      expect(await inMerge(() => participant.applyBatch(input))).toEqual({ moved: 2 });
      const [left] = await sql<Array<{ n: string }>>(`select count(*) as n from "customer_accounts" where "organization_id" = ?`, [
        ids.loserId,
      ]);
      expect(Number(left!.n)).toBe(0);
    }, 60_000);
  });

  /** One ORM-flushed reference per row: the table, the entity and its property. */
  const flushed = [
    { name: 'Address.organizationId (@OrgScoped, addresses phase)', table: 'addresses', entity: 'Address', property: 'organizationId', seed: address },
    {
      name: 'QuoteRequest.organizationId (@OrgScoped, records phase)',
      table: 'quote_requests',
      entity: 'QuoteRequest',
      property: 'organizationId',
      seed: quoteRequest,
    },
    { name: 'Webhook.organizationId (@GlobalEntity, records phase)', table: 'webhooks', entity: 'Webhook', property: 'organizationId', seed: webhook },
  ] as const;

  for (const row of flushed) {
    describe(row.name, () => {
      it('refuses moving the row off the frozen loser to the survivor or a third Organization, and leaves it unchanged', async () => {
        const ids = await insertOrganizationPair(h);
        const third = await insertCompanyOrganization(h, 'Third');
        const id = await row.seed(ids.loserId);
        const merge = await beginRunning('organization', ids);
        for (const to of [ids.survivorId, third]) {
          await expect(flushChange(row.entity, id, { [row.property]: to })).rejects.toMatchObject({
            statusCode: 409,
            code: 'RECORD_MERGE_IN_PROGRESS',
            details: { mergeId: merge.id },
          });
        }
        expect(await column(row.table, 'organization_id', id)).toBe(ids.loserId);
      }, 60_000);

      it('moves the row when no merge runs', async () => {
        const ids = await insertOrganizationPair(h);
        const id = await row.seed(ids.loserId);
        await flushChange(row.entity, id, { [row.property]: ids.survivorId });
        expect(await column(row.table, 'organization_id', id)).toBe(ids.survivorId);
      }, 60_000);
    });
  }

  describe('Task.contextId (a polymorphic reference to the Project host)', () => {
    const asSystem = <T>(fn: () => Promise<T>) => withSystemScope('integration: an operator re-files a task', fn);

    it('refuses moving a task off a frozen project, also when the write changes the discriminator', async () => {
      const ids = { survivorId: randomUUID(), loserId: randomUUID() };
      const other = randomUUID();
      const id = await projectTask(ids.loserId);
      const merge = await beginRunning('project', ids);
      for (const patch of [{ contextId: ids.survivorId }, { contextId: other }, { contextType: 'order', contextId: other }]) {
        await expect(flushChange('Task', id, patch, asSystem)).rejects.toMatchObject({
          statusCode: 409,
          code: 'RECORD_MERGE_IN_PROGRESS',
          details: { mergeId: merge.id },
        });
      }
      expect(await column('tasks', 'context_id', id)).toBe(ids.loserId);
      expect(await column('tasks', 'context_type', id)).toBe('project');
    }, 60_000);

    it('moves the task when no merge runs', async () => {
      const [from, to] = [randomUUID(), randomUUID()];
      const id = await projectTask(from);
      await flushChange('Task', id, { contextId: to }, asSystem);
      expect(await column('tasks', 'context_id', id)).toBe(to);
    }, 60_000);
  });

  describe('Organization.parentId (the host structure step’s own reference, #2314)', () => {
    /** A company Organization under `parentId`, written straight to the table with its tree path. */
    async function childOf(parentId: string): Promise<string> {
      const id = await insertCompanyOrganization(h, 'Child');
      const [parent] = await sql<Array<{ path: string }>>(`select "path" from "organizations" where "id" = ?`, [parentId]);
      await sql(`update "organizations" set "parent_id" = ?, "path" = ? where "id" = ?`, [parentId, `${parent!.path}${id}/`, id]);
      return id;
    }

    const moveTo = (childId: string, parentId: string) =>
      h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${childId}/parent`,
        cookies: { b2b_session: 'stub-admin-session' },
        payload: { parentId },
      });

    it('refuses organization.move of the frozen loser’s child, and the completed merge re-points it under the survivor in one structure-step entry', async () => {
      const ids = await insertOrganizationPair(h);
      const third = await insertCompanyOrganization(h, 'Third');
      const child = await childOf(ids.loserId);
      const start = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${ids.survivorId}/merges`,
        cookies: { b2b_session: 'stub-admin-session' },
        payload: { loserId: ids.loserId, acknowledgeIrreversible: true },
      });
      expect(start.statusCode, start.body).toBe(202);
      const mergeId: string = start.json().data.id;
      expect(mergeFreezeState.isFrozen('organization', ids.loserId)).toBe(true);

      for (const to of [third, ids.survivorId]) {
        const moved = await moveTo(child, to);
        expect(moved.statusCode, moved.body).toBe(409);
        expect(moved.json().error).toMatchObject({ code: 'RECORD_MERGE_IN_PROGRESS', details: { mergeId } });
      }
      expect(await column('organizations', 'parent_id', child)).toBe(ids.loserId);
      // A new child under the frozen loser names it as the value it sets: refused too.
      const [channel] = await sql<Array<{ id: string }>>(`select "id" from "sales_channels" order by "created_at" limit 1`);
      const created = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/organizations',
        cookies: { b2b_session: 'stub-admin-session' },
        payload: {
          name: `Late child ${child.slice(0, 6)}`,
          taxId: `MG${randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase()}`,
          registeredAddress: { street: 'ul. Prosta 1', city: 'Łódź', postalCode: '90-001', country: 'PL' },
          parentId: ids.loserId,
          salesChannelIds: [channel!.id],
        },
      });
      expect(created.statusCode, created.body).toBe(409);
      expect(created.json().error).toMatchObject({ code: 'RECORD_MERGE_IN_PROGRESS', details: { mergeId } });

      await h.recordMergeRuntime.run(mergeId);
      expect((await cradle().recordMergeService.get(mergeId))?.state).toBe('completed');
      const [survivor] = await sql<Array<{ path: string }>>(`select "path" from "organizations" where "id" = ?`, [ids.survivorId]);
      expect(await column('organizations', 'parent_id', child)).toBe(ids.survivorId);
      expect(await column('organizations', 'path', child)).toBe(`${survivor!.path}${child}/`);

      // The structure step is the one writer of the re-point: exactly one
      // entry names the child, the step's own with the merge id; no tree
      // Command (`organization.move`, `organization.set_parent`) recorded it.
      const naming = await sql<Array<{ action: string; state_after: Record<string, unknown> }>>(
        `select "action", "state_after" from "audit_log_entries"
          where "object_id" = ? or jsonb_exists(coalesce("state_after" -> 'ids', '[]'::jsonb), ?)`,
        [child, child],
      );
      expect(naming).toEqual([
        { action: 'organization.merge.structure', state_after: expect.objectContaining({ mergeId, loserId: ids.loserId }) },
      ]);
    }, 120_000);

    it('moves a child to another parent when no merge runs', async () => {
      const [parent, other] = [await insertCompanyOrganization(h, 'Parent'), await insertCompanyOrganization(h, 'Other')];
      const child = await childOf(parent);
      const moved = await moveTo(child, other);
      expect(moved.statusCode, moved.body).toBe(200);
      expect(await column('organizations', 'parent_id', child)).toBe(other);
    }, 60_000);
  });

  describe('writes that leave no frozen record behind', () => {
    it('updates another field of a loser row and of a survivor row, and moves a row between two unrelated Organizations, while a merge runs', async () => {
      const ids = await insertOrganizationPair(h);
      const [a, b] = [await insertCompanyOrganization(h, 'Unrelated A'), await insertCompanyOrganization(h, 'Unrelated B')];
      const survivorHook = await webhook(ids.survivorId);
      const loserHook = await webhook(ids.loserId);
      const unrelated = await address(a);
      await beginRunning('organization', ids);

      await flushChange('Webhook', survivorHook, { name: 'renamed' });
      expect(await column('webhooks', 'name', survivorHook)).toBe('renamed');
      // A `@GlobalEntity` row of the loser whose reference does not change: the reference guard does not hold it.
      await flushChange('Webhook', loserHook, { name: 'renamed' });
      expect(await column('webhooks', 'name', loserHook)).toBe('renamed');
      await flushChange('Address', unrelated, { organizationId: b });
      expect(await column('addresses', 'organization_id', unrelated)).toBe(b);
    }, 60_000);

    it('moves a leftover off an archived loser to the survivor after the merge completed (a hand repair)', async () => {
      const ids = await insertOrganizationPair(h);
      const start = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${ids.survivorId}/merges`,
        cookies: { b2b_session: 'stub-admin-session' },
        payload: { loserId: ids.loserId, acknowledgeIrreversible: true },
      });
      expect(start.statusCode, start.body).toBe(202);
      const mergeId: string = start.json().data.id;
      await h.recordMergeRuntime.run(mergeId);
      expect((await cradle().recordMergeService.get(mergeId))?.state).toBe('completed');
      expect(mergeFreezeState.archivedInto('organization', ids.loserId)).toBe(ids.survivorId);

      // A row a deferred step left behind, written straight to the table.
      const leftover = await address(ids.loserId);
      await flushChange('Address', leftover, { organizationId: ids.survivorId });
      expect(await column('addresses', 'organization_id', leftover)).toBe(ids.survivorId);
    }, 120_000);
  });
});
