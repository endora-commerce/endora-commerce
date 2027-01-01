import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';

/** Issue #3938 — the note of an anonymized customer is shown after a reason, and only to who may read it. */
const postSpy = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { post: (...args: unknown[]) => postSpy(...args) } };
});

const { KeptCustomerNote } = await import('../../../../packages/modules/orders/src/admin/components/KeptCustomerNote');

const BUNDLE = passthroughBundle('orders', [
  'keptNote.putAway', 'keptNote.recorded', 'keptNote.noPermission', 'keptNote.reason.label', 'keptNote.reason.choose',
  'keptNote.reason.required', 'keptNote.reason.customerRequest', 'keptNote.reason.complaint',
  'keptNote.reason.authorityRequest', 'keptNote.reason.legalClaim', 'keptNote.show', 'keptNote.error',
]);
const show = (permissions: string[]) =>
  renderWithI18n(
    withSession(<KeptCustomerNote orderId="o1" putAwayAt="2027-02-01T10:00:00Z" />, { session: adminSession({ permissions }) }),
    BUNDLE,
  );

describe('KeptCustomerNote', () => {
  beforeEach(() => {
    postSpy.mockReset();
  });

  it('asks for a reason before it reads, then shows the note', async () => {
    postSpy.mockResolvedValue({ data: { customerNote: 'Ring twice' } });
    show(['orders:read', 'order_customer_notes:read']);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'keptNote.show' }));
    expect(screen.getByText('keptNote.reason.required')).toBeTruthy();
    expect(postSpy).not.toHaveBeenCalled();

    await user.selectOptions(screen.getByRole('combobox'), 'complaint');
    await user.click(screen.getByRole('button', { name: 'keptNote.show' }));
    expect(await screen.findByText('Ring twice')).toBeTruthy();
    expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/kept-customer-note/read', { reason: 'complaint' });
  });

  it('says when the reading failed', async () => {
    postSpy.mockRejectedValue(new Error('network'));
    show(['order_customer_notes:read']);
    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole('combobox'), 'complaint');
    await user.click(screen.getByRole('button', { name: 'keptNote.show' }));
    expect((await screen.findByRole('alert')).textContent).toContain('keptNote.error');
  });

  it('offers nothing without the permission, and says so', () => {
    show(['orders:read']);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/keptNote\.noPermission/)).toBeTruthy();
  });
});
