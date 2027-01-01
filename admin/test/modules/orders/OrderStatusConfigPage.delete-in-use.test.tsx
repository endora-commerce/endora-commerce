import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { installOffsetParentShim } from '../../helpers/layout-shim';

/**
 * Issue #3976, PR 2 — a status a payment or delivery method moves orders to is
 * refused deletion (`409 ORDER_STATUS_IN_USE`, `details.code` `methods`). The
 * screen shows the backend's sentence and, under it, the methods that name the
 * status, each by its name in the admin's language and the field that names it.
 */

installOffsetParentShim();

const getSpy = vi.fn();
const deleteSpy = vi.fn();

// A real canvas is not there in jsdom; see `OrderStatusConfigPage.delete-dialog.test.tsx`.
vi.mock('echarts', () => {
  const chart = {
    setOption: (): void => {},
    resize: (): void => {},
    dispose: (): void => {},
    on: (): void => {},
    off: (): void => {},
    dispatchAction: (): void => {},
  };
  return { init: () => chart, default: { init: () => chart } };
});

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: (...args: unknown[]) => deleteSpy(...args),
    },
  };
});

const { OrderStatusConfigPage } = await import('../../../../packages/modules/orders/src/admin/pages/OrderStatusConfigPage');

const GRAPH = {
  statuses: [
    { code: 'new', name: { en: 'New' }, isInitial: true, isTerminal: false, isSystem: true, weight: 10, inUseCount: 0 },
    { code: 'packed', name: { en: 'Packed' }, isInitial: false, isTerminal: false, isSystem: false, weight: 20, inUseCount: 0 },
  ],
  transitions: [{ fromStatusCode: 'new', toStatusCode: 'packed', isSystem: false }],
};

const SENTENCE = 'Status packed jest ustawiony w metodach płatności lub dostawy (transfer, courier). Wybierz w nich inny status, zanim go usuniesz.';

const BUNDLE = {
  orders: {
    'statusConfig.inUse.references': 'Metody, które ustawiają ten status',
    'statusConfig.inUse.payment_method.statusOnSuccess': 'Metoda płatności {name} ({code}) — płatność udana',
    'statusConfig.inUse.delivery_method.statusOnFailure': 'Metoda dostawy {name} ({code}) — nieudana wysyłka',
    'statusConfig.inUse.other': '{name} ({code}) — {field}',
  },
};

function inUse(references: unknown[]): ApiError {
  return new ApiError(409, {
    error: {
      code: 'ORDER_STATUS_IN_USE',
      message: SENTENCE,
      details: {
        code: 'methods',
        statusCode: 'packed',
        methodCount: references.length,
        methodCodes: 'transfer, courier',
        references,
      },
    },
  } as ConstructorParameters<typeof ApiError>[1]);
}

beforeEach(() => {
  getSpy.mockReset();
  deleteSpy.mockReset();
  getSpy.mockResolvedValue({ data: GRAPH });
});

async function deletePacked(): Promise<void> {
  const user = userEvent.setup();
  renderWithI18n(
    <MemoryRouter>
      <OrderStatusConfigPage />
    </MemoryRouter>,
    BUNDLE,
    { language: 'pl' },
  );
  await waitFor(() => expect(screen.getAllByText('packed').length).toBeGreaterThan(0));
  const row = screen
    .getAllByRole('row')
    .find((r) => within(r).queryAllByText('packed').length > 0 && within(r).queryAllByRole('button').length > 0);
  const buttons = within(row as HTMLElement).getAllByRole('button');
  await user.click(buttons[buttons.length - 1] as HTMLElement);
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /common\.action\.delete/ }));
}

describe('OrderStatusConfigPage — a status methods name (issue #3976)', () => {
  it('shows the sentence and lists the methods naming the status', async () => {
    deleteSpy.mockRejectedValue(
      inUse([
        {
          moduleId: 'payment_methods',
          recordType: 'payment_method',
          id: 'p1',
          code: 'transfer',
          name: { en: 'Bank transfer', pl: 'Przelew' },
          field: 'statusOnSuccess',
        },
        {
          moduleId: 'delivery_methods',
          recordType: 'delivery_method',
          id: 'd1',
          code: 'courier',
          name: { en: 'Courier' },
          field: 'statusOnFailure',
        },
        { moduleId: 'acme', recordType: 'acme_rule', id: 'a1', code: 'rule', name: { en: 'Rule' }, field: 'target' },
      ]),
    );

    await deletePacked();

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(SENTENCE)).toBeInTheDocument();
    const list = within(alert).getByRole('list', { name: 'Metody, które ustawiają ten status' });
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Metoda płatności Przelew (transfer) — płatność udana',
      'Metoda dostawy Courier (courier) — nieudana wysyłka',
      'Rule (rule) — target',
    ]);
  });

  it('shows only the sentence for orders in the status', async () => {
    deleteSpy.mockRejectedValue(
      new ApiError(409, {
        error: {
          code: 'ORDER_STATUS_IN_USE',
          message: 'Zamówienia w statusie packed: 2.',
          details: { statusCode: 'packed', orderCount: 2 },
        },
      } as ConstructorParameters<typeof ApiError>[1]),
    );

    await deletePacked();

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Zamówienia w statusie packed: 2.')).toBeInTheDocument();
    expect(within(alert).queryByRole('list')).toBeNull();
  });
});
