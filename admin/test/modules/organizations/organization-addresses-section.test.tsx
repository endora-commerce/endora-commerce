import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { AdminOrganizationAddress } from '@endora-commerce/contracts';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { answerConfirm } from '../../helpers/confirm-dialog';

/**
 * Issue #1294 — the Organization's address book on its detail page: what is listed, what each
 * write sends, and what the operator is told when a write is refused or takes a default away.
 */
const api = { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn(), put: vi.fn() };
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: Object.fromEntries(Object.keys(api).map((m) => [m, (...args: unknown[]) => api[m as keyof typeof api](...args)])),
  };
});
const { OrganizationAddressesSection } = await import(
  '../../../../packages/modules/organizations/src/admin/components/OrganizationAddressesSection'
);
const { ApiError } = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const OWN = read('../packages/modules/organizations/i18n/en.json');
const bundle = { core: read('../packages/modules/_i18n/i18n/en.json'), organizations: OWN };
const own = (key: string, vars: Record<string, string> = {}): string => {
  const value = OWN[key];
  if (value === undefined) throw new Error(`missing organizations key ${key}`);
  return Object.entries(vars).reduce((text, [name, v]) => text.replace(`{${name}}`, v), value);
};

const ORG = '00000000-0000-4000-8000-0000000000a1';
const BASE = `/api/v1/admin/organizations/${ORG}/addresses`;
const V1 = '2026-05-01T09:00:00.000Z';
const V2 = '2026-05-01T09:05:00.000Z';
const address = (n: number, over: Partial<AdminOrganizationAddress> = {}): AdminOrganizationAddress => ({
  id: `00000000-0000-4000-8000-0000000000b${n}`,
  organizationId: ORG,
  kind: 'delivery',
  recipientName: `Warehouse ${n}`,
  street: `Long Street ${n}`,
  city: 'Gdańsk',
  postalCode: '80-001',
  country: 'PL',
  phone: '+48111222333',
  isDefault: false,
  updatedAt: V1,
  ...over,
});
const line = (a: AdminOrganizationAddress): string => `${a.recipientName}, ${a.street}, ${a.postalCode} ${a.city}`;

let book: AdminOrganizationAddress[];
const onChanged = vi.fn();
const onDirtyChange = vi.fn();
const refusal = (status: number, code: string, message: string, details?: unknown): Error =>
  new ApiError(status, { error: { code, message, requestId: 'r', ...(details ? { details } : {}) } } as never);

function show(canManage = true): void {
  renderWithI18n(
    <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
      <OrganizationAddressesSection
        organizationId={ORG}
        defaultCountry="PL"
        canManage={canManage}
        onChanged={onChanged}
        onDirtyChange={onDirtyChange}
      />
    </AppLanguageContext.Provider>,
    bundle,
  );
}
const press = (name: string, within_: HTMLElement = document.body): void =>
  void fireEvent.click(within(within_).getByRole('button', { name }));
const input = (dialog: HTMLElement, key: string): HTMLInputElement =>
  within(dialog).getByLabelText(new RegExp(`^${own(`addresses.field.${key}`)}( \\*)?$`)) as HTMLInputElement;
const type = (dialog: HTMLElement, key: string, value: string): void =>
  void fireEvent.change(input(dialog, key), { target: { value } });
async function openEdit(a: AdminOrganizationAddress): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: own('addresses.row.edit', { address: line(a) }) }));
  return screen.findByRole('dialog', { name: own('addresses.dialog.edit') });
}

beforeEach(() => {
  for (const spy of [...Object.values(api), onChanged, onDirtyChange]) spy.mockReset();
  book = [address(1, { isDefault: true }), address(2), address(3, { kind: 'billing' })];
  api.get.mockImplementation((path: string) =>
    Promise.resolve({ data: path === BASE ? book : { countries: [{ code: 'PL', label: 'Poland' }] } }),
  );
  for (const write of [api.post, api.patch, api.delete]) write.mockResolvedValue({ data: {} });
});

