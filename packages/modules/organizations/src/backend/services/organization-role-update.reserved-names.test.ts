import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { CommandContext } from '@endora-commerce/platform/commands';
import { makeUpdateOrganizationRoleCommand } from '../commands/organization-role-update.command.js';
import { OrganizationRoleCatalogue } from './organization-role-catalogue.js';
import type { OrganizationRoleRow, OrganizationRoleStore } from './organization-role-store.js';

/**
 * Issue #2605 — reserved role names cover every enabled language, so a custom role saved before a
 * language was enabled may already carry a name that is now reserved (`Mitglied` once German is
 * enabled). Such a role keeps working: a save that sends its stored name unchanged is not checked
 * against the reserved names. A rename is still checked, compared case-sensitively against the
 * stored name, so changing only the case is a rename.
 */

const ORG = '00000000-0000-4000-8000-00000000a001';
const ROLE = '00000000-0000-4000-8000-00000000b001';
const RESERVED = ['Administrator', 'Member', 'Członek', 'Verwalter', 'Mitglied'];

function setup(stored: { name: string; others?: readonly OrganizationRoleRow[] } = { name: 'Mitglied' }) {
  const role: OrganizationRoleRow = {
    id: ROLE,
    organizationId: ORG,
    kind: 'custom',
    name: stored.name,
    nameNormalized: stored.name.toLowerCase(),
    nameCollisionKept: false,
    description: null,
    permissions: [],
    memberDefaultsOffered: [],
    version: 1,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
  };
  const store = {
    lockOrganization: async () => ({ isPersonal: false }),
    lock: async (_organizationId: string, roleId: string) => (roleId === ROLE ? role : null),
    listInOrganization: async () => [role, ...(stored.others ?? [])],
    save: async () => undefined,
  } as unknown as OrganizationRoleStore;
  const catalogue = new OrganizationRoleCatalogue({ manifests: () => [], isModulePresent: () => true });
  const deps = { catalogue, store: () => store, reservedNames: RESERVED };
  const ctx = {
    em: {} as EntityManager,
    actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, actorCustomerAccountId: 'acct', kind: 'customer' },
  } as unknown as CommandContext;
  const update = (name: string, description?: string) =>
    makeUpdateOrganizationRoleCommand(deps, {
      organizationId: ORG,
      roleId: ROLE,
      expectedVersion: 1,
      name,
      ...(description !== undefined ? { description } : {}),
    }).run(ctx);
  return { role, update };
}

describe('organization_role.update — a stored name that is now reserved', () => {
  it('saves the role when the request sends its stored name unchanged', async () => {
    const { role, update } = setup();
    const outcome = await update('Mitglied', 'Buyers of the branch');
    expect(outcome.result).toMatchObject({ id: role.id, name: 'Mitglied', description: 'Buyers of the branch' });
  });

  it('refuses a rename to a reserved name with 409', async () => {
    const { update } = setup();
    for (const name of ['Verwalter', 'Member', 'MITGLIED']) {
      await expect(update(name), name).rejects.toMatchObject({
        statusCode: 409,
        code: ERROR_CODES.ORGANIZATION_ROLE_NAME_TAKEN,
      });
    }
  });
});

/** #2732 review nits — what the unchanged-name rule leaves as it was. */
describe('organization_role.update — the other name rules stay', () => {
  // Issue #2733 — roles that already collide in the canonical form are kept, so a save that keeps
  // the name is not checked against the other custom roles either; a rename still is.
  it('saves an unchanged name another custom role of the organization holds, and refuses a rename onto it', async () => {
    const other: OrganizationRoleRow = {
      id: '00000000-0000-4000-8000-00000000b002',
      organizationId: ORG,
      kind: 'custom',
      name: 'Buyers',
      nameNormalized: 'buyers',
      nameCollisionKept: true,
      description: null,
      permissions: [],
      memberDefaultsOffered: [],
      version: 1,
      createdAt: new Date('2026-11-01T00:00:00Z'),
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    };
    const kept = setup({ name: 'Buyers', others: [other] });
    await expect(kept.update('Buyers', 'Still here')).resolves.toMatchObject({ result: { name: 'Buyers', description: 'Still here' } });
    const { update } = setup({ name: 'Buyers', others: [other] });
    await expect(update('BUYERS')).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.ORGANIZATION_ROLE_NAME_TAKEN });
  });

  it('saves a rename that changes only the case of a name that is not reserved', async () => {
    const { update } = setup({ name: 'Buyers' });
    await expect(update('BUYERS')).resolves.toMatchObject({ result: { name: 'BUYERS', nameNormalized: 'buyers' } });
  });
});
