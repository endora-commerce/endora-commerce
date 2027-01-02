import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #3990 — a promotion's dates, its minimum cart value and every limit it holds are on the form.
 * They decided when and for whom it applied, and could be seen and changed only through the API.
 */

const getSpy = vi.fn();
const putSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: (...args: unknown[]) => putSpy(...args),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { PromotionEditPage } = await import('../../../../packages/modules/promotions/src/admin/pages/PromotionEditPage');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const CORE = read('../packages/modules/_i18n/i18n/en.json');
const TEXT = read('../packages/modules/promotions/i18n/en.json');
const say = (key: string, params: Record<string, string | number> = {}): string =>
  Object.entries(params).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), TEXT[key]!);

const ID = '00000000-0000-4000-8000-00000000d001';
const [ORG, GROUP, PRODUCT, GONE, CATEGORY] = ['a1', 'a2', 'a3', 'a4', 'a5'].map(
  (end) => `00000000-0000-4000-8000-0000000000${end}`,
) as [string, string, string, string, string];
const STORED = {
  id: ID,
  name: 'Summer sale',
  description: null,
  code: null,
  isActive: true,
  status: 'active',
  priority: 0,
  stopFurther: false,
  kind: 'percentage_off' as string | null,
  value: 10 as number | null,
  currency: null,
  validFrom: '2026-06-30T22:00:00.000Z' as string | null,
  validUntil: '2026-08-31T22:00:00.000Z' as string | null,
  minCartSubtotal: 250 as number | null,
  organizationId: null as string | null,
  customerGroupId: null as string | null,
  productId: null as string | null,
  categoryId: null as string | null,
  criteria: [] as unknown[],
  action: null as unknown,
  rule: null,
  ruleId: null,
  usageLimitGlobal: null,
  usageLimitPerOrganization: null,
  usageLimitPerCustomer: null,
};
const ACTION = { kind: null, value: null, action: { type: 'percentage_off_cart', percent: 10 } };
const EVERY_LIMIT = {
  organizationId: ORG,
  customerGroupId: GROUP,
  productId: PRODUCT,
  categoryId: CATEGORY,
  criteria: [
    { type: 'product', productIds: [PRODUCT, GONE] },
    { type: 'attribute', attributeKey: 'colour', op: 'in', values: ['red', 'blue'] },
  ],
};

const items = (list: unknown[]): Promise<unknown> => Promise.resolve({ data: { items: list } });
const LOOKUPS: Record<string, () => Promise<unknown>> = {
  'time-zone': () => Promise.resolve({ data: { timeZone: 'Europe/Warsaw' } }),
  'rule-targets/organizations': () => items([{ id: ORG, name: 'Acme', taxId: null }]),
  'rule-targets/customer-groups': () => items([{ id: GROUP, code: 'vip', name: 'VIP' }]),
  'rule-targets/categories': () => items([{ id: CATEGORY, slug: 'chairs', name: 'Chairs', parentCategoryId: null }]),
  'rule-targets/products': () => items([{ id: PRODUCT, sku: 'CH-1', name: 'Oak chair' }]),
};

