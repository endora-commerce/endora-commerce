import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  type CustomerAccountCommandPort,
  type CustomerAccountLifecycleWritePort,
  type CustomerAccountMemberWritePort,
  type MembershipPort,
} from '@endora-commerce/contracts';
import { AuditLogEntry, enterSystemScope, hashPassword } from '@endora-commerce/platform/kernel';
import { CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2146 — the single-owner rule of a personal Organization (#1407, owner
 * decision: it is permanently tied to the customer it was created for) holds
 * in the published customer-account write ports, not only in their core
 * callers. An ERP connector, an overlay or a third-party module calling one of
 * them straight, from a worker's system scope, is refused `422
 * ORGANIZATION_PERSONAL`, token `assign_member`, with nothing written:
 *
 * - `CustomerAccountCommandPort.create` into another customer's personal Organization;
 * - `CustomerAccountLifecycleWritePort.setOrganization` (through the membership Command);
 * - `CustomerAccountMemberWritePort.attachToOrganization` (a direct write).
 *
 * The owner may still be bound back into their own, and a company target is
 * unaffected. Over the composed container, so the guard is the one the
 * deployment wires.
 */
describe('customer-account write ports refuse another customer’s personal Organization (#2146)', () => {
  let h: BackendServerHandle;
  let commands: CustomerAccountCommandPort;
  let lifecycle: CustomerAccountLifecycleWritePort;
  let members: CustomerAccountMemberWritePort;
  let membership: MembershipPort;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const asWorker = <T>(fn: () => Promise<T>): Promise<T> => enterSystemScope('test: ERP account sync', fn);

  async function account(organizationId: string, kind: 'member' | 'administrator'): Promise<CustomerAccount> {
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      organizationRoleId: await predefinedRoleIdOf(em, organizationId, kind),
      email: `personal-write-ports-${stamp}-${seq++}@example.test`,
      passwordHash: await hashPassword('a-very-strong-password-2146'),
      firstName: 'Ada',
      lastName: 'Owner',
    });
    await em.persist(row).flush();
    return row;
  }

  /** A company with an administrator, one more member, and that member's own personal Organization. */
  async function world() {
    const company = await seedAdHocOrganization(h.em().fork(), `Write ports company ${stamp} ${seq++}`);
    await account(company.id, 'administrator');
    const owner = await account(company.id, 'member');
    const stranger = await account(company.id, 'member');
    const detached = await asWorker(() => membership.detachToPersonal({ customerAccountId: owner.id, source: 'integration' }));
    const personal = await h.em().fork().findOneOrFail(Organization, { id: detached.toOrganizationId });
    expect(personal).toMatchObject({ isPersonal: true, personalAccountId: owner.id });
    return { company, owner, stranger, personal };
  }

  const reread = (id: string) => h.em().fork().findOneOrFail(CustomerAccount, { id });
  const entries = (id: string) => h.em().fork().find(AuditLogEntry, { objectType: 'customer_account', objectId: id });
  const refusalOf = (personal: Organization) => ({
    statusCode: 422,
    code: ERROR_CODES.ORGANIZATION_PERSONAL,
    details: { code: 'assign_member', organizationId: personal.id, organizationName: personal.name },
  });

  beforeAll(async () => {
    h = await setupBackendServer();
    commands = h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort');
    lifecycle = h.container.resolve<CustomerAccountLifecycleWritePort>('customerAccountLifecycleWritePort');
    members = h.container.resolve<CustomerAccountMemberWritePort>('customerAccountMemberWritePort');
    membership = h.container.resolve<MembershipPort>('membershipPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('create: refuses a new account in another customer’s personal Organization and writes nothing', async () => {
    const { company, personal } = await world();
    const email = `personal-write-ports-${stamp}-${seq++}@example.test`;
    const input = {
      email,
      password: 'a-very-strong-password-2146',
      firstName: 'Grace',
      lastName: 'Stranger',
    };

    await expect(
      asWorker(async () =>
        commands.create(
          { ...input, organizationId: personal.id, organizationRoleId: await predefinedRoleIdOf(h.em().fork(), personal.id, 'member') },
          { source: 'integration' },
        ),
      ),
    ).rejects.toMatchObject(refusalOf(personal));
    expect(await h.em().fork().findOne(CustomerAccount, { email })).toBeNull();

    // A company target is unaffected.
    const created = await asWorker(async () =>
      commands.create(
        { ...input, organizationId: company.id, organizationRoleId: await predefinedRoleIdOf(h.em().fork(), company.id, 'member') },
        { source: 'integration' },
      ),
    );
    expect(created.organizationId).toBe(company.id);
  });

  it('setOrganization: refuses moving another customer in, through the membership Command, and writes nothing', async () => {
    const { company, stranger, personal } = await world();
    const role = await predefinedRoleIdOf(h.em().fork(), personal.id, 'member');

    await expect(
      asWorker(() => lifecycle.setOrganization(stranger.id, personal.id, { actorAdminUserId: TEST_ADMIN_ID, organizationRoleId: role })),
    ).rejects.toMatchObject(refusalOf(personal));
    expect((await reread(stranger.id)).organizationId).toBe(company.id);
    expect(await entries(stranger.id)).toEqual([]);
  });

  it('attachToOrganization: refuses binding another customer in and writes nothing, but binds the owner back into its own', async () => {
    const { company, owner, stranger, personal } = await world();
    const administrator = await predefinedRoleIdOf(h.em().fork(), personal.id, 'administrator');

    await expect(asWorker(() => members.attachToOrganization(stranger.id, personal.id, administrator))).rejects.toMatchObject(
      refusalOf(personal),
    );
    expect((await reread(stranger.id)).organizationId).toBe(company.id);
    expect(await entries(stranger.id)).toEqual([]);

    // The owner, moved back to the company, may be bound into their own again.
    await asWorker(() =>
      membership.changeOrganization({ customerAccountId: owner.id, organizationId: company.id, source: 'integration' }),
    );
    const bound = await asWorker(() => members.attachToOrganization(owner.id, personal.id, administrator));
    expect(bound).toMatchObject({ organizationId: personal.id, organizationRoleId: administrator });
  });
});
