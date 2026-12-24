// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
const WORDING = { text: 'I agree to e-mails asking for a review.', notice: 'The controller of your data is Acme Ltd.', privacyPolicyUrl: 'https://acme.test/privacy', textHash: HASH };
const NEW: ProductReviewRequestConsentState = {
  offered: true,
  active: false,
  grantedAt: null,
  source: null,
  wording: WORDING,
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});
/** The page in a live document; a second call is what the browser does with the next answer. */
async function show(searchParams: Record<string, string> = {}): Promise<void> {
  const content = await MyReviewsPage({ searchParams: Promise.resolve(searchParams) });
  if (root === null) {
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  }
  await act(async () => root!.render(<>{content}</>));
}
const section = (doc: Document) => doc.querySelector('#review-requests-heading')?.closest('section') ?? null;

describe('Review requests on /account/reviews', () => {
  it.each(['en-US', 'pl-PL'])('shows an unticked box labelled with the consent’s text (%s)', async (language) => {
    locale = language;
    const doc = await page();
    expect(box(doc)?.hasAttribute('checked')).toBe(false);
    expect(box(doc)?.required).toBe(false);
    expect(box(doc)?.closest('label')?.textContent).toContain(WORDING.text);
    expect(doc.querySelector<HTMLInputElement>('input[name="textHash"]')?.value).toBe(HASH);
    // Under the box, outside its label: it is not part of what is agreed to.
    const notice = doc.querySelector(`#${box(doc)!.getAttribute('aria-describedby')!}`);
    expect(notice?.textContent).toContain(WORDING.notice);
    expect(notice?.closest('label')).toBeNull();
    expect(notice?.querySelector('a')?.getAttribute('href')).toBe('https://acme.test/privacy');
    expect(notice?.querySelector('a')?.textContent).toBe(t('communicationConsents.privacyPolicy'));
    const heading = doc.querySelector('#review-requests-heading');
    expect(heading?.textContent).toBe(t('reviews.requests.heading'));
    expect(heading?.closest('section')?.getAttribute('aria-labelledby')).toBe('review-requests-heading');
  });

  it('shows a ticked box while a consent is active, also where the channel stopped asking', async () => {
    consent = { ...ACTIVE, offered: false };
    expect(box(await page())?.hasAttribute('checked')).toBe(true);
  });

  it('shows nothing where no requests are sent and none was agreed to', async () => {
    consent = { ...NEW, offered: false };
    expect(section(await page())).toBeNull();
    // The shop has not said who sends, or where its privacy policy is.
    consent = { ...NEW, offered: false, wording: null };
    expect(section(await page())).toBeNull();
  });

  it('leads to the e-mail consents where an active one has no text to show any more', async () => {
    consent = { ...ACTIVE, offered: false, wording: null };
    const doc = await page();
    expect(box(doc)).toBeNull();
    expect([...section(doc)!.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      expect.stringContaining('/account/communication-consents'),
    ]);
  });

  it.each(['en-US', 'pl-PL'])('says so when the state cannot be read, and where the consent can still be withdrawn (%s)', async (language) => {
    locale = language;
    consent = new Error('fetch failed');
    const doc = await page();
    expect(box(doc)).toBeNull();
    expect(section(doc)?.textContent).toContain(t('reviews.requests.loadError'));
    expect([...section(doc)!.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      expect.stringContaining('/account/reviews'),
      expect.stringContaining('/account/communication-consents'),
    ]);
    expect(doc.body.textContent).toContain(t('reviews.account.empty'));
  });

  it('in a session opened on the customer’s behalf offers no consent, and lets one be withdrawn', async () => {
    impersonating = true;
    expect(section(await page())).toBeNull();
    consent = ACTIVE;
    const doc = await page();
    expect(box(doc)).toBeNull();
    expect(section(doc)?.textContent).toContain(WORDING.text);
    expect(section(doc)?.querySelector('button')?.textContent).toBe(t('reviews.requests.withdraw'));
    // Nothing ticked is posted, which withdraws.
    expect(await save({ textHash: HASH })).toBe('/account/reviews?status=requests-off');
    expect(sent).toEqual([{ method: 'DELETE', path: CONSENT }]);
  });

  it('a ticked box agrees to the text that was shown, an unticked one withdraws', async () => {
    expect(await save({ reviewRequestConsent: 'on', textHash: HASH })).toBe('/account/reviews?status=requests-on');
    expect(await save({ textHash: HASH })).toBe('/account/reviews?status=requests-off');
    expect(sent).toEqual([
      { method: 'POST', path: CONSENT, body: { source: 'account', textHash: HASH } },
      { method: 'DELETE', path: CONSENT },
    ]);
  });

  it('a consent that is active already is not given again, whatever the shop offers now', async () => {
    consent = { ...ACTIVE, offered: false };
    refusal = new StorefrontApiError(422, 'PRODUCT_REVIEW_REQUESTS_NOT_OFFERED', 'x');
    expect(await save({ reviewRequestConsent: 'on', textHash: HASH })).toBe('/account/reviews?status=requests-on');
    expect(sent).toEqual([]);
  });

  it('a consent whose state cannot be read is still given', async () => {
    consent = new Error('fetch failed');
    expect(await save({ reviewRequestConsent: 'on', textHash: HASH })).toBe('/account/reviews?status=requests-on');
    expect(sent).toHaveLength(1);
  });

  it('after a failed save the box shows what is stored, also the second time', async () => {
    await show();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      act(() => box(document)!.click());
      expect(box(document)!.checked).toBe(true);
      await show({ requestsError: 'SAVE_FAILED' });
      expect(box(document)!.checked).toBe(false);
      expect(document.activeElement?.id).toBe('review-requests-heading');
    }
  });

  it.each([
    [{ status: 'requests-on' }, '[role="status"]', 'reviews.requests.on'],
    [{ requestsError: 'SAVE_FAILED' }, '[role="alert"]', 'reviews.requests.error.SAVE_FAILED'],
  ])('answers %j in the section itself, with the focus on its heading', async (query, where, message) => {
    await show(query as unknown as Record<string, string>);
    expect(section(document)?.querySelector(where)?.textContent).toBe(t(message));
    expect([...document.querySelectorAll(where)].filter((node) => node.textContent === t(message))).toHaveLength(1);
    expect(document.activeElement?.id).toBe('review-requests-heading');
  });

  it('says what was saved, and says it when nothing is offered any more', async () => {
    const status = (doc: Document) => [...doc.querySelectorAll('[role="status"]')].map((node) => node.textContent).join('');
    expect(status(await page({ status: 'requests-on' }))).toBe(t('reviews.requests.on'));
    consent = { ...NEW, offered: false };
    expect(status(await page({ status: 'requests-off' }))).toBe(t('reviews.requests.off'));
    expect(status(await page({ status: 'call 555' }))).toBe('');
  });

  it('a wording that changed since is shown again to be confirmed', async () => {
    refusal = new StorefrontApiError(409, 'COMMUNICATION_CONSENT_TEXT_CHANGED', 'x');
    const target = await save({ reviewRequestConsent: 'on', textHash: HASH });
    expect(target).toBe('/account/reviews?requestsError=COMMUNICATION_CONSENT_TEXT_CHANGED');
    consent = { ...NEW, wording: { ...WORDING, text: 'A new wording.', textHash: 'b'.repeat(64) } };
    const doc = await page({ requestsError: 'COMMUNICATION_CONSENT_TEXT_CHANGED' });
    expect(doc.querySelector('[role="alert"]')?.textContent).toBe(t('reviews.requests.error.TEXT_CHANGED'));
    expect(box(doc)?.closest('label')?.textContent).toContain('A new wording.');
    expect(box(doc)?.hasAttribute('checked')).toBe(false);
  });

  it.each(['en-US', 'pl-PL'])('a failure speaks of the consent and never of a review (%s)', async (language) => {
    locale = language;
    const said = async (fields: Record<string, string>, error: Error) => {
      refusal = error;
      const target = new URL(await save(fields), 'https://shop.test');
      const doc = await page(Object.fromEntries(target.searchParams));
      return doc.querySelector('[role="alert"]')?.textContent;
    };
    const agree = { reviewRequestConsent: 'on', textHash: HASH };
    expect(await said(agree, new Error('fetch failed'))).toBe(t('reviews.requests.error.SAVE_FAILED'));
    expect(await said({ textHash: HASH }, new Error('fetch failed'))).toBe(t('reviews.requests.error.WITHDRAW_FAILED'));
    for (const code of ['COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE', 'PRODUCT_REVIEW_REQUESTS_NOT_OFFERED']) {
      expect(await said(agree, new StorefrontApiError(422, code, 'x'))).toBe(t('reviews.requests.error.NOT_OFFERED'));
    }
    expect(await said(agree, new StorefrontApiError(403, 'COMMUNICATION_CONSENT_ON_BEHALF_REFUSED', 'x'))).toBe(t('reviews.requests.error.ON_BEHALF'));
  });

  it('a visitor signs in first', async () => {
    session = undefined;
    expect(await save({ reviewRequestConsent: 'on', textHash: HASH })).toBe('/login?next=/account/reviews');
    expect(sent).toEqual([]);
  });
});
