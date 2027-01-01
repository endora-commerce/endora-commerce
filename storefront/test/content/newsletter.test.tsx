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

const state = { locale: 'en-US', consents: [] as PublicNewsletterConsent[] | null, offered: true };
const subscribeNewsletter = vi.fn();
const publicUnsubscribe = vi.fn<(token: string) => Promise<boolean>>();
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
    ctx: { locale: state.locale, salesChannelCode: 'web' },
    locale: state.locale,
  }),
}));
vi.mock('../../lib/api/newsletter', () => ({
  getNewsletterConsents: async () => state.consents,
  offersNewsletterSignup: async () => state.offered,
  subscribeNewsletter: (input: unknown) => subscribeNewsletter(input),
  publicUnsubscribe: (token: string) => publicUnsubscribe(token),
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

describe('/newsletter/subscribed, the way on', () => {
  it('offers the form again below the reason of a failed sign-up, and announces it', async () => {
    const html = await page(SubscribedPage, 'en-US', { status: 'error' });
    expect(html).toMatch(/<p role="alert"[^>]*>We could not complete/);
    expect(html).toContain('id="newsletter-signup"');
    expect(html).toContain('href="/"');
  });

  it('links home where the shop offers no form, and after a sign-up', async () => {
    state.offered = false;
    const refused = await page(SubscribedPage, 'en-US', { status: 'error' });
    state.offered = true;
    const done = await page(SubscribedPage, 'en-US', { status: 'pending' });
    expect(done).toMatch(/<p role="status"[^>]*>Almost there/);
    for (const html of [refused, done]) {
      expect(html).not.toContain('<form');
      expect(html).toContain('Go to the home page');
    }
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
    for (const query of [{}, { valid: 'false' }]) {
      expect(await page(UnsubscribePage, 'en-US', query)).toContain('no longer valid. If you still receive our newsletter, use the unsubscribe link in the latest email.');
      expect(await page(UnsubscribePage, 'pl-PL', query)).toContain('nie jest już ważny. Jeśli nadal otrzymujesz newsletter, użyj linku do rezygnacji z najnowszego e-maila.');
    }
  });
});

describe('the unsubscribe form', () => {
  it.each([
    [true, '/newsletter/unsubscribe?done=1'],
    [false, '/newsletter/unsubscribe?valid=false'],
  ])('confirms only an unsubscribe that ended the subscription (ended: %s)', async (ended, destination) => {
    publicUnsubscribe.mockResolvedValueOnce(ended);
    const tree = (await UnsubscribePage({ searchParams: Promise.resolve({ token: 't', valid: 'true' }) })) as React.ReactElement;
    const children = (tree.props as { children: React.ReactElement<{ action?: (data: FormData) => Promise<void> }>[] }).children;
    await expect(children.find((child) => child.type === 'form')!.props.action!(new FormData())).rejects.toThrow(`redirect ${destination}`);
    expect(publicUnsubscribe).toHaveBeenCalledWith('t');
  });
});

describe('NewsletterSignup', () => {
  it('labels the form in English, with the default title as its name', async () => {
    const html = renderToString(await NewsletterSignup({ channelCode: 'web', ctx: {}, locale: 'en-US', returnTo: '/' }));
    expect(html).toContain('aria-label="Subscribe to our newsletter"');
    expect(html).toContain('placeholder="you@example.com"');
    expect(html).toContain('>Subscribe</button>');
    expect(html).not.toMatch(POLISH);
  });

  it('labels it in Polish', async () => {
    const html = renderToString(await NewsletterSignup({ channelCode: 'web', ctx: {}, locale: 'pl-PL', returnTo: '/' }));
    expect(html).toContain('aria-label="Zapisz się do naszego newslettera"');
    expect(html).toContain('>Adres e-mail</label>');
    expect(html).toContain('>Zapisz się</button>');
  });

  // Issue #3178 — never a form without the consents it could not read.
  it.each([['page'], ['footer']] as const)('says that signing up is not possible while the consents cannot be read (%s)', async (place) => {
    state.consents = null;
    const html = renderToString(await NewsletterSignup({ channelCode: 'web', ctx: {}, locale: 'pl-PL', returnTo: '/', place }));
    state.consents = [];
    expect(html).not.toContain('<form');
    expect(html).toContain('Zapis jest teraz niedostępny.');
  });

  it('keeps a title the caller passes', async () => {
    const html = renderToString(await NewsletterSignup({ channelCode: 'web', ctx: {}, locale: 'pl-PL', title: 'Promocje', returnTo: '/' }));
    expect(html).toContain('aria-label="Promocje"');
  });
});

/**
 * `specs/196-newsletter-consents/` T055, FR-019 — the reusable signup form offers the newsletter's
 * consent definitions and sends the ticked codes with the page language; a consent refusal comes back
 * to the form's own page as `?newsletter=error&reason=consent&missing=<codes>`, each missing box marked.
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
    const html = renderToString(await NewsletterSignup({ channelCode: 'web', ctx: {}, locale: 'en-US', returnTo: '/' }));
    expect(html).toMatch(/name="consents" value="newsletter_marketing"[^>]*required=""|required=""[^>]*name="consents" value="newsletter_marketing"/);
    expect(html).toContain('name="consents" value="partner_offers"');
    expect(html).toContain('Send me the newsletter');
  });

  it('sends the ticked codes, the page language and source storefront', async () => {
    subscribeNewsletter.mockReset();
    subscribeNewsletter.mockResolvedValue({ status: 'active' });
    const action = actionsOf(await NewsletterSignup({ channelCode: 'web', ctx: {}, locale: 'pl-PL', tags: ['promo'], returnTo: '/' })).get('action')!;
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

  it('a consent refusal comes back to the form, on its own page, with the missing codes', async () => {
    subscribeNewsletter.mockReset();
    subscribeNewsletter.mockRejectedValue(new NewsletterConsentRequiredError(['newsletter_marketing', 'Not A Code', 'privacy_policy']));
    const action = actionsOf(
      await NewsletterSignup({ channelCode: 'web', ctx: {}, locale: 'en-US', returnTo: '/promo?ref=mail&newsletter=error&missing=old' }),
    ).get('action')!;
    const data = new FormData();
    data.append('email', 'a@example.com');
    expect(await redirectOf(() => action(data as never))).toBe(
      '/promo?ref=mail&newsletter=error&reason=consent&missing=newsletter_marketing%2Cprivacy_policy#newsletter-signup',
    );
  });

  it('in the footer posts to its own action, with the channel’s consents, and words a refusal on the outcome page', async () => {
    state.consents = [definition('newsletter_marketing', true, 'Send me the newsletter')];
    const footer = () =>
      NewsletterSignup({ channelCode: 'web', ctx: {}, locale: 'pl-PL', place: 'footer', returnTo: '/newsletter/subscribed?status=error' });
    const html = renderToString(await footer());
    expect(html).toContain('placeholder="adres@firma.pl"');
    expect(html).toContain('aria-label="Adres e-mail"');
    expect(html).toContain('>Zapisz się</button>');
    expect(html).toMatch(/name="consents" value="newsletter_marketing"[^>]*required=""|required=""[^>]*name="consents" value="newsletter_marketing"/);
    // One page may hold both forms.
    expect(html).not.toContain('id="newsletter-signup"');

    const action = actionsOf(await footer()).get('action')!;
    const data = new FormData();
    data.append('email', 'a@example.com');
    data.append('consents', 'newsletter_marketing');
    subscribeNewsletter.mockReset();
    subscribeNewsletter.mockResolvedValue({ status: 'pending' });
    expect(await redirectOf(() => action(data as never))).toBe('/newsletter/subscribed?status=pending');
    expect(subscribeNewsletter).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'a@example.com', channelCode: 'web', consents: ['newsletter_marketing'], language: 'pl-PL' }),
    );
    subscribeNewsletter.mockRejectedValue(new NewsletterConsentRequiredError(['newsletter_marketing']));
    expect(await redirectOf(() => action(data as never))).toMatch(
      /^\/newsletter\/subscribed\?status=error&newsletter=error&reason=consent&missing=newsletter_marketing/,
    );
  });

  it('the outcome page still words reason=consent', async () => {
    expect(await page(SubscribedPage, 'en-US', { status: 'error', reason: 'consent' })).toContain('Please accept the required consents to subscribe.');
    expect(await page(SubscribedPage, 'pl-PL', { status: 'error', reason: 'consent' })).toContain('Zaznacz wymagane zgody, aby się zapisać.');
    state.consents = [definition('newsletter_marketing', true, 'Send me the newsletter')];
    const refused = { status: 'error', newsletter: 'error', reason: 'consent', missing: 'newsletter_marketing' };
    expect(await page(SubscribedPage, 'en-US', refused)).toContain('Please accept this consent to subscribe.');
  });

  it('marks the missing codes it came back with, each with its error, in the page language', async () => {
    state.consents = [definition('newsletter_marketing', true, 'Send me the newsletter'), definition('partner_offers', false, 'Partner offers')];
    const refused = { newsletter: 'error', reason: 'consent', missing: 'newsletter_marketing' };
    const html = renderToString(await NewsletterSignup({ channelCode: 'web', ctx: {}, locale: 'en-US', returnTo: '/promo', outcome: refused }));
    expect(html).toContain('id="newsletter-signup"');
    expect(html).toMatch(/value="newsletter_marketing"[^>]*aria-invalid="true"|aria-invalid="true"[^>]*value="newsletter_marketing"/);
    expect(html).not.toMatch(/value="partner_offers"[^>]*aria-invalid/);
    expect(html).toContain('Please accept this consent to subscribe.');
    const pl = renderToString(await NewsletterSignup({ channelCode: 'web', ctx: {}, locale: 'pl-PL', returnTo: '/promo', outcome: refused }));
    expect(pl).toContain('Zaznacz tę zgodę, aby się zapisać.');
  });

  it('asks to reload when a missing code is not on the form, and ignores another form’s outcome', async () => {
    state.consents = [definition('newsletter_marketing', true, 'Send me the newsletter')];
    const html = renderToString(
      await NewsletterSignup({ channelCode: 'web', ctx: {}, locale: 'en-US', returnTo: '/promo', outcome: { newsletter: 'error', reason: 'consent', missing: 'retired' } }),
    );
    expect(html).toContain('The consents have changed. Please reload the page and try again.');
    const other = renderToString(
      await NewsletterSignup({ channelCode: 'web', ctx: {}, locale: 'en-US', returnTo: '/promo', outcome: { newsletter: 'error', reason: 'fields', missing: 'newsletter_marketing' } }),
    );
    expect(other).not.toContain('aria-invalid');
  });
});

/** Issue #3179 — the layout has the page's one `<main>`. */
it('the newsletter pages bring no main landmark of their own', async () => {
  for (const html of [
    await page(ConfirmPage, 'en-US', { status: 'ok' }),
    await page(SubscribedPage, 'en-US', { status: 'pending' }),
    await page(UnsubscribePage, 'en-US', { token: 't', valid: 'true' }),
    await page(UnsubscribePage, 'en-US', { done: '1' }),
    await page(UnsubscribePage, 'en-US', {}),
  ]) {
    expect(html).not.toContain('<main');
  }
});
