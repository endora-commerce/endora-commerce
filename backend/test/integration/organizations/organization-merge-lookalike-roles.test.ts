import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MergeStepInput, RecordMergeRecord } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import type { RecordMergeService } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { runWithTenantContext, type TenantContext } from '../../../src/tenancy/tenant-context.js';
import { makeMergeStartCommand } from '../../../../packages/modules/organizations/src/backend/commands/merge-start.command.js';
import { canonicalRoleName } from '../../../../packages/modules/organizations/src/backend/services/organization-role-name.js';

/**
 * Issue #2733 — an Organization merge does not collapse custom roles that only
 * look alike. Role names are compared in their canonical form
 * (`canonicalRoleName`), and roles that collided in it before the upgrade are
 * kept, one of each group carrying `name_collision_kept`. They can grant
 * different permissions, so a merge keeps matching a loser's role to a
 * survivor's by the name trimmed and lower-cased only; a loser's role with no
 * such match is copied as its own role, flagged when its canonical form is
 * already taken on the survivor, and every member keeps the permissions they
 * held.
 *
 * The merge runs through the platform's runner over a real database, as in
 * `organization-merge.test.ts`; the members phase is `customer_accounts`' own
 * participant.
 */
describe('Organization merge — look-alike custom roles (issue #2733)', () => {
  let h: BackendServerHandle;
  const admin: TenantContext = { mode: 'all', actor: { kind: 'admin', id: TEST_ADMIN_ID } };

  const cradle = () =>
    h.container.cradle as unknown as {
      commandBus: { run<T>(command: Command<T>): Promise<T> };
      recordMergeService: RecordMergeService;
    };

  async function sql<T = unknown>(statement: string, params: unknown[] = []): Promise<T> {
    return h.em().fork().getConnection().execute(statement, params) as Promise<T>;
  }

  async function company(name: string): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "organizations"
         ("id","name","tax_id","status","vat_status","is_personal","registered_address","path","created_at","updated_at")
       values (?, ?, ?, 'active', 'vat_payer', false,
               '{"street":"ul. Prosta 1","city":"Łódź","postalCode":"90-001","country":"PL"}'::jsonb, ?, now(), now())`,
      [id, name, `LK${randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase()}`, `/${id}/`],
    );
    return id;
  }

  /** A custom role as the upgrade left it: the canonical form stored, `kept` on all but the oldest of a group. */
  async function role(
    organizationId: string,
    name: string,
    permissions: readonly string[],
    options: { kept?: boolean; createdAt?: string } = {},
  ): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "organization_roles"
         ("id","organization_id","kind","name","name_normalized","name_collision_kept","permissions",
          "member_defaults_offered","version","created_at","updated_at")
       values (?, ?, 'custom', ?, ?, ?, string_to_array(?, ','), '{}', 1, ?::timestamptz, now())`,
      [
        id,
        organizationId,
        name,
        canonicalRoleName(name),
        options.kept ?? false,
        [...permissions].sort().join(','),
        options.createdAt ?? '2026-01-01T00:00:00Z',
      ],
    );
    return id;
  }

  async function member(organizationId: string, roleId: string): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "customer_accounts"
         ("id","organization_id","email","password_hash","first_name","last_name","created_at","updated_at")
       values (?, ?, ?, 'x', 'Ewa', 'Rola', now(), now())`,
      [id, organizationId, `${id.slice(0, 8)}@merge-lookalike.example`],
    );
    await sql(`update "customer_accounts" set "organization_role_id" = ? where "id" = ?`, [roleId, id]);
    return id;
  }

  interface HeldRole {
    organization_id: string;
    name: string;
    name_normalized: string;
    name_collision_kept: boolean;
    permissions: string[];
  }

  async function heldRole(accountId: string): Promise<HeldRole & { role_id: string }> {
    const [row] = await sql<Array<HeldRole & { role_id: string }>>(
      `select a."organization_id", r."id" as "role_id", r."name", r."name_normalized", r."name_collision_kept", r."permissions"
         from "customer_accounts" a join "organization_roles" r on r."id" = a."organization_role_id"
        where a."id" = ?`,
      [accountId],
    );
    return row!;
  }

  async function customRoles(organizationId: string): Promise<HeldRole[]> {
    return sql<HeldRole[]>(
      `select "organization_id", "name", "name_normalized", "name_collision_kept", "permissions"
         from "organization_roles" where "organization_id" = ? and "kind" = 'custom' order by "name" collate "C"`,
      [organizationId],
    );
  }

  async function merge(survivorId: string, loserId: string): Promise<RecordMergeRecord> {
    const record = await runWithTenantContext(admin, () =>
      cradle().commandBus.run(
        makeMergeStartCommand(
          { recordMerge: () => cradle().recordMergeService },
          {
            mergeId: randomUUID(),
            survivorId,
            loserId,
            fieldChoices: {},
            customFieldChoices: {},
            source: null,
            participantCounts: {},
          },
        ),
      ),
    );
    await cradle().recordMergeService.announce(record.id);
    expect(await h.recordMergeRuntime.run(record.id)).toBe('completed');
    return record;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  describe('a loser holding two look-alike roles that grant different permissions', () => {
    let survivor: string;
    let loser: string;
    let asciiHolder: string;
    let wideHolder: string;
    let record: RecordMergeRecord;

    beforeAll(async () => {
      survivor = await company('Lookalike Survivor');
      loser = await company('Lookalike Loser');
      const ascii = await role(loser, 'Buyer', ['carts.create'], { createdAt: '2026-01-01T00:00:00Z' });
      const wide = await role(loser, '\uFF22uyer', ['carts.approve'], { kept: true, createdAt: '2026-02-01T00:00:00Z' });
      asciiHolder = await member(loser, ascii);
      wideHolder = await member(loser, wide);
      record = await merge(survivor, loser);
    });

    it('copies both into the survivor as two roles, the later one flagged', async () => {
      // Ordered by name, code point by code point: `B` (U+0042) before `Ｂ` (U+FF22).
      expect(await customRoles(survivor)).toEqual([
        expect.objectContaining({ name: 'Buyer', name_normalized: 'buyer', name_collision_kept: false, permissions: ['carts.create'] }),
        expect.objectContaining({ name: '\uFF22uyer', name_normalized: 'buyer', name_collision_kept: true, permissions: ['carts.approve'] }),
      ]);
    });

    it('leaves every member holding the permissions they held', async () => {
      expect(await heldRole(asciiHolder)).toMatchObject({ organization_id: survivor, name: 'Buyer', permissions: ['carts.create'] });
      expect(await heldRole(wideHolder)).toMatchObject({ organization_id: survivor, name: '\uFF22uyer', permissions: ['carts.approve'] });
      expect((await heldRole(asciiHolder)).role_id).not.toBe((await heldRole(wideHolder)).role_id);
    });

    it('finds nothing left to do on a repeated run of the structure batch', async () => {
      const before = await customRoles(survivor);
      const hostContext = await cradle().recordMergeService.hostContextWithin(h.em().fork(), record.id);
      const host = h.recordMergeRuntime.registry.hostOf('organization')!;
      const input: MergeStepInput = {
        mergeId: record.id,
        hostType: 'organization',
        survivorId: survivor,
        loserId: loser,
        hostContext,
        batchSize: 500,
      };
      await expect(runWithTenantContext(admin, () => host.implementation.applyStructureBatch(input))).resolves.toEqual({ moved: 0 });
      expect(await customRoles(survivor)).toEqual(before);
    });
  });

  describe('a survivor holding a look-alike of a loser role', () => {
    it('copies the loser role as its own role, flagged, and keeps an exact match mapped onto the survivor role', async () => {
      const survivor = await company('Lookalike Survivor 2');
      const loser = await company('Lookalike Loser 2');
      const survivorSales = await role(survivor, 'Sales Team', ['carts.create']);
      await role(survivor, 'Approvers', ['carts.approve']);
      const lookalike = await role(loser, 'Sales  Team', ['orders.view_organization']);
      const exact = await role(loser, ' approvers ', ['carts.create']);
      const lookalikeHolder = await member(loser, lookalike);
      const exactHolder = await member(loser, exact);

      await merge(survivor, loser);

      expect(await heldRole(lookalikeHolder)).toMatchObject({
        organization_id: survivor,
        name: 'Sales  Team',
        name_normalized: 'sales team',
        name_collision_kept: true,
        permissions: ['orders.view_organization'],
      });
      expect((await heldRole(lookalikeHolder)).role_id).not.toBe(survivorSales);
      // Trimmed and lower-cased equal: the same role, as before issue #2733.
      expect(await heldRole(exactHolder)).toMatchObject({ organization_id: survivor, name: 'Approvers', permissions: ['carts.approve'] });
      expect((await customRoles(survivor)).map((r) => r.name)).toEqual(['Approvers', 'Sales  Team', 'Sales Team']);
    });
  });
});
