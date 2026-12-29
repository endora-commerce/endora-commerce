// @vitest-environment jsdom
import { renderToString } from 'react-dom/server';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actionsOf, form, redirectOf } from '../url-errors/actions';
import { StorefrontApiError } from '../../lib/api/client';

/**
 * Issue #943 — a quote request's body has a size limit (4 MiB on the buyer's routes). A
 * *Send as quote request* the backend refuses `413` — `QUOTE_REQUEST_TOO_LARGE`, or the plain
 * `413` of a body the server refused before any route read it — says what the buyer can do:
 * shorten the notes or split the quote. Nothing the buyer prepared is lost: the preview stays
 * where it was, so the list is there to split.
 */

let locale = 'en-US';
let refusal: unknown = null;
let stored: unknown = null;
let dropped = false;

vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: {
      organizationRole: { id: 'role-admin', kind: 'administrator', name: 'Administrator' },
      permissions: ['carts.create', 'quote_requests.create'],
    },
    organization: null,
    impersonation: null,
  }),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'session-cookie' }));
vi.mock('../../lib/server-context', () => ({ getServerContext: async () => ({ locale, ctx: { locale } }) }));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/rfq', () => ({ getRfqById: async () => ({ businessId: 'RFQ-1' }) }));
vi.mock('../../lib/api/quick-order', () => ({
  searchProducts: async () => [],
  buildQuickOrder: async () => {
    throw refusal;
  },
  importQuickOrderCsv: async () => ({}),
  importQuickOrderFile: async () => ({}),
}));
vi.mock('../../lib/api/quick-order-preview', () => ({
  readQuickOrderPreview: async () => structuredClone(stored),
  writeQuickOrderPreview: async (_session: string, preview: unknown) => {
    stored = structuredClone(preview);
    return true;
  },
  clearQuickOrderPreview: async () => {
    dropped = true;
    stored = null;
  },
}));

const { default: QuickOrderPage } = await import('../../app/(account)/quick-order/page');

const PREVIEW = {
  recognized: Array.from({ length: 3 }, (_, index) => ({
    line: index + 2,
    sku: `SKU-${index}`,
    productId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    variantId: null,
    quantity: 1,
  })),
  rejected: [],
  summary: { recognizedCount: 3, rejectedCount: 0, mergedCount: 0, truncated: false },
};

async function page(searchParams: Record<string, string> = {}): Promise<ReactElement<{ children: ReactNode[] }>> {
  return (await QuickOrderPage({ searchParams: Promise.resolve(searchParams) })) as ReactElement<{ children: ReactNode[] }>;
}

/** The page's actions, the preview panel's included (a component `actionsOf` does not render). */
async function actions(): Promise<Map<string, (...args: never[]) => unknown>> {
  const tree = await page();
  const found = actionsOf(tree);
  const panel = tree.props.children.find(
    (child): child is ReactElement => isValidElement(child) && (child.type as { name?: string }).name === 'PreviewPanel',
  );
  if (panel) for (const [name, run] of actionsOf((panel.type as (props: unknown) => unknown)(panel.props))) found.set(name, run);
  return found;
}

const EN = 'This quote request is too large to send. Shorten the notes, or split it into several quote requests.';
const PL = 'To zapytanie ofertowe jest za duże, aby je wysłać. Skróć uwagi albo podziel je na kilka zapytań ofertowych.';

beforeEach(() => {
  locale = 'en-US';
  stored = structuredClone(PREVIEW);
  dropped = false;
});

describe('quick order — a quote request too large to send (issue #943)', () => {
  it.each([
    ['QUOTE_REQUEST_TOO_LARGE', new StorefrontApiError(413, 'QUOTE_REQUEST_TOO_LARGE', 'Too large.')],
    ['a plain 413', new StorefrontApiError(413, 'VALIDATION_FAILED', 'Request body is too large')],
  ])('%s: says what to do, and keeps the list', async (_name, error) => {
    refusal = error;
    const confirm = (await actions()).get('confirmAction')!;
    expect(await redirectOf(() => confirm(form({ target: 'quote_request' }) as never))).toBe(
      '/quick-order?problem=QUOTE_REQUEST_TOO_LARGE',
    );
    expect(dropped).toBe(false);
    expect(stored).toEqual(PREVIEW);
  });

  it('a cart build refused 413 does not read as a quote request', async () => {
    refusal = new StorefrontApiError(413, 'VALIDATION_FAILED', 'Request body is too large');
    const confirm = (await actions()).get('confirmAction')!;
    const to = await redirectOf(() => confirm(form({ target: 'cart' }) as never));
    expect(to).not.toContain('QUOTE_REQUEST_TOO_LARGE');
  });

  it.each([
    ['en-US', EN],
    ['pl-PL', PL],
  ])('the page says it in %s', async (language, sentence) => {
    locale = language;
    const html = renderToString(<>{await page({ problem: 'QUOTE_REQUEST_TOO_LARGE' })}</>).replaceAll('<!-- -->', '');
    expect(html).toContain(sentence);
  });
});
