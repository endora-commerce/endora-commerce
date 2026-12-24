// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicNewsletterConsent } from '@endora-commerce/contracts';
import { actionsOf, form, redirectOf } from '../url-errors/actions';

// The page builder's layer observes element sizes when it is imported; jsdom has no ResizeObserver.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

/**
 * `specs/196-newsletter-consents/` FR-019 / US6-2, over the wire: once the server enforces the
 * required set (MR C), a registration that ticked only some newsletter consents still registers,
 * subscribes nobody, and lands on the account with the "not subscribed" notice. Unlike
 * `register-customer-newsletter-consents.test.tsx`, nothing of the newsletter client is stood in
 * for here: the backend's actual refusal — `422 NEWSLETTER_CONSENT_REQUIRED` with
 * `details.missingConsentCodes` — is what `fetch` answers, so the mapping from the envelope to the
 * notice is under test end to end.
 */

const posted: Array<{ url: string; body: unknown }> = [];

vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: 'en-US',
    anonymousAccess: true,
    ctx: { salesChannelCode: 'trade', locale: 'en-US' },
    modules: { isPresent: () => true },
    urlState: { languages: [], aliases: [], current: 'en-US' },
  }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  localizedPath: async (to: string) => to,
}));
vi.mock('../../lib/session', () => ({ setSessionCookie: async () => undefined }));
vi.mock('../../lib/api/customer-registration', () => ({
  getCustomerRegistrationOptions: async () => ({ allowRegistrationWithoutOrganization: true }),
}));
vi.mock('../../lib/api/auth', () => ({
  registerStandaloneCustomer: async () => ({ customerAccount: { email: 'new@example.com' }, sessionCookieValue: 'sess' }),
}));
// The reads the page renders from; the subscribe and the refusal mapping stay the real ones.
vi.mock('../../lib/api/newsletter', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/api/newsletter')>()),
  getNewsletterStatus: async () => ({ enabled: true, optInMode: 'double' }),
  getNewsletterConsents: async (): Promise<PublicNewsletterConsent[]> => [MARKETING, PRIVACY],
}));

const { default: RegisterCustomerPage } = await import('../../app/(auth)/register-customer/page');

function definition(code: string, words: string): PublicNewsletterConsent {
  return {
    code,
    type: 'marketing',
    required: true,
    position: 0,
    text: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }] },
    language: 'en-US',
  };
}
const MARKETING = definition('newsletter_marketing', 'Send me the newsletter');
const PRIVACY = definition('privacy_policy', 'I have read the privacy notice');

/** The envelope the backend answers a partial selection with (`backend/test/contract/newsletter/routes.storefront.contract.test.ts`). */
function backendRefusal(missing: string[]): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 'NEWSLETTER_CONSENT_REQUIRED',
        message: 'Tick every required consent to subscribe to the newsletter.',
        details: { missingConsentCodes: missing },
        requestId: 'req_s196',
      },
    }),
    { status: 422, headers: { 'content-type': 'application/json' } },
  );
}

async function register(ticked: string[]): Promise<string> {
  const tree = await RegisterCustomerPage({ searchParams: Promise.resolve({}) });
  const action = actionsOf(tree).get('registerCustomerAction') as unknown as (data: FormData) => Promise<void>;
  const data = form({ email: 'new@example.com', password: 'a-long-password', firstName: 'A', lastName: 'B' });
  for (const code of ticked) data.append('newsletterConsents', code);
  return redirectOf(() => action(data));
}

beforeEach(() => {
  posted.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/v1/me/newsletter/subscribe')) {
        const body = JSON.parse(String(init?.body)) as { consents: string[] };
        posted.push({ url: String(url), body });
        const missing = [MARKETING.code, PRIVACY.code].filter((code) => !body.consents.includes(code));
        return missing.length > 0
          ? backendRefusal(missing)
          : new Response(JSON.stringify({ data: { status: 'pending' } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`unexpected fetch ${String(url)}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('registration with a partial newsletter selection, against the enforcing server (FR-019)', () => {
  it('registers, subscribes nobody, and tells the visitor on the account page', async () => {
    expect(await register(['newsletter_marketing'])).toBe('/account?newsletter=not-subscribed');
    expect(posted).toHaveLength(1);
    expect(posted[0]!.body).toMatchObject({ consents: ['newsletter_marketing'], source: 'registration', language: 'en-US' });
  });

  it('every required box ticked: subscribed, no notice', async () => {
    expect(await register(['newsletter_marketing', 'privacy_policy'])).toBe('/account');
  });

  it('nothing ticked: no subscribe call and no notice', async () => {
    expect(await register([])).toBe('/account');
    expect(posted).toEqual([]);
  });
});
