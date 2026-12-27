import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { ORGANIZATION_FIELD_SET, type FieldOverride } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogService, CommandHookRegistry, FormRegistry } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { customerAccountPortsFor } from '../../helpers/customer-account-ports.js';
import { manifest } from '../../../../packages/modules/organizations/src/manifest.js';
import { makeProvisionPersonalOrganizationCommand } from '../../../../packages/modules/organizations/src/backend/commands/provision-personal-organization.command.js';
import { organizationFieldSetRegistration } from '../../../../packages/modules/organizations/src/backend/forms/organization-field-set.js';
import {
  ANONYMIZED_ORGANIZATION_NAME,
  PersonalOrganizationService,
} from '../../../../packages/modules/organizations/src/backend/services/personal-organization-service.js';
// `specs/193-admin-form-extensions/` D-300.34 — the provisioning's body on a test's `em`; module-local, never exported.
import { provisionOnEm } from '../../../../packages/modules/organizations/src/backend/services/personal-organization-provision.testing.js';

/**
 * Issue #2039, `specs/193-admin-form-extensions/` T134 — the retention sweep's
 * scrub of a member-less personal organisation is the Command
 * `organization.anonymized`, declared an erasure in `organizations`' field-set
 * registration. Constitution 4.7.0 XV: a deployment's narrowed validation,
 * `requiredWhen` and `writePermission` never refuse an erasure, and it still
 * runs through the Command Bus and is audited (XIII).
 *
 * Composed the way `composeModules` composes it: `organizations`' real field
 * set and registration (its `erasures` included), its manifest's hookable and
 * rule-check actions, and a deployment's overrides, sealed into a
 * `FormRegistry` that the command-hook registry consults on a real
 * `CommandBus` over Postgres. The control case shows the same rules refusing a
 * writer of the set on the same bus, so the erasure's success is the
 * carve-out and not a bus that checks nothing.
 */

/** Longer than `'Deleted customer'` (16): any writer of `name` that writes the scrub's value is refused. */
const NAME_MIN_LENGTH: FieldOverride = {
  target: 'organization.name',
  validation: { minLength: 30 },
  reason: 'The ERP keys a customer by a name of at least 30 characters.',
};

/** A permission the sweep's system actor does not hold, on a field the scrub changes. */
const RECIPIENTS_WRITE_PERMISSION: FieldOverride = {
  target: 'organization.orderConfirmationEmails',
  writePermission: 'customers:manage',
  reason: 'Only a customer manager changes who receives order confirmations.',
};

/** Recipients required on every individual: the scrub empties them. */
const RECIPIENTS_REQUIRED: FieldOverride = {
  target: 'organization.orderConfirmationEmails',
  requiredWhen: { field: 'vatStatus', op: 'equals', value: 'vat_exempt' },
  reason: 'An individual always names an order-confirmation recipient.',
};

const OVERRIDES = [NAME_MIN_LENGTH, RECIPIENTS_WRITE_PERMISSION, RECIPIENTS_REQUIRED];

const asSweep = <T>(fn: () => Promise<T>): Promise<T> =>
  withSystemScope('integration test: the retention sweep’s organisation scrub (#2039)', fn);

