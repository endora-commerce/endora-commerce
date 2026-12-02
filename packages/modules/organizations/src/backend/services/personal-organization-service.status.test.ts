import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type { CustomerAccountMemberWritePort, CustomerAccountReadPort } from '@endora-commerce/contracts';
import { PersonalOrganizationService } from './personal-organization-service.js';
import { provisionOnEm } from './personal-organization-provision.testing.js';

/**
 * `specs/191-membership-join-requests/` T040a (FR-048, research R-26, owner
 * answer OR-8 = B) — the join path provisions the registrant's personal
 * Organization `pending_verification` on a channel closed to private
 * registration. The status is an optional input: every existing caller, which
 * passes none, still gets `active`.
 */

function stubEm(): EntityManager {
  return {
    findOne: vi.fn(async () => null),
    create: vi.fn((_entity: unknown, data: Record<string, unknown>) => ({ id: 'org-1', ...data })),
    persist: vi.fn(() => ({ flush: async () => undefined })),
  } as unknown as EntityManager;
}

function service(): PersonalOrganizationService {
  const unreachable = (): never => {
    throw new Error('the provisioning touches no customer_accounts port');
  };
  return new PersonalOrganizationService(
    () => {
      throw new Error('the provisioning works on the caller’s EntityManager');
    },
    {
      read: new Proxy({} as CustomerAccountReadPort, { get: unreachable }),
      write: new Proxy({} as CustomerAccountMemberWritePort, { get: unreachable }),
    },
  );
}

const input = { customerAccountId: '00000000-0000-4000-8000-000000000191', email: 'join@example.test', salesChannelId: null };

describe('organization.personal.provision — the status of a new personal Organization', () => {
  it('is active when no status is given, for every existing caller', async () => {
    expect((await provisionOnEm(service(), stubEm(), input)).status).toBe('active');
  });

  it.each(['active', 'pending_verification'] as const)('is %s when the join path asks for it', async (status) => {
    expect((await provisionOnEm(service(), stubEm(), { ...input, status })).status).toBe(status);
  });
});
