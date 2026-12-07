import { describe, expect, it } from 'vitest';
import { registrationOptionsResponseSchema } from './organization-registry-lookup.js';
import { registerOrganizationRequestSchema, registerOrganizationResponseSchema } from './organizations.js';

/**
 * `specs/191-membership-join-requests/` T005 / T010 — the registration reply
 * becomes a union on `outcome` (research R-16, `contracts/storefront-api.md`
 * §1): the 201 is today's body plus `outcome`, the 202 names no Organization.
 */

const AT = '2026-12-01T10:00:00.000Z';
const ORG = '00000000-0000-4000-8000-000000000191';
const ACCOUNT = '00000000-0000-4000-8000-000000000192';
const ROLE = '00000000-0000-4000-8000-000000000193';

const customerAccount = {
  id: ACCOUNT,
  organizationId: ORG,
  email: 'anna@example.test',
  firstName: 'Anna',
  lastName: 'Nowak',
  organizationRole: { id: ROLE, name: 'Administrator', kind: 'administrator' },
  permissions: [],
  emailVerifiedAt: null,
  twoFactorEnabled: false,
  createdAt: AT,
  updatedAt: AT,
};

const organization = {
  id: ORG,
  name: 'Acme',
  taxId: 'PL1234567890',
  status: 'pending_verification',
  vatStatus: 'vat_payer',
  registeredAddress: { street: 'Main 1', city: 'Warsaw', postalCode: '00-001', country: 'PL' },
  createdAt: AT,
  updatedAt: AT,
};

describe('registerOrganizationResponseSchema', () => {
  it('parses today’s 201 body with its outcome', () => {
    const parsed = registerOrganizationResponseSchema.parse({
      outcome: 'organization_registered',
      organization,
      customerAccount,
      emailVerificationSent: true,
    });
    expect(parsed.outcome).toBe('organization_registered');
    if (parsed.outcome === 'organization_registered') expect(parsed.organization.id).toBe(ORG);
  });

  it('parses the 202 body, which has no organization key', () => {
    const parsed = registerOrganizationResponseSchema.parse({
      outcome: 'join_request_sent',
      customerAccount,
      emailConfirmationSent: true,
    });
    expect(parsed).not.toHaveProperty('organization');
    const joinShape = registerOrganizationResponseSchema.options.find((option) => option.shape.outcome.value === 'join_request_sent');
    expect(Object.keys(joinShape?.shape ?? {})).toEqual(['outcome', 'customerAccount', 'emailConfirmationSent']);
  });

  it('refuses a body without an outcome', () => {
    expect(registerOrganizationResponseSchema.safeParse({ organization, customerAccount, emailVerificationSent: true }).success).toBe(false);
  });
});

describe('registerOrganizationResponseSchema — one reply for every tax ID', () => {
  it('parses the one body registration answers, whatever the tax ID matched', () => {
    expect(registerOrganizationResponseSchema.parse({ outcome: 'registration_received' })).toEqual({
      outcome: 'registration_received',
    });
  });

  it('refuses a body that names an organization or an account', () => {
    expect(
      registerOrganizationResponseSchema.safeParse({ outcome: 'registration_received', customerAccount }).success,
    ).toBe(false);
    expect(
      registerOrganizationResponseSchema.safeParse({
        outcome: 'organization_registered',
        organization,
        customerAccount,
        emailVerificationSent: true,
      }).success,
    ).toBe(false);
    expect(
      registerOrganizationResponseSchema.safeParse({ outcome: 'join_request_sent', customerAccount, emailConfirmationSent: true })
        .success,
    ).toBe(false);
  });
});

describe('the registration request and options', () => {
  const request = {
    organization: {
      name: 'Acme',
      taxId: 'PL 123-456-7890',
      registeredAddress: { street: 'Main 1', city: 'Warsaw', postalCode: '00-001', country: 'PL' },
    },
    firstUser: { email: 'anna@example.test', password: 'a-long-password', firstName: 'Anna', lastName: 'Nowak' },
    acceptedTermsVersion: '1',
  };

  it('takes an optional join-request note of at most 500 characters, trimmed', () => {
    expect(registerOrganizationRequestSchema.parse(request).joinRequestNote).toBeUndefined();
    expect(registerOrganizationRequestSchema.parse({ ...request, joinRequestNote: '  hi  ' }).joinRequestNote).toBe('hi');
    expect(registerOrganizationRequestSchema.safeParse({ ...request, joinRequestNote: 'x'.repeat(501) }).success).toBe(false);
  });

  it('says whether join requests are offered, false when a server does not say', () => {
    expect(
      registrationOptionsResponseSchema.parse({ data: { registryLookup: { enabled: false, countries: [] } } }).data.joinRequestsOffered,
    ).toBe(false);
    const parsed = registrationOptionsResponseSchema.parse({
      data: { registryLookup: { enabled: false, countries: [] }, joinRequestsOffered: true },
    });
    expect(parsed.data.joinRequestsOffered).toBe(true);
  });
});
