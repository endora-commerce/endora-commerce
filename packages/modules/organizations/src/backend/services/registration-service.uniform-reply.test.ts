/**
 * `RegistrationService` answers every tax ID the same way: whatever the tax ID
 * matches, the refusals a registrant can see (the country, the e-mail
 * pre-check, both custom-field groups) are asked in one order before the tax
 * ID is looked at, and a tax ID that cannot be registered or joined resolves
 * to an outcome the route tells the registrant by e-mail rather than a 409 or
 * a 429. What the route answers over HTTP is held in
 * `backend/test/contract/organizations/register-uniform-reply.contract.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CustomerAccountMemberCommandPort,
  type CustomerAccountRecord,
  type RegisterOrganizationRequest,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { Organization } from '../entities/organization.entity.js';
import { RegistrationService, type OrganizationEventBus } from './registration-service.js';
import type { RegistrationConflictDecision } from './registration-conflict-policy.js';
import { sealedBuyerSelfServiceGrants } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../manifest.js';

const GRANTS = sealedBuyerSelfServiceGrants((manifest.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'organizations', action })));
const buyerSelfServiceGrants = {
  register: GRANTS.grantOf('organization.register'),
  joinRequest: GRANTS.grantOf('organization.join_request.create'),
};

const TARGET = '7b0c3f5e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const OTHER = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const CHANNEL = '2c1e5b0a-9d8f-4e7a-b6c5-d4e3f2a1b0c9';

function request(taxId = 'PL 111-111-11-11'): RegisterOrganizationRequest {
  return {
    organization: {
      name: 'Acme Typed Name',
      taxId,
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
  } as RegisterOrganizationRequest;
}

interface Options {
  match?: 'none' | 'one' | 'ambiguous';
  decision?: RegistrationConflictDecision;
  todayCount?: number;
  withoutJoinRequests?: boolean;
  registerFails?: Error;
  joinFails?: Error;
  refuseOrganizationGroup?: boolean;
}

function harness(options: Options = {}) {
  const steps: string[] = [];
  const match = options.match ?? 'none';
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
    execute: async () => {
      steps.push('tax ID lookup');
      return rows;
    },
    find: async (_entity: unknown, where: { id: { $in: string[] } }) => where.id.$in.map(org),
    count: async () => {
      steps.push('limit pre-check');
      return options.todayCount ?? 0;
    },
  } as unknown as EntityManager;
  const commandBus = {
    run: async (command: Command<unknown>) => {
      steps.push(`run:${command.action}`);
      if (command.action === 'organization.register') {
        if (options.registerFails) throw options.registerFails;
        return { organization: { id: 'org' }, customerAccount: { id: 'acc' }, verificationToken: 'raw' };
      }
      if (options.joinFails) throw options.joinFails;
      return {
        view: { id: 'request', organizationId: TARGET },
        salesChannelId: CHANNEL,
        customerAccount: { id: 'acc', email: 'ada@example.com' },
        verificationToken: 'raw',
      };
    },
  } as unknown as Pick<CommandBus, 'run'>;
  const commands: Pick<CustomerAccountMemberCommandPort, 'prepareCreate'> = {
    prepareCreate: async () => {
      steps.push('hash');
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
        if (entityType === 'organization' && options.refuseOrganizationGroup) {
          const failure = Object.assign(new Error('invalid'), {
            name: 'CustomFieldValidationError',
            errors: [{ field: 'tier', code: 'invalid_value', message: 'Not a tier.' }],
          });
          throw failure;
        }
        return { ...(values ?? {}) };
      },
    },
    ...(options.withoutJoinRequests
      ? {}
      : {
          joinRequests: {
            decide: async () => {
              steps.push('policy');
              return options.decision ?? 'join_request';
            },
            taxIdScope: async () => 'global' as const,
            settings: async () => ({ expiryDays: 14, dailyLimit: 3, timeZone: 'Europe/Warsaw' }),
            allowsPrivateRegistration: async () => false,
            provisionCommand: () => ({}) as Command<Organization>,
          },
        }),
  });
  return { service, steps };
}

/** What every registration asks before the tax ID is looked at, whatever it matches. */
const COMMON_PREFIX = ['country', 'email pre-check', 'custom fields:organization', 'custom fields:customer', 'tax ID lookup'];

