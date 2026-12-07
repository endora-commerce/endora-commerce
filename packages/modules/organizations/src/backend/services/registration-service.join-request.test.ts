/**
 * `specs/191-membership-join-requests/` T038 (FR-030, FR-031, FR-043, FR-044;
 * `contracts/registration-conflict-policy.md` §5) — `RegistrationService` asks
 * the conflict policy once, right after the tax-ID pre-check found a live
 * match — which itself comes after the e-mail pre-check and the custom-field
 * validation, so those refusals never depend on the tax ID. `refuse` writes
 * nothing and resolves to `tax_id_registered`, which the route tells by e-mail;
 * `join_request` skips `organization.register`, checks the target's daily
 * limit, hashes and runs `organization.join_request.create` with the account's
 * custom-field group. What the Command writes is proved
 * over a database in `backend/test/integration/organizations/join-request-registration.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  type CustomerAccountMemberCommandPort,
  type CustomerAccountRecord,
  type RegisterOrganizationRequest,
  type RegistrationConflictInput,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import type { Organization } from '../entities/organization.entity.js';
import { RegistrationService, type OrganizationEventBus } from './registration-service.js';
import type { RegistrationConflictDecision } from './registration-conflict-policy.js';
import { sealedBuyerSelfServiceGrants } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../manifest.js';

// `specs/189-command-middleware/` D-296.14 — the grants `registerModule` would hand the service.
const GRANTS = sealedBuyerSelfServiceGrants((manifest.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'organizations', action })));
const buyerSelfServiceGrants = {
  register: GRANTS.grantOf('organization.register'),
  joinRequest: GRANTS.grantOf('organization.join_request.create'),
};

const TARGET = '7b0c3f5e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const OTHER = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const CHANNEL = '2c1e5b0a-9d8f-4e7a-b6c5-d4e3f2a1b0c9';

function request(note?: string): RegisterOrganizationRequest {
  return {
    organization: {
      name: 'Acme Typed Name',
      taxId: 'PL1111111111',
      registeredAddress: { street: 'Main 1', city: 'Warsaw', postalCode: '00-001', country: 'PL' },
      customFieldValues: { tier: 'gold' },
    },
    firstUser: {
      email: 'ada@example.com',
      password: 'correct horse battery staple',
      firstName: 'Ada',
      lastName: 'Lovelace',
      customFieldValues: { phone: '+48 600' },
    },
    acceptedTermsVersion: '1',
    ...(note === undefined ? {} : { joinRequestNote: note }),
  } as RegisterOrganizationRequest;
}

interface Options {
  match?: 'none' | 'one' | 'ambiguous';
  decision?: RegistrationConflictDecision;
  todayCount?: number;
  dailyLimit?: number;
  withoutJoinRequests?: boolean;
}

function harness(options: Options = {}) {
  const steps: string[] = [];
  const asked: RegistrationConflictInput[] = [];
  const validated: string[] = [];
  const match = options.match ?? 'one';
  const rows =
    match === 'none'
      ? []
      : match === 'one'
        ? [{ id: TARGET, root_id: null, deleted: false, created_at: new Date(0) }]
        : [
            { id: TARGET, root_id: null, deleted: false, created_at: new Date(0) },
            { id: OTHER, root_id: null, deleted: false, created_at: new Date(1) },
          ];
  const org = (id: string) => ({ id, parentId: null, status: 'active' }) as unknown as Organization;
  const em = {
    execute: async () => rows,
    find: async (_entity: unknown, where: { id: { $in: string[] } }) => where.id.$in.map(org),
    count: async () => {
      steps.push('limit pre-check');
      return options.todayCount ?? 0;
    },
  } as unknown as EntityManager;
  const commandBus = {
    run: async (command: Command<unknown>) => {
      steps.push(`run:${command.action}`);
      return command.action === 'organization.register'
        ? { organization: { id: 'org' }, customerAccount: { id: 'acc' }, verificationToken: 'raw' }
        : {
            view: { id: 'request', organizationId: TARGET },
            salesChannelId: CHANNEL,
            customerAccount: { id: 'acc', email: 'ada@example.com' },
            verificationToken: 'raw',
          };
    },
  } as unknown as Pick<CommandBus, 'run'>;
  const commands: Pick<CustomerAccountMemberCommandPort, 'prepareCreate'> = {
    prepareCreate: async (input) => {
      steps.push('hash');
      validated.push(`account values: ${JSON.stringify(input.customFieldValues ?? {})}`);
      return { customerAccountId: '00000000-0000-4000-8000-000000000191', command: () => ({}) as Command<CustomerAccountRecord> };
    },
  };
  const service = new RegistrationService({
    buyerSelfServiceGrants,
    emFactory: () => em,
    commandBus,
    events: { emit: () => undefined } as unknown as OrganizationEventBus,
    accounts: {
      read: {
        findByEmail: async () => {
          steps.push('email pre-check');
          return null;
        },
      } as never,
      commands,
    },
    dictionaryValidator: { validateCountryCode: async () => void steps.push('country') } as never,
    customFieldValues: {
      validateForCustomerInput: async (entityType, values) => {
        steps.push(`custom fields:${entityType}`);
        return { ...(values ?? {}) };
      },
    },
    ...(options.withoutJoinRequests
      ? {}
      : {
          joinRequests: {
            decide: async (input) => {
              steps.push('policy');
              asked.push(input);
              return options.decision ?? 'join_request';
            },
            taxIdScope: async () => 'global' as const,
            settings: async () => ({ expiryDays: 14, dailyLimit: options.dailyLimit ?? 20, timeZone: 'Europe/Warsaw' }),
            allowsPrivateRegistration: async () => {
              steps.push('private-registration gate');
              return false;
            },
            provisionCommand: () => ({}) as Command<Organization>,
          },
        }),
  });
  return { service, steps, asked, validated };
}

describe('RegistrationService — the registration-conflict policy (191 T038)', () => {
  it('asks nothing when the tax ID is free: today\'s registration, outcome organization_registered', async () => {
    const h = harness({ match: 'none' });

    const result = await h.service.registerOrganization(request('ignored'), { salesChannelId: CHANNEL });

    expect(result.outcome).toBe('organization_registered');
    expect(h.asked).toEqual([]);
    expect(h.steps).toEqual([
      'country',
      'email pre-check',
      'custom fields:organization',
      'custom fields:customer',
      'hash',
      'run:organization.register',
    ]);
  });

  it('refuse writes nothing and resolves to tax_id_registered, after the checks every tax ID gets (SC-001)', async () => {
    const h = harness({ decision: 'refuse' });

    await expect(h.service.registerOrganization(request(), { salesChannelId: CHANNEL })).resolves.toMatchObject({
      outcome: 'tax_id_registered',
    });
    expect(h.steps).toEqual(['country', 'email pre-check', 'custom fields:organization', 'custom fields:customer', 'policy']);
  });

  it('a composition without join requests writes nothing either', async () => {
    const h = harness({ withoutJoinRequests: true });

    await expect(h.service.registerOrganization(request())).resolves.toMatchObject({ outcome: 'tax_id_registered' });
    expect(h.steps).toEqual(['country', 'email pre-check', 'custom fields:organization', 'custom fields:customer']);
  });

  it('asks with the channel, the scope and the target — no name, no tax ID', async () => {
    const h = harness();

    await h.service.registerOrganization(request(), { salesChannelId: CHANNEL });

    expect(h.asked).toEqual([
      { salesChannelId: CHANNEL, taxIdScope: 'global', match: 'one', target: { organizationId: TARGET, isRoot: true, status: 'active' } },
    ]);
  });

  it('asks with an ambiguous match and no target', async () => {
    const h = harness({ match: 'ambiguous', decision: 'refuse' });

    await expect(h.service.registerOrganization(request())).resolves.toMatchObject({ outcome: 'tax_id_registered' });
    expect(h.asked).toEqual([{ salesChannelId: null, taxIdScope: 'global', match: 'ambiguous', target: null }]);
  });

  it('join_request skips organization.register and creates the account with its own group only', async () => {
    const h = harness();

    const result = await h.service.registerOrganization(request('please'), { salesChannelId: CHANNEL });

    expect(result).toMatchObject({ outcome: 'join_request_sent', customerAccount: { id: 'acc' }, verificationToken: 'raw' });
    expect(h.steps).toEqual([
      'country',
      'email pre-check',
      'custom fields:organization',
      'custom fields:customer',
      'policy',
      'limit pre-check',
      'private-registration gate',
      'hash',
      'run:organization.join_request.create',
    ]);
    expect(h.validated).toEqual(['account values: {"phone":"+48 600"}']);
  });

  it('at the target\'s daily limit writes nothing and resolves to tax_id_registered, before the hash', async () => {
    const h = harness({ todayCount: 3, dailyLimit: 3 });

    await expect(h.service.registerOrganization(request(), { salesChannelId: CHANNEL })).resolves.toMatchObject({
      outcome: 'tax_id_registered',
    });
    expect(h.steps).toEqual(['country', 'email pre-check', 'custom fields:organization', 'custom fields:customer', 'policy', 'limit pre-check']);
  });
});
