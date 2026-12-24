// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicNewsletterConsent } from '@endora-commerce/contracts';
import { actionsOf, form, redirectOf } from '../url-errors/actions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The page builder's layer observes element sizes when it is imported; jsdom has no ResizeObserver.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

/**
 * `specs/196-newsletter-consents/` T053, US6, FR-019 — registration offers the newsletter's consent
 * definitions for the request's channel and language (no `newsletter_consent` CMS block any more),
 * subscribes only when at least one is ticked, never blocks the registration over the newsletter,
 * and says so when a partial selection meant no subscription.
 */

const state = {
  locale: 'en-US',
  enabled: true,
  consents: [] as PublicNewsletterConsent[],
  subscribe: vi.fn(),
  selfSubscribe: vi.fn(),
  session: 'sess' as string | null,
  consentReads: [] as unknown[],
};

const { NewsletterConsentRequiredError } = vi.hoisted(() => ({
  NewsletterConsentRequiredError: class NewsletterConsentRequiredError extends Error {
    constructor(readonly missingConsentCodes: readonly string[]) {
      super('NEWSLETTER_CONSENT_REQUIRED');
    }
  },
}));

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: state.locale,
    anonymousAccess: true,
    ctx: { salesChannelCode: 'trade', locale: state.locale },
    modules: { isPresent: () => true },
    urlState: { languages: [], aliases: [], current: state.locale },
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
  registerStandaloneCustomer: async () => ({ customerAccount: { email: 'new@example.com' }, sessionCookieValue: state.session }),
}));
vi.mock('../../lib/api/cms', () => ({
  getCmsBlockByCode: async () => {
    throw new Error('the registration consent no longer reads a CMS block');
  },
}));
vi.mock('../../lib/api/newsletter', () => ({
  getNewsletterStatus: async () => ({ enabled: state.enabled, optInMode: 'double' }),
  getNewsletterConsents: async (ctx: unknown) => {
    state.consentReads.push(ctx);
    return state.enabled ? state.consents : [];
  },
  subscribeNewsletter: (input: unknown) => state.subscribe(input),
  selfSubscribeNewsletter: (...input: unknown[]) => state.selfSubscribe(...input),
  NewsletterConsentRequiredError,
}));

const { NewsletterConsent } = await import('../../components/newsletter/NewsletterConsent');
const { NewsletterConsentGuard } = await import('../../components/newsletter/NewsletterConsentGuard');
const { default: RegisterCustomerPage } = await import('../../app/(auth)/register-customer/page');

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

const MARKETING = definition('newsletter_marketing', true, 'Send me the newsletter');
const PRIVACY = definition('privacy_policy', true, 'I have read the privacy notice');
const PARTNERS = definition('partner_offers', false, 'Partner offers too');

async function registerAction(): Promise<(data: FormData) => Promise<void>> {
  const tree = await RegisterCustomerPage({ searchParams: Promise.resolve({}) });
  return actionsOf(tree).get('registerCustomerAction') as unknown as (data: FormData) => Promise<void>;
}

function registration(extra: Array<[string, string]> = []): FormData {
  const data = form({ email: 'new@example.com', password: 'a-long-password', firstName: 'A', lastName: 'B' });
  for (const [key, value] of extra) data.append(key, value);
  return data;
}

beforeEach(() => {
  state.locale = 'en-US';
  state.enabled = true;
  state.consents = [MARKETING, PRIVACY, PARTNERS];
  state.subscribe.mockReset();
  state.subscribe.mockResolvedValue({ status: 'pending' });
  state.selfSubscribe.mockReset();
  state.session = 'sess';
  state.consentReads = [];
});