describe('RegistrationService — one answer for every tax ID', () => {
  it('asks the same validations in the same order before looking at the tax ID, for a free and a taken one', async () => {
    const free = harness({ match: 'none' });
    await free.service.registerOrganization(request(), { salesChannelId: CHANNEL });
    const joined = harness({ match: 'one', decision: 'join_request' });
    await joined.service.registerOrganization(request(), { salesChannelId: CHANNEL });
    const refused = harness({ match: 'one', decision: 'refuse' });
    await refused.service.registerOrganization(request(), { salesChannelId: CHANNEL });

    for (const h of [free, joined, refused]) expect(h.steps.slice(0, COMMON_PREFIX.length)).toEqual(COMMON_PREFIX);
  });

  it('resolves a taken tax ID under refuse to the tax-ID-registered outcome, writing nothing', async () => {
    const h = harness({ match: 'one', decision: 'refuse' });

    const result = await h.service.registerOrganization(request(), { salesChannelId: CHANNEL });

    expect(result).toMatchObject({
      outcome: 'tax_id_registered',
      email: 'ada@example.com',
      requestedName: 'Acme Typed Name',
      taxId: 'PL1111111111',
    });
    expect(h.steps).not.toContain('hash');
    expect(h.steps.filter((step) => step.startsWith('run:'))).toEqual([]);
  });

  it('resolves a composition without join requests and an ambiguous match the same way', async () => {
    const without = harness({ match: 'one', withoutJoinRequests: true });
    await expect(without.service.registerOrganization(request())).resolves.toMatchObject({ outcome: 'tax_id_registered' });

    const ambiguous = harness({ match: 'ambiguous', decision: 'refuse' });
    await expect(ambiguous.service.registerOrganization(request())).resolves.toMatchObject({ outcome: 'tax_id_registered' });
  });

  it("resolves a company at its daily join-request limit to the tax-ID-registered outcome, not a 429", async () => {
    const h = harness({ match: 'one', decision: 'join_request', todayCount: 3 });

    await expect(h.service.registerOrganization(request(), { salesChannelId: CHANNEL })).resolves.toMatchObject({
      outcome: 'tax_id_registered',
    });
    expect(h.steps).not.toContain('hash');
  });

  it('resolves the join Command refusing under its lock to the tax-ID-registered outcome', async () => {
    for (const refusal of [
      new HttpError(409, ERROR_CODES.REGISTRATION_CONFLICT_CHANGED, 'changed'),
      new HttpError(429, ERROR_CODES.ORGANIZATION_JOIN_REQUEST_LIMIT, 'limit'),
    ]) {
      const h = harness({ match: 'one', decision: 'join_request', joinFails: refusal });
      await expect(h.service.registerOrganization(request(), { salesChannelId: CHANNEL })).resolves.toMatchObject({
        outcome: 'tax_id_registered',
      });
    }
  });

  it('resolves a tax ID taken while the company was being registered to the tax-ID-registered outcome', async () => {
    const h = harness({
      match: 'none',
      registerFails: new HttpError(409, ERROR_CODES.ORGANIZATION_TAX_ID_EXISTS, 'taken'),
    });

    await expect(h.service.registerOrganization(request(), { salesChannelId: CHANNEL })).resolves.toMatchObject({
      outcome: 'tax_id_registered',
    });
  });

  it("refuses the organization group's values for a taken tax ID as for a free one", async () => {
    for (const match of ['none', 'one'] as const) {
      const h = harness({ match, decision: 'join_request', refuseOrganizationGroup: true });
      await expect(h.service.registerOrganization(request(), { salesChannelId: CHANNEL })).rejects.toMatchObject({
        statusCode: 422,
        code: ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID,
      });
      expect(h.steps).not.toContain('tax ID lookup');
    }
  });
});

/**
 * Issue #3292, coordinator ruling on the review of #3335 — a Polish tax ID whose last digit does not
 * match is refused from the input alone, before the lookup, so the reply is the same whether a
 * company holds that number, several do, none does, or joining is off. A company whose stored
 * number is wrong is joined by an operator's invitation or after the operator corrects it.
 */
describe('RegistrationService — a wrong check digit is one answer whatever is stored', () => {
  const WRONG = 'PL 123-456-78-90';
  const cases: Array<[string, Options]> = [
    ['no company holds it', { match: 'none' }],
    ['a company holds it and the policy would send a join request', { match: 'one', decision: 'join_request' }],
    ['a company holds it and the policy refuses', { match: 'one', decision: 'refuse' }],
    ['two companies hold it', { match: 'ambiguous', decision: 'refuse' }],
    ['a company holds it and joining is off', { match: 'one', withoutJoinRequests: true }],
  ];

  it.each(cases)('refuses with the same 422 on organization.taxId when %s, before the lookup', async (_, options) => {
    const h = harness(options);
    const err = await h.service.registerOrganization(request(WRONG), { salesChannelId: CHANNEL }).then(
      () => null,
      (e: unknown) => e as HttpError,
    );
    expect(err).toBeInstanceOf(HttpError);
    expect({ status: err!.statusCode, code: err!.code, message: err!.message, details: err!.details }).toEqual({
      status: 422,
      code: ERROR_CODES.ORGANIZATION_TAX_ID_INVALID,
      message: 'Check the tax ID: the last digit does not match.',
      details: { field: 'organization.taxId', problem: 'tax_id_checksum' },
    });
    expect(h.steps).toEqual(['country', 'email pre-check', 'custom fields:organization', 'custom fields:customer']);
  });
});
