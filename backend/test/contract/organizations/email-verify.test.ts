import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Organization } from '../../helpers/package-entities.js';

/**
 * T095 — Email-verification round-trip: register creates a pending
 * verification; hitting the verify endpoint with the token stamps
 * CustomerAccount.emailVerifiedAt and leaves the Organization status to
 * moderation (issue #1893).
 */

describe('email verification flow', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('register → verify → customer account shows emailVerifiedAt', async () => {
    const register = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/register',
      payload: {
        organization: {
          name: 'VerifyCo',
          taxId: 'PL9876543210',
          registeredAddress: {
            street: 'ul. Weryfikacyjna 5',
            city: 'Krakow',
            postalCode: '30-001',
            country: 'PL',
          },
        },
        firstUser: {
          email: 'verify@example.com',
          password: 'strong-password-1234!',
          firstName: 'Jan',
          lastName: 'Kowalski',
        },
        acceptedTermsVersion: '1.0.0',
      },
    });
    expect(register.statusCode).toBe(201);

    // Fixture path: the test fetches the token synthesised by the registration
    // service from Mailhog or from a `/test-hooks` probe endpoint exposed only
    // in test mode. Until that endpoint lands the call below is a red probe.
    const tokenProbe = await h.app.inject({
      method: 'GET',
      url: '/api/v1/_test/latest-verification-token',
    });
    expect(tokenProbe.statusCode).toBe(200);
    const { token } = tokenProbe.json() as { token: string };

    const verify = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/email-verification/verify',
      payload: { token },
    });
    expect(verify.statusCode).toBe(200);
    const body = verify.json() as {
      data: { organizationId: string; customerAccountId: string; verifiedAt: string };
    };
    expect(body.data.verifiedAt).toMatch(/T.*Z/);

    // Issue #1893 — under the default `manual` moderation the verified address does not
    // activate the Organization: it waits for the operator's approval.
    const organization = await h.em().findOneOrFail(Organization, { id: body.data.organizationId });
    expect(organization.status).toBe('pending_verification');

    // Issue #2128 — the same link followed again is refused, and the one
    // verification recorded one entry of its own and one of the account's stamp,
    // committed together by one Command.
    const again = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/email-verification/verify',
      payload: { token },
    });
    expect(again.statusCode).toBe(400);
    expect((again.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.TOKEN_INVALID_OR_EXPIRED);
    const entries = await h.em().fork().find(AuditLogEntry, {
      $or: [
        { action: 'organization.email_verified', objectId: body.data.organizationId },
        { action: 'customer_account.email_verified', objectId: body.data.customerAccountId },
      ],
    });
    expect(entries.map((entry) => entry.action).sort()).toEqual(['customer_account.email_verified', 'organization.email_verified']);
    expect(entries.find((entry) => entry.action === 'organization.email_verified')?.stateAfter).toEqual({
      customerAccountId: body.data.customerAccountId,
    });
  });
});
