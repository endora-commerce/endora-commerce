import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PublicNewsletterConsent } from '@endora-commerce/contracts';
import { actionsOf, redirectOf } from '../url-errors/actions';

/**
 * Issue #85 — the public newsletter pages (`/newsletter/confirm`, `/subscribed`,
 * `/unsubscribe`) and the newsletter components were English-only, so a Polish
 * shop confirmed a subscription in English. They now speak the page language.
 */
const POLISH = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;

const state = { locale: 'en-US', consents: [] as PublicNewsletterConsent[] };
const subscribeNewsletter = vi.fn();
const localeRedirect = vi.fn(async (to: string) => {
  throw new Error(`redirect ${to}`);
});

const { NewsletterConsentRequiredError } = vi.hoisted(() => ({
  NewsletterConsentRequiredError: class NewsletterConsentRequiredError extends Error {
    constructor(readonly missingConsentCodes: readonly string[]) {
      super('NEWSLETTER_CONSENT_REQUIRED');
    }
  },
}));

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    urlState: { languages: [], aliases: [], current: state.locale },
    ctx: { locale: state.locale },
    locale: state.locale,
  }),
}));
vi.mock('../../lib/api/newsletter', () => ({
  getNewsletterStatus: async () => ({ enabled: true }),
  getNewsletterConsents: async () => state.consents,
  subscribeNewsletter: (input: unknown) => subscribeNewsletter(input),
  publicUnsubscribe: vi.fn(),
  NewsletterConsentRequiredError,
}));
vi.mock('../../lib/i18n/navigation', () => ({ localeRedirect: (to: string) => localeRedirect(to) }));

const { default: ConfirmPage } = await import('../../app/newsletter/confirm/page');
const { default: SubscribedPage } = await import('../../app/newsletter/subscribed/page');
const { default: UnsubscribePage } = await import('../../app/newsletter/unsubscribe/page');
const { NewsletterSignup } = await import('../../components/newsletter/NewsletterSignup');

async function page<P>(render: (props: { searchParams: Promise<P> }) => Promise<unknown>, locale: string, params: P): Promise<string> {
  state.locale = locale;
  return renderToString((await render({ searchParams: Promise.resolve(params) })) as React.ReactElement);
}

describe('/newsletter/confirm', () => {
  it('confirms in English and in Polish', async () => {
    const en = await page(ConfirmPage, 'en-US', { status: 'ok' });
    expect(en).toContain('Your subscription is confirmed. Thank you!');
    expect(en).not.toMatch(POLISH);
    expect(await page(ConfirmPage, 'pl-PL', { status: 'ok' })).toContain(
      'Twoja subskrypcja została potwierdzona. Dziękujemy!',
    );
  });

  it('refuses an invalid link in both languages', async () => {
    expect(await page(ConfirmPage, 'en-US', { status: 'invalid' })).toContain(
      'This confirmation link is invalid or has expired.',
    );
    expect(await page(ConfirmPage, 'pl-PL', { status: 'invalid' })).toContain(
      'Ten link potwierdzający jest nieprawidłowy lub wygasł.',
    );
  });
});

describe('/newsletter/subscribed', () => {
  it.each([
    ['active', 'You are subscribed. Thank you!', 'Zapisano Cię do newslettera. Dziękujemy!'],
    ['error', 'We could not complete your subscription. Please try again.', 'Nie udało się dokończyć zapisu. Spróbuj ponownie.'],
    [
      'pending',
      'Almost there — please check your inbox and confirm your subscription.',
      'Jeszcze jeden krok — sprawdź skrzynkę odbiorczą i potwierdź subskrypcję.',
    ],
  ])('reports %s in the page language', async (status, english, polish) => {
    const en = await page(SubscribedPage, 'en-US', { status });
    expect(en).toContain(english);
    expect(en).not.toMatch(POLISH);
    expect(await page(SubscribedPage, 'pl-PL', { status })).toContain(polish);
  });
});

