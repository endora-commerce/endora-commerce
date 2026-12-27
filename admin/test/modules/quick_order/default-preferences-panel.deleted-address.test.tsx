import { useState, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { SaveSessionProvider, useSaveSession } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #1294 — an address deleted on the same page leaves the ordering
 * defaults: the server refuses a write that names it, `403 ADDRESS_NOT_OWNED`,
 * and the operator saving another field never touched it.
 */

const getSpy = vi.fn();
const putSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      put: (...args: unknown[]) => putSpy(...args),
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { DefaultPreferencesPanel } = await import(
  '../../../../packages/modules/quick_order/src/admin/components/DefaultPreferencesPanel'
);

const ORG = '00000000-0000-4000-8000-0000000000a1';
const PAYMENT = '00000000-0000-4000-8000-0000000000e1';
const KEPT = '00000000-0000-4000-8000-0000000000d1';
const GONE = '00000000-0000-4000-8000-0000000000d2';
const NOTE = 'defaultPreferences.addressDeleted';
const BILLING = 'defaultPreferences.billingAddress';
const SHIPPING = 'defaultPreferences.shippingAddress';

const address = (id: string, kind: 'billing' | 'delivery') => ({
  id,
  kind,
  recipientName: id === KEPT ? 'Kept' : 'Gone',
  street: 'Prosta 1',
  city: 'Warszawa',
  postalCode: '00-001',
});

let book: Array<ReturnType<typeof address>>;
let stored: Record<string, string | null>;

function Host(): ReactNode {
  const session = useSaveSession();
  const [revision, setRevision] = useState(0);
  return (
    <>
      <output>{session.dirtyCount}</output>
      <button onClick={(): void => setRevision((r) => r + 1)}>address book changed</button>
      <button onClick={(): void => void session.run(null)}>save page</button>
      <DefaultPreferencesPanel scope="organization" scopeId={ORG} saveSession={session.handle} addressesRevision={revision} />
    </>
  );
}

async function open(): Promise<void> {
  renderWithI18n(
    withSession(
      <SaveSessionProvider resetKey={ORG} hostModule="organizations">
        <Host />
      </SaveSessionProvider>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['organizations', 'quick_order'] }) },
    ),
    { ...passthroughBundle('core', ['defaultPreferences.paymentMethod', BILLING, SHIPPING]), ...passthroughBundle('quick_order', [NOTE]) },
  );
  await screen.findByLabelText(BILLING);
}

const dirty = (): string | null => document.querySelector('output')!.textContent;
const pick = (label: string, value: string): boolean => fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function deleteGone(): Promise<void> {
  book = book.filter((row) => row.id !== GONE);
  fireEvent.click(screen.getByText('address book changed'));
  await waitFor(() => expect(screen.queryByRole('option', { name: /Gone/ })).toBeNull());
}

beforeEach(() => {
  book = [address(KEPT, 'delivery'), address(GONE, 'billing')];
  stored = {
    defaultPaymentMethodId: null,
    defaultDeliveryMethodId: null,
    defaultBillingAddressId: null,
    defaultShippingAddressId: null,
  };
  getSpy.mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith('/api/v1/admin/quick-order/preferences')) return { data: stored };
    if (url.includes('/addresses')) return { data: book };
    if (url.startsWith('/api/v1/admin/payment-methods')) return { data: [{ id: PAYMENT, code: 'transfer', name: { en: 'Transfer' } }] };
    if (url.startsWith('/api/v1/admin/delivery-methods')) return { data: [] };
    throw new Error(`unexpected url ${url}`);
  });
  putSpy.mockReset().mockResolvedValue({});
});

describe('DefaultPreferencesPanel — an address deleted on the page', () => {
  it('empties the field of a stored address and says so there; a Save of another field does not send it', async () => {
    stored.defaultBillingAddressId = GONE;
    stored.defaultShippingAddressId = KEPT;
    await open();
    expect(screen.getByLabelText(BILLING)).toHaveValue(GONE);
    expect(screen.queryByText(NOTE)).toBeNull();

    await deleteGone();
    expect(screen.getByLabelText(BILLING)).toHaveValue('');
    expect(screen.getByLabelText(BILLING)).toHaveAccessibleDescription(NOTE);
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    expect(screen.getByLabelText(SHIPPING)).toHaveValue(KEPT);
    // Nothing the operator did: the page has no unsaved change for it.
    expect(dirty()).toBe('0');

    pick('defaultPreferences.paymentMethod', PAYMENT);
    expect(dirty()).toBe('1');
    await act(async () => void fireEvent.click(screen.getByText('save page')));
    expect(putSpy).toHaveBeenCalledWith('/api/v1/admin/quick-order/preferences', {
      scope: 'organization',
      scopeId: ORG,
      defaultPaymentMethodId: PAYMENT,
      defaultDeliveryMethodId: null,
      defaultBillingAddressId: null,
      defaultShippingAddressId: KEPT,
    });
    await waitFor(() => expect(screen.queryByText(NOTE)).toBeNull());
    expect(dirty()).toBe('0');
  });

  it('drops a staged address that was deleted before the Save, and keeps the other staged values', async () => {
    await open();
    pick(BILLING, GONE);
    pick(SHIPPING, KEPT);
    expect(dirty()).toBe('2');
    await deleteGone();
    expect(screen.getByLabelText(BILLING)).toHaveValue('');
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    await waitFor(() => expect(dirty()).toBe('1'));
    expect(screen.getByLabelText(SHIPPING)).toHaveValue(KEPT);
  });
});
