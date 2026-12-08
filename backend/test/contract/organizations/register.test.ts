import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * T094 — `POST /organizations/register` MUST NOT create a second Organization
 * row for a duplicate `taxId` (contracts/organizations.contract.md). The reply
 * is the same `202` as for a new one; the registrant is told by e-mail.
 */

describe('POST /api/v1/organizations/register — duplicate taxId', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const organizationsWith = async (taxId: string): Promise<number> =>
    ((await h.em().execute('select count(*)::int as "n" from "organizations" where "tax_id" = ?', [taxId])) as [{ n: number }])[0].n;
  const accountsWith = async (email: string): Promise<number> =>
    ((await h.em().execute('select count(*)::int as "n" from "customer_accounts" where "email" = ?', [email])) as [{ n: number }])[0].n;

  const payload = {
    organization: {
      name: 'Acme Sp. z o.o.',
      taxId: 'PL1234567890',
      registeredAddress: {
        street: 'ul. Testowa 1',
        city: 'Warszawa',
        postalCode: '00-001',
        country: 'PL',
      },
    },
    firstUser: {
      email: 'first-admin@example.com',
      password: 'a-very-strong-password-123!',
      firstName: 'Anna',
      lastName: 'Nowak',
    },
    acceptedTermsVersion: '1.0.0',
  };

  it('a second registration with the same taxId answers the same 202 and creates nothing', async () => {
    const first = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/register',
      payload,
    });
    expect(first.statusCode).toBe(202);

    const second = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/register',
      payload: {
        ...payload,
        firstUser: { ...payload.firstUser, email: 'other@example.com' },
      },
    });
    expect(second.statusCode).toBe(202);
    expect(second.json()).toEqual(first.json());
    expect(await organizationsWith('PL1234567890')).toBe(1);
    expect(await accountsWith('other@example.com')).toBe(0);
  });

  // `specs/177-tax-id-scope/` FR-024 — the pre-check goes through
  // `resolveByTaxId`, which normalises its input (whitespace and dashes
  // stripped, upper-cased): the same tax ID typed differently is the same one.
  it('treats a tax ID that differs from an existing one only in case, spaces and dashes as the same one', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/register',
      payload: {
        ...payload,
        organization: { ...payload.organization, taxId: 'pl 1234-567-890' },
        firstUser: { ...payload.firstUser, email: 'normalised-duplicate@example.com' },
      },
    });
    expect(res.statusCode, res.body).toBe(202);
    expect(await organizationsWith('PL1234567890')).toBe(1);
    expect(await accountsWith('normalised-duplicate@example.com')).toBe(0);
  });

  // `specs/177-tax-id-scope/` review finding 5 — normalised first, then held to
  // 8 to 32 characters: dashes alone and an over-long value are refused with 400.
  it.each(['--------', '  - -  - -', '1'.repeat(33)])('refuses the tax ID %j once normalised', async (taxId) => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/register',
      payload: {
        ...payload,
        organization: { ...payload.organization, taxId },
        firstUser: { ...payload.firstUser, email: 'normalised-length@example.com' },
      },
    });
    expect(res.statusCode, res.body).toBe(400);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
  });

  // `specs/177-tax-id-scope/` T041d (D-290 / OD-11) — stored, and echoed, normalised.
  it('stores the normalised tax ID', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/register',
      payload: {
        ...payload,
        organization: { ...payload.organization, taxId: 'pl 526-025-09-95' },
        firstUser: { ...payload.firstUser, email: 'normalised-store@example.com' },
      },
    });
    expect(res.statusCode, res.body).toBe(202);
    const [row] = (await h.em().execute(
      'select o."tax_id" from "organizations" o join "customer_accounts" a on a."organization_id" = o."id" where a."email" = ?',
      ['normalised-store@example.com'],
    )) as [{ tax_id: string }];
    expect(row.tax_id).toBe('PL5260250995');
  });
});