describe('the registration consents (T053)', () => {
  it('renders one checkbox per applicable definition, from the request’s channel and language', async () => {
    const html = renderToString((await NewsletterConsent({ channelCode: 'trade', ctx: { salesChannelCode: 'trade', locale: 'pl-PL' } })) as React.ReactElement);
    expect(state.consentReads).toEqual([{ salesChannelCode: 'trade', locale: 'pl-PL' }]);
    for (const code of ['newsletter_marketing', 'privacy_policy', 'partner_offers']) {
      expect(html).toContain(`name="newsletterConsents" value="${code}"`);
    }
    expect(html).toContain('Send me the newsletter');
    expect(html).toContain('I have read the privacy notice');
    // The registration itself must not need the newsletter: no box is `required` to the browser.
    expect(html).not.toMatch(/name="newsletterConsents"[^>]*required=""/);
  });

  it('renders nothing while the newsletter is absent', async () => {
    state.enabled = false;
    expect(await NewsletterConsent({ channelCode: 'trade', ctx: { locale: 'en-US' } })).toBeNull();
  });

  it('none ticked: registers without a subscription and without a notice', async () => {
    const action = await registerAction();
    expect(await redirectOf(() => action(registration()))).toBe('/account');
    expect(state.subscribe).not.toHaveBeenCalled();
    expect(state.selfSubscribe).not.toHaveBeenCalled();
  });

  it.each(['sess', null])('some ticked: subscribes with the ticked codes, the page language and source registration (session: %s)', async (session) => {
    state.session = session;
    state.locale = 'pl-PL';
    const action = await registerAction();
    const data = registration([
      ['newsletterConsents', 'newsletter_marketing'],
      ['newsletterConsents', 'privacy_policy'],
      ['newsletterConsents', 'Bad Code'],
    ]);
    expect(await redirectOf(() => action(data))).toBe('/account');
    const signup = { source: 'registration', consents: ['newsletter_marketing', 'privacy_policy'], language: 'pl-PL' };
    if (session === null) {
      expect(state.subscribe).toHaveBeenCalledWith({ email: 'new@example.com', channelCode: 'trade', ...signup });
      expect(state.selfSubscribe).not.toHaveBeenCalled();
    } else {
      // The new account's session: the subscriber belongs to the account.
      expect(state.selfSubscribe).toHaveBeenCalledWith('sess', signup, expect.objectContaining({ salesChannelCode: 'trade' }));
      expect(state.subscribe).not.toHaveBeenCalled();
    }
  });

  it('a consent refusal still registers, and lands on the account with the notice (US6-2)', async () => {
    state.selfSubscribe.mockRejectedValue(new NewsletterConsentRequiredError(['privacy_policy']));
    const action = await registerAction();
    const data = registration([['newsletterConsents', 'newsletter_marketing']]);
    expect(await redirectOf(() => action(data))).toBe('/account?newsletter=not-subscribed');
  });

  it('any other subscription failure is ignored, as before', async () => {
    state.selfSubscribe.mockRejectedValue(new Error('newsletter down'));
    const action = await registerAction();
    expect(await redirectOf(() => action(registration([['newsletterConsents', 'newsletter_marketing']])))).toBe('/account');
  });
});

describe('the registration consents in the browser (T053, US6-2)', () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = '';
  });

  function mount(): HTMLFormElement {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <form>
          <input type="checkbox" name="newsletterConsents" value="newsletter_marketing" data-required="true" />
          <input type="checkbox" name="newsletterConsents" value="privacy_policy" data-required="true" />
          <input type="checkbox" name="newsletterConsents" value="partner_offers" />
          <NewsletterConsentGuard message="Tick every required newsletter consent, or none." />
        </form>,
      ),
    );
    return host.querySelector('form')!;
  }

  function submit(target: HTMLFormElement): boolean {
    let allowed = true;
    act(() => {
      allowed = target.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    return allowed;
  }

  const box = (target: HTMLFormElement, code: string) => target.querySelector<HTMLInputElement>(`input[value="${code}"]`)!;

  it('lets the registration through when no newsletter box is ticked', () => {
    const target = mount();
    expect(submit(target)).toBe(true);
    expect(target.querySelector('[aria-invalid="true"]')).toBeNull();
  });

  it('marks each unticked required box, and stops the submit, when some newsletter box is ticked', () => {
    const target = mount();
    act(() => box(target, 'partner_offers').click());
    expect(submit(target)).toBe(false);
    expect(box(target, 'newsletter_marketing').getAttribute('aria-invalid')).toBe('true');
    expect(box(target, 'privacy_policy').getAttribute('aria-invalid')).toBe('true');
    expect(box(target, 'partner_offers').hasAttribute('aria-invalid')).toBe(false);
    expect(document.activeElement).toBe(box(target, 'newsletter_marketing'));
    expect(target.textContent).toContain('Tick every required newsletter consent, or none.');
  });

  it('lets it through once every required box is ticked', () => {
    const target = mount();
    act(() => box(target, 'newsletter_marketing').click());
    act(() => box(target, 'privacy_policy').click());
    expect(submit(target)).toBe(true);
  });
});
