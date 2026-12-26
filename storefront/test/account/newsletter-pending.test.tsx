import { renderToString } from 'react-dom/server';
import type { ReactElement } from 'react';
import { expect, it, vi } from 'vitest';

/** The account newsletter page says when a sign-up waits for the link in the confirmation e-mail. */
const state = { locale: 'en-US', status: null as string | null, canManage: true, earlierAddress: false, unverifiedAddress: false, onBehalf: false };

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: state.locale,
    ctx: { salesChannelCode: 'trade', locale: state.locale },
    anonymousAccess: true,
    urlState: { languages: [], aliases: [], current: state.locale },
  }),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'sess' }));
vi.mock('../../lib/api/newsletter', () => ({
  getSelfNewsletter: async () => ({
    subscribed: false,
    status: state.status,
    tags: [],
    canManage: state.canManage,
    earlierAddress: state.earlierAddress,
    unverifiedAddress: state.unverifiedAddress,
  }),
  getNewsletterConsents: async () => [],
}));

vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: { email: 'jan@example.com' },
    impersonation: state.onBehalf ? { adminUserId: 'a' } : null,
  }),
}));

const { default: AccountNewsletterPage } = await import('../../app/(account)/newsletter/page');

it.each([
  ['en-US', 'pending', 'check your inbox and confirm your subscription'],
  ['pl-PL', 'pending', 'sprawdź skrzynkę i potwierdź subskrypcję'],
  ['pl-PL', null, 'Nie subskrybujesz naszego newslettera.'],
])('%s, %s', async (locale, status, words) => {
  Object.assign(state, { locale, status });
  expect(renderToString((await AccountNewsletterPage()) as ReactElement)).toContain(words);
});

const page = async (query: Record<string, string> = {}): Promise<string> =>
  renderToString((await AccountNewsletterPage({ searchParams: Promise.resolve(query) })) as ReactElement);

it('asks a customer to verify the address first, and says how to leave without that', async () => {
  Object.assign(state, { locale: 'en-US', status: null, canManage: false, earlierAddress: false, onBehalf: false });
  const html = await page();
  expect(html).toContain('Verify your email address');
  expect(html).toContain('Send again');
  expect(html).toContain('use the unsubscribe link in any newsletter email');
  // Nothing about the address itself; the sign-up is offered as in a public form.
  expect(html).not.toContain('You are not subscribed');
  expect(html).toContain('>Subscribe<');
  expect(await page({ signup: 'pending' })).toContain('confirm your subscription with the link we send you');
  expect(await page({ signup: 'active' })).toContain('Thank you for subscribing.');
  expect(await page({ verification: 'sent' })).toContain('jan@example.com');

  state.onBehalf = true;
  expect(await page()).not.toContain('Send again');
});

it('says that the newsletter still goes to an earlier address, and offers to end it', async () => {
  Object.assign(state, { locale: 'pl-PL', status: null, canManage: true, earlierAddress: true });
  const html = await page();
  expect(html).toContain('Newsletter nadal przychodzi na adres e-mail');
  expect(html).toContain('Zakończ wysyłkę na tamten adres');
  state.earlierAddress = false;
  expect(await page()).not.toContain('Zakończ wysyłkę');
});

it.each([
  ['en-US', 'goes to your current email address', '>Unsubscribe<', '>Subscribe<', 'used before'],
  ['pl-PL', 'przychodzi na Twój obecny adres', '>Wypisz się<', '>Zapisz się<', 'używano wcześniej'],
])('%s: offers to end a subscription of the address the customer has to verify, and calls it no earlier one', async (locale, words, end, signUp, earlier) => {
  Object.assign(state, { locale, status: null, canManage: false, earlierAddress: false, unverifiedAddress: true });
  const html = await page();
  expect(html).toContain(words);
  expect(html).toContain(end);
  expect(html).not.toContain(signUp);
  expect(html).not.toContain(earlier);
  state.unverifiedAddress = false;
});
