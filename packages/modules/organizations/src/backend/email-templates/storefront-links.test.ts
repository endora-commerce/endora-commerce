import { describe, expect, it } from 'vitest';
import { invitationLinkOf } from './invitation.js';
import { buildVerificationEmail } from './verification.js';

/**
 * Feature 167 (US6, FR-034) — the organization e-mails link storefront pages under the
 * language prefix: the caller passes the channel's path composer (`storefrontPagePathFor`),
 * and without one the logical path is kept.
 */
const enPrefix = (path: string): string => `/en${path}`;

describe('organization e-mail links', () => {
  it('the verification link is the prefixed /verify page', () => {
    const message = buildVerificationEmail({
      customerAccountId: 'c-1',
      rawToken: 'a/b',
      recipientEmail: 'a@example.com',
      organizationName: 'Acme',
      storefrontBaseUrl: 'https://shop.example.com/',
      pagePath: enPrefix,
    });
    expect((message.meta as { verifyUrl: string }).verifyUrl).toBe('https://shop.example.com/en/verify?token=a%2Fb');
    expect(message.text).toContain('https://shop.example.com/en/verify?token=a%2Fb');
  });

  it('the invitation link is the prefixed accept page', () => {
    const link = invitationLinkOf({ rawToken: 'tok', acceptBaseUrl: 'https://shop.example.com', pagePath: enPrefix });
    expect(link).toBe('https://shop.example.com/en/invitations/tok/accept');
  });

  it('keeps the logical path without a composer', () => {
    const message = buildVerificationEmail({
      customerAccountId: 'c-1',
      rawToken: 't',
      recipientEmail: 'a@example.com',
      organizationName: 'Acme',
      storefrontBaseUrl: 'https://shop.example.com',
    });
    expect((message.meta as { verifyUrl: string }).verifyUrl).toBe('https://shop.example.com/verify?token=t');
  });
});
