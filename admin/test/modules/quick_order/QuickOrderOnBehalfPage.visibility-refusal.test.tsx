import { StrictMode, type ReactElement } from 'react';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Spec `product-visibility-rules` T138a (FR-104, US5-14, US5-15, US5-16) — the "Quick order on
 * behalf" screen when a build is refused with `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`. The refusal
 * names each offending line as `{ path: 'items.<i>' }`, the index in the `items` the page sent (the
 * preview's recognised rows, in order), and no product (TM-15). The screen:
 *
 *  - says the server's sentence once, in a polite status region mounted empty from the first render
 *    (the banner inside it is not a live region of its own), and adds no product, category or price;
 *    any other failure stays an assertive alert;
 *  - marks each named row in words with an icon, never by colour alone, and moves the focus to the
 *    first mark, whose text names its line and SKU for a screen reader;
 *  - holds both builds back while the marked rows are on the preview, with a reason beside them that
 *    describes them, and lets them go once a new preview replaces the rows;
 *  - stays usable: the import and the customer fields are untouched.
 *
 * An import row the server narrowed (T136) is an ordinary unknown-SKU row: no new state. The bundles
 * are the module's shipped ones, in both languages.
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

const { QuickOrderOnBehalfPage } = await import(
  '../../../../packages/modules/quick_order/src/admin/pages/QuickOrderOnBehalfPage'
);

type Language = 'en' | 'pl';

const REPO_ROOT = resolve(process.cwd(), '..');
const ENTRIES: Record<Language, Record<string, string>> = {
  en: JSON.parse(readFileSync(join(REPO_ROOT, 'packages/modules/quick_order/i18n/en.json'), 'utf8')) as Record<string, string>,
  pl: JSON.parse(readFileSync(join(REPO_ROOT, 'packages/modules/quick_order/i18n/pl.json'), 'utf8')) as Record<string, string>,
};

function tr(language: Language, key: string, params: Record<string, string | number> = {}): string {
  const template = ENTRIES[language][key];
  if (template === undefined) throw new Error(`missing ${language} key ${key}`);
  return template.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name]));
}

const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000c1';
const ORG_ID = '00000000-0000-4000-8000-0000000000a1';
const P = (n: number): string => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
/** The envelope's sentence, already in the operator's language; the screen shows it as it is. */
const SENTENCE = 'A line names a product or variant outside your visibility category.';

const IMPORT = {
  recognized: [
    { line: 2, sku: 'ALPHA', productId: P(1), variantId: null, quantity: 1 },
    { line: 3, sku: 'BRAVO', productId: P(2), variantId: null, quantity: 2 },
    { line: 5, sku: 'CHARLIE', productId: P(3), variantId: null, quantity: 3 },
  ],
  rejected: [{ line: 4, raw: 'HIDDEN-SKU,1', reason: 'product_not_found' }],
  summary: { recognizedCount: 3, rejectedCount: 1, mergedCount: 0, truncated: false, warningCount: 0 },
};
const SECOND_IMPORT = {
  recognized: [{ line: 2, sku: 'ALPHA', productId: P(1), variantId: null, quantity: 1 }],
  rejected: [],
  summary: { recognizedCount: 1, rejectedCount: 0, mergedCount: 0, truncated: false, warningCount: 0 },
};

