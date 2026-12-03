import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, type MembershipPort } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { enterSystemScope, hashPassword } from '@endora-commerce/platform/kernel';
import { CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';

/**
 * Issue #2147 / PR #2186, after #2188 — `customer_account.organization.change`
 * in the mode `move` asks the single-owner rule of a personal Organization
 * (#1407) on **its own transaction**, through
 * `PersonalOrganizationProvisionApi.assertMembershipAllowedWithin`, which locks
 * a legacy personal Organization (no recorded owner) before it counts members.
 *
 * Two moves of two different accounts into the same empty legacy personal
 * Organization: the first holds its transaction open after its write. Asked
 * outside the transaction, the second would count no committed member and
 * write too, leaving two customers in one personal Organization. On the
 * Command's transaction the second waits for the first and is refused
 * `422 ORGANIZATION_PERSONAL`. Exactly one succeeds.
 */
describe('membershipPort — two concurrent moves into an empty legacy personal Organization', () => {
  let h: BackendServerHandle;
  let membership: MembershipPort;
  let bus: CommandBus;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const asWorker = <T>(fn: () => Promise<T>): Promise<T> => enterSystemScope('test: legacy personal race', fn);

  async function account(organizationId: string, kind: 'administrator' | 'member'): Promise<CustomerAccount> {
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      organizationRoleId: await predefinedRoleIdOf(em, organizationId, kind),
      email: `legacy-race-${stamp}-${seq++}@example.test`,
      passwordHash: await hashPassword('a-very-strong-password-2186'),
      firstName: 'Ada',
      lastName: 'Racer',
    });
    await em.persist(row).flush();
    return row;
  }

  /** A test parent Command whose body runs children on its transaction; it records no entry of its own. */
  const parent = (body: Command<unknown>['run']): Command<unknown> => ({
    action: 'test.membership_legacy_race.parent',
    objectType: 'organization',
    objectId: randomUUID(),
    run: body,
  });

  beforeAll(async () => {
    h = await setupBackendServer();
    membership = h.container.resolve<MembershipPort>('membershipPort');
    bus = h.container.resolve<CommandBus>('commandBus');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('lets exactly one in; the second waits for the first and is refused 422 ORGANIZATION_PERSONAL', async () => {
    const em = h.em().fork();
    const legacy = em.create(Organization, {
      name: `Legacy Move Race ${stamp} ${seq++}`,
      status: 'active',
      vatStatus: 'vat_exempt',
      isPersonal: true,
      personalAccountId: null,
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
    });
    await em.persist(legacy).flush();
    const company = await seedAdHocOrganization(h.em().fork(), `Legacy race company ${stamp} ${seq++}`);
    await account(company.id, 'administrator');
    const a = await account(company.id, 'member');
    const b = await account(company.id, 'member');

    // The first move holds its transaction open after its write, so the
    // second runs while the first has neither committed nor rolled back.
    let written!: () => void;
    const firstWritten = new Promise<void>((resolve) => (written = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const first = asWorker(() =>
      bus.run(
        parent(async ({ run }) => {
          await run!(
            membership.changeCommand({ customerAccountId: a.id, organizationId: legacy.id, source: 'integration' }) as unknown as Command<unknown>,
          );
          written();
          await released;
          return { result: null, skipAudit: true };
        }),
      ),
    );
    first.catch(() => undefined);
    await firstWritten;
    let secondSettled = false;
    const second = asWorker(() =>
      membership.changeOrganization({ customerAccountId: b.id, organizationId: legacy.id, source: 'integration' }),
    ).finally(() => {
      secondSettled = true;
    });
    second.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 500));
    // Asked outside the Command's transaction, the second would have counted
    // no committed member and written by now.
    expect(secondSettled).toBe(false);
    release();
    await first;

    await expect(second).rejects.toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.ORGANIZATION_PERSONAL,
      details: { code: 'assign_member', organizationId: legacy.id },
    });
    const reread = (id: string) => h.em().fork().findOneOrFail(CustomerAccount, { id });
    expect(await h.em().fork().count(CustomerAccount, { organizationId: legacy.id })).toBe(1);
    expect((await reread(a.id)).organizationId).toBe(legacy.id);
    expect((await reread(b.id)).organizationId).toBe(company.id);
  });
});
