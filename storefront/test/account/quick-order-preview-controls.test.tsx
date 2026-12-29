// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

/**
 * Issue #3386 (6) — the quick order's preview rows: the quantity field and its *Update* and
 * *Remove* buttons had the browser's default look. They take the storefront's own controls, the
 * ones the members and roles rows use: a bordered field and outline buttons at the 44px touch
 * floor, the destructive one in the error ink.
 */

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
vi.mock('../../lib/server-context', () => ({ getServerContext: async () => ({ locale: 'en-US', ctx: { locale: 'en-US' } }) }));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/rfq', () => ({ getRfqById: async () => null }));
vi.mock('../../lib/api/quick-order', () => ({
  searchProducts: async () => [{ productId: '00000000-0000-4000-8000-000000000102', sku: 'BOLT-M8', name: 'Hex bolt M8' }],
  buildQuickOrder: async () => ({}),
  importQuickOrderCsv: async () => ({}),
  importQuickOrderFile: async () => ({}),
}));
vi.mock('../../lib/api/quick-order-preview', () => ({
  readQuickOrderPreview: async () => ({
    recognized: [{ line: 2, sku: 'SKU-1', productId: '00000000-0000-4000-8000-000000000101', variantId: null, quantity: 3 }],
    rejected: [{ line: 3, raw: 'NOPE,1', reason: 'sku_not_found' }],
    summary: { recognizedCount: 1, rejectedCount: 1, mergedCount: 0, truncated: false },
  }),
  writeQuickOrderPreview: async () => true,
  clearQuickOrderPreview: async () => undefined,
}));

const { default: QuickOrderPage } = await import('../../app/(account)/quick-order/page');

async function row(): Promise<HTMLTableRowElement> {
  const host = document.createElement('main');
  host.innerHTML = renderToString(<>{(await QuickOrderPage({ searchParams: Promise.resolve({}) })) as ReactNode}</>);
  return host.querySelector<HTMLFormElement>('form#qty-2')!.closest('tr')!;
}

const classes = (el: Element | null): string[] => (el?.getAttribute('class') ?? '').split(/\s+/);

/** The search result's row (issue #3706): its quantity is in the row's own Add form. */
async function resultRow(): Promise<HTMLTableRowElement> {
  const host = document.createElement('main');
  host.innerHTML = renderToString(<>{(await QuickOrderPage({ searchParams: Promise.resolve({ q: 'BOLT' }) })) as ReactNode}</>);
  return host.querySelector<HTMLFormElement>('form#add-00000000-0000-4000-8000-000000000102')!.closest('tr')!;
}

describe('quick order preview row controls (issue #3386)', () => {
  it('the quantity field is a bordered storefront field at the touch floor, not the browser default', async () => {
    const input = (await row()).querySelector('input[name="quantity"]');
    expect(classes(input)).toEqual(expect.arrayContaining(['h-touch', 'rounded-sm', 'border', 'border-line', 'bg-surface']));
  });

  it('Update is an outline button at the touch floor', async () => {
    const update = [...(await row()).querySelectorAll('button')].find((b) => b.textContent === 'Update');
    expect(classes(update ?? null)).toEqual(expect.arrayContaining(['btn', 'btn--outline', 'btn--sm', 'min-h-touch']));
  });

  it('Remove is an outline button in the error ink, apart from Update', async () => {
    const remove = [...(await row()).querySelectorAll('button')].find((b) => b.textContent === 'Remove');
    expect(classes(remove ?? null)).toEqual(expect.arrayContaining(['btn', 'btn--outline', 'btn--sm', 'min-h-touch', 'border-bad', 'text-bad']));
  });
});

describe('quick order search result row controls (issue #3706)', () => {
  it('the quantity field takes the preview row\'s field, not the browser default', async () => {
    const input = (await resultRow()).querySelector('input[name="quantity"]');
    expect(classes(input)).toEqual(expect.arrayContaining(['h-touch', 'rounded-sm', 'border', 'border-line', 'bg-surface']));
    expect(input?.getAttribute('style') ?? '').not.toContain('width');
  });

  it('Add is an outline button at the touch floor', async () => {
    const add = [...(await resultRow()).querySelectorAll('button')].find((b) => b.textContent === 'Add');
    expect(add).toBeDefined();
    expect(classes(add ?? null)).toEqual(expect.arrayContaining(['btn', 'btn--outline', 'btn--sm', 'min-h-touch']));
  });
});
