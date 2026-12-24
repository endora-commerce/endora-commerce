import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicNewsletterConsent } from '@endora-commerce/contracts';
import { actionsOf, form, redirectOf } from '../url-errors/actions';

/**
 * `specs/196-newsletter-consents/` T054, US6-4, FR-019 — the account newsletter page offers the
 * newsletter's consent definitions for the request's channel and language, required ones marked
 * `required`; subscribing sends the ticked codes and the page language with the request context (the
 * channel header); a refusal comes back as `/newsletter?error=consent&missing=…` with an error at
 * each missing consent.
 */

const state = {
  locale: 'en-US',
  subscribed: false,
  status: null as string | null,
  consents: [] as PublicNewsletterConsent[],
  selfSubscribe: vi.fn(),
};

const { NewsletterConsentRequiredError } = vi.hoisted(() => ({
  NewsletterConsentRequiredError: class NewsletterConsentRequiredError extends Error {
    constructor(readonly missingConsentCodes: readonly string[]) {
      super('NEWSLETTER_CONSENT_REQUIRED');
    }
  },
}));

const CTX = { salesChannelCode: 'trade', locale: 'pl-PL' };

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: state.locale,
    ctx: { ...CTX, locale: state.locale },
    modules: { isPresent: () => true },
    urlState: { languages: [], aliases: [], current: state.locale },
  }),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'sess' }));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/newsletter', () => ({
  getSelfNewsletter: async () => ({ subscribed: state.subscribed, status: state.status, tags: [] }),
  getNewsletterConsents: async () => state.consents,
  selfSubscribeNewsletter: (...args: unknown[]) => state.selfSubscribe(...args),
  selfUnsubscribeNewsletter: async () => undefined,
  NewsletterConsentRequiredError,
}));

const { default: AccountNewsletterPage } = await import('../../app/(account)/newsletter/page');

function definition(code: string, required: boolean, words: string): PublicNewsletterConsent {
  return {
    code,
    type: 'marketing',
    required,
    position: 0,
    text: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }] },
    language: 'en-US',
  };
}

async function page(searchParams: Record<string, string> = {}): Promise<unknown> {
  return AccountNewsletterPage({ searchParams: Promise.resolve(searchParams) });
}

beforeEach(() => {
  state.locale = 'en-US';
  state.subscribed = false;
  state.consents = [definition('newsletter_marketing', true, 'Send me the newsletter'), definition('partner_offers', false, 'Partner offers')];
  state.selfSubscribe.mockReset();
  state.selfSubscribe.mockResolvedValue(undefined);
});

describe('the account newsletter page’s consents (T054)', () => {
  it('says that a sign-up waits for its link, in both languages', async () => {
    state.status = 'pending';
    expect(renderToString((await page()) as React.ReactElement)).toContain('check your inbox and confirm your subscription');
    state.locale = 'pl-PL';
    expect(renderToString((await page()) as React.ReactElement)).toContain('sprawdź skrzynkę i potwierdź subskrypcję');
    state.status = null;
    expect(renderToString((await page()) as React.ReactElement)).toContain('Nie subskrybujesz naszego newslettera.');
  });

  it('renders the applicable definitions, the required ones required', async () => {
    const html = renderToString((await page()) as React.ReactElement);
    expect(html).toMatch(/name="consents" value="newsletter_marketing"[^>]*required=""|required=""[^>]*name="consents" value="newsletter_marketing"/);
    expect(html).toContain('name="consents" value="partner_offers"');
    expect(html).not.toMatch(/value="partner_offers"[^>]*required=""/);
    expect(html).toContain('Send me the newsletter');
  });

  it('subscribes with the ticked codes and the page language, on the request’s context', async () => {
    state.locale = 'pl-PL';
    const subscribe = actionsOf(await page()).get('subscribe')!;
    const data = form({});
    data.append('consents', 'newsletter_marketing');
    data.append('consents', 'Bad Code');
    expect(await redirectOf(() => subscribe(data as never))).toBe('/newsletter');
    expect(state.selfSubscribe).toHaveBeenCalledWith(
      'sess',
      { consents: ['newsletter_marketing'], language: 'pl-PL' },
      { ...CTX, locale: 'pl-PL' },
    );
  });

  it('a refusal comes back with the missing codes, and the page shows an error at each (US6-4)', async () => {
    state.selfSubscribe.mockRejectedValue(new NewsletterConsentRequiredError(['newsletter_marketing']));
    const subscribe = actionsOf(await page()).get('subscribe')!;
    expect(await redirectOf(() => subscribe(form({}) as never))).toBe('/newsletter?error=consent&missing=newsletter_marketing');
    const html = renderToString((await page({ error: 'consent', missing: 'newsletter_marketing' })) as React.ReactElement);
    expect(html).toMatch(/value="newsletter_marketing"[^>]*aria-invalid="true"|aria-invalid="true"[^>]*value="newsletter_marketing"/);
    expect(html).not.toMatch(/value="partner_offers"[^>]*aria-invalid/);
    expect(html).toContain('Please accept this consent to subscribe.');
  });
});