describe('/newsletter/unsubscribe', () => {
  it('asks for confirmation in English', async () => {
    const html = await page(UnsubscribePage, 'en-US', { token: 't', valid: 'true' });
    expect(html).toContain('>Unsubscribe</h1>');
    expect(html).toContain('Confirm you want to stop receiving our newsletter.');
    expect(html).toContain('placeholder="Reason (optional)"');
    expect(html).toContain('>Unsubscribe</button>');
    expect(html).not.toMatch(POLISH);
  });

  it('asks for confirmation in Polish', async () => {
    const html = await page(UnsubscribePage, 'pl-PL', { token: 't', valid: 'true' });
    expect(html).toContain('>Rezygnacja z newslettera</h1>');
    expect(html).toContain('Potwierdź, że nie chcesz już otrzymywać naszego newslettera.');
    expect(html).toContain('placeholder="Powód (opcjonalnie)"');
    expect(html).toContain('>Wypisz się</button>');
  });

  it('acknowledges the unsubscribe and refuses a bad link in both languages', async () => {
    expect(await page(UnsubscribePage, 'en-US', { done: '1' })).toContain('You have been unsubscribed.');
    expect(await page(UnsubscribePage, 'pl-PL', { done: '1' })).toContain('Wypisano Cię z newslettera.');
    expect(await page(UnsubscribePage, 'en-US', {})).toContain('This unsubscribe link is invalid or has expired.');
    expect(await page(UnsubscribePage, 'pl-PL', {})).toContain('Ten link do rezygnacji jest nieprawidłowy lub wygasł.');
  });
});

describe('NewsletterSignup', () => {
  it('labels the form in English, with the default title as its name', async () => {
    const html = renderToString(await NewsletterSignup({ channelCode: 'web', locale: 'en-US' }));
    expect(html).toContain('aria-label="Subscribe to our newsletter"');
    expect(html).toContain('placeholder="you@example.com"');
    expect(html).toContain('>Subscribe</button>');
    expect(html).not.toMatch(POLISH);
  });

  it('labels it in Polish', async () => {
    const html = renderToString(await NewsletterSignup({ channelCode: 'web', locale: 'pl-PL' }));
    expect(html).toContain('aria-label="Zapisz się do naszego newslettera"');
    expect(html).toContain('>Adres e-mail</label>');
    expect(html).toContain('>Zapisz się</button>');
  });

  it('keeps a title the caller passes', async () => {
    const html = renderToString(await NewsletterSignup({ channelCode: 'web', locale: 'pl-PL', title: 'Promocje' }));
    expect(html).toContain('aria-label="Promocje"');
  });
});

/**
 * `specs/194-newsletter-consents/` T055, FR-019 — the reusable signup form offers the newsletter's
 * consent definitions and sends the ticked codes with the page language; a consent refusal lands on
 * the outcome page with `reason=consent`.
 */
describe('NewsletterSignup consents (T055)', () => {
  const definition = (code: string, required: boolean, words: string): PublicNewsletterConsent => ({
    code,
    type: 'marketing',
    required,
    position: 0,
    text: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }] },
    language: 'en-US',
  });

  it('renders one checkbox per definition, the required ones required', async () => {
    state.consents = [definition('newsletter_marketing', true, 'Send me the newsletter'), definition('partner_offers', false, 'Partner offers')];
    const html = renderToString(await NewsletterSignup({ channelCode: 'web', locale: 'en-US' }));
    expect(html).toMatch(/name="consents" value="newsletter_marketing"[^>]*required=""|required=""[^>]*name="consents" value="newsletter_marketing"/);
    expect(html).toContain('name="consents" value="partner_offers"');
    expect(html).toContain('Send me the newsletter');
  });

  it('sends the ticked codes, the page language and source storefront', async () => {
    subscribeNewsletter.mockReset();
    subscribeNewsletter.mockResolvedValue({ status: 'active' });
    const action = actionsOf(await NewsletterSignup({ channelCode: 'web', locale: 'pl-PL', tags: ['promo'] })).get('action')!;
    const data = new FormData();
    data.append('email', 'a@example.com');
    data.append('consents', 'newsletter_marketing');
    data.append('consents', 'Bad Code');
    expect(await redirectOf(() => action(data as never))).toBe('/newsletter/subscribed?status=active');
    expect(subscribeNewsletter).toHaveBeenCalledWith({
      email: 'a@example.com',
      channelCode: 'web',
      tags: ['promo'],
      source: 'storefront',
      consents: ['newsletter_marketing'],
      language: 'pl-PL',
    });
  });

  it('a consent refusal lands on the outcome page with reason=consent, which says what to do', async () => {
    subscribeNewsletter.mockReset();
    subscribeNewsletter.mockRejectedValue(new NewsletterConsentRequiredError(['newsletter_marketing']));
    const action = actionsOf(await NewsletterSignup({ channelCode: 'web', locale: 'en-US' })).get('action')!;
    const data = new FormData();
    data.append('email', 'a@example.com');
    expect(await redirectOf(() => action(data as never))).toBe('/newsletter/subscribed?status=error&reason=consent');
    const en = await page(SubscribedPage, 'en-US', { status: 'error', reason: 'consent' });
    expect(en).toContain('Please accept the required consents to subscribe.');
    expect(await page(SubscribedPage, 'pl-PL', { status: 'error', reason: 'consent' })).toContain(
      'Zaznacz wymagane zgody, aby się zapisać.',
    );
  });
});
