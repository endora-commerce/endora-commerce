import { StrictMode, type ReactElement } from 'react';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Feature 194 (`specs/194-quick-order-partial-add/` US3 #2; FR-020) — the operator's build into a
 * customer's cart adds what it can and reports every other line by request `index`. The on-behalf
 * page lists each reported line, in request order, with a label for its reason:
 *
 *  - `below_minimum` keeps feature 155's sentence;
 *  - `product_not_found` reads as the import reads an unknown SKU;
 *  - `refused` reads the label for its code, or a generic one for a code the page has no label for.
 *
 * The bundle is the module's **shipped** one, read off disk, in both languages.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...a: unknown[]) => getSpy(...a),
      post: (...a: unknown[]) => postSpy(...a),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

/** The two pickers as plain inputs: what they search is not this file's subject. */
vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  const Plain = (props: { id: string; ariaLabel: string; onChange: (v: string | null) => void }): ReactElement => (
    <input id={props.id} aria-label={props.ariaLabel} onChange={(e) => props.onChange(e.target.value || null)} />
  );
  return { ...actual, CustomerPicker: Plain, OrganizationPicker: Plain };
});

const { QuickOrderOnBehalfPage, buildRejectionLabel } = await import(
  '../../../../packages/modules/quick_order/src/admin/pages/QuickOrderOnBehalfPage'
);

type Language = 'en' | 'pl';

const REPO_ROOT = resolve(process.cwd(), '..');

function bundle(language: Language): Record<string, string> {
  return JSON.parse(
    readFileSync(join(REPO_ROOT, 'packages/modules/quick_order/i18n', `${language}.json`), 'utf8'),
  ) as Record<string, string>;
}

const ENTRIES: Record<Language, Record<string, string>> = { en: bundle('en'), pl: bundle('pl') };

function tr(language: Language, key: string, params: Record<string, string | number> = {}): string {
  const template = ENTRIES[language][key];
  if (template === undefined) throw new Error(`missing ${language} key ${key}`);
  return template.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name]));
}

/** A translator over the shipped bundle that answers a missing key as the resolver's placeholder. */
const translator =
  (language: Language) =>
  (key: string, params: Record<string, string | number> = {}): string =>
    ENTRIES[language][key] === undefined ? `quick_order.${key}` : tr(language, key, params);

const BOLT = '00000000-0000-4000-8000-0000000000b1';
const GHOST = '00000000-0000-4000-8000-0000000000b3';
const QUOTE = '00000000-0000-4000-8000-0000000000b4';
const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000c1';
const ORG_ID = '00000000-0000-4000-8000-0000000000a1';

describe.each<Language>(['en', 'pl'])('buildRejectionLabel — one label per reason (%s)', (language) => {
  const t = translator(language);
  const base = { index: 0, productId: BOLT, variantId: null, quantity: 5 };

  it('gives below_minimum its feature-155 sentence', () => {
    expect(
      buildRejectionLabel(
        { ...base, reason: 'below_minimum', productName: 'Steel bolt', kind: 'pieces', minimum: 10 },
        t,
        'BOLT',
      ),
    ).toBe(tr(language, 'onBehalf.build.rejectedPieces', { product: 'Steel bolt', quantity: 5, minimum: 10 }));
  });

  it('reads product_not_found with the import’s label for an unknown SKU, beside the line’s SKU', () => {
    expect(buildRejectionLabel({ ...base, reason: 'product_not_found' }, t, 'GHOST')).toBe(
      tr(language, 'onBehalf.build.rejectedLine', {
        sku: 'GHOST',
        quantity: 5,
        reason: tr(language, 'onBehalf.reason.product_not_found'),
      }),
    );
  });

  it.each(['CART_PRODUCT_QUOTE_ONLY', 'CART_PRODUCT_UNPRICED', 'CART_LINE_CAP_EXCEEDED', 'LINE_QUANTITY_EXCEEDED'])(
    'reads refused %s with its own label',
    (code) => {
      const label = buildRejectionLabel({ ...base, reason: 'refused', code }, t, 'QUOTE');
      expect(label).toBe(
        tr(language, 'onBehalf.build.rejectedLine', {
          sku: 'QUOTE',
          quantity: 5,
          reason: tr(language, `onBehalf.build.refused.${code}`),
        }),
      );
      expect(label).not.toContain(code);
    },
  );

  it('reads a refused code it has no label for with the generic one, never the code', () => {
    const label = buildRejectionLabel({ ...base, reason: 'refused', code: 'SOMETHING_NEW' }, t, 'ODD');
    expect(label).toBe(
      tr(language, 'onBehalf.build.rejectedLine', {
        sku: 'ODD',
        quantity: 5,
        reason: tr(language, 'onBehalf.build.refusedGeneric'),
      }),
    );
    expect(label).not.toContain('SOMETHING_NEW');
    expect(label).not.toContain('quick_order.');
  });

  it('reads such a code with the sentence the build sent, when it sent one (#2143)', () => {
    const message = 'At most one pallet a week.';
    expect(buildRejectionLabel({ ...base, reason: 'refused', code: 'SOMETHING_NEW', message }, t, 'ODD')).toBe(
      tr(language, 'onBehalf.build.rejectedLine', { sku: 'ODD', quantity: 5, reason: message }),
    );
  });
});

