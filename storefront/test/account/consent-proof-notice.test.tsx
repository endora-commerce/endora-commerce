// @vitest-environment jsdom
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MyCommunicationConsents } from '@endora-commerce/contracts';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * Issue #3755 — *E-mail consents* tells the customer that a record of their consents is kept after the
 * account is deleted, for the period and with the address the backend states, and says nothing when an
 * older backend states neither.
 */
const h = vi.hoisted(() => ({ locale: 'en-US', consents: null as unknown }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/account',
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  permanentRedirect: () => undefined,
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'session', clearSessionCookie: async () => undefined }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: h.locale,
    ctx: { locale: h.locale, salesChannelCode: 'default' },
    modules: { isPresent: () => false, presentIds: [], absentIds: [] },
    urlState: { languages: [], aliases: [], current: h.locale },
  }),
}));
vi.mock('../../lib/api/communication-consents', () => ({
  getOwnConsents: async () => h.consents,
  withdrawOwnConsent: async () => undefined,
  withdrawByConsentLink: async () => 'withdrawn',
}));

const { default: ListPage } = await import('../../app/(account)/account/communication-consents/page');

const CONSENT = {
  id: '00000000-0000-4000-8000-0000000c3755',
  shopName: 'Shop A',
  purposeCode: 'acme.follow_up',
  label: 'Follow-up e-mails',
  grantedAt: '2026-12-01T10:00:00.000Z',
  source: 'checkout',
  text: 'I agree to one follow-up e-mail.',
} as const;

const listWith = (extra: Partial<MyCommunicationConsents> = {}): MyCommunicationConsents => ({
  consents: [CONSENT],
  offered: true,
  ...extra,
});

async function notice(): Promise<string | null> {
  const el = document.createElement('div');
  el.innerHTML = renderToString((await ListPage({ searchParams: Promise.resolve({}) })) as ReactNode);
  return el.querySelector('[data-testid="consent-proof-notice"]')?.textContent ?? null;
}

beforeEach(() => {
  h.locale = 'en-US';
  h.consents = listWith();
});

describe('the record kept after the account is deleted', () => {
  it('names the wording, the dates and the encrypted address, the period and who sees it', async () => {
    h.consents = listWith({ proofKeeping: { years: 6, addressKept: true } });
    expect(await notice()).toBe(
      'If your account is deleted, the shop keeps a record of these consents: their wording, their dates and your e-mail address in encrypted form. ' +
        'It is kept for 6 years, counted from the end of the year in which the consent ended or the last e-mail was sent. ' +
        'Only authorised staff can see it, and no e-mail is sent from it.',
    );
  });

  it('claims no address where the backend keeps none', async () => {
    h.consents = listWith({ proofKeeping: { years: 6, addressKept: false } });
    const text = await notice();
    expect(text).toMatch(/^If your account is deleted, the shop keeps a record of these consents: their wording and their dates\. It is kept for 6 years/);
    expect(text).not.toContain('address');
  });

  it('says nothing when the backend states no period', async () => {
    h.consents = listWith();
    expect(await notice()).toBeNull();
  });

  it('says nothing without a consent', async () => {
    h.consents = listWith({ consents: [], proofKeeping: { years: 6, addressKept: true } });
    expect(await notice()).toBeNull();
  });

  it('counts one year in the singular', async () => {
    h.consents = listWith({ proofKeeping: { years: 1, addressKept: true } });
    expect(await notice()).toContain('It is kept for 1 year, counted');
  });

  it.each([
    [1, '1 rok'],
    [2, '2 lata'],
    [5, '5 lat'],
    [12, '12 lat'],
    [22, '22 lata'],
  ])('reads %i years in Polish as “%s”', async (years, phrase) => {
    h.locale = 'pl-PL';
    h.consents = listWith({ proofKeeping: { years, addressKept: true } });
    expect(await notice()).toBe(
      'Jeśli Twoje konto zostanie usunięte, sklep zachowa zapis tych zgód: ich treść, daty i Twój adres e-mail w postaci zaszyfrowanej. ' +
        `Zapis jest przechowywany przez ${phrase} od końca roku, w którym zgoda wygasła lub wysłano ostatnią wiadomość. ` +
        'Widzą go tylko upoważnieni pracownicy i nie są z niego wysyłane żadne wiadomości.',
    );
  });

  it('claims no address in Polish either', async () => {
    h.locale = 'pl-PL';
    h.consents = listWith({ proofKeeping: { years: 6, addressKept: false } });
    expect(await notice()).toMatch(/^Jeśli Twoje konto zostanie usunięte, sklep zachowa zapis tych zgód: ich treść i daty\. Zapis jest przechowywany przez 6 lat /);
  });
});

describe('the period as a plural group', () => {
  const period = (locale: string, years: number) =>
    tForLocale(locale, { locale, entries: {}, fallback: {} }).plural('communicationConsents.list.proofKept.period', years);

  it.each([
    [1, 'przez 1 rok od'],
    [2, 'przez 2 lata od'],
    [4, 'przez 4 lata od'],
    [5, 'przez 5 lat od'],
    [12, 'przez 12 lat od'],
    [14, 'przez 14 lat od'],
    [21, 'przez 21 lat od'],
    [22, 'przez 22 lata od'],
    [24, 'przez 24 lata od'],
    [25, 'przez 25 lat od'],
  ])('Polish: %i', (years, phrase) => {
    expect(period('pl-PL', years)).toContain(phrase);
  });

  it.each([
    [1, 'for 1 year,'],
    [2, 'for 2 years,'],
    [6, 'for 6 years,'],
    [21, 'for 21 years,'],
  ])('English: %i', (years, phrase) => {
    expect(period('en-US', years)).toContain(phrase);
  });
});
