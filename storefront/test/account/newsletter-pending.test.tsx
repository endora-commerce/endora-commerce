import { renderToString } from 'react-dom/server';
import type { ReactElement } from 'react';
import { expect, it, vi } from 'vitest';

/** The account newsletter page says when a sign-up waits for the link in the confirmation e-mail. */
const state = { locale: 'en-US', status: null as string | null };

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
  getSelfNewsletter: async () => ({ subscribed: false, status: state.status, tags: [] }),
  getNewsletterConsents: async () => [],
  getAccountNewsletterConsents: async () => [],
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
