import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { StorefrontApiError } from '../../lib/api/client';
import { visibleText } from './i18n/text';

/**
 * Issue #3221 — `/account/security` in a store without the encryption key. The `mfa` module is
 * present there, but serves no two-step route, so the status read answers `404 NOT_FOUND`. The
 * page says that the store does not offer the function; every other failure still fails the page.
 */

let locale = 'en-US';
let failure: Error;
let providersAsked = 0;

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'session-cookie',
  readMfaRecoveryFlash: async () => null,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    ctx: { locale },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/federated-sign-in', () => ({
  getFederatedSignInProviders: async () => {
    providersAsked += 1;
    return [];
  },
}));
vi.mock('../../lib/api/mfa', () => ({
  getMfaStatus: async () => {
    throw failure;
  },
}));

const { default: SecurityPage } = await import('../../app/account/security/page');

async function html(sp: Record<string, string> = {}): Promise<string> {
  return renderToString(<>{await SecurityPage({ searchParams: Promise.resolve(sp) })}</>);
}

beforeEach(() => {
  locale = 'en-US';
  failure = new StorefrontApiError(404, 'NOT_FOUND', 'Route GET /api/v1/account/mfa/status not found.');
  providersAsked = 0;
});

describe('/account/security where two-step verification is not set up', () => {
  it('says so in English and Polish, and offers no form', async () => {
    const en = await html();
    expect(visibleText(en)).toContain('Account security');
    expect(visibleText(en)).toContain('This store does not offer two-step verification.');
    expect(en).not.toContain('<form');
    expect(providersAsked).toBe(0);

    locale = 'pl-PL';
    expect(visibleText(await html())).toContain('Ten sklep nie oferuje weryfikacji dwuetapowej.');
  });

  it('shows no "try again" of a form sent from an older page', async () => {
    expect(visibleText(await html({ error: 'FAILED' }))).not.toContain('Please try again');
    expect(visibleText(await html({ step: 'confirm' }))).toContain('This store does not offer two-step verification.');
  });

  it.each([
    [new StorefrontApiError(404, 'INTERNAL', 'HTTP 404')],
    [new StorefrontApiError(500, 'INTERNAL', 'Database exploded.')],
    [new StorefrontApiError(401, 'UNAUTHENTICATED', 'Sign in.')],
    [new StorefrontApiError(503, 'MODULE_DISABLED', 'Off.')],
    [new Error('fetch failed')],
  ])('any other failure still fails the page (%s)', async (other) => {
    failure = other;
    await expect(html()).rejects.toBe(other);
  });
});
