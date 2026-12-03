import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES, type CustomerAccountRecord } from '@endora-commerce/contracts';
import type { CommandContext } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { Organization } from '../entities/organization.entity.js';
import { OrganizationRole } from '../entities/organization-role.entity.js';
import { makeConvertToCompanyCommand } from './convert-to-company.command.js';

/**
 * Issue #1966 (owner ruling) — a personal Organization converts to a company
 * only while it has an active, unblocked *Administrator*: a company with none
 * could never be administered. Its sole member blocked or deleted, the
 * conversion is refused `409 ORGANIZATION_CONVERSION_REFUSED`,
 * `no_active_administrator`, under the Organization's row lock and before
 * anything is written. Blocked and removed accounts are told apart through
 * `customer_accounts`' read port — the record's `blockedAt`, and `activeOnly`
 * for the removed ones.
 */

const ORG = '00000000-0000-4000-8000-000000196611';
const ADMIN_ROLE = '00000000-0000-4000-8000-000000196612';
const MEMBER_ROLE = '00000000-0000-4000-8000-000000196613';
const ADA = '00000000-0000-4000-8000-000000196614';
const BOB = '00000000-0000-4000-8000-000000196615';

function member(id: string, over: Partial<CustomerAccountRecord> = {}): CustomerAccountRecord {
  return { id, organizationId: ORG, organizationRoleId: ADMIN_ROLE, deletedAt: null, blockedAt: null, ...over } as CustomerAccountRecord;
}

function world(members: CustomerAccountRecord[]) {
  const steps: string[] = [];
  const organization = {
    id: ORG,
    isPersonal: true,
    deletedAt: null,
    path: `/${ORG}/`,
    name: 'Ada Lovelace',
    registeredAddress: {},
    vatStatus: 'vat_exempt',
    approvedAt: new Date('2026-01-01T00:00:00Z'),
  };
  const em = {
    execute: vi.fn(async (sql: string) => {
      if (sql.includes('for update')) {
        steps.push('lock');
        return [{ id: ORG }];
      }
      return [];
    }),
    findOne: vi.fn(async (entity: unknown) => {
      if (entity === Organization) return organization;
      if (entity === OrganizationRole) return { id: ADMIN_ROLE };
      return null;
    }),
    flush: vi.fn(async () => {
      steps.push('flush');
    }),
  };
  const accounts = {
    listByOrganization: vi.fn(async (_organizationId: string, options?: { activeOnly?: boolean }) => {
      steps.push('members');
      return members.filter((m) => !options?.activeOnly || m.deletedAt === null);
    }),
  };
  const command = makeConvertToCompanyCommand(
    { accounts },
    {
      organizationId: ORG,
      input: {
        name: 'Lovelace Analytical',
        taxId: 'PL1234567890',
        registeredAddress: { street: 'ul. Firmowa 1', city: 'Gdańsk', postalCode: '80-001', country: 'PL' },
        vatStatus: 'vat_payer',
      },
    },
  );
  const ctx = {
    em: em as unknown as EntityManager,
    actor: { kind: 'system', actorAdminUserId: null, impersonatedCustomerAccountId: null },
  } as unknown as CommandContext;
  return { steps, em, accounts, organization, run: () => withSystemScope('test: conversion', () => command.run(ctx)) };
}

const refused = (code: string) => ({
  statusCode: 409,
  code: ERROR_CODES.ORGANIZATION_CONVERSION_REFUSED,
  details: { code },
});

describe('organization.convert_to_company — the Organization keeps an Administrator (#1966)', () => {
  it('refuses when its sole Administrator is blocked, under the lock and before any write', async () => {
    const w = world([member(ADA, { blockedAt: new Date() })]);
    await expect(w.run()).rejects.toMatchObject(refused('no_active_administrator'));
    expect(w.steps).toEqual(['lock', 'members']);
    expect(w.organization.isPersonal).toBe(true);
  });

  it('refuses when its sole member is deleted, which the active-only read leaves out', async () => {
    const w = world([member(ADA, { deletedAt: new Date() })]);
    await expect(w.run()).rejects.toMatchObject(refused('no_active_administrator'));
    expect(w.accounts.listByOrganization).toHaveBeenCalledWith(ORG, { activeOnly: true });
    expect(w.em.flush).not.toHaveBeenCalled();
  });

  it('still refuses an active member who is not the Administrator first', async () => {
    const w = world([member(ADA, { blockedAt: new Date() }), member(BOB, { organizationRoleId: MEMBER_ROLE })]);
    await expect(w.run()).rejects.toMatchObject(refused('owner_not_administrator'));
  });

  it('converts with one active, unblocked Administrator, a blocked one beside it', async () => {
    const w = world([member(ADA), member(BOB, { blockedAt: new Date() })]);
    await w.run();
    expect(w.em.flush).toHaveBeenCalledTimes(1);
    expect(w.organization.isPersonal).toBe(false);
  });
});
