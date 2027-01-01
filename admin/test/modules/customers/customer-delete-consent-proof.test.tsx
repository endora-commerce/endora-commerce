import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #3755 — the dialog that deletes a customer says that a record of the customer's e-mail consents is
 * kept, for the period and with the address the backend states. It says nothing for a customer who never
 * gave a consent, and nothing when the backend states no period or cannot be read.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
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

const { CustomerDetail } = await import('../../../../packages/modules/customers/src/admin/pages/CustomerDetail');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const bundle = (language: 'en' | 'pl'): Record<string, Record<string, string>> => ({
  customers: read(`../packages/modules/customers/i18n/${language}.json`),
  core: read(`../packages/modules/_i18n/i18n/${language}.json`),
});

const CUSTOMER_ID = '00000000-0000-4000-8000-0000000037c1';
const CUSTOMER_URL = `/api/v1/admin/customers/${CUSTOMER_ID}`;
const CONSENTS_URL = `${CUSTOMER_URL}/communication-consents`;
const CONSENT = {
  id: '00000000-0000-4000-8000-0000000037c2',
  purposeCode: 'newsletter.marketing',
  label: 'Newsletter',
  grantedAt: '2026-01-01T00:00:00.000Z',
  source: 'account',
  salesChannelId: '00000000-0000-4000-8000-0000000037c3',
  shopName: 'Shop A',
  language: 'en-US',
  text: 'Send me the newsletter.',
  notice: '',
  senderName: '',
  privacyPolicyUrl: '',
  withdrawnAt: null,
  withdrawalSource: null,
  lastEmailAt: null,
};

let consents: () => Promise<unknown>;

beforeEach(() => {
  getSpy.mockReset();
  consents = () => Promise.resolve({ data: [CONSENT], proofKeeping: { years: 6, addressKept: true } });
  getSpy.mockImplementation((path: string) => {
    if (path === CUSTOMER_URL) {
      return Promise.resolve({
        data: {
          id: CUSTOMER_ID, email: 'ewa@test.com', firstName: 'Ewa', lastName: 'Nowak', organizationId: null,
          organizationName: null, customerGroupId: null, customerGroupName: null, blocked: false, deleted: false,
          createdAt: '2026-01-01T00:00:00.000Z', lastLoginAt: null, block: null, deletion: null,
          customFieldValues: {},
        },
      });
    }
    if (path.startsWith('/api/v1/admin/custom-fields/definitions')) return Promise.resolve({ data: [] });
    if (path === CONSENTS_URL) return consents();
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

async function openDialog(language: 'en' | 'pl' = 'en'): Promise<HTMLElement> {
  const words = bundle(language);
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/customers/${CUSTOMER_ID}`]}>
        <Routes>
          <Route path="/customers/:id" element={<CustomerDetail />} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['customers:read', 'customers:manage'] }),
        presence: modulePresence({ present: ['customers'] }),
      },
    ),
    words,
    { language },
  );
  await userEvent.click(await screen.findByRole('button', { name: words['core']!['common.action.more']! }));
  await userEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: words['customers']!['detail.action.delete']! }));
  return screen.findByRole('dialog');
}

const consentReads = (): number => getSpy.mock.calls.filter(([path]) => path === CONSENTS_URL).length;

describe('deleting a customer who gave e-mail consents (#3755)', () => {
  it('says the record is kept, with the address encrypted, for the years the backend states', async () => {
    const dialog = await openDialog();
    expect(
      await within(dialog).findByText(
        "A record of the customer's e-mail consents (their wording, dates and the e-mail address in encrypted form) is kept for 6 years, counted from the end of the year in which the consent ended or the last e-mail was sent; only staff with access to consent proofs can see it.",
        { exact: false },
      ),
    ).toBeInTheDocument();
  });

  it('claims no address where the backend keeps none', async () => {
    consents = () => Promise.resolve({ data: [CONSENT], proofKeeping: { years: 6, addressKept: false } });
    const dialog = await openDialog();
    expect(
      await within(dialog).findByText("A record of the customer's e-mail consents (their wording and dates) is kept for 6 years", { exact: false }),
    ).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('encrypted form');
  });

  it('counts one year in the singular', async () => {
    consents = () => Promise.resolve({ data: [CONSENT], proofKeeping: { years: 1, addressKept: true } });
    const dialog = await openDialog();
    expect(await within(dialog).findByText('is kept for 1 year, counted', { exact: false })).toBeInTheDocument();
  });

  it.each([
    ['without a consent', () => Promise.resolve({ data: [], proofKeeping: { years: 6, addressKept: true } })],
    ['from a backend that states no period', () => Promise.resolve({ data: [CONSENT] })],
    ['when the consents cannot be read', () => Promise.reject(new Error('down'))],
  ])('says nothing %s', async (_name, answer) => {
    consents = answer;
    const dialog = await openDialog();
    await waitFor(() => expect(consentReads()).toBeGreaterThan(0));
    await new Promise((done) => setTimeout(done, 0));
    expect(dialog).not.toHaveTextContent("A record of the customer's e-mail consents");
  });

  it.each([
    [1, '1 rok'],
    [2, '2 lata'],
    [5, '5 lat'],
    [12, '12 lat'],
    [22, '22 lata'],
  ])('reads %i years in Polish as “%s”', async (years, phrase) => {
    consents = () => Promise.resolve({ data: [CONSENT], proofKeeping: { years, addressKept: true } });
    const dialog = await openDialog('pl');
    expect(
      await within(dialog).findByText(
        `Zapis zgód klienta na e-maile (ich treść, daty i adres e-mail w postaci zaszyfrowanej) jest przechowywany przez ${phrase} od końca roku, w którym zgoda wygasła lub wysłano ostatnią wiadomość; widzą go tylko pracownicy z dostępem do dowodów zgód.`,
        { exact: false },
      ),
    ).toBeInTheDocument();
  });
});
