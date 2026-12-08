import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ProductVisibilityOverviewResponse } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';

/**
 * `specs/202-product-visibility-rules/` T071 (US2, FR-020 – FR-026, FR-073, FR-086; TM-4 c) — the
 * configuration screen at `/product-visibility`: visibility categories, the catalogue price book
 * designated per currency, and each admin role's mapping.
 *
 * Strings are asserted as their translation keys (an empty bundle renders `scope.key`), so a
 * hard-coded literal shows up as a missing key. Data the operator typed (category, role and
 * price-book names) is rendered as given.
 */

const MODULE = 'product_visibility_rules';
const k = (key: string): string => `${MODULE}.${key}`;

const SELF_ROLE = '00000000-0000-4000-8000-00000000ad02';
const CAT_DOMESTIC = '00000000-0000-4000-8000-0000000000c1';
const CAT_EXPORT = '00000000-0000-4000-8000-0000000000c2';
const ROLE_PLATFORM = '00000000-0000-4000-8000-0000000000a1';
const ROLE_REP = '00000000-0000-4000-8000-0000000000a2';
const ROLE_MAPPED = '00000000-0000-4000-8000-0000000000a3';
const ROLE_STALE = '00000000-0000-4000-8000-0000000000a4';
const ROLE_CLERK = '00000000-0000-4000-8000-0000000000a5';
const BOOK_B = '00000000-0000-4000-8000-0000000000b1';
const BOOK_B2 = '00000000-0000-4000-8000-0000000000b2';
const CHANNEL_X = '00000000-0000-4000-8000-0000000000e1';
const CHANNEL_Y = '00000000-0000-4000-8000-0000000000e2';

function overview(selfEffect: ProductVisibilityOverviewResponse['roles'][number]['effect'] = 'unmappable_unrestricted'): ProductVisibilityOverviewResponse {
  return {
    currencies: [
      { code: 'PLN', active: true, designation: null, designationStatus: null, servedGeneration: 3, building: false },
      {
        code: 'EUR',
        active: true,
        designation: { priceListId: BOOK_B, salesChannelId: CHANNEL_X },
        designationStatus: { inForce: false, reason: 'outside_schedule', window: null } as never,
        servedGeneration: 2,
        building: true,
      },
    ],
    categories: [
      { id: CAT_DOMESTIC, name: 'domestic', version: 1, conditions: [{ currencyCode: 'PLN', threshold: 'gt_zero' }], mappedRoleIds: [ROLE_MAPPED] },
      { id: CAT_EXPORT, name: 'export', version: 4, conditions: [{ currencyCode: 'EUR', threshold: 'gte_zero' }], mappedRoleIds: [] },
    ],
    roles: [
      { roleId: SELF_ROLE, code: 'test_role', name: 'Admin', effect: selfEffect, handlesQuoteRequests: false, warnings: [] },
      { roleId: ROLE_PLATFORM, code: 'platform_admin', name: 'Platform administrator', effect: 'unmappable_unrestricted', handlesQuoteRequests: true, warnings: [] },
      { roleId: ROLE_REP, code: 'rep', name: 'Sales rep', effect: 'sees_no_products', handlesQuoteRequests: true, warnings: ['audit_logs_read'] },
      { roleId: ROLE_MAPPED, code: 'rep_domestic', name: 'Domestic rep', effect: 'mapped', categoryId: CAT_DOMESTIC, handlesQuoteRequests: true, warnings: ['integrations_manage', 'customers_impersonate'] },
      { roleId: ROLE_STALE, code: 'ops', name: 'Ops', effect: 'mapping_without_effect', categoryId: CAT_EXPORT, handlesQuoteRequests: true, warnings: [] },
      { roleId: ROLE_CLERK, code: 'clerk', name: 'Catalog clerk', effect: 'unrestricted', handlesQuoteRequests: false, warnings: [] },
    ],
    productRules: [],
    websiteRuleAttachments: [],
  };
}

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; url: string; body?: unknown; headers?: unknown }>,
  overview: null as unknown,
  failOverview: false,
  refuse: null as null | { url: string; status: number; code: string; message: string },
  /** While set, every write waits for it: a write in flight. */
  gate: null as null | Promise<void>,
  /** Swapped in for the overview once a write has gone through. */
  after: null as unknown,
  failChannels: false,
  /** The sales-channel read answers `403`: an operator without `sales_channels:read`. */
  denyChannels: false,
  /** The shop's base currency, as `GET /api/v1/i18n/config` answers it; `null` ⇒ the read fails. */
  baseCurrency: 'PLN' as string | null,
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const refuseIf = (url: string): void => {
    if (state.refuse && url.includes(state.refuse.url)) {
      const { status, code, message } = state.refuse;
      throw new actual.ApiError(status, { error: { code, message } } as never);
    }
  };
  const write = (method: string) => async (url: string, body?: unknown, options?: { headers?: unknown }) => {
    state.calls.push({ method, url, body, headers: options?.headers });
    if (state.gate) await state.gate;
    refuseIf(url);
    if (state.after) state.overview = state.after;
    return { data: body ?? null };
  };
  return {
    ...actual,
    apiClient: {
      get: async (url: string) => {
        state.calls.push({ method: 'GET', url });
        if (url.endsWith('/overview')) {
          if (state.failOverview) {
            state.failOverview = false;
            throw new actual.ApiError(500, { error: { code: 'INTERNAL', message: 'Down.' } } as never);
          }
          return { data: state.overview };
        }
        if (url.includes('/designations/') && url.endsWith('/options')) {
          return {
            data: {
              items: [
                { priceListId: BOOK_B, name: 'Export EUR', salesChannelIds: [CHANNEL_X] },
                { priceListId: BOOK_B2, name: 'Export EUR 2027', salesChannelIds: [CHANNEL_X, CHANNEL_Y] },
              ],
            },
          };
        }
        if (url === '/api/v1/i18n/config') {
          if (state.baseCurrency === null) throw new actual.ApiError(500, { error: { code: 'INTERNAL', message: 'Down.' } } as never);
          return { data: { languages: [], currencies: [], defaultLanguageCode: null, defaultCurrencyCode: state.baseCurrency } };
        }
        if (url.includes('/api/v1/admin/sales-channels')) {
          if (state.failChannels) throw new actual.ApiError(500, { error: { code: 'INTERNAL', message: 'Down.' } } as never);
          if (state.denyChannels) throw new actual.ApiError(403, { error: { code: 'FORBIDDEN', message: 'Forbidden.' } } as never);
          return {
            items: [
              { id: CHANNEL_X, code: 'x', name: { 'en-US': 'Channel X' }, active: true },
              { id: CHANNEL_Y, code: 'y', name: { 'en-US': 'Channel Y' }, active: true },
            ],
            page: 1,
            pageSize: 200,
            total: 2,
          };
        }
        return { data: null };
      },
      post: write('POST'),
      put: write('PUT'),
      patch: write('PATCH'),
      delete: async (url: string, options?: { headers?: unknown }) => write('DELETE')(url, undefined, options),
    },
  };
});