describe('the personal-organisation scrub is an erasure no narrowed rule refuses (#2039, T134)', () => {
  let db: TestDb;
  let em: EntityManager;
  let svc: PersonalOrganizationService;
  let bus: CommandBus;

  beforeAll(async () => {
    db = await setupTestDb();
  });

  beforeEach(async () => {
    em = await db.beginTx();
    const audit = new AuditLogService(() => em);
    const hookableActions = (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'organizations', ...declaration }));
    const moduleDependencies = { organizations: [], acme: ['organizations'] };
    const forms = new FormRegistry({ permissionChecker: () => undefined });
    forms.registerFieldSets('organizations', [organizationFieldSetRegistration]);
    // The seal binds the erasure to its owner and its record (#2105): it would
    // refuse here if `organization.anonymized` were not `organizations`' or not
    // the `organization` every writer of the set writes.
    forms.seal({
      fieldSets: [{ moduleId: 'organizations', set: ORGANIZATION_FIELD_SET }],
      adminForms: (manifest.adminForms ?? []).map((form) => ({ moduleId: 'organizations', form })),
      formOverrides: OVERRIDES.map((override) => ({ moduleId: 'acme', override })),
      inputControls: [],
      hookableActions,
      ruleCheckActions: (manifest.ruleCheckActions ?? []).map((action) => ({ moduleId: 'organizations', action })),
      moduleDependencies,
      permissionCodes: (manifest.permissions ?? []).map((permission) => permission.code),
      origins: { organizations: 'core', acme: 'deployment' },
      installedPackageNames: {},
    });
    const hooks = new CommandHookRegistry();
    hooks.seal({
      hookableActions,
      moduleDependencies,
      commandHookOrder: {},
      buyerSelfServiceActions: (manifest.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'organizations', action })),
    });
    hooks.useFieldRuleCheck(forms);
    const orm = { em: { fork: () => em } } as unknown as MikroORM;
    bus = new CommandBus(orm, audit, new EventBus(), { hooks });
    svc = new PersonalOrganizationService(() => em, customerAccountPortsFor(() => em), audit, undefined, bus);
  });

  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  /** An individual standing in its own personal organisation, soft-deleted: the sweep's subject. */
  const deletedIndividual = async (): Promise<{ account: CustomerAccount; org: Organization }> => {
    const id = randomUUID();
    const email = `erasure-${id.slice(0, 8)}@ex.test`;
    const org = await provisionOnEm(svc, em, { customerAccountId: id, email, firstName: 'Jan', lastName: 'Kowalski' });
    org.legalName = 'Jan Kowalski JDG';
    org.orderConfirmationEmails = [email];
    org.registeredAddress = { street: 'ul. Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' };
    const account = em.create(CustomerAccount, {
      id,
      organizationId: org.id,
      email,
      passwordHash: 'x'.repeat(60),
      firstName: 'Jan',
      lastName: 'Kowalski',
      deletedAt: new Date(),
    });
    await em.persist(account).flush();
    return { account, org };
  };

  const entriesFor = (organizationId: string) =>
    em.find(AuditLogEntry, { action: 'organization.anonymized', objectId: organizationId });

  it('control: the same rules on the same bus refuse a writer of the set', async () => {
    const command = makeProvisionPersonalOrganizationCommand(
      { name: PersonalOrganizationService.personalName },
      { customerAccountId: randomUUID(), email: 'control@ex.test', firstName: 'Ann', lastName: 'Lee' },
      { child: false },
    );
    await expect(asSweep(() => bus.run(command))).rejects.toMatchObject({
      code: expect.stringMatching(/^FIELD_(RULE_VIOLATION|WRITE_FORBIDDEN)$/),
    });
  });

  it('scrubs the organisation with every narrowed rule in force, recording one entry with the null actor', async () => {
    const { account, org } = await deletedIndividual();

    const answered = await asSweep(() => svc.anonymizeIfOrphaned(account.id));
    expect(answered?.id).toBe(org.id);

    em.clear();
    const scrubbed = await em.findOneOrFail(Organization, { id: org.id });
    expect(scrubbed.name).toBe(ANONYMIZED_ORGANIZATION_NAME);
    expect(scrubbed.name.length).toBeLessThan(30);
    expect(scrubbed.legalName ?? null).toBeNull();
    expect(scrubbed.orderConfirmationEmails).toEqual([]);
    expect(scrubbed.registeredAddress).toEqual({ street: '-', city: '-', postalCode: '-', country: 'PL' });
    expect(scrubbed.deletedAt).toBeInstanceOf(Date);

    const entries = await entriesFor(org.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorAdminUserId ?? null).toBeNull();
    expect(entries[0]!.objectType).toBe('organization');
    expect(entries[0]!.stateBefore).toEqual({
      wasDeleted: false,
      hadLegalName: true,
      orderConfirmationEmailCount: 1,
      customFieldKeys: [],
      hadBlockedReason: false,
      hadRejectedReason: false,
    });
    expect(entries[0]!.stateAfter).toMatchObject({ isPersonal: true });
    expect(JSON.stringify([entries[0]!.stateBefore, entries[0]!.stateAfter])).not.toMatch(/Kowalski|Prosta|ex\.test/);
  });

  it('converges: a second run writes and records nothing more', async () => {
    const { account, org } = await deletedIndividual();
    await asSweep(() => svc.anonymizeIfOrphaned(account.id));
    await asSweep(() => svc.anonymizeIfOrphaned(account.id));
    expect(await entriesFor(org.id)).toHaveLength(1);
  });
});
