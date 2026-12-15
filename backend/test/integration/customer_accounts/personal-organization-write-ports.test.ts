import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  type CustomerAccountCommandPort,
  type CustomerAccountMemberCommandPort,
  type CustomerAccountLifecycleWritePort,
  type CustomerAccountMemberWritePort,
  type MembershipPort,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogEntry, enterSystemScope, hashPassword } from '@endora-commerce/platform/kernel';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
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
 * - `CustomerAccountMemberCommandPort.prepareCreate(...).command(...)`, run
 *   top-level or as a child: the rule is asked inside `customer_account.create`,
 *   on its own transaction, so nothing can run the Command past it;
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
  let memberCommands: CustomerAccountMemberCommandPort;
  let provision: PersonalOrganizationProvisionApi;
  let bus: CommandBus;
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
    memberCommands = h.container.resolve<CustomerAccountMemberCommandPort>('customerAccountMemberCommandPort');
    provision = h.container.resolve<PersonalOrganizationProvisionApi>('personalOrganizationProvisionApi');
    bus = h.container.resolve<CommandBus>('commandBus');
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

    // Issue #2474 — the attach is the `customer_account.attach_organization`
    // Command: one entry, the worker's system actor, the move by name only.
    const attached = (await entries(owner.id)).filter((row) => row.action === 'customer_account.attach_organization');
    expect(attached).toHaveLength(1);
    const [row] = attached;
    expect(row!.actorAdminUserId ?? null).toBeNull();
    expect(row!.actorCustomerAccountId ?? null).toBeNull();
    expect(row!.impersonatedCustomerAccountId ?? null).toBeNull();
    expect(row!.ipAddress ?? null).toBeNull();
    expect(row!.userAgent ?? null).toBeNull();
    expect(row!.stateAfter).toEqual({ organizationRoleId: administrator, changedFields: ['organizationId', 'organizationRoleId'] });
    expect(JSON.stringify(attached)).not.toContain(personal.id);
    expect(JSON.stringify(attached)).not.toContain(company.id);
  });

  // --- `prepareCreate(...).command(...)`: the rule inside the Command (#2146) ---

  const newEmail = () => `personal-write-ports-${stamp}-${seq++}@example.test`;
  const prepare = (email = newEmail()) =>
    memberCommands.prepareCreate({ email, password: 'a-very-strong-password-2146', firstName: 'Grace', lastName: 'Prepared' });
  const roleOf = (organizationId: string, kind: 'member' | 'administrator') => predefinedRoleIdOf(h.em().fork(), organizationId, kind);
  const createEntries = (id: string) =>
    h.em().fork().find(AuditLogEntry, { objectType: 'customer_account', objectId: id, action: 'customer_account.create' });
  /** A test parent Command whose body runs children on its transaction; it records no entry of its own. */
  const parent = (body: Command<unknown>['run']): Command<unknown> => ({
    action: 'test.personal_write_ports.parent',
    objectType: 'organization',
    objectId: randomUUID(),
    run: body,
  });

  it('prepareCreate: refuses the Command run top-level into another customer’s personal Organization — no row, no entry', async () => {
    const { personal } = await world();
    const prepared = await prepare();

    await expect(
      asWorker(async () =>
        bus.run(prepared.command({ organizationId: personal.id, organizationRoleId: await roleOf(personal.id, 'member') })),
      ),
    ).rejects.toMatchObject(refusalOf(personal));
    expect(await h.em().fork().findOne(CustomerAccount, { id: prepared.customerAccountId })).toBeNull();
    expect(await createEntries(prepared.customerAccountId)).toEqual([]);
  });

  it('prepareCreate: refused as a child, the whole parent rolls back', async () => {
    const { company, personal } = await world();
    const first = await prepare();
    const second = await prepare();
    const companyMember = await roleOf(company.id, 'member');
    const personalMember = await roleOf(personal.id, 'member');

    await expect(
      asWorker(() =>
        bus.run(
          parent(async ({ run }) => {
            await run!(first.command({ organizationId: company.id, organizationRoleId: companyMember }));
            await run!(second.command({ organizationId: personal.id, organizationRoleId: personalMember }));
            return { result: null, skipAudit: true };
          }),
        ),
      ),
    ).rejects.toMatchObject(refusalOf(personal));
    // The first child's account went with the parent.
    expect(await h.em().fork().findOne(CustomerAccount, { id: first.customerAccountId })).toBeNull();
    expect(await h.em().fork().findOne(CustomerAccount, { id: second.customerAccountId })).toBeNull();
  });

  it('prepareCreate: sees a personal Organization provisioned earlier in the same transaction, and refuses another account into it', async () => {
    const owner = await prepare();
    const stranger = await prepare();
    let provisioned: string | null = null;

    await expect(
      asWorker(() =>
        bus.run(
          parent(async ({ em, run }) => {
            const personal = await provision.provisionFor(
              { em, run: run! },
              { customerAccountId: owner.customerAccountId, email: newEmail(), firstName: 'Ada', lastName: 'Owner', salesChannelId: null },
            );
            provisioned = personal.id;
            // The owner may join it, on the same transaction …
            await run!(owner.command({ organizationId: personal.id, organizationRoleId: personal.administratorRoleId }));
            // … and nobody else: the row exists only inside this transaction.
            await run!(stranger.command({ organizationId: personal.id, organizationRoleId: personal.administratorRoleId }));
            return { result: null, skipAudit: true };
          }),
        ),
      ),
    ).rejects.toMatchObject({ statusCode: 422, code: ERROR_CODES.ORGANIZATION_PERSONAL, details: { code: 'assign_member' } });
    expect(provisioned).not.toBeNull();
    expect(await h.em().fork().findOne(Organization, { id: provisioned! })).toBeNull();
    expect(await h.em().fork().findOne(CustomerAccount, { id: owner.customerAccountId })).toBeNull();
  });

  it('prepareCreate: a company target is unaffected', async () => {
    const { company } = await world();
    const prepared = await prepare();
    const record = await asWorker(async () =>
      bus.run(prepared.command({ organizationId: company.id, organizationRoleId: await roleOf(company.id, 'member') })),
    );
    expect(record).toMatchObject({ id: prepared.customerAccountId, organizationId: company.id });
    expect(await createEntries(prepared.customerAccountId)).toHaveLength(1);
  });

  it('prepareCreate: a legacy personal Organization with no recorded owner takes an account while empty, and refuses a second', async () => {
    const em = h.em().fork();
    const legacy = em.create(Organization, {
      name: `Legacy Person ${stamp} ${seq++}`,
      status: 'active',
      vatStatus: 'vat_exempt',
      isPersonal: true,
      personalAccountId: null,
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
    });
    await em.persist(legacy).flush();
    const administrator = await roleOf(legacy.id, 'administrator');

    const first = await prepare();
    await asWorker(() => bus.run(first.command({ organizationId: legacy.id, organizationRoleId: administrator })));
    expect((await reread(first.customerAccountId)).organizationId).toBe(legacy.id);

    const second = await prepare();
    await expect(
      asWorker(() => bus.run(second.command({ organizationId: legacy.id, organizationRoleId: administrator }))),
    ).rejects.toMatchObject(refusalOf(legacy));
    expect(await h.em().fork().findOne(CustomerAccount, { id: second.customerAccountId })).toBeNull();
  });

  it('prepareCreate: a second create into an empty legacy personal Organization waits for the first and is refused (the row lock)', async () => {
    const em = h.em().fork();
    const legacy = em.create(Organization, {
      name: `Legacy Race ${stamp} ${seq++}`,
      status: 'active',
      vatStatus: 'vat_exempt',
      isPersonal: true,
      personalAccountId: null,
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
    });
    await em.persist(legacy).flush();
    const administrator = await roleOf(legacy.id, 'administrator');
    const [a, b] = await Promise.all([prepare(), prepare()]);

    // The first create holds its transaction open after its write, so the
    // second runs while the first has neither committed nor rolled back.
    let written!: () => void;
    const firstWritten = new Promise<void>((resolve) => (written = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const first = asWorker(() =>
      bus.run(
        parent(async ({ run }) => {
          await run!(a.command({ organizationId: legacy.id, organizationRoleId: administrator }));
          written();
          await released;
          return { result: null, skipAudit: true };
        }),
      ),
    );
    await firstWritten;
    let secondSettled = false;
    const second = asWorker(() => bus.run(b.command({ organizationId: legacy.id, organizationRoleId: administrator }))).finally(() => {
      secondSettled = true;
    });
    second.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 500));
    // Without the lock the second would have counted no member (the first's
    // row is uncommitted) and written by now.
    expect(secondSettled).toBe(false);
    release();
    await first;

    await expect(second).rejects.toMatchObject(refusalOf(legacy));
    expect(await h.em().fork().count(CustomerAccount, { organizationId: legacy.id })).toBe(1);
    expect((await reread(a.customerAccountId)).organizationId).toBe(legacy.id);
  });
});