const { ConfigurationPage } = await import('../../../../packages/modules/product_visibility_rules/src/admin/pages/ConfigurationPage');

const READ = ['product_visibility:read'];
const MANAGE = ['product_visibility:read', 'product_visibility:manage'];

function render(
  permissions: readonly string[] = MANAGE,
  { path = '/product-visibility', buildingPollMs, bundle = {} }: { path?: string; buildingPollMs?: number; bundle?: Record<string, string> } = {},
) {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <ConfigurationPage {...(buildingPollMs === undefined ? {} : { buildingPollMs })} />
      </MemoryRouter>,
      { session: adminSession({ permissions }) },
    ),
    { [MODULE]: bundle },
  );
}

const roleRow = (name: string): HTMLElement => {
  const cell = screen.getAllByText(name).find((el) => el.closest('[data-role-row]'));
  if (!cell) throw new Error(`no role row for ${name}`);
  return cell.closest('[data-role-row]') as HTMLElement;
};

describe('ConfigurationPage (T071)', () => {
  beforeEach(() => {
    setMobileViewport(false);
    state.calls.length = 0;
    state.overview = overview();
    state.failOverview = false;
    state.refuse = null;
    state.gate = null;
    state.after = null;
    state.failChannels = false;
    state.denyChannels = false;
    state.baseCurrency = 'PLN';
  });
  afterEach(() => {
    cleanup();
    setMobileViewport(false);
  });

  it('warns that switching the module off lifts every product restriction (FR-073, TM-13)', async () => {
    render();
    expect(await screen.findByText(k('config.offWarning'))).toBeInTheDocument();
  });

  it('lists the categories with their conditions, labelled rather than as codes', async () => {
    render();
    const section = await screen.findByRole('region', { name: k('config.categories.title') });
    expect(within(section).getByText('domestic')).toBeInTheDocument();
    expect(within(section).getByText('export')).toBeInTheDocument();
    expect(within(section).getAllByText(k('threshold.gt_zero')).length).toBeGreaterThan(0);
    expect(within(section).queryByText('gt_zero')).toBeNull();
  });

  it('shows each currency\'s book, a not-in-force reason, and a generation being built', async () => {
    render();
    const section = await screen.findByRole('region', { name: k('config.designations.title') });
    const eur = within(section).getByText('EUR').closest('[data-currency-row]') as HTMLElement;
    expect(within(eur).getByText(k('designationReason.outside_schedule'))).toBeInTheDocument();
    expect(within(eur).getByText(k('config.designations.building'))).toBeInTheDocument();
    // PLN has no designation: it is listed first because it is the shop's base currency.
    const pln = (await within(section).findByText('PLN')).closest('[data-currency-row]') as HTMLElement;
    expect(within(pln).getByText(k('config.designations.baseBook'))).toBeInTheDocument();
  });

  it('offers only the designatable books, and only the channels the chosen book is on (US2-8, US2-10)', async () => {
    render();
    const section = await screen.findByRole('region', { name: k('config.designations.title') });
    const eur = within(section).getByText('EUR').closest('[data-currency-row]') as HTMLElement;
    fireEvent.click(within(eur).getByRole('button', { name: k('config.designations.changeFor') }));
    const dialog = await screen.findByRole('dialog');
    const book = await within(dialog).findByLabelText(k('config.designations.field.book'), { exact: false });
    await waitFor(() => expect(within(book).getAllByRole('option').map((o) => o.textContent)).toEqual(
      expect.arrayContaining(['Export EUR', 'Export EUR 2027']),
    ));
    expect(within(book).getAllByRole('option').filter((o) => (o as HTMLOptionElement).value !== '')).toHaveLength(2);
    fireEvent.change(book, { target: { value: BOOK_B } });
    const channel = within(dialog).getByLabelText(k('config.designations.field.channel'), { exact: false });
    await waitFor(() => expect(within(channel).getAllByRole('option').filter((o) => (o as HTMLOptionElement).value !== '')).toHaveLength(1));
    fireEvent.change(channel, { target: { value: CHANNEL_X } });
    fireEvent.click(within(dialog).getByRole('button', { name: k('config.designations.save') }));
    await waitFor(() =>
      expect(state.calls).toContainEqual(
        expect.objectContaining({ method: 'PUT', url: '/api/v1/admin/product-visibility/designations/EUR', body: { priceListId: BOOK_B, salesChannelId: CHANNEL_X } }),
      ),
    );
  });

  describe('currencies without a designation wait behind a disclosure (walk-through follow-up)', () => {
    const plain = (code: string): ProductVisibilityOverviewResponse['currencies'][number] => ({
      code, active: true, designation: null, designationStatus: null, servedGeneration: 1, building: false,
    });
    const many = (): ProductVisibilityOverviewResponse => ({
      ...overview(),
      currencies: [
        plain('AUD'),
        plain('CHF'),
        { ...plain('GBP'), building: true },
        ...overview().currencies,
        plain('USD'),
        { ...plain('ZAR'), designation: { priceListId: BOOK_B2, salesChannelId: CHANNEL_Y }, designationStatus: { inForce: true, reason: null, window: null } as never },
      ],
    });
    const codesIn = (section: HTMLElement): string[] =>
      Array.from(section.querySelectorAll('[data-currency-row]')).map((row) => row.querySelector('.font-mono')?.textContent ?? '');

    it('shows designated, building and base currencies first, alphabetically, and hides the rest behind a closed disclosure', async () => {
      state.overview = many();
      render();
      const section = await screen.findByRole('region', { name: k('config.designations.title') });
      await waitFor(() => expect(codesIn(section)).toEqual(['EUR', 'GBP', 'PLN', 'ZAR']));
      const toggle = within(section).getByRole('button', { name: k('config.designations.showOthers') });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(within(section).queryByText('AUD')).toBeNull();
      expect(within(section).queryByText('USD')).toBeNull();

      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(codesIn(section)).toEqual(['EUR', 'GBP', 'PLN', 'ZAR', 'AUD', 'CHF', 'USD']);

      const filter = within(section).getByRole('searchbox', { name: k('config.designations.filterLabel') });
      fireEvent.change(filter, { target: { value: 'ch' } });
      expect(codesIn(section)).toEqual(['EUR', 'GBP', 'PLN', 'ZAR', 'CHF']);
      fireEvent.change(filter, { target: { value: 'xyz' } });
      expect(within(section).getByText(k('config.designations.filterEmpty'))).toBeInTheDocument();

      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(within(section).queryByText('CHF')).toBeNull();
    });

    it('keeps a designated currency visible even when the base currency cannot be read', async () => {
      state.overview = many();
      state.baseCurrency = null;
      render();
      const section = await screen.findByRole('region', { name: k('config.designations.title') });
      await waitFor(() => expect(codesIn(section)).toEqual(['EUR', 'GBP', 'ZAR']));
      expect(within(section).queryByText('PLN')).toBeNull();
    });

    it('leaves a currency where it is when its designation changes, so focus goes back to its button', async () => {
      state.overview = many();
      state.after = { ...many(), currencies: many().currencies.map((c) => (c.code === 'USD' ? { ...c, designation: { priceListId: BOOK_B, salesChannelId: CHANNEL_X } } : c)) };
      render(MANAGE, { bundle: { 'config.designations.showOthers': 'Other currencies ({count})' } });
      const section = await screen.findByRole('region', { name: k('config.designations.title') });
      const toggle = await within(section).findByRole('button', { name: 'Other currencies (3)' });
      fireEvent.click(toggle);
      const usd = within(section).getByText('USD').closest('[data-currency-row]') as HTMLElement;
      const change = within(usd).getByRole('button', { name: k('config.designations.changeFor') });
      change.focus();
      fireEvent.click(change);
      const dialog = await screen.findByRole('dialog');
      const book = await within(dialog).findByLabelText(k('config.designations.field.book'), { exact: false });
      await waitFor(() => expect(within(book).getAllByRole('option').length).toBeGreaterThan(1));
      fireEvent.change(book, { target: { value: BOOK_B } });
      fireEvent.change(within(dialog).getByLabelText(k('config.designations.field.channel'), { exact: false }), { target: { value: CHANNEL_X } });
      fireEvent.click(within(dialog).getByRole('button', { name: k('config.designations.save') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect(state.calls.filter((c) => c.url.endsWith('/overview')).length).toBeGreaterThan(1));
      expect(change.isConnected).toBe(true);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(codesIn(section).slice(-3)).toEqual(['AUD', 'CHF', 'USD']);
      await waitFor(() => expect(document.activeElement).toBe(change));

      // Closed again, the now designated USD is listed first: a designated currency is never hidden.
      fireEvent.click(toggle);
      expect(codesIn(section)).toEqual(['EUR', 'GBP', 'PLN', 'USD', 'ZAR']);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(toggle).toHaveAccessibleName('Other currencies (2)');
    });

    it('opens the list straight away when no currency needs to come first', async () => {
      state.overview = { ...overview(), currencies: [plain('AUD'), plain('CHF')] };
      state.baseCurrency = null;
      render();
      const section = await screen.findByRole('region', { name: k('config.designations.title') });
      const toggle = await within(section).findByRole('button', { name: k('config.designations.showAll') });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(toggle);
      expect(codesIn(section)).toEqual(['AUD', 'CHF']);
    });
  });

  it('stacks each role as a card on a phone: name, effect, then the mapping at full width — no table to scroll', async () => {
    setMobileViewport(true);
    render();
    const section = await screen.findByRole('region', { name: k('config.roles.title') });
    expect(within(section).queryByRole('table')).toBeNull();
    const rep = roleRow('Sales rep');
    expect(rep).toHaveAttribute('id', `role-${ROLE_REP}`);
    expect(rep).toHaveAttribute('tabindex', '-1');
    expect(within(rep).getByText(k('roleEffect.sees_no_products'))).toBeInTheDocument();
    expect(within(rep).getByText(k('config.roles.column.mapping'))).toBeInTheDocument();
    const select = within(rep).getByRole('combobox', { name: k('config.roles.mappingFor') });
    expect(select.className).toContain('w-full');
    expect(select.className).not.toContain('min-w-48');
    expect(section.querySelector('.overflow-x-auto')).toBeNull();
  });

  it('shows every role\'s effect: cannot be mapped, sees no products, mapped, mapping without effect (FR-024, FR-026)', async () => {
    render();
    await screen.findByRole('region', { name: k('config.roles.title') });
    expect(within(roleRow('Platform administrator')).getByText(k('roleEffect.unrestricted'))).toBeInTheDocument();
    expect(within(roleRow('Platform administrator')).getByText(k('config.roles.notMappableBecause'))).toBeInTheDocument();
    expect(within(roleRow('Platform administrator')).queryByRole('combobox')).toBeNull();
    expect(within(roleRow('Sales rep')).getByText(k('roleEffect.sees_no_products'))).toBeInTheDocument();
    expect(within(roleRow('Ops')).getByText(k('roleWarning.mapping_without_effect'))).toBeInTheDocument();
    expect(within(roleRow('Sales rep')).getByText(k('roleWarning.audit_logs_read'))).toBeInTheDocument();
    // FR-103 (US5-12) — each on its own role's row, and only there.
    expect(within(roleRow('Domestic rep')).getByText(k('roleWarning.integrations_manage'))).toBeInTheDocument();
    expect(within(roleRow('Domestic rep')).getByText(k('roleWarning.customers_impersonate'))).toBeInTheDocument();
    expect(within(roleRow('Sales rep')).queryByText(k('roleWarning.integrations_manage'))).toBeNull();
    expect(within(roleRow('Catalog clerk')).queryByText(k('roleWarning.customers_impersonate'))).toBeNull();
    expect(within(roleRow('Catalog clerk')).getByText(k('roleEffect.unrestricted'))).toBeInTheDocument();
  });

  it.each(['en', 'pl'] as const)(
    'describes the API-key and impersonation permissions in words, never by their codes (FR-103, D17) — %s',
    async (language) => {
      const file = resolve(__dirname, `../../../../packages/modules/${MODULE}/i18n/${language}.json`);
      const bundle = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
      renderWithI18n(
        withSession(
          <MemoryRouter initialEntries={['/product-visibility']}>
            <ConfigurationPage />
          </MemoryRouter>,
          { session: adminSession({ permissions: MANAGE }) },
        ),
        { [MODULE]: bundle },
        { language },
      );
      await screen.findByText(bundle['roleWarning.integrations_manage']!);
      const row = roleRow('Domestic rep');
      expect(within(row).getByText(bundle['roleWarning.integrations_manage']!)).toBeInTheDocument();
      expect(within(row).getByText(bundle['roleWarning.customers_impersonate']!)).toBeInTheDocument();
      expect(row.textContent).not.toContain('integrations:manage');
      expect(row.textContent).not.toContain('customers:impersonate');
    },
  );

  it('says how many roles see no products until mapped (US2-9)', async () => {
    render();
    expect(await screen.findByText(k('config.roles.unmappedNotice'))).toBeInTheDocument();
  });

  it('offers "unrestricted" and every category as a mapping target, and saves the choice (I-2)', async () => {
    render();
    await screen.findByRole('region', { name: k('config.roles.title') });
    const select = within(roleRow('Sales rep')).getByRole('combobox', { name: k('config.roles.mappingFor') });
    const values = within(select).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
    expect(values).toEqual(expect.arrayContaining(['', 'unrestricted', CAT_DOMESTIC, CAT_EXPORT]));
    fireEvent.change(select, { target: { value: 'unrestricted' } });
    await waitFor(() =>
      expect(state.calls).toContainEqual(
        expect.objectContaining({ method: 'PUT', url: `/api/v1/admin/product-visibility/role-mappings/${ROLE_REP}`, body: { target: { kind: 'unrestricted' } } }),
      ),
    );
    fireEvent.change(within(roleRow('Domestic rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }), { target: { value: '' } });
    const ask = await screen.findByRole('dialog');
    fireEvent.click(within(ask).getByRole('button', { name: k('config.roles.removeMapping') }));
    await waitFor(() =>
      expect(state.calls).toContainEqual(
        expect.objectContaining({ method: 'PUT', url: `/api/v1/admin/product-visibility/role-mappings/${ROLE_MAPPED}`, body: { target: null } }),
      ),
    );
  });

  it('shows the server\'s sentence when a mapping is refused', async () => {
    state.refuse = { url: '/role-mappings/', status: 409, code: 'ROLE_NOT_MAPPABLE', message: 'This role always sees every product, so it cannot be mapped.' };
    render();
    await screen.findByRole('region', { name: k('config.roles.title') });
    fireEvent.change(within(roleRow('Sales rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }), { target: { value: CAT_EXPORT } });
    expect(await screen.findByText('This role always sees every product, so it cannot be mapped.')).toBeInTheDocument();
    expect(screen.queryByText('ROLE_NOT_MAPPABLE')).toBeNull();
  });

  it('puts a refused mapping back as it was, and reads the configuration again (QA)', async () => {
    state.refuse = { url: '/role-mappings/', status: 409, code: 'ROLE_NOT_MAPPABLE', message: 'This role always sees every product, so it cannot be mapped.' };
    render();
    await screen.findByRole('region', { name: k('config.roles.title') });
    const reads = (): number => state.calls.filter((c) => c.method === 'GET' && c.url.endsWith('/overview')).length;
    expect(reads()).toBe(1);
    const select = within(roleRow('Sales rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }) as HTMLSelectElement;
    expect(select.value).toBe('');
    fireEvent.change(select, { target: { value: CAT_EXPORT } });
    await screen.findByText('This role always sees every product, so it cannot be mapped.');
    await waitFor(() => expect(reads()).toBe(2));
    const after = within(roleRow('Sales rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }) as HTMLSelectElement;
    await waitFor(() => expect(after.value).toBe(''));
    expect(after).not.toBeDisabled();
    expect(after).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('reads the configuration again after a mapping is saved (QA)', async () => {
    render();
    await screen.findByRole('region', { name: k('config.roles.title') });
    fireEvent.change(within(roleRow('Sales rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }), { target: { value: CAT_DOMESTIC } });
    await waitFor(() => expect(state.calls.filter((c) => c.method === 'GET' && c.url.endsWith('/overview'))).toHaveLength(2));
    expect(await screen.findByText(k('config.roles.nowSeesCategory'))).toBeInTheDocument();
  });

  describe('role mappings, checkpoint 2 fix round', () => {
    it('ends a mapped role\'s effect in words when the mapping column names the category (no dangling "Category:")', async () => {
      render();
      await screen.findByRole('region', { name: k('config.roles.title') });
      expect(within(roleRow('Domestic rep')).getByText(k('roleEffect.mappedLimited'))).toBeInTheDocument();
      expect(within(roleRow('Domestic rep')).queryByText(k('roleEffect.mapped'))).toBeNull();
    });

    it('says "cannot be mapped" once per row, with its reason', async () => {
      render();
      await screen.findByRole('region', { name: k('config.roles.title') });
      const row = roleRow('Platform administrator');
      expect(within(row).getAllByText(/notMappable|unmappable/)).toHaveLength(1);
    });

    it('names the "remove mapping" button by its role', async () => {
      render(MANAGE, { bundle: { 'config.roles.removeMapping': 'Remove mapping', 'config.roles.removeMappingOf': 'Remove mapping of {role}' } });
      await screen.findByRole('region', { name: k('config.roles.title') });
      expect(within(roleRow('Ops')).getByRole('button', { name: 'Remove mapping of Ops' })).toHaveTextContent('Remove mapping');
    });

    it('labels the roles table by the section heading', async () => {
      render();
      const section = await screen.findByRole('region', { name: k('config.roles.title') });
      expect(within(section).getByRole('table', { name: k('config.roles.title') })).toBeInTheDocument();
    });

    it('keeps a busy mapping focusable and shows the pending choice; a second change is ignored (WCAG 2.4.3)', async () => {
      let release = (): void => undefined;
      state.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      render();
      await screen.findByRole('region', { name: k('config.roles.title') });
      const select = within(roleRow('Sales rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }) as HTMLSelectElement;
      select.focus();
      fireEvent.change(select, { target: { value: CAT_DOMESTIC } });
      await waitFor(() => expect(select).toHaveAttribute('aria-disabled', 'true'));
      expect(select).not.toBeDisabled();
      expect(select.value).toBe(CAT_DOMESTIC);
      expect(document.activeElement).toBe(select);
      fireEvent.change(select, { target: { value: 'unrestricted' } });
      expect(state.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
      expect(select.value).toBe(CAT_DOMESTIC);
      release();
      await waitFor(() => expect(select).not.toHaveAttribute('aria-disabled', 'true'));
    });

    it('lets two rows write at once: one row\'s write does not hold the other (per-role busy)', async () => {
      let release = (): void => undefined;
      state.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      render();
      await screen.findByRole('region', { name: k('config.roles.title') });
      fireEvent.change(within(roleRow('Sales rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }), { target: { value: CAT_DOMESTIC } });
      const first = within(roleRow('Sales rep')).getByRole('combobox', { name: k('config.roles.mappingFor') });
      const other = within(roleRow('Domestic rep')).getByRole('combobox', { name: k('config.roles.mappingFor') });
      expect(other).not.toHaveAttribute('aria-disabled', 'true');
      fireEvent.change(other, { target: { value: CAT_EXPORT } });
      await waitFor(() => expect(state.calls.filter((c) => c.method === 'PUT')).toHaveLength(2));
      // Both rows are busy at once: one row's write does not clear the other's.
      expect(first).toHaveAttribute('aria-disabled', 'true');
      expect(other).toHaveAttribute('aria-disabled', 'true');
      release();
      await waitFor(() => expect(first).not.toHaveAttribute('aria-disabled', 'true'));
      expect(other).not.toHaveAttribute('aria-disabled', 'true');
    });

    it('asks before a mapped role loses its mapping, and writes nothing when the question is cancelled', async () => {
      render();
      await screen.findByRole('region', { name: k('config.roles.title') });
      const select = within(roleRow('Domestic rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }) as HTMLSelectElement;
      fireEvent.change(select, { target: { value: '' } });
      const ask = await screen.findByRole('dialog');
      expect(within(ask).getByText(k('config.roles.unmapMessage'))).toBeInTheDocument();
      fireEvent.click(within(ask).getByRole('button', { name: k('config.cancel') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(state.calls.some((c) => c.method === 'PUT')).toBe(false);
      expect(select.value).toBe(CAT_DOMESTIC);
    });

    it('says outright that the role handles quote requests and will see no products (C2-04)', async () => {
      render();
      await screen.findByRole('region', { name: k('config.roles.title') });
      fireEvent.change(within(roleRow('Domestic rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }), { target: { value: '' } });
      const ask = await screen.findByRole('dialog');
      expect(within(ask).getByText(k('config.roles.unmapTitle'))).toBeInTheDocument();
      expect(within(ask).getByText(k('config.roles.unmapMessage'))).toBeInTheDocument();
      fireEvent.click(within(ask).getByRole('button', { name: k('config.roles.removeMapping') }));
      await waitFor(() => expect(state.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
      expect(state.calls.find((c) => c.method === 'PUT')).toMatchObject({ url: expect.stringContaining(`/role-mappings/${ROLE_MAPPED}`), body: { target: null } });
    });

    it('removes the mapping of a role that does not handle quote requests at once, without asking (C2-04)', async () => {
      const o = overview();
      o.roles = o.roles.map((r) => (r.roleId === ROLE_MAPPED ? { ...r, handlesQuoteRequests: false } : r));
      state.overview = o;
      render();
      await screen.findByRole('region', { name: k('config.roles.title') });
      fireEvent.change(within(roleRow('Domestic rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }), { target: { value: '' } });
      await waitFor(() => expect(state.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(state.calls.find((c) => c.method === 'PUT')).toMatchObject({ url: expect.stringContaining(`/role-mappings/${ROLE_MAPPED}`), body: { target: null } });
    });

    it('says a refused removal without asking first, and puts the mapping back (C2-04)', async () => {
      const o = overview();
      o.roles = o.roles.map((r) => (r.roleId === ROLE_MAPPED ? { ...r, handlesQuoteRequests: false } : r));
      state.overview = o;
      state.refuse = { url: '/role-mappings/', status: 409, code: 'ROLE_NOT_MAPPABLE', message: 'This role always sees every product, so it cannot be mapped.' };
      render();
      await screen.findByRole('region', { name: k('config.roles.title') });
      fireEvent.change(within(roleRow('Domestic rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }), { target: { value: '' } });
      expect(await screen.findByText('This role always sees every product, so it cannot be mapped.')).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByText('ROLE_NOT_MAPPABLE')).toBeNull();
      const after = within(roleRow('Domestic rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }) as HTMLSelectElement;
      await waitFor(() => expect(after.value).toBe(CAT_DOMESTIC));
    });

    it('removes a mapping without effect at once, even from a role that handles quote requests', async () => {
      render();
      await screen.findByRole('region', { name: k('config.roles.title') });
      fireEvent.click(within(roleRow('Ops')).getByRole('button', { name: k('config.roles.removeMappingOf') }));
      await waitFor(() => expect(state.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('does not ask when a mapping changes to a category or to unrestricted', async () => {
      render();
      await screen.findByRole('region', { name: k('config.roles.title') });
      fireEvent.change(within(roleRow('Domestic rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }), { target: { value: 'unrestricted' } });
      await waitFor(() => expect(state.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('states what the role now sees: all products, or none once unmapped', async () => {
      render();
      await screen.findByRole('region', { name: k('config.roles.title') });
      fireEvent.change(within(roleRow('Sales rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }), { target: { value: 'unrestricted' } });
      expect(await screen.findByText(k('config.roles.nowSeesAll'))).toBeInTheDocument();
      const o = overview();
      o.roles = o.roles.map((r) => (r.roleId === ROLE_MAPPED ? { ...r, effect: 'sees_no_products', categoryId: undefined } : r)) as typeof o.roles;
      state.after = o;
      fireEvent.change(within(roleRow('Domestic rep')).getByRole('combobox', { name: k('config.roles.mappingFor') }), { target: { value: '' } });
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: k('config.roles.removeMapping') }));
      expect(await screen.findByText(k('config.roles.nowSeesNothing'))).toBeInTheDocument();
    });
  });

  describe('the configuration screen, checkpoint 2 fix round', () => {
    const reads = (): number => state.calls.filter((c) => c.method === 'GET' && c.url.endsWith('/overview')).length;

    it('shows the permanent off-warning as information, and only the unmapped notice as a warning, linking to the roles', async () => {
      render();
      const off = (await screen.findByText(k('config.offWarning'))).closest('[data-slot="alert"]') as HTMLElement;
      expect(off).toHaveAttribute('data-variant', 'default');
      const notice = screen.getByText(k('config.roles.unmappedNotice')).closest('[data-slot="alert"]') as HTMLElement;
      expect(notice).toHaveAttribute('data-variant', 'warning');
      expect(within(notice).getByRole('link', { name: k('config.roles.unmappedLink') })).toHaveAttribute('href', '#visibility-roles');
    });

    it('puts the read-only reason first', async () => {
      render(READ);
      const reason = await screen.findByText(k('config.readOnly.permission'));
      const off = screen.getByText(k('config.offWarning'));
      expect(reason.compareDocumentPosition(off) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('focuses the role row a #role-<id> link points at', async () => {
      render(MANAGE, { path: `/product-visibility#role-${ROLE_REP}` });
      await screen.findByRole('region', { name: k('config.roles.title') });
      await waitFor(() => expect(document.activeElement).toBe(roleRow('Sales rep')));
    });

    it('reads the overview again while a currency is being rebuilt, and says when it is done', async () => {
      const view = render(MANAGE, { buildingPollMs: 20 });
      await screen.findByRole('region', { name: k('config.designations.title') });
      await waitFor(() => expect(reads()).toBeGreaterThanOrEqual(3));
      const done = overview();
      done.currencies = done.currencies.map((c) => ({ ...c, building: false }));
      state.overview = done;
      expect(await screen.findByText(k('config.designations.built'))).toBeInTheDocument();
      expect(screen.getByText(k('config.designations.built')).closest('[role="status"]')).not.toBeNull();
      const settled = reads();
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(reads()).toBe(settled);
      view.unmount();
    });

    it('stops reading the overview again once the screen unmounts', async () => {
      const view = render(MANAGE, { buildingPollMs: 20 });
      await screen.findByRole('region', { name: k('config.designations.title') });
      view.unmount();
      const settled = reads() + 1;
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(reads()).toBeLessThanOrEqual(settled);
    });

    it('offers only active currencies in the category dialog', async () => {
      const o = overview();
      o.currencies = [...o.currencies, { code: 'CZK', active: false, designation: null, designationStatus: null, servedGeneration: 1, building: false }];
      state.overview = o;
      render();
      const section = await screen.findByRole('region', { name: k('config.categories.title') });
      fireEvent.click(within(section).getByRole('button', { name: k('config.categories.add') }));
      const dialog = await screen.findByRole('dialog');
      const codes = within(within(dialog).getByLabelText(k('config.categories.field.currency'))).getAllByRole('option').map((o2) => (o2 as HTMLOptionElement).value);
      expect(codes).toEqual(['', 'PLN', 'EUR']);
    });

    it('gives repeated buttons unique names that start with the visible text', async () => {
      render(MANAGE, {
        bundle: {
          'config.categories.deleteNamed': 'Delete category {name}',
          'config.categories.editNamed': 'Edit category {name}',
          'config.designations.change': 'Change price book',
          'config.designations.changeFor': 'Change price book {currency}',
          'config.designations.clear': 'Use the base book',
          'config.designations.clearFor': 'Use the base book for {currency}',
        },
      });
      const categories = await screen.findByRole('region', { name: k('config.categories.title') });
      expect(within(categories).getByRole('button', { name: 'Delete category domestic' })).toBeInTheDocument();
      expect(within(categories).getByRole('button', { name: 'Edit category export' })).toBeInTheDocument();
      const designations = screen.getByRole('region', { name: k('config.designations.title') });
      expect(within(designations).getByRole('button', { name: 'Change price book EUR' })).toHaveTextContent('Change price book');
      expect(within(designations).getByRole('button', { name: 'Use the base book for EUR' })).toHaveTextContent('Use the base book');
    });

    it('moves focus on after a category condition is removed', async () => {
      render();
      const section = await screen.findByRole('region', { name: k('config.categories.title') });
      fireEvent.click(within(section).getByRole('button', { name: k('config.categories.add') }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: k('config.categories.addCondition') }));
      const removes = within(dialog).getAllByRole('button', { name: k('config.categories.removeConditionN') });
      expect(removes).toHaveLength(2);
      fireEvent.click(removes[0]!);
      await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: k('config.categories.addCondition') })));
    });

    it('moves focus to "add condition" when the last of several category conditions is removed', async () => {
      render();
      const section = await screen.findByRole('region', { name: k('config.categories.title') });
      fireEvent.click(within(section).getByRole('button', { name: k('config.categories.add') }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: k('config.categories.addCondition') }));
      fireEvent.click(within(dialog).getByRole('button', { name: k('config.categories.addCondition') }));
      const removes = within(dialog).getAllByRole('button', { name: k('config.categories.removeConditionN') });
      expect(removes).toHaveLength(3);
      fireEvent.click(removes[2]!);
      await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: k('config.categories.addCondition') })));
    });

    it('separates a condition\'s currency and threshold with " · "', async () => {
      render();
      const section = await screen.findByRole('region', { name: k('config.categories.title') });
      const row = within(section).getByText('domestic').closest('[data-category-row]') as HTMLElement;
      expect(row.textContent).toContain(`PLN · ${k('threshold.gt_zero')}`);
    });

    it('says once when the sales channels could not be loaded', async () => {
      state.failChannels = true;
      render();
      await screen.findByRole('region', { name: k('config.roles.title') });
      expect(await screen.findAllByText(k('config.error.channels'))).toHaveLength(1);
    });

    it('says once that channel names are hidden from an operator who may not read sales channels, and offers no channel choice', async () => {
      state.denyChannels = true;
      render();
      const section = await screen.findByRole('region', { name: k('config.designations.title') });
      expect(await screen.findAllByText(k('config.channelsDenied'))).toHaveLength(1);
      expect(screen.queryByText(k('config.error.channels'))).toBeNull();
      const eur = within(section).getByText('EUR').closest('[data-currency-row]') as HTMLElement;
      expect(within(eur).getByText(k('config.channelHidden'))).toBeInTheDocument();
      expect(within(eur).queryByText(k('config.unknownChannel'))).toBeNull();
      expect(document.body.textContent).not.toContain(CHANNEL_X);
      fireEvent.click(within(eur).getByRole('button', { name: k('config.designations.changeFor') }));
      const dialog = await screen.findByRole('dialog');
      const channel = within(dialog).getByLabelText(k('config.designations.field.channel'), { exact: false });
      expect(channel).toBeDisabled();
      expect(within(dialog).getByText(k('config.channelChoiceDenied'))).toBeInTheDocument();
      // A book on several channels: nothing is chosen for the operator, and the save says so.
      const book = await within(dialog).findByLabelText(k('config.designations.field.book'), { exact: false });
      await waitFor(() => expect(within(book).getAllByRole('option').filter((o) => (o as HTMLOptionElement).value !== '')).toHaveLength(2));
      fireEvent.change(book, { target: { value: BOOK_B2 } });
      expect(channel).toHaveValue('');
      fireEvent.click(within(dialog).getByRole('button', { name: k('config.designations.save') }));
      expect(await within(dialog).findByText(k('config.designations.error.channelRequired'))).toBeInTheDocument();
      expect(state.calls.some((c) => c.method === 'PUT')).toBe(false);
      // A book on exactly one channel leaves nothing to choose: it is designated without a name shown.
      fireEvent.change(book, { target: { value: BOOK_B } });
      expect(channel).toHaveValue(CHANNEL_X);
      expect(within(channel).getByRole('option', { name: k('config.channelHidden') })).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: k('config.designations.save') }));
      await waitFor(() =>
        expect(state.calls).toContainEqual(
          expect.objectContaining({ method: 'PUT', url: '/api/v1/admin/product-visibility/designations/EUR', body: { priceListId: BOOK_B, salesChannelId: CHANNEL_X } }),
        ),
      );
    });
  });

  it('gives a condition\'s threshold the rest of the row in a dialog as wide as the rule editor, so its longer option is not clipped', async () => {
    // Walk P10 finding 3 (category dialog): a native select cannot wrap.
    render();
    const section = await screen.findByRole('region', { name: k('config.categories.title') });
    fireEvent.click(within(section).getByRole('button', { name: k('config.categories.add') }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.className).toContain('max-w-2xl');
    const row = within(dialog).getByLabelText(k('config.categories.field.threshold')).closest('[data-price-condition]') as HTMLElement;
    expect(row.className).toContain('sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto]');
    expect(row.className).not.toContain('sm:grid-cols-[1fr_1fr_auto]');
  });

  it('creates a category from its name and conditions, and refuses an empty name in its own words', async () => {
    render();
    const section = await screen.findByRole('region', { name: k('config.categories.title') });
    fireEvent.click(within(section).getByRole('button', { name: k('config.categories.add') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: k('config.categories.save') }));
    expect(await within(dialog).findByText(k('config.categories.error.nameRequired'))).toBeInTheDocument();
    expect(state.calls.some((c) => c.method === 'POST')).toBe(false);
    fireEvent.change(within(dialog).getByLabelText(k('config.categories.field.name'), { exact: false }), { target: { value: 'management' } });
    fireEvent.change(within(dialog).getByLabelText(k('config.categories.field.currency')), { target: { value: 'PLN' } });
    fireEvent.change(within(dialog).getByLabelText(k('config.categories.field.threshold')), { target: { value: 'gte_zero' } });
    fireEvent.click(within(dialog).getByRole('button', { name: k('config.categories.save') }));
    await waitFor(() =>
      expect(state.calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          url: '/api/v1/admin/product-visibility/categories',
          body: { name: 'management', conditions: [{ currencyCode: 'PLN', threshold: 'gte_zero' }] },
        }),
      ),
    );
  });

  it('sends the category version it read with a delete, and shows a refusal for a category in use', async () => {
    state.refuse = { url: `/categories/${CAT_DOMESTIC}`, status: 409, code: 'VISIBILITY_CATEGORY_IN_USE', message: 'Roles are mapped to this visibility category.' };
    render();
    const section = await screen.findByRole('region', { name: k('config.categories.title') });
    const row = within(section).getByText('domestic').closest('[data-category-row]') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: k('config.categories.deleteNamed') }));
    const confirm = await screen.findByRole('dialog');
    fireEvent.click(within(confirm).getByRole('button', { name: k('config.categories.delete') }));
    expect(await screen.findByText('Roles are mapped to this visibility category.')).toBeInTheDocument();
    expect(state.calls).toContainEqual(expect.objectContaining({ method: 'DELETE', headers: { 'If-Match': '"1"' } }));
  });

  it('is read-only for an operator holding only the read permission (US2-4)', async () => {
    render(READ);
    await screen.findByRole('region', { name: k('config.roles.title') });
    expect(screen.getByText(k('config.readOnly.permission'))).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: k('config.categories.add') })).toBeNull();
    expect(screen.queryByRole('button', { name: k('config.designations.changeFor') })).toBeNull();
    expect(within(roleRow('Domestic rep')).getByText('domestic')).toBeInTheDocument();
  });

  it('is read-only for a caller who is not unrestricted, even with the manage permission (TM-4 c)', async () => {
    state.overview = overview('mapped');
    render();
    await screen.findByRole('region', { name: k('config.roles.title') });
    expect(screen.getByText(k('config.readOnly.restricted'))).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: k('config.categories.add') })).toBeNull();
  });

  it('is read-only when the overview does not list the caller\'s own role (TM-4 c, fail closed) (QA)', async () => {
    const o = overview();
    o.roles = o.roles.filter((r) => r.roleId !== SELF_ROLE);
    state.overview = o;
    render();
    await screen.findByRole('region', { name: k('config.roles.title') });
    expect(screen.getByText(k('config.readOnly.restricted'))).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: k('config.designations.changeFor') })).toBeNull();
  });

  it('shows a skeleton while loading, and an error with a retry when the read fails', async () => {
    state.failOverview = true;
    render();
    expect(screen.getByText(k('config.loading')).closest('[role="status"]')).not.toBeNull();
    const retry = await screen.findByRole('button', { name: k('config.retry') });
    fireEvent.click(retry);
    expect(await screen.findByRole('region', { name: k('config.roles.title') })).toBeInTheDocument();
  });
});
