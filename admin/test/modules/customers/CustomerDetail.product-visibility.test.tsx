import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { AdminMe } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';

/**
 * `specs/202-product-visibility-rules/` T129 (FR-102, US5-11, D9, D12) — the customer detail's
 * "Impersonate" (pl "Zaloguj jako klient") for an administrator whose product visibility is
 * restricted.
 *
 * The server refuses such an administrator the start (FR-099). The entry stays in the "More"
 * menu, reachable with the arrow keys, announced unavailable and described by a short reason
 * (≤ 80 characters, owner decision 2026-12-04), shown as its second line; choosing it opens no dialog
 * and sends nothing. FR-100's full sentence stays the server refusal's message.
 * Every other entry of the menu is unchanged. Unrestricted, or with the module absent or off (the
 * flag absent), it opens the reason dialog as today.
 *
 * **Stale screen**: the dialog already shows the refusal's own sentence (regression pin).
 * No organisation screen offers an impersonation (D12; checked at checkpoint 3d-2).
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
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('../../../../packages/modules/customers/src/admin/panels/HistoryPanels', () => ({
  OrdersPanel: () => null,
  QuoteRequestsPanel: () => null,
  CartsPanel: () => null,
}));
vi.mock('../../../../packages/modules/customers/src/admin/panels/ManagementPanels', () => ({
  OrganizationAssignmentField: () => null,
  CustomerGroupField: () => null,
  AddressesPanel: () => null,
}));
const { CustomerDetail } = await import('../../../../packages/modules/customers/src/admin/pages/CustomerDetail');

const BUNDLES = {
  en: { ...shippedCoreBundle('en'), ...shippedModuleBundle('customers', 'en') },
  pl: { ...shippedCoreBundle('pl'), ...shippedModuleBundle('customers', 'pl') },
};

/** The short reason on the unavailable entry (owner decision 2026-12-04). */
const HINT = {
  en: 'Limited product visibility: this role cannot log in as a customer.',
  pl: 'Ograniczona widoczność produktów: ta rola nie może logować się jako klient.',
};

/** FR-100's impersonation sentence, verbatim (P1): the server refusal's message only. */
const SENTENCE = {
  en: 'Your role has limited product visibility, so it cannot log in as a customer. Ask an administrator with full product visibility.',
  pl: 'Twoja rola ma ograniczoną widoczność produktów, więc nie może logować się jako klient. Poproś administratora z pełną widocznością produktów.',
};

const CUSTOMER_ID = '00000000-0000-4000-8000-000000000193';
const START_PATH = `/api/v1/admin/customers/${CUSTOMER_ID}/impersonate`;

const CUSTOMER = {
  id: CUSTOMER_ID,
  email: 'buyer202@test.com',
  firstName: 'Ewa',
  lastName: 'Support',
  organizationId: null,
  organizationName: null,
  customerGroupId: null,
  customerGroupName: null,
  blocked: false,
  deleted: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastLoginAt: null,
  preferredLanguage: null,
  block: null,
  deletion: null,
  customFieldValues: {},
};

function session(restricted: boolean): AdminMe {
  const me = adminSession({ permissions: ['customers:read', 'customers:manage', 'customers:impersonate', 'mfa:reset'] });
  return restricted ? { ...me, productVisibilityRestricted: true } : me;
}

