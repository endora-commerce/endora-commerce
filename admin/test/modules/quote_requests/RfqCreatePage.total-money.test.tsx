import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { SupportedAdminLanguage } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { branchSearchAnswer, partyCandidatesAnswer, waitForContact } from '../../helpers/party-candidates';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { ORGANIZATION_CHANNEL_ID } from '../../helpers/organization-sales-channels';
import { answerEveryLine, type ResolveBody } from './price-resolve-answer';

/**
 * Issue #2001 — the running total of **Create quote request** is money, said as
 * the quote detail says it: two places in the admin language's conventions and
 * the currency of the channel the request is raised on, the one the server
 * stamps on every line (`line-currency.ts`). It was the bare decimal
 * `quoteNet` returns (`Razem: 11.49`).
 *
 * The bundles are the shipped `core` ones, read off disk, in both languages.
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

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => vi.fn() };
});

const { RfqCreatePage } = await import(
  '../../../../packages/modules/quote_requests/src/admin/pages/RfqCreatePage'
);

const REPO_ROOT = resolve(process.cwd(), '..');
const coreBundle = (language: SupportedAdminLanguage): Record<string, string> =>
  JSON.parse(readFileSync(join(REPO_ROOT, `packages/modules/_i18n/i18n/${language}.json`), 'utf8')) as Record<
    string,
    string
  >;
const CORE = { en: coreBundle('en'), pl: coreBundle('pl') };
const tr = (language: SupportedAdminLanguage, key: string): string => {
  const value = CORE[language][key];
  if (value === undefined) throw new Error(`missing core key ${key} (${language})`);
  return value;
};

const ORGANIZATION_ID = '00000000-0000-4000-8000-0000000000a1';
const CUSTOMER = {
  id: '00000000-0000-4000-8000-0000000c0001',
  email: 'jan@acme.test',
  firstName: 'Jan',
  lastName: 'Kowalski',
  organizationId: ORGANIZATION_ID,
  organizationName: 'Acme',
};
const PRODUCT = { id: 'prod-1', sku: 'SKU-1', slug: 'p1', status: 'active', type: 'simple', name: 'Widget' };

/** The resolver's unit price of the one product: 12 345.60 makes the grouping visible. */
let resolvedAmount = '12345.6';

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  resolvedAmount = '12345.6';
  getSpy.mockImplementation((path: string) => {
    if (path === `/api/v1/admin/organizations/${ORGANIZATION_ID}/sales-channels`) {
      return Promise.resolve({
        data: {
          organizationId: ORGANIZATION_ID,
          assignedSalesChannelIds: [ORGANIZATION_CHANNEL_ID],
          options: [
            {
              id: ORGANIZATION_CHANNEL_ID,
              code: 'eu',
              name: { en: 'Europe' },
              active: true,
              systemDefault: false,
              // Not PLN: the total says the channel's currency, not a constant.
              defaultCurrency: 'EUR',
            },
          ],
        },
      });
    }
    const parties = partyCandidatesAnswer(path, [CUSTOMER]) ?? branchSearchAnswer(path, [CUSTOMER]);
    if (parties) return parties;
    if (path === '/api/v1/admin/customers/00000000-0000-4000-8000-0000000c0001') return Promise.resolve({ data: CUSTOMER });
    if (path.startsWith('/api/v1/admin/customers')) return Promise.resolve({ data: [CUSTOMER] });
    if (path.startsWith('/api/v1/admin/catalog/products')) return Promise.resolve({ data: [PRODUCT] });
    return Promise.resolve({ data: [] });
  });
  postSpy.mockImplementation((path: string, body?: unknown) =>
    Promise.resolve(
      path === '/api/v1/admin/price-books/resolve'
        ? answerEveryLine(body as ResolveBody, () => resolvedAmount, 'EUR')
        : { data: { id: 'new-rfq-1' } },
    ),
  );
});

function renderPage(language: SupportedAdminLanguage, customer: boolean = true): void {
  renderWithI18n(
    <StrictMode>
      {withSession(
        <MemoryRouter initialEntries={[`/quote-requests/new${customer ? '?customerAccountId=00000000-0000-4000-8000-0000000c0001' : ''}`]}>
          <RfqCreatePage />
        </MemoryRouter>,
        {
          session: adminSession({ permissions: ['*'], preferredLanguage: language }),
          presence: modulePresence({ present: ['quote_requests'] }),
        },
      )}
    </StrictMode>,
    { core: CORE[language] },
    { language },
  );
}

async function addWidget(language: SupportedAdminLanguage): Promise<void> {
  const quick = screen.getByRole('combobox', { name: tr(language, 'rfqCreate.items.quickSearch') });
  await userEvent.type(quick, 'Wid');
  await userEvent.click(await screen.findByRole('option', { name: /Widget/ }));
}

const priceInput = (language: SupportedAdminLanguage): HTMLElement =>
  screen.getByRole('textbox', { name: `${tr(language, 'rfqCreate.field.agreedUnitPrice')} Widget` });

describe('RfqCreatePage — the running total is money (issue #2001)', () => {
  it('says the total in English conventions with the channel currency', async () => {
    renderPage('en');
    await waitForContact(CUSTOMER.id);
    await addWidget('en');
    await waitFor(() => expect(priceInput('en')).toHaveValue('12345.60'));
    await waitFor(() => expect(screen.getByText('Total: 12,345.60 EUR')).toBeInTheDocument());
  });

  it('says the total in Polish conventions with the channel currency', async () => {
    renderPage('pl');
    await waitForContact(CUSTOMER.id);
    await addWidget('pl');
    await waitFor(() => expect(priceInput('pl')).toHaveValue('12345,60'));
    // `12 345,60` — Polish groups with a no-break space, which the matcher reads as a space.
    await waitFor(() => expect(screen.getByText('Razem: 12 345,60 EUR')).toBeInTheDocument());
  });

  it('keeps two places for a sub-cent unit price, rounded once at the line', async () => {
    resolvedAmount = '11.4949';
    renderPage('pl');
    await waitForContact(CUSTOMER.id);
    await addWidget('pl');
    await waitFor(() => expect(priceInput('pl')).toHaveValue('11,4949'));
    await waitFor(() => expect(screen.getByText('Razem: 11,49 EUR')).toBeInTheDocument());
  });

  it('says the amount alone, localised, while no channel names the currency', async () => {
    renderPage('pl', false);
    await addWidget('pl');
    await userEvent.type(priceInput('pl'), '1234.5');
    expect(screen.getByText('Razem: 1234,50')).toBeInTheDocument();
  });
});
