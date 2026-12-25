import { describe, expect, it } from 'vitest';
import { buildInvitationEmail } from './invitation.js';
import { buildCustomerVerificationEmail } from './customer-verification.js';
import { buildJoinRequestConfirmationEmail } from './join-request-defaults.js';
import { buildVerificationEmail } from './verification.js';
import { verifyLinkOf } from './verify-link.js';

/**
 * Feature 167 (US6, FR-034) — the organization e-mails link storefront pages under the
 * language prefix: the caller passes the channel's path composer (`storefrontPagePathFor`).
 */
const enPrefix = (path: string): string => `/en${path}`;

describe('organization e-mail links', () => {
  it('the verification link is the prefixed /verify page', () => {
    expect(verifyLinkOf({ rawToken: 'a/b', storefrontBaseUrl: 'https://shop.example.com/', pagePath: enPrefix })).toBe(
      'https://shop.example.com/en/verify?token=a%2Fb',
    );
  });

  const verifyUrl = 'https://shop.example.com/en/verify?token=secret';
  const to = { customerAccountId: 'c-1', recipientEmail: 'a@example.com' };
  it.each([
    ['a company registration', buildVerificationEmail({ ...to, organizationName: 'Acme', verifyUrl })],
    ['a request to join a company', buildJoinRequestConfirmationEmail({ ...to, requestedName: 'Acme', taxId: 'PL1', confirmUrl: verifyUrl })],
    ['a private customer', buildCustomerVerificationEmail({ ...to, verifyUrl })],
  ])('the message of %s holds the link in its text, and its meta, which the delivery log keeps, does not', (_of, message) => {
    expect(message.text).toContain(verifyUrl);
    expect(JSON.stringify({ meta: message.meta, messageId: message.messageId, subject: message.subject })).not.toContain('secret');
    expect(message.meta).toMatchObject({ kind: expect.any(String), customerAccountId: 'c-1' });
  });

  it('the invitation link is the prefixed accept page', () => {
    const message = buildInvitationEmail({
      invitationId: 'i-1',
      rawToken: 'tok',
      inviteeEmail: 'b@example.com',
      inviterName: 'Ann',
      organizationName: 'Acme',
      roleLabel: 'Member',
      organizationRoleId: '00000000-0000-4000-8000-000000000170',
      expiresAt: new Date('2026-11-05T00:00:00Z'),
      acceptBaseUrl: 'https://shop.example.com',
      pagePath: enPrefix,
    });
    expect((message.meta as { acceptUrl: string }).acceptUrl).toBe('https://shop.example.com/en/invitations/tok/accept');
  });
});