async function open(
  over: Partial<typeof STORED> = {},
  lookups: Record<string, () => Promise<unknown>> = {},
  permissions = ['*'],
): Promise<void> {
  const answers = { ...LOOKUPS, ...lookups };
  getSpy.mockImplementation((path: string) => {
    if (path === `/api/v1/admin/promotions/${ID}`) return Promise.resolve({ data: { ...STORED, ...over } });
    const name = path.split('?')[0]!.replace('/api/v1/admin/promotions/', '');
    return answers[name]?.() ?? Promise.resolve({ data: [] });
  });
  putSpy.mockResolvedValue({ data: { ...STORED, ...over } });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/promotions/${ID}`]}>
        <Routes>
          <Route path="/promotions/:id" element={<PromotionEditPage />} />
          <Route path="/promotions" element={<p>the list</p>} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions }),
        presence: modulePresence({ present: ['promotions'] }),
        contributions: [],
      },
    ),
    { core: CORE, promotions: TEXT },
  );
  await screen.findByDisplayValue('Summer sale');
}

const save = (): void => {
  fireEvent.click(screen.getByRole('button', { name: CORE['promotions.edit.save']! }));
};
async function saved(): Promise<Record<string, unknown>> {
  save();
  await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
  return putSpy.mock.calls[0]![1] as Record<string, unknown>;
}
const start = (): Promise<HTMLElement> =>
  screen.findByLabelText(say('edit.validity.from', { timeZone: 'Europe/Warsaw' }));
const end = (): Promise<HTMLElement> =>
  screen.findByLabelText(say('edit.validity.until', { timeZone: 'Europe/Warsaw' }));
const older = (): HTMLElement => screen.getByRole('group', { name: TEXT['edit.restrictions.older']! });

beforeEach(() => {
  getSpy.mockReset();
  putSpy.mockReset();
});

describe('the dates', () => {
  it('shows them in the zone it names, whatever zone the browser is in', async () => {
    await open();
    expect(await start()).toHaveValue('2026-07-01T00:00');
    expect(await end()).toHaveValue('2026-09-01T00:00');
  });

  it('sends the instant meant, and nothing about the date left alone', async () => {
    await open();
    fireEvent.change(await end(), { target: { value: '2026-12-24T18:30' } });
    const body = await saved();
    expect(body['validUntil']).toBe('2026-12-24T17:30:00.000Z');
    expect(body).not.toHaveProperty('validFrom');
  });

  it('an emptied field clears the stored date', async () => {
    await open();
    fireEvent.change(await start(), { target: { value: '' } });
    expect((await saved())['validFrom']).toBeNull();
  });

  it.each(['2026-06-01T00:00', '2026-07-01T00:00'])('refuses an end at %s at the field', async (value) => {
    await open();
    const field = await end();
    fireEvent.change(field, { target: { value } });
    save();
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(expect.stringContaining(TEXT['edit.validity.endsBeforeStart']!));
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('refuses half a date, which the browser reports as an empty field', async () => {
    await open();
    const field = await start();
    Object.defineProperty(field, 'validity', { configurable: true, value: { badInput: true } });
    save();
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAccessibleDescription(expect.stringContaining(TEXT['edit.validity.unfinished']!));
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('without the zone it shows no date, and a save leaves the dates alone', async () => {
    await open({}, { 'time-zone': () => Promise.reject(new Error('network')) });
    await screen.findByText(TEXT['edit.validity.zoneFailed']!);
    fireEvent.change(screen.getByLabelText(CORE['promotions.field.description']!), { target: { value: 'New' } });
    const body = await saved();
    expect(body).not.toHaveProperty('validFrom');
    expect(body).not.toHaveProperty('validUntil');
  });

  it('asks for the zone again on Retry', async () => {
    const zone = vi.fn(() => Promise.reject<unknown>(new Error('network')));
    await open({}, { 'time-zone': zone });
    const notice = (await screen.findByText(TEXT['edit.validity.zoneFailed']!)).parentElement!;
    zone.mockImplementation(LOOKUPS['time-zone']!);
    fireEvent.click(within(notice).getByRole('button', { name: CORE['common.action.retry']! }));
    expect(await start()).toHaveValue('2026-07-01T00:00');
  });
});

describe('the minimum cart value', () => {
  it('shows it, and a cleared field removes it', async () => {
    await open();
    const field = screen.getByLabelText(TEXT['edit.restrictions.minCart']!);
    expect(field).toHaveValue('250');
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.blur(field);
    expect((await saved())['minCartSubtotal']).toBeNull();
  });

  it('sends a new one as a number', async () => {
    await open();
    const field = screen.getByLabelText(TEXT['edit.restrictions.minCart']!);
    fireEvent.change(field, { target: { value: '99.50' } });
    fireEvent.blur(field);
    expect((await saved())['minCartSubtotal']).toBe(99.5);
  });
});

describe('the limits', () => {
  it('names every one of them, and shows no id', async () => {
    await open(EVERY_LIMIT);
    const list = older();
    await within(list).findByText('Chairs');
    expect(within(list).getAllByText(/Oak chair/)).toHaveLength(2);
    expect(list).toHaveTextContent(say('edit.restrictions.unavailableCount', { count: 1 }));
    expect(list).toHaveTextContent('red, blue');
    expect(screen.getByLabelText(TEXT['edit.restrictions.organization']!)).toHaveValue('Acme');
    expect(screen.getByLabelText(TEXT['edit.restrictions.customerGroup']!)).toHaveValue('VIP');
    for (const id of [ORG, GROUP, PRODUCT, GONE, CATEGORY]) expect(document.body).not.toHaveTextContent(id);
  });

  it.each([
    ['the older discount', {}, null],
    ['an action', ACTION, 'action'],
    ['free delivery', { kind: 'free_delivery', value: 0 }, 'freeDelivery'],
  ])('says which ones are ignored by %s', async (_name, over, ignoredBy) => {
    await open({ ...EVERY_LIMIT, ...over });
    const marks = within(older()).queryAllByText(TEXT['edit.restrictions.ignored']!);
    expect(marks).toHaveLength(ignoredBy === null ? 0 : 4);
    for (const by of ['action', 'freeDelivery']) {
      const note = TEXT[`edit.restrictions.ignoredBy.${by}`]!;
      if (by === ignoredBy) expect(older()).toHaveTextContent(note);
      else expect(older()).not.toHaveTextContent(note);
    }
  });

  it('a save that touches none of them sends none of them', async () => {
    await open(EVERY_LIMIT);
    fireEvent.change(screen.getByLabelText(CORE['promotions.field.description']!), { target: { value: 'New' } });
    const body = await saved();
    for (const field of Object.keys(EVERY_LIMIT)) expect(body).not.toHaveProperty(field);
  });

  it('removes one, keeps the others and moves the focus on', async () => {
    await open(EVERY_LIMIT);
    await within(older()).findByText('Chairs');
    const buttons = (): HTMLElement[] => within(older()).getAllByRole('button');
    expect(buttons()[0]).toHaveAccessibleName(say('edit.restrictions.removeNamed', { limit: 'Product: Oak chair' }));
    fireEvent.click(buttons()[2]!);
    expect(buttons()).toHaveLength(3);
    expect(buttons()[2]).toHaveFocus();
    const body = await saved();
    expect(body['criteria']).toEqual([EVERY_LIMIT.criteria[1]]);
    expect(body).not.toHaveProperty('productId');
  });

  it('the last one removed leaves the focus on the list, which says what a save will do', async () => {
    await open({ productId: PRODUCT });
    fireEvent.click(within(older()).getByRole('button'));
    expect(older()).toHaveFocus();
    expect(older()).toHaveTextContent(TEXT['edit.restrictions.olderRemoved']!);
    expect((await saved())['productId']).toBeNull();
  });

  it('removes the organization with its picker', async () => {
    await open(EVERY_LIMIT);
    const picker = screen.getByLabelText(TEXT['edit.restrictions.organization']!);
    await waitFor(() => expect(picker).toHaveValue('Acme'));
    await userEvent.click(within(picker.parentElement!).getByRole('button', { name: CORE['common.combobox.clearSelection']! }));
    const body = await saved();
    expect(body['organizationId']).toBeNull();
    expect(body).not.toHaveProperty('customerGroupId');
  });

  it('shows an organization and a group it has no name for as unavailable, and a save keeps them', async () => {
    await open(EVERY_LIMIT, {
      'rule-targets/organizations': () => items([]),
      'rule-targets/customer-groups': () => items([]),
    });
    for (const field of ['organization', 'customerGroup']) {
      const picker = screen.getByLabelText(TEXT[`edit.restrictions.${field}`]!);
      await waitFor(() => expect(picker).toHaveValue(TEXT['edit.restrictions.unavailable']!));
      expect(picker).toHaveAccessibleDescription(
        TEXT[field === 'organization' ? 'edit.restrictions.organizationFixed' : 'edit.restrictions.unavailableHint']!,
      );
    }
    fireEvent.change(screen.getByLabelText(CORE['promotions.field.description']!), { target: { value: 'New' } });
    const body = await saved();
    expect(body).not.toHaveProperty('organizationId');
    expect(body).not.toHaveProperty('customerGroupId');
  });

  it.each([
    ['it has no name for', () => items([])],
    ['whose name could not be read', () => Promise.reject(new Error('network'))],
  ])('keeps an organization %s from being changed', async (_what, organizations) => {
    await open(
      { ...EVERY_LIMIT, criteria: [{ type: 'organization', organizationIds: [ORG] }, EVERY_LIMIT.criteria[1]] },
      { 'rule-targets/organizations': organizations },
    );
    const picker = screen.getByLabelText(TEXT['edit.restrictions.organization']!);
    await waitFor(() => expect(picker).not.toHaveValue(TEXT['edit.restrictions.loading']!));
    expect(picker).toBeDisabled();
    expect(within(picker.parentElement!).queryByRole('button', { name: CORE['common.combobox.clearSelection']! })).toBeNull();
    // The product, the category and the attribute can go; the organizations of the older limit cannot.
    const buttons = within(older()).getAllByRole('button');
    expect(buttons).toHaveLength(3);
    for (const button of buttons) expect(button).not.toHaveAccessibleName(expect.stringContaining(TEXT['edit.restrictions.organizations']!));
  });

  it('does not call a product deleted when its name could not be read', async () => {
    await open({ productId: PRODUCT }, { 'rule-targets/products': () => Promise.reject(new Error('network')) });
    expect(await screen.findByText(TEXT['edit.restrictions.namesFailed']!)).toBeInTheDocument();
    expect(older()).toHaveTextContent(say('edit.restrictions.notLoaded', { count: 1 }));
    expect(older()).not.toHaveTextContent('deleted');
  });

  it('offers no change to an administrator who may only read', async () => {
    await open(EVERY_LIMIT, {}, ['promotions:read']);
    await within(older()).findByText('Chairs');
    expect(within(older()).queryByRole('button')).toBeNull();
    expect(screen.getByLabelText(TEXT['edit.restrictions.organization']!)).toBeDisabled();
    expect(await start()).toBeDisabled();
  });
});
