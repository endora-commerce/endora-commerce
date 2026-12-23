// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ProductReviewRequestConsentState } from '@endora-commerce/contracts';
import { StorefrontApiError } from '../../lib/api/client';
import { MESSAGES } from '../../lib/i18n/messages';

/**
 * `specs/215-product-reviews/` T103 — *Review requests* on `/account/reviews`: agree and withdraw
 * (FR-063, FR-064). The state, the text and its hash are the API's.
 */
vi.mock('next/navigation', () => ({
  usePathname: () => '/account/reviews',
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));

let locale = 'en-US';
let session: string | undefined = 'session-cookie';
let impersonating = false;
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => session }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    ctx: { locale, salesChannelCode: 'retail' },
    modules: { isPresent: () => true },
    urlState: { languages: [], aliases: [], current: locale },
  }),
}));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({ impersonation: impersonating ? { impersonatorAdminUserId: 'admin-1' } : null }),
}));

const CONSENT = '/api/v1/me/product-reviews/request-consent';
const HASH = 'a'.repeat(64);
const NEW: ProductReviewRequestConsentState = {
  offered: true,
  active: false,
  grantedAt: null,
  source: null,
  text: 'I agree to e-mails asking for a review.',
  textHash: HASH,
};
const ACTIVE = { ...NEW, active: true, grantedAt: '2026-12-01T10:00:00.000Z', source: 'checkout' as const };
let consent: ProductReviewRequestConsentState | Error;
let refusal: Error | null;
const sent: Array<{ method: string; path: string; body?: unknown }> = [];
vi.mock('../../lib/api/mutations', () => ({
  apiGetAuthed: async ({ path }: { path: string }) => {
    if (!path.startsWith(CONSENT)) return { reviews: [], page: 1, pageSize: 20, pageCount: 0 };
    if (consent instanceof Error) throw consent;
    return consent;
  },
  apiMutate: async ({ method, path, body }: { method: string; path: string; body?: unknown }) => {
    sent.push({ method, path, ...(body === undefined ? {} : { body }) });
    if (refusal) throw refusal;
    return { data: consent };
  },
}));

const { default: MyReviewsPage } = await import('../../app/(account)/account/reviews/page');
const { saveRequestConsentAction } = await import('../../lib/actions/product-reviews');

const t = (key: string): string => MESSAGES[locale]![key as never];
async function page(searchParams: Record<string, string> = {}): Promise<Document> {
  const html = renderToString(<>{await MyReviewsPage({ searchParams: Promise.resolve(searchParams) })}</>);
  return new DOMParser().parseFromString(html, 'text/html');
}
const box = (doc: Document) => doc.querySelector<HTMLInputElement>('input[name="reviewRequestConsent"]');
const save = async (fields: Record<string, string>): Promise<string> => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return await saveRequestConsentAction(data).then(
    () => 'no redirect',
    (err: Error) => err.message.replace('NEXT_REDIRECT ', ''),
  );
};

beforeEach(() => {
  locale = 'en-US';
  session = 'session-cookie';
  impersonating = false;
  consent = NEW;
  refusal = null;
  sent.length = 0;
});

describe('Review requests on /account/reviews', () => {
  it.each(['en-US', 'pl-PL'])('shows an unticked box labelled with the consent’s text (%s)', async (language) => {
    locale = language;
    const doc = await page();
    expect(box(doc)?.hasAttribute('checked')).toBe(false);
    expect(box(doc)?.required).toBe(false);
    expect(box(doc)?.closest('label')?.textContent).toContain(NEW.text);
    expect(doc.querySelector<HTMLInputElement>('input[name="textHash"]')?.value).toBe(HASH);
    const heading = doc.querySelector('#review-requests-heading');
    expect(heading?.textContent).toBe(t('reviews.requests.heading'));
    expect(heading?.closest('section')?.getAttribute('aria-labelledby')).toBe('review-requests-heading');
  });

  it('shows a ticked box while a consent is active, also where the channel stopped asking', async () => {
    consent = { ...ACTIVE, offered: false };
    expect(box(await page())?.hasAttribute('checked')).toBe(true);
  });

  it('shows nothing where no requests are sent and none was agreed to, or when the state cannot be read', async () => {
    consent = { ...NEW, offered: false };
    expect(box(await page())).toBeNull();
    consent = new Error('fetch failed');
    const doc = await page();
    expect(box(doc)).toBeNull();
    expect(doc.body.textContent).toContain(t('reviews.account.empty'));
  });

  it('in a session opened on the customer’s behalf offers no consent, and lets one be withdrawn', async () => {
    impersonating = true;
    expect(box(await page())).toBeNull();
    consent = ACTIVE;
    expect(box(await page())).not.toBeNull();
  });

  it('a ticked box agrees to the text that was shown, an unticked one withdraws', async () => {
    expect(await save({ reviewRequestConsent: 'on', textHash: HASH })).toBe('/account/reviews?status=requests-on');
    expect(await save({ textHash: HASH })).toBe('/account/reviews?status=requests-off');
    expect(sent).toEqual([
      { method: 'POST', path: CONSENT, body: { source: 'account', textHash: HASH } },
      { method: 'DELETE', path: CONSENT },
    ]);
  });

  it('says what was saved, and says it after the section is gone', async () => {
    const status = (doc: Document) => [...doc.querySelectorAll('[role="status"]')].map((node) => node.textContent).join('');
    expect(status(await page({ status: 'requests-on' }))).toBe(t('reviews.requests.on'));
    consent = { ...NEW, offered: false };
    expect(status(await page({ status: 'requests-off' }))).toBe(t('reviews.requests.off'));
    expect(status(await page({ status: 'call 555' }))).toBe('');
  });

  it('a wording that changed since is shown again to be confirmed', async () => {
    refusal = new StorefrontApiError(409, 'COMMUNICATION_CONSENT_TEXT_CHANGED', 'x');
    const target = await save({ reviewRequestConsent: 'on', textHash: HASH });
    expect(target).toBe('/account/reviews?error=COMMUNICATION_CONSENT_TEXT_CHANGED');
    consent = { ...NEW, text: 'A new wording.', textHash: 'b'.repeat(64) };
    const doc = await page({ error: 'COMMUNICATION_CONSENT_TEXT_CHANGED' });
    expect(doc.querySelector('[role="alert"]')?.textContent).toBe(t('reviews.error.CONSENT_TEXT_CHANGED'));
    expect(box(doc)?.closest('label')?.textContent).toContain('A new wording.');
    expect(box(doc)?.hasAttribute('checked')).toBe(false);
  });

  it('a visitor signs in first', async () => {
    session = undefined;
    expect(await save({ reviewRequestConsent: 'on', textHash: HASH })).toBe('/login?next=/account/reviews');
    expect(sent).toEqual([]);
  });
});