const refusal = (paths: string[]): ApiError =>
  new ApiError(422, {
    error: { code: 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY', message: SENTENCE, details: paths.map((path) => ({ path })) },
  } as never);

describe.each<Language>(['en', 'pl'])('Quick order on behalf — a build refused for the visibility category (%s)', (language) => {
  let imports = 0;

  beforeEach(() => {
    imports = 0;
    getSpy.mockReset();
    postSpy.mockReset();
    getSpy.mockResolvedValue({ data: [] });
    postSpy.mockImplementation((path: string) => {
      if (path === '/api/v1/admin/quick-order/import') {
        imports += 1;
        return Promise.resolve({ data: imports === 1 ? IMPORT : SECOND_IMPORT });
      }
      if (path === '/api/v1/admin/quick-order/build') return Promise.reject(refusal(['items.0', 'items.2']));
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

  const buildButtons = (): HTMLElement[] => [
    screen.getByRole('button', { name: tr(language, 'onBehalf.action.buildCart') }),
    screen.getByRole('button', { name: tr(language, 'onBehalf.action.buildQuoteRequest') }),
  ];
  const rowOf = (sku: string): HTMLElement => screen.getByText(sku).closest('tr') as HTMLElement;
  const note = (): string => tr(language, 'onBehalf.visibility.line.outside');

  async function previewAndBuild(target: 'buildCart' | 'buildQuoteRequest'): Promise<ReturnType<typeof userEvent.setup>> {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(tr(language, 'onBehalf.customer.account')), CUSTOMER_ID);
    await user.type(screen.getByLabelText(tr(language, 'onBehalf.customer.organization')), ORG_ID);
    await user.type(screen.getByLabelText(tr(language, 'onBehalf.import.pasteLabel')), 'sku,quantity');
    await user.click(screen.getByRole('button', { name: tr(language, 'onBehalf.import.preview') }));
    await screen.findByText('ALPHA');
    await user.click(screen.getByRole('button', { name: tr(language, `onBehalf.action.${target}`) }));
    return user;
  }

  it.each(['buildCart', 'buildQuoteRequest'] as const)(
    '%s: marks the rows the refusal names, says the sentence once, and adds nothing to it',
    async (target) => {
      renderPage();
      // The polite region is on the page, empty, before anything is refused.
      const region = document.querySelector('[data-visibility-refusal-message]') as HTMLElement;
      expect(region).not.toBeNull();
      expect(region).toHaveAttribute('role', 'status');
      expect(region.textContent).toBe('');
      await previewAndBuild(target);

      await waitFor(() => expect(screen.getAllByText(SENTENCE)).toHaveLength(1));
      // Announced once: by the region, not by an assertive alert of its own.
      expect(region.textContent).toBe(SENTENCE);
      expect(screen.getByText(SENTENCE).closest('[role="alert"]')).toBeNull();

      // `items.0` and `items.2` are the first and third recognised rows the page sent.
      expect(within(rowOf('ALPHA')).getByText(note())).toBeInTheDocument();
      expect(within(rowOf('CHARLIE')).getByText(note())).toBeInTheDocument();
      expect(within(rowOf('BRAVO')).queryByText(note())).toBeNull();
      // In words with an icon, never by colour alone.
      const mark = within(rowOf('ALPHA')).getByText(note()).closest('[data-visibility-refused]') as HTMLElement;
      expect(mark).not.toBeNull();
      expect(mark.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
      // The clicked button is disabled, so the focus moves to the first marked row's note, which
      // names its row for a screen reader inside the focused element (not an `aria-label`).
      await waitFor(() => expect(mark).toHaveFocus());
      const context = tr(language, 'onBehalf.visibility.line.context', { line: 2, sku: 'ALPHA' });
      expect(context).toContain('ALPHA');
      const hidden = mark.querySelector('.sr-only') as HTMLElement;
      expect(hidden).not.toBeNull();
      expect(hidden.textContent).toBe(context);
      expect(mark.textContent).toBe(`${context}${note()}`);
      expect(mark).not.toHaveAttribute('aria-label');
    },
  );

  it('holds both builds back while the marked rows are on the preview, with a reason that describes them', async () => {
    renderPage();
    await previewAndBuild('buildCart');
    await screen.findByText(SENTENCE);

    const hint = tr(language, 'onBehalf.visibility.refused.hint');
    expect(screen.getByText(hint)).toBeVisible();
    for (const button of buildButtons()) {
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(hint);
    }
    expect(postSpy.mock.calls.filter(([path]) => path === '/api/v1/admin/quick-order/build')).toHaveLength(1);
  });

  it('stays usable: a new preview clears the marks, the sentence and the reason, and the builds go again', async () => {
    renderPage();
    const user = await previewAndBuild('buildCart');
    await screen.findByText(SENTENCE);
    expect(screen.getByLabelText(tr(language, 'onBehalf.import.pasteLabel'))).toBeEnabled();

    await user.click(screen.getByRole('button', { name: tr(language, 'onBehalf.import.preview') }));
    await waitFor(() => expect(screen.queryByText('CHARLIE')).toBeNull());
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(screen.queryByText(note())).toBeNull();
    expect(screen.queryByText(tr(language, 'onBehalf.visibility.refused.hint'))).toBeNull();
    for (const button of buildButtons()) {
      expect(button).toBeEnabled();
      expect(button).not.toHaveAttribute('aria-describedby');
    }
  });

  it('any other build failure marks nothing and holds nothing back (regression pin)', async () => {
    postSpy.mockImplementation((path: string) => {
      if (path === '/api/v1/admin/quick-order/import') return Promise.resolve({ data: IMPORT });
      return Promise.reject(new ApiError(404, { error: { code: 'NOT_FOUND', message: 'Customer account not found.' } } as never));
    });
    renderPage();
    await previewAndBuild('buildCart');
    // Today's text for any other failure (`ApiError.message`: the code, then the sentence).
    const message = await screen.findByText('NOT_FOUND: Customer account not found.');
    expect(message.closest('[role="alert"]')).not.toBeNull();
    expect(screen.queryByText(note())).toBeNull();
    for (const button of buildButtons()) expect(button).toBeEnabled();
  });

  it('a narrowed import row reads as any unknown SKU’s row: no new state (T136)', async () => {
    renderPage();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(tr(language, 'onBehalf.import.pasteLabel')), 'sku,quantity');
    await user.click(screen.getByRole('button', { name: tr(language, 'onBehalf.import.preview') }));
    const row = (await screen.findByText('HIDDEN-SKU,1')).closest('tr') as HTMLElement;
    expect(within(row).getByText(tr(language, 'onBehalf.reason.product_not_found'))).toBeInTheDocument();
    expect(row.querySelector('[data-visibility-refused]')).toBeNull();
    expect(screen.queryByText(note())).toBeNull();
  });
});