describe('the list', () => {
  it('groups the addresses by kind and marks the default', async () => {
    show();
    const delivery = await screen.findByRole('region', { name: own('addresses.kind.delivery.plural') });
    expect(within(delivery).getAllByRole('listitem')).toHaveLength(2);
    expect(within(delivery).getAllByText(own('addresses.default'))).toHaveLength(1);
    const billing = screen.getByRole('region', { name: own('addresses.kind.billing.plural') });
    expect(within(billing).getAllByRole('listitem')).toHaveLength(1);
  });

  it('offers no write without customers:manage', async () => {
    show(false);
    await screen.findByText('Long Street 1');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('says a failed read and reads again on request', async () => {
    api.get.mockRejectedValueOnce(new Error('down'));
    show();
    await screen.findByText(own('addresses.error.load'));
    expect(screen.queryByText(own('addresses.empty.title'))).toBeNull();
    press(own('addresses.retry'));
    await screen.findByText('Long Street 1');
    expect(screen.queryByText(own('addresses.error.load'))).toBeNull();
  });
});

describe('adding', () => {
  it('names every missing field, sends nothing, and focuses the first one', async () => {
    show();
    await screen.findByText('Long Street 1');
    press(own('addresses.add'));
    const dialog = await screen.findByRole('dialog', { name: own('addresses.dialog.add') });
    press(own('addresses.add'), dialog);
    for (const key of ['recipientName', 'street', 'postalCode', 'city']) {
      expect(within(dialog).getByText(own(`addresses.required.${key}`))).toBeTruthy();
    }
    expect(api.post).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(input(dialog, 'recipientName')));
  });

  it('sends the address without an empty phone, reads the list again and tells the page', async () => {
    show();
    await screen.findByText('Long Street 1');
    press(own('addresses.add'));
    const dialog = await screen.findByRole('dialog', { name: own('addresses.dialog.add') });
    type(dialog, 'recipientName', ' Shop ');
    type(dialog, 'street', 'Short 1');
    type(dialog, 'postalCode', '00-001');
    type(dialog, 'city', 'Warszawa');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: own('addresses.setDefault.delivery') }));
    press(own('addresses.add'), dialog);
    await screen.findByText(own('addresses.added'));
    expect(api.post).toHaveBeenCalledWith(BASE, {
      kind: 'delivery',
      recipientName: 'Shop',
      street: 'Short 1',
      postalCode: '00-001',
      city: 'Warszawa',
      country: 'PL',
      isDefault: true,
    });
    expect(api.get.mock.calls.filter(([path]) => path === BASE)).toHaveLength(2);
    expect(onChanged).toHaveBeenCalledTimes(1);
    // The dialog reports it from an effect, which can run after the message is on the screen.
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
  });
});

describe('editing', () => {
  it('sends only what changed, with the version it was read at', async () => {
    show();
    const dialog = await openEdit(book[1]!);
    type(dialog, 'city', 'Sopot');
    type(dialog, 'phone', '');
    press('Save', dialog);
    await screen.findByText(own('addresses.saved'));
    expect(api.patch).toHaveBeenCalledWith(`${BASE}/${book[1]!.id}`, { city: 'Sopot', phone: null, expectedUpdatedAt: V1 });
  });

  it('does not offer to switch the default off', async () => {
    show();
    const dialog = await openEdit(book[0]!);
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    expect(within(dialog).getByText(own('addresses.isDefault.delivery'))).toBeTruthy();
  });

  it('on a version conflict shows the current values, says so, and saves over the new version', async () => {
    show();
    const dialog = await openEdit(book[1]!);
    type(dialog, 'city', 'Sopot');
    api.patch.mockRejectedValueOnce(refusal(409, 'VERSION_CONFLICT', 'The address was changed since it was read.'));
    book = [book[0]!, address(2, { street: 'Elsewhere 9', updatedAt: V2 }), book[2]!];
    press('Save', dialog);
    await within(dialog).findByText(own('addresses.conflict'));
    await waitFor(() => expect(input(dialog, 'street').value).toBe('Elsewhere 9'));
    expect(input(dialog, 'city').value).toBe('Gdańsk');
    type(dialog, 'city', 'Gdynia');
    press('Save', dialog);
    await screen.findByText(own('addresses.saved'));
    expect(api.patch).toHaveBeenLastCalledWith(`${BASE}/${book[1]!.id}`, { city: 'Gdynia', expectedUpdatedAt: V2 });
  });

  it('says a refused country at the country and keeps what was typed', async () => {
    show();
    const dialog = await openEdit(book[1]!);
    type(dialog, 'city', 'Sopot');
    api.patch.mockRejectedValueOnce(
      refusal(409, 'DICTIONARY_ENTRY_INACTIVE', 'This country is switched off.', [{ path: 'country', issue: 'DICTIONARY_ENTRY_INACTIVE' }]),
    );
    press('Save', dialog);
    await within(dialog).findByText('This country is switched off.');
    expect(input(dialog, 'city').value).toBe('Sopot');
  });
});

describe('the default and removing', () => {
  it('makes an address the default with that one field', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: own('addresses.row.makeDefault', { address: line(book[1]!) }) }));
    await screen.findByText(own('addresses.madeDefault.delivery'));
    expect(api.patch).toHaveBeenCalledWith(`${BASE}/${book[1]!.id}`, { isDefault: true });
  });

  it('asks before removing the default and says that none replaces it', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: own('addresses.row.remove', { address: line(book[0]!) }) }));
    const dialog = await screen.findByRole('dialog', { name: own('addresses.remove.title') });
    expect(within(dialog).getByText(own('addresses.remove.default.delivery'))).toBeTruthy();
    expect(within(dialog).getByText(line(book[0]!))).toBeTruthy();
    expect(api.delete).not.toHaveBeenCalled();
    await answerConfirm(true);
    await screen.findByText(own('addresses.removed'));
    expect(api.delete).toHaveBeenCalledWith(`${BASE}/${book[0]!.id}`);
  });

  it('says nothing about defaults for another address, and Cancel removes nothing', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: own('addresses.row.remove', { address: line(book[1]!) }) }));
    const dialog = await answerConfirm(false);
    expect(dialog.textContent).not.toContain(own('addresses.remove.default.delivery'));
    expect(api.delete).not.toHaveBeenCalled();
  });
});
