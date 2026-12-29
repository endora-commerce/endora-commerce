import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RecordHistoryEntry } from '@endora-commerce/contracts';
import { adminSession, renderWithSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';

/**
 * Issue #3627 — a customer's *History*: names and custom fields before and after, the name of the
 * field alone for what the module keeps no value of, and never a code or an id.
 */
const getSpy = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { get: (...a: unknown[]) => getSpy(...a), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
const { CustomerHistory } = await import('../../../../packages/modules/customers/src/admin/components/CustomerHistory');
const { historyActionKey, historyLabelKeys } = await import('../../../../packages/modules/customers/src/admin/lib/customer-history-labels');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const EN = read('../packages/modules/customers/i18n/en.json');
const PL = read('../packages/modules/customers/i18n/pl.json');
const CORE = read('../packages/modules/_i18n/i18n/en.json');

const CUSTOMER = '00000000-0000-4000-8000-000000003627';
const ID = '00000000-0000-4000-8000-00000000aa01';

let entries: RecordHistoryEntry[];
function entry(action: string, before: unknown, after: unknown, actor: RecordHistoryEntry['actor'] = { kind: 'admin', id: ID, name: 'Anna Nowak' }): RecordHistoryEntry {
  return { id: '00000000-0000-4000-8000-000000000400', actedAt: '2026-12-28T10:00:00.000Z', action, actor, before, after, references: [] };
}

function renderHistory(permissions: string[] = ['*']): void {
  renderWithSession(<CustomerHistory customerId={CUSTOMER} />, {
    session: adminSession({ permissions }),
    bundle: { core: CORE, customers: EN },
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
    if (url.endsWith('/custom-fields/definitions?entityType=customer')) {
      return Promise.resolve({
        data: [{ key: 'tier', labelDefault: 'Tier', label: {}, valueType: 'select', options: [{ value: 'gold', labelDefault: 'Gold', label: {} }, { value: 'silver', labelDefault: 'Silver', label: {} }] }],
      });
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  });
});

describe('CustomerHistory (#3627)', () => {
  it('shows names and custom fields before and after, names the e-mail address only, and says who did it', async () => {
    entries = [
      entry(
        'customer_account.update_profile',
        { firstName: 'Jan', customFieldValues: { tier: 'silver' } },
        { firstName: 'Janina', customFieldValues: { tier: 'gold' }, changedFields: ['email'] },
      ),
    ];
    renderHistory();
    expect(await screen.findByRole('heading', { name: 'Data changed' })).toBeInTheDocument();
    expect(screen.getByText('Anna Nowak')).toBeInTheDocument();
    await screen.findByText('Gold');
    expect(await rows()).toEqual({
      'First name': fromTo('Jan', 'Janina'),
      Tier: fromTo('Silver', 'Gold'),
      [EN['history.field.changedFields']!]: 'E-mail',
    });
  });

  it('lists the first name before the last name, whatever the stored order', async () => {
    entries = [entry('customer_account.update_profile', { lastName: 'A', firstName: 'B' }, { lastName: 'C', firstName: 'D' })];
    renderHistory();
    expect(Object.keys(await rows())).toEqual(['First name', 'Last name']);
  });

  it('names a group, a former one too', async () => {
    entries = [entry('customer_account.group_assigned', { customerGroup: { name: null } }, { customerGroup: { name: 'Wholesale' } })];
    renderHistory();
    expect(await rows()).toEqual({ 'Customer group': fromTo('a former group', 'Wholesale') });
  });

  it('says who blocked the account and whether a reason was given', async () => {
    entries = [entry('customer_account.blocked', null, { blockSource: 'org_owner', hasBlockReason: true })];
    renderHistory();
    expect(await screen.findByRole('heading', { name: 'Account blocked' })).toBeInTheDocument();
    const shown = await rows();
    expect(shown['Blocked by']).toContain("the customer's organization");
    expect(shown['Reason given']).toContain(CORE['customFields.value.yes']!);
  });

  it('shows neither a code nor an id: an unknown action is another change, an unknown key draws no row', async () => {
    entries = [entry('acme.something', { rootId: ID }, { rootId: CUSTOMER, changedFields: ['rootId'] }, { kind: 'system', id: null, name: null })];
    renderHistory();
    expect(await screen.findByRole('heading', { name: 'Other change' })).toBeInTheDocument();
    expect(await rows()).toEqual({ [EN['history.field.changedFields']!]: 'Other field' });
  });

  it('asks for no definitions without custom_fields:read', async () => {
    entries = [entry('customer_account.update_profile', { lastName: 'A' }, { lastName: 'B' })];
    renderHistory(['customers:read']);
    expect(await rows()).toEqual({ 'Last name': fromTo('A', 'B') });
    expect(getSpy.mock.calls.map(([url]) => String(url))).toEqual([`/api/v1/admin/customers/${CUSTOMER}/history?limit=20`]);
  });

  it('has every label in both languages', () => {
    for (const key of historyLabelKeys()) {
      expect(EN[key], `en ${key}`).toBeTruthy();
      expect(PL[key], `pl ${key}`).toBeTruthy();
    }
    expect(historyActionKey('customer_account.deleted')).toBe('history.action.deleted');
    expect(historyActionKey('constructor')).toBe('history.action.other');
  });
});