function renderDetail(options: { restricted: boolean; language?: 'en' | 'pl' }): void {
  const language = options.language ?? 'en';
  getSpy.mockImplementation((path: string) => {
    if (path === `/api/v1/admin/customers/${CUSTOMER_ID}`) return Promise.resolve({ data: CUSTOMER });
    if (path === '/api/v1/admin/custom-fields/definitions?entityType=customer') return Promise.resolve({ data: [] });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/customers/${CUSTOMER_ID}`]}>
        <Routes>
          <Route path="/customers/:id" element={<CustomerDetail />} />
        </Routes>
      </MemoryRouter>,
      {
        session: session(options.restricted),
        presence: modulePresence({ present: ['customers', 'mfa'] }),
        contributions: [],
      },
    ),
    BUNDLES[language],
    { language },
  );
}

const core = (key: string, language: 'en' | 'pl' = 'en'): string => BUNDLES[language].core![key]!;
const T = (key: string, language: 'en' | 'pl' = 'en'): string => BUNDLES[language].customers![key]!;

async function openMore(language: 'en' | 'pl' = 'en'): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole('button', { name: core('common.action.more', language) }));
  return screen.findByRole('menu');
}

/** Every entry of the "More" menu, by name, with whether it is announced unavailable. */
function entries(menu: HTMLElement): Array<[string, boolean]> {
  return within(menu)
    .getAllByRole('menuitem')
    .map((item) => [item.getAttribute('aria-labelledby') ? document.getElementById(item.getAttribute('aria-labelledby')!)!.textContent! : item.textContent!, item.getAttribute('aria-disabled') === 'true']);
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
});

describe('CustomerDetail — Impersonate for a restricted administrator (FR-102, US5-11)', () => {
  it('is unavailable, reachable with the arrow keys, and described by its reason', async () => {
    renderDetail({ restricted: true });
    const menu = await openMore();
    const entry = within(menu).getByRole('menuitem', { name: T('detail.action.impersonate') });

    expect(entry).toHaveAttribute('aria-disabled', 'true');
    expect(entry).toHaveAccessibleDescription(HINT.en);
    expect(within(entry).getByText(HINT.en)).toBeVisible();
    expect(screen.queryByText(SENTENCE.en)).toBeNull();
    expect(HINT.en.length).toBeLessThanOrEqual(80);

    const reached: Array<Element | null> = [];
    for (let i = 0; i < within(menu).getAllByRole('menuitem').length; i += 1) {
      await userEvent.keyboard('{ArrowDown}');
      reached.push(document.activeElement);
    }
    expect(reached).toContain(entry);
  });

  it('opens no dialog and starts nothing when chosen', async () => {
    renderDetail({ restricted: true });
    const menu = await openMore();
    const entry = within(menu).getByRole('menuitem', { name: T('detail.action.impersonate') });
    await userEvent.click(entry);
    entry.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('says it in Polish for a Polish operator', async () => {
    renderDetail({ restricted: true, language: 'pl' });
    const menu = await openMore('pl');
    const entry = within(menu).getByRole('menuitem', { name: T('detail.action.impersonate', 'pl') });
    expect(entry).toHaveAttribute('aria-disabled', 'true');
    expect(entry).toHaveAccessibleDescription(HINT.pl);
    expect(HINT.pl.length).toBeLessThanOrEqual(80);
  });

  it('leaves the page’s other actions as they are', async () => {
    renderDetail({ restricted: true });
    const restricted = entries(await openMore());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    // Same entries, same order; only Impersonate changed.
    expect(restricted.map(([name]) => name)).toEqual([
      T('detail.action.block'),
      T('detail.action.passwordReset'),
      T('detail.action.resetMfa'),
      T('detail.action.impersonate'),
      T('detail.action.delete'),
    ]);
    expect(restricted.filter(([, unavailable]) => unavailable).map(([name]) => name)).toEqual([
      T('detail.action.impersonate'),
    ]);
  });
});

describe('CustomerDetail — Impersonate, unrestricted or the module absent or off (FR-102)', () => {
  it('opens the reason dialog as today, with no sentence', async () => {
    renderDetail({ restricted: false });
    const menu = await openMore();
    const entry = within(menu).getByRole('menuitem', { name: T('detail.action.impersonate') });
    expect(entry).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByText(HINT.en)).toBeNull();
    await userEvent.click(entry);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('stale screen: the dialog shows the refusal’s own sentence, not a generic text (regression pin)', async () => {
    const { ApiError } = await import('@endora-commerce/admin-kit/lib');
    postSpy.mockRejectedValue(
      new ApiError(403, {
        error: {
          code: 'FORBIDDEN',
          message: SENTENCE.en,
          details: { reason: 'product_visibility_restricted', code: 'product_visibility_restricted_impersonation_start' },
        },
      }),
    );
    renderDetail({ restricted: false });
    await userEvent.click(within(await openMore()).getByRole('menuitem', { name: T('detail.action.impersonate') }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: T('detail.impersonate.confirm') }));
    expect(await within(dialog).findByText(SENTENCE.en)).toBeVisible();
    expect(within(dialog).queryByText(T('detail.actionError'))).toBeNull();
    expect(postSpy).toHaveBeenCalledWith(START_PATH, {});
  });
});
