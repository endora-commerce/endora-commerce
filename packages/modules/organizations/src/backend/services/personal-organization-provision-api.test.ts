import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type { CustomerAccountMemberWritePort, CustomerAccountReadPort } from '@endora-commerce/contracts';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { Organization } from '../entities/organization.entity.js';
import { OrganizationRole } from '../entities/organization-role.entity.js';
import { PersonalOrganizationService } from './personal-organization-service.js';
import { personalOrganizationProvisionApi } from './personal-organization-provision-api.js';

/**
 * Issue #1966 — the reads `customer_accounts`' Commands need of an
 * Organization, on the **caller's** `EntityManager`: whether it is personal (the
 * depletion guard's exemption, under a share lock so a concurrent conversion to
 * a company waits), its recorded owner, and its roles. Read on another
 * connection they would hold a second pooled connection while the Command's
 * transaction holds the first, and miss what that transaction wrote.
 */

const ORG = '00000000-0000-4000-8000-000000196601';
const OWNER = '00000000-0000-4000-8000-000000196602';
const ADMIN_ROLE = '00000000-0000-4000-8000-000000196603';
const CUSTOM_ROLE = '00000000-0000-4000-8000-000000196604';

interface Call {
  readonly entity: unknown;
  readonly where: Record<string, unknown>;
  readonly options: Record<string, unknown> | undefined;
  readonly scoped: boolean;
}

function world(options: { inTransaction?: boolean } = {}) {
  const calls: Call[] = [];
  const organization = {
    id: ORG,
    isPersonal: true,
    personalAccountId: OWNER,
    deletedAt: null,
    mergedIntoOrganizationId: null,
    name: 'Ada Lovelace',
  };
  const roles = [
    { id: ADMIN_ROLE, organizationId: ORG, kind: 'administrator', name: null },
    { id: CUSTOM_ROLE, organizationId: ORG, kind: 'custom', name: 'Buyers' },
  ];
  const em = {
    isInTransaction: () => options.inTransaction ?? true,
    findOne: vi.fn(async (entity: unknown, where: Record<string, unknown>, opts?: Record<string, unknown>) => {
      calls.push({ entity, where, options: opts, scoped: getTenantContext()?.mode === 'system' });
      if (entity === Organization) return where.id === ORG ? organization : null;
      if (entity === OrganizationRole) {
        return roles.find((r) => Object.entries(where).every(([k, v]) => (r as Record<string, unknown>)[k] === v)) ?? null;
      }
      return null;
    }),
  };
  const service = new PersonalOrganizationService(
    () => {
      throw new Error('test: the seam reads on the caller’s em only');
    },
    { read: {} as CustomerAccountReadPort, write: {} as CustomerAccountMemberWritePort },
  );
  return { em, calls, seam: personalOrganizationProvisionApi(service) };
}

const asEm = (em: unknown): EntityManager => em as EntityManager;

describe('PersonalOrganizationProvisionApi — reads on the caller’s em (#1966)', () => {
  it('organizationWithin reads on the caller’s em; for_share takes a share lock and refreshes', async () => {
    const w = world();
    const locked = await w.seam.organizationWithin(asEm(w.em), ORG, 'for_share');
    const plain = await w.seam.organizationWithin(asEm(w.em), ORG, 'none');

    const expected = { id: ORG, isPersonal: true, deletedAt: null, mergedIntoOrganizationId: null };
    expect(locked).toEqual(expected);
    expect(plain).toEqual(expected);
    expect(w.calls.map((c) => [c.entity, c.where, c.options])).toEqual([
      [Organization, { id: ORG }, { lockMode: LockMode.PESSIMISTIC_READ, refresh: true }],
      [Organization, { id: ORG }, undefined],
    ]);
    // The Command's own tenant scope, as `findById` reads: no system scope.
    expect(w.calls.every((c) => !c.scoped)).toBe(true);
  });

  it('organizationWithin answers null for an unknown or malformed id, reading nothing for the latter', async () => {
    const w = world();
    expect(await w.seam.organizationWithin(asEm(w.em), '00000000-0000-4000-8000-000000000000', 'none')).toBeNull();
    expect(await w.seam.organizationWithin(asEm(w.em), 'not-a-uuid', 'for_share')).toBeNull();
    expect(w.em.findOne).toHaveBeenCalledTimes(1);
  });

  it('organizationWithin refuses a share lock outside a transaction, where none could be held', async () => {
    const w = world({ inTransaction: false });
    await expect(w.seam.organizationWithin(asEm(w.em), ORG, 'for_share')).rejects.toThrow(/transaction/);
    expect(w.em.findOne).not.toHaveBeenCalled();
    // An unlocked read needs none.
    expect(await w.seam.organizationWithin(asEm(w.em), ORG, 'none')).not.toBeNull();
  });

  it('isOwnPersonalOrganizationWithin asks the owner rule on the caller’s em', async () => {
    const w = world();
    expect(await w.seam.isOwnPersonalOrganizationWithin(asEm(w.em), ORG, OWNER)).toBe(true);
    expect(await w.seam.isOwnPersonalOrganizationWithin(asEm(w.em), ORG, ADMIN_ROLE)).toBe(false);
    expect(w.calls.map((c) => c.entity)).toEqual([Organization, Organization]);
  });

  it('predefinedRoleIdWithin and findRoleWithin read the role rows on the caller’s em, under system scope', async () => {
    const w = world();
    expect(await w.seam.predefinedRoleIdWithin(asEm(w.em), ORG, 'administrator')).toBe(ADMIN_ROLE);
    expect(await w.seam.findRoleWithin(asEm(w.em), ORG, ADMIN_ROLE)).toEqual({ id: ADMIN_ROLE, kind: 'administrator', name: null });
    expect(await w.seam.findRoleWithin(asEm(w.em), ORG, CUSTOM_ROLE)).toEqual({ id: CUSTOM_ROLE, kind: 'custom', name: 'Buyers' });
    expect(w.calls.map((c) => [c.entity, c.where, c.scoped])).toEqual([
      [OrganizationRole, { organizationId: ORG, kind: 'administrator' }, true],
      [OrganizationRole, { id: ADMIN_ROLE, organizationId: ORG }, true],
      [OrganizationRole, { id: CUSTOM_ROLE, organizationId: ORG }, true],
    ]);
  });

  it('findRoleWithin reads the role from the database, never the caller’s unit of work (#2234)', async () => {
    const w = world();
    await w.seam.findRoleWithin(asEm(w.em), ORG, CUSTOM_ROLE);
    expect(w.calls.map((c) => c.options)).toEqual([{ refresh: true }]);
  });

  it('findRoleWithin answers null for a role the Organization lacks, and for a malformed id without reading', async () => {
    const w = world();
    expect(await w.seam.findRoleWithin(asEm(w.em), ORG, '00000000-0000-4000-8000-000000000000')).toBeNull();
    expect(await w.seam.findRoleWithin(asEm(w.em), ORG, 'member')).toBeNull();
    expect(await w.seam.findRoleWithin(asEm(w.em), 'nope', ADMIN_ROLE)).toBeNull();
    expect(w.em.findOne).toHaveBeenCalledTimes(1);
  });
});