describe.each<Language>(['en', 'pl'])('Quick order on behalf — the build report (%s)', (language) => {
  const IMPORT = {
    recognized: [
      // Two rows naming one product: a variant SKU and its parent (feature 194, R-4).
      { line: 2, sku: 'BOLT-A', productId: BOLT, variantId: null, quantity: 5 },
      { line: 3, sku: 'BOLT-B', productId: BOLT, variantId: null, quantity: 7 },
      { line: 4, sku: 'GHOST', productId: GHOST, variantId: null, quantity: 1 },
      { line: 5, sku: 'QUOTE', productId: QUOTE, variantId: null, quantity: 2 },
    ],
    rejected: [],
    summary: { recognizedCount: 4, rejectedCount: 0, mergedCount: 0, truncated: false },
  };
  const CART_BUILD = {
    target: 'cart',
    cartId: '00000000-0000-4000-8000-0000000000d1',
    addedCount: 0,
    rejected: [
      { index: 0, productId: BOLT, variantId: null, quantity: 5, reason: 'refused', code: 'LINE_QUANTITY_EXCEEDED' },
      { index: 1, productId: BOLT, variantId: null, quantity: 7, reason: 'refused', code: 'LINE_QUANTITY_EXCEEDED' },
      { index: 2, productId: GHOST, variantId: null, quantity: 1, reason: 'product_not_found' },
      { index: 3, productId: QUOTE, variantId: null, quantity: 2, reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' },
    ],
  };

  beforeEach(() => {
    getSpy.mockReset();
    postSpy.mockReset();
    getSpy.mockResolvedValue({ data: [] });
    postSpy.mockImplementation((path: string) => {
      if (path === '/api/v1/admin/quick-order/import') return Promise.resolve({ data: IMPORT });
      if (path === '/api/v1/admin/quick-order/build') return Promise.resolve({ data: CART_BUILD });
      return Promise.reject(new Error(`unexpected ${path}`));
    });
  });

  function renderPage(): void {
    render(
      <TranslationProvider language={language} initialBundle={{ quick_order: ENTRIES[language] }}>
        <StrictMode>
          {withSession(
            <MemoryRouter initialEntries={['/orders/quick-order']}>
              <QuickOrderOnBehalfPage />
            </MemoryRouter>,
            {
              session: adminSession({ permissions: ['orders:write'] }),
              presence: modulePresence({ present: ['orders', 'quick_order'] }),
              contributions: [],
            },
          )}
        </StrictMode>
      </TranslationProvider>,
    );
  }

  async function buildCart(): Promise<void> {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(tr(language, 'onBehalf.customer.account')), CUSTOMER_ID);
    await user.type(screen.getByLabelText(tr(language, 'onBehalf.customer.organization')), ORG_ID);
    await user.type(screen.getByLabelText(tr(language, 'onBehalf.import.pasteLabel')), 'sku,quantity');
    await user.click(screen.getByRole('button', { name: tr(language, 'onBehalf.import.preview') }));
    await screen.findByText('BOLT-A');
    await user.click(screen.getByRole('button', { name: tr(language, 'onBehalf.action.buildCart') }));
  }

  it('lists every reported line in request order, one item per index, each with its label (US3 #2)', async () => {
    renderPage();
    await buildCart();

    const title = await screen.findByText(tr(language, 'onBehalf.build.rejectedTitle'));
    const alert = title.closest('[role="alert"], [role="status"], div') as HTMLElement;
    const items = within(alert).getAllByRole('listitem').map((item) => item.textContent);
    const line = (sku: string, quantity: number, reason: string) =>
      tr(language, 'onBehalf.build.rejectedLine', { sku, quantity, reason });
    expect(items).toEqual([
      line('BOLT-A', 5, tr(language, 'onBehalf.build.refused.LINE_QUANTITY_EXCEEDED')),
      line('BOLT-B', 7, tr(language, 'onBehalf.build.refused.LINE_QUANTITY_EXCEEDED')),
      line('GHOST', 1, tr(language, 'onBehalf.reason.product_not_found')),
      line('QUOTE', 2, tr(language, 'onBehalf.build.refused.CART_PRODUCT_QUOTE_ONLY')),
    ]);
  });

  it('shows no success line when nothing was added (addedCount 0), only the lines not added', async () => {
    renderPage();
    await buildCart();
    await screen.findByText(tr(language, 'onBehalf.build.rejectedTitle'));
    const id = CART_BUILD.cartId;
    expect(screen.queryByText(tr(language, 'onBehalf.success.cartAdded', { id, count: 0 }))).toBeNull();
    expect(screen.queryByText(new RegExp(id))).toBeNull();
  });

  it('shows the success line with the number of lines added when some were added', async () => {
    const partial = { ...CART_BUILD, addedCount: 2, rejected: CART_BUILD.rejected.slice(2) };
    postSpy.mockImplementation((path: string) => {
      if (path === '/api/v1/admin/quick-order/import') return Promise.resolve({ data: IMPORT });
      if (path === '/api/v1/admin/quick-order/build') return Promise.resolve({ data: partial });
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    renderPage();
    await buildCart();
    expect(
      await screen.findByText(tr(language, 'onBehalf.success.cartAdded', { id: partial.cartId, count: 2 })),
    ).toBeTruthy();
    expect(await screen.findByText(tr(language, 'onBehalf.build.rejectedTitle'))).toBeTruthy();
  });
});
