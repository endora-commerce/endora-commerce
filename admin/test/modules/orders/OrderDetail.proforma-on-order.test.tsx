import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { shippedModuleBundle } from '../../helpers/core-bundle';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/** Issue #3448 — the order page says why the shop issued no proforma by itself. */
const getSpy = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { get: (...args: unknown[]) => getSpy(...args) } };
});

const { ProformaOnOrderNotice } = await import('../../../../packages/modules/orders/src/admin/components/ProformaOnOrderNotice');

function renderNotice(opts: { awaitingProforma?: boolean; permissions?: string[]; present?: string[] } = {}): void {
  renderWithI18n(
    withSession(<ProformaOnOrderNotice orderId="o1" awaitingProforma={opts.awaitingProforma ?? true} />, {
      session: adminSession({ permissions: opts.permissions ?? ['*'] }),
      presence: modulePresence({ present: opts.present ?? ['orders', 'invoices'] }),
    }),
    shippedModuleBundle('orders', 'en'),
  );
}

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockResolvedValue({ data: { missing: ['tax_id', 'bank_account'] } });
});

describe('OrderDetail — the shop issued no proforma by itself (#3448)', () => {
  it('names what is missing', async () => {
    renderNotice();
    expect(
      await screen.findByText(/because it lacks: the seller's VAT number, the seller's bank account\. Fill it in/),
    ).toBeInTheDocument();
    expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/proforma-on-order');
  });

  it('shows nothing when nothing is missing', async () => {
    getSpy.mockResolvedValue({ data: null });
    renderNotice();
    await waitFor(() => expect(getSpy).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['the order has its proforma', { awaitingProforma: false }],
    ['invoices are off', { present: ['orders'] }],
    ['the reader may not read invoices', { permissions: ['orders:read'] }],
  ])('asks nothing when %s', (_label, opts) => {
    renderNotice(opts);
    expect(getSpy).not.toHaveBeenCalled();
  });
});
