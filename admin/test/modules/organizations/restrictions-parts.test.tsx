import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';

/** The panel's three parts belong to three modules: one that is off, or fails, costs only its own part. */
const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: { get: (...args: unknown[]) => getSpy(...args), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const { RestrictionsPanel } = await import('../../../../packages/modules/organizations/src/admin/panels/RestrictionsPanel');

const BUNDLE = {
  'organizations.restrictions.title': 'Restrictions',
  'organizations.restrictions.paymentMethods.title': 'Payment',
  'organizations.restrictions.deliveryMethods.title': 'Delivery',
  'organizations.restrictions.warehouses.title': 'Warehouses',
};
const STORED = { paymentMethodIds: ['pm-1'], deliveryMethodIds: ['dm-1'], warehouseIds: ['w-1'] };
const PARTS = [
  { path: 'payment-methods', title: 'Payment', option: 'Transfer' },
  { path: 'delivery-methods', title: 'Delivery', option: 'Courier' },
  { path: 'warehouses', title: 'Warehouses', option: 'Main warehouse' },
];
const off = () => new ApiError(503, { error: { code: 'MODULE_DISABLED', message: 'off' } } as never);
const notInstalled = () => new ApiError(404, { error: { code: 'NOT_FOUND', message: 'no route' } } as never);
const broken = () => new ApiError(500, { error: { code: 'INTERNAL_ERROR', message: 'It broke' } } as never);

let refusals: Record<string, () => Error>;
const onChange = vi.fn();
const onLoaded = vi.fn();

function show() {
  return render(
    <TranslationProvider language="en" initialBundle={{ core: BUNDLE }} initialFallbackBundle={{}}>
      <RestrictionsPanel organizationId="o-1" value={null} onChange={onChange} onLoaded={onLoaded} reloadKey={0} />
    </TranslationProvider>,
  );
}

beforeEach(() => {
  refusals = {};
  onChange.mockReset();
  onLoaded.mockReset();
  getSpy.mockReset();
  getSpy.mockImplementation(async (path: string) => {
    if (path.endsWith('/restrictions')) return { data: { organizationId: 'o-1', ...STORED, version: 1 } };
    if (path.endsWith('/sales-channels')) return { data: { organizationId: 'o-1', assignedSalesChannelIds: ['shop'], options: [{ id: 'shop', code: 'shop', name: { en: 'Shop' }, active: true, systemDefault: false }] } };
    if (path.includes('/sales-channels/')) return { items: [{ warehouseId: 'w-1' }] };
    const part = PARTS.find((p) => path.startsWith(`/api/v1/admin/${p.path}?`))!;
    if (refusals[part.path]) throw refusals[part.path]!();
    if (part.path === 'warehouses') return { items: [{ id: 'w-1', code: 'main', name: part.option }] };
    return { data: [{ id: part.path === 'payment-methods' ? 'pm-1' : 'dm-1', code: 'x', name: { en: part.option } }] };
  });
});

describe('RestrictionsPanel — each part loads on its own', () => {
  it.each(PARTS.flatMap((p) => [[p.path, 'switched off', off] as const, [p.path, 'not installed', notInstalled] as const]))(
    'leaves out the part of %s when its module is %s, and shows the other two',
    async (path, _state, refusal) => {
      refusals = { [path]: refusal };
      show();
      for (const part of PARTS) {
        if (part.path === path) continue;
        expect(await screen.findByLabelText(part.option)).toBeChecked();
        expect(screen.getByText(part.title)).toBeInTheDocument();
      }
      expect(screen.queryByText(PARTS.find((p) => p.path === path)!.title)).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(document.querySelector('[data-warehouses-leave-nothing]')).toBeNull();
    },
  );

  it('keeps the stored list of a part left out when another list changes', async () => {
    refusals = { 'payment-methods': off };
    show();
    await userEvent.click(await screen.findByLabelText('Courier'));
    expect(onLoaded).toHaveBeenCalledWith(STORED);
    expect(onChange).toHaveBeenCalledWith({ ...STORED, deliveryMethodIds: [] });
  });

  it('says in its own place that a part could not be read', async () => {
    refusals = { warehouses: broken };
    show();
    expect(await screen.findByLabelText('Transfer')).toBeChecked();
    expect(screen.getByLabelText('Courier')).toBeChecked();
    expect(screen.getByText('Warehouses').parentElement).toHaveTextContent('It broke');
    expect(document.querySelector('[data-warehouses-leave-nothing]')).toBeNull();
  });

  it('is left out whole when all three modules are off', async () => {
    refusals = { 'payment-methods': off, 'delivery-methods': off, warehouses: off };
    show();
    expect(screen.getByText('Restrictions')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Restrictions')).toBeNull());
  });
});
