import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RecordHistoryEntry } from '@endora-commerce/contracts';
import { adminSession, renderWithSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';

/**
 * Issue #1031 — an Organization's *History*: the values before and after for a
 * change the module's store holds, the field's name alone for one it does not,
 * and never a code or an id.
 */
const getSpy = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { get: (...a: unknown[]) => getSpy(...a), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
const { OrganizationHistory } = await import('../../../../packages/modules/organizations/src/admin/components/OrganizationHistory');
const { historyActionKey, historyLabelKeys } = await import('../../../../packages/modules/organizations/src/admin/lib/organization-history-labels');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const EN = read('../packages/modules/organizations/i18n/en.json');
const PL = read('../packages/modules/organizations/i18n/pl.json');
const CORE = read('../packages/modules/_i18n/i18n/en.json');

const ORG_ID = '00000000-0000-4000-8000-000000001031';
const WAREHOUSE = '00000000-0000-4000-8000-00000000aa01';
const GONE = '00000000-0000-4000-8000-00000000aa02';

let entries: RecordHistoryEntry[];
function entry(action: string, before: unknown, after: unknown, actor: RecordHistoryEntry['actor'] = { kind: 'admin', id: WAREHOUSE, name: 'Anna Nowak' }): RecordHistoryEntry {
  const n = entries?.length ?? 0;
  return { id: `00000000-0000-4000-8000-0000000004${String(n).padStart(2, '0')}`, actedAt: '2026-12-28T10:00:00.000Z', action, actor, before, after, references: [] };
}

function renderHistory(permissions: string[] = ['*'], isPersonal = false): void {
  renderWithSession(<OrganizationHistory organizationId={ORG_ID} isPersonal={isPersonal} />, {
    session: adminSession({ permissions }),
    bundle: { core: CORE, organizations: EN },
  });
}

/** Each row of the first entry: its label, and its value's text. */
async function rows(): Promise<Record<string, string>> {
  const [item] = await within(await screen.findByRole('list', { name: CORE['history.title']! })).findAllByRole('listitem');
  const terms = within(item!).queryAllByRole('term');
  const definitions = within(item!).queryAllByRole('definition');
  return Object.fromEntries(terms.map((term, index) => [term.textContent!, definitions[index]!.textContent!]));
}

const fromTo = (before: string, after: string): string => `${CORE['history.status.from']}${before}${CORE['history.status.to']}${after}`;

beforeEach(() => {
  setMobileViewport(false);
  entries = [];
  getSpy.mockReset();
  getSpy.mockImplementation((url: string) => {
    if (url.includes('/history')) return Promise.resolve({ data: entries, pagination: { hasMore: false, limit: 20 }, truncated: false });
    if (url.includes('/custom-fields/definitions')) {
      return Promise.resolve({
        data: [
          { key: 'tier', labelDefault: 'Tier', label: {}, valueType: 'select', options: [{ value: 'gold', labelDefault: 'Gold', label: {} }, { value: 'silver', labelDefault: 'Silver', label: {} }] },
        ],
      });
    }
    if (url.includes('/admin/warehouses')) return Promise.resolve({ items: [{ id: WAREHOUSE, code: 'W1', name: 'Gdańsk' }], total: 1 });
    return Promise.reject(new Error(`unexpected ${url}`));
  });
});

describe('OrganizationHistory (#1031)', () => {
  it('shows a change with its values in words, and who made it', async () => {
    entries = [
      entry(
        'organization.admin_patch',
        { status: 'active', name: 'Acme', vatStatus: 'vat_payer', orderConfirmationEmails: [], fulfilmentStrategy: null, fulfilmentStrategyWarehouseOrder: null, customFieldValues: { tier: 'silver' } },
        {
          status: 'active',
          name: 'Acme Group',
          vatStatus: 'vat_exempt',
          orderConfirmationEmails: ['a@example.test', 'b@example.test'],
          fulfilmentStrategy: 'defined_order',
          fulfilmentStrategyWarehouseOrder: [WAREHOUSE, GONE],
          customFieldValues: { tier: 'gold' },
        },
      ),
    ];
    renderHistory();
    expect(await screen.findByRole('heading', { name: EN['auditLog.organization.admin_patch']! })).toBeInTheDocument();
    expect(screen.getByText('Anna Nowak')).toBeInTheDocument();
    await screen.findByText('Gold');
    await screen.findByText('Gdańsk, a former warehouse');
    expect(await rows()).toEqual({
      Name: fromTo('Acme', 'Acme Group'),
      'VAT status': fromTo('VAT payer', 'VAT exempt'),
      'Order confirmation recipients': fromTo('—', 'a@example.test, b@example.test'),
      'Fulfilment strategy': fromTo(CORE['fulfilment.inherit']!, CORE['fulfilment.strategy.defined_order']!),
      'Warehouse order': fromTo('—', 'Gdańsk, a former warehouse'),
      Tier: fromTo('Silver', 'Gold'),
    });
  });

  it('says that a warehouse’s name cannot be shown where the list does not prove that it is gone', async () => {
    const order = () => [entry('organization.admin_patch', { fulfilmentStrategyWarehouseOrder: null }, { fulfilmentStrategyWarehouseOrder: [WAREHOUSE] })];
    const answer = getSpy.getMockImplementation()!;
    for (const warehouses of [
      () => Promise.reject(new Error('403')),
      () => Promise.resolve({ items: [{ id: GONE, code: 'W2', name: 'Other' }], total: 201 }),
    ]) {
      entries = order();
      getSpy.mockImplementation((url: string) => (url.includes('/admin/warehouses') ? warehouses() : answer(url)));
      renderHistory();
      expect(await screen.findByText('a warehouse whose name cannot be shown')).toBeInTheDocument();
      expect(screen.queryByText(/former warehouse/)).not.toBeInTheDocument();
      cleanup();
    }
  });

  it('names a field whose value was not kept, and guesses nothing', async () => {
    entries = [
      entry(
        'organization.admin_patch',
        { status: 'active' },
        { status: 'active', changedFields: ['name', 'registeredAddress'], changedCustomFields: ['page'] },
      ),
    ];
    renderHistory();
    expect(await rows()).toEqual({
      [EN['history.field.changedFields']!]: 'Name, Registered address',
      [EN['history.field.changedCustomFields']!]: 'page',
    });
  });

  it('names a change of the cart approval limit, which the carts module records (#3611)', async () => {
    entries = [entry('cart.approval_limit_set', { isSet: true }, { isSet: false, changedFields: ['amount', 'currency'] })];
    renderHistory();
    expect(await screen.findByRole('heading', { name: 'Cart approval limit changed' })).toBeInTheDocument();
    expect(await rows()).toEqual({ [EN['history.field.changedFields']!]: 'Amount, Currency' });
  });

  it('says that a long value is shortened', async () => {
    entries = [entry('organization.set_custom_field_values', { customFieldValues: { note: { shortened: true, value: 'Long' } } }, { customFieldValues: { note: 'Short' } })];
    renderHistory();
    expect(await rows()).toEqual({ note: fromTo('Long… (shortened)', 'Short') });
  });

  it('shows neither a code nor an id: an unknown action is another change, an unknown key draws no row', async () => {
    entries = [entry('acme.something', { rootId: GONE }, { rootId: WAREHOUSE, changedFields: ['blockSource'] }, { kind: 'system', id: null, name: null })];
    renderHistory();
    expect(await screen.findByRole('heading', { name: 'Other change' })).toBeInTheDocument();
    expect(screen.getByText(CORE['history.actor.system']!)).toBeInTheDocument();
    expect(await rows()).toEqual({ [EN['history.field.changedFields']!]: 'Other field' });
  });

  it('calls a customer a customer', async () => {
    entries = [entry('organization.set_custom_field_values', { status: 'active' }, { status: 'active' }, { kind: 'customer', id: GONE, name: null })];
    renderHistory();
    expect(await screen.findByText(CORE['history.actor.customer']!)).toBeInTheDocument();
  });

  it('asks for no definitions without custom_fields:read', async () => {
    entries = [entry('organization.update', { name: 'A' }, { name: 'B' })];
    renderHistory(['customers:read']);
    expect(await rows()).toEqual({ Name: fromTo('A', 'B') });
    expect(getSpy.mock.calls.map(([url]) => String(url))).toEqual([`/api/v1/admin/organizations/${ORG_ID}/history?limit=20`]);
  });

  it('has every label in both languages', () => {
    for (const key of historyLabelKeys()) {
      expect(EN[key], `en ${key}`).toBeTruthy();
      expect(PL[key], `pl ${key}`).toBeTruthy();
    }
    expect(historyActionKey('organization.tax_id.change')).toBe('auditLog.organization.tax_id.change');
  });
});
