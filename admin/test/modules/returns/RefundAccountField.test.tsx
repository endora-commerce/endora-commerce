import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RefundAccountView } from '@endora-commerce/contracts';
import en from '../../../../packages/modules/returns/i18n/en.json';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/** Issue #905 — the account a consumer's refund goes to, and their consent to a transfer. */
const getSpy = vi.fn();
const putSpy = vi.fn();
const deleteSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: {
    get: (...args: unknown[]) => getSpy(...args),
    put: (...args: unknown[]) => putSpy(...args),
    delete: (...args: unknown[]) => deleteSpy(...args),
  },
}));

const { RefundAccountField } = await import('../../../../packages/modules/returns/src/admin/components/RefundAccountField');

const URL = '/api/v1/admin/returns/r1/refund-account';
const BUNDLE = { returns: en };
const ON_RECORD: RefundAccountView = {
  accountNumberMasked: 'PL •••• 2874',
  accountNumberRejected: false,
  consent: { at: '2026-11-03T09:00:00.000Z', source: 'operator_recorded', note: 'Ticket #123', byAdminUserId: null },
};

function show(
  opts: {
    account?: RefundAccountView | null;
    closed?: boolean;
    settled?: boolean;
    permissions?: string[];
    erased?: boolean;
    refundPayout?: { paidOutAt: string | null };
    writable?: boolean;
  } = {},
): { onChanged: ReturnType<typeof vi.fn>; outerSubmit: ReturnType<typeof vi.fn> } {
  const onChanged = vi.fn(async () => undefined);
  const outerSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
  renderWithI18n(
    withSession(
      <form onSubmit={outerSubmit}>
        <RefundAccountField
          rc={{
            id: 'r1',
            submittedAt: '2026-11-01T10:00:00Z',
            refundAccount: opts.account ?? null,
            resolutionType: opts.settled ? 'refund' : null,
            personalDataErasedAt: opts.erased ? '2026-11-20T10:00:00Z' : null,
            refundPayout: (opts.refundPayout ?? null) as never,
            refundAccountWritable: opts.writable ?? true,
            timeZone: 'Europe/Warsaw',
          }}
          closed={opts.closed ?? false}
          onChanged={onChanged}
        />
      </form>,
      {
        session: adminSession({ permissions: opts.permissions ?? ['returns:read', 'returns:write'] }),
        presence: modulePresence({ present: ['returns'] }),
      },
    ),
    BUNDLE,
  );
  return { onChanged, outerSubmit };
}

const button = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  for (const spy of [getSpy, putSpy, deleteSpy]) spy.mockReset().mockResolvedValue({ data: {} });
});

describe('RefundAccountField', () => {
  it('shows the number masked and reads the whole one only when asked', async () => {
    getSpy.mockResolvedValue({ data: { accountNumber: 'PL61109010140000071219812874' } });
    show({ account: ON_RECORD });
    expect(screen.getByText('PL •••• 2874')).toBeInTheDocument();
    expect(screen.getByText('Ticket #123')).toBeInTheDocument();
    expect(getSpy).not.toHaveBeenCalled();
    await userEvent.click(button('Show the whole number'));
    expect(await screen.findByText('PL61 1090 1014 0000 0712 1981 2874')).toBeInTheDocument();
    await userEvent.click(button('Hide the number'));
    expect(screen.getByText('PL •••• 2874')).toBeInTheDocument();
  });

  it('offers a reader nothing to press', () => {
    show({ account: ON_RECORD, permissions: ['returns:read'] });
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it.each([
    ['takes no number on a case that ended without a refund', false, 0],
    ['still takes one on a settled refund, which may wait for its transfer', true, 1],
  ])('%s', (_what, settled, buttons) => {
    show({ closed: true, settled });
    expect(screen.queryAllByRole('button')).toHaveLength(buttons);
  });

  // Issue #905 — a number only while a refund is owed or can still be, as the case says (`refundAccountWritable`).
  it('offers no number on a case with no refund owed, and still lets the one on record be deleted', () => {
    show({ account: ON_RECORD, closed: true, settled: true, writable: false });
    expect(screen.queryByRole('button', { name: 'Change the account number' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record an account number' })).toBeNull();
    expect(screen.getByRole('button', { name: en['refundAccount.clear'] })).toBeInTheDocument();
  });

  it('offers no number on an open case where nothing is owed', () => {
    show({ writable: false });
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it.each([
    ['an open case', {}],
    ['a payout still to be made', { closed: true, settled: true, refundPayout: { paidOutAt: null } }],
    ['a payout made', { closed: true, settled: true, refundPayout: { paidOutAt: '2026-11-21T10:00:00Z' } }],
    ['no payout', { closed: true, settled: true }],
  ])('of an erased customer, takes no number: %s', (_what, over) => {
    show({ ...over, erased: true });
    expect(screen.queryByRole('button', { name: 'Record an account number' })).toBeNull();
  });

  // Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
  // until 30 days after payout).
  it.each([
    ['until 30 days after the payout', null, 'The customer deleted their account. The account number is kept until 30 days after the refund is paid out.'],
    ['until a date, in the shop’s time zone', '2026-12-31T10:00:00.000Z', /The customer deleted their account\. The account number is kept until Dec 31, 2026, 11:00.AM \(Europe\/Warsaw\)\./],
  ])('says, of an erased customer’s kept number, that it is kept %s, and offers no change', (_what, until, text) => {
    show({ account: { ...ON_RECORD, keptAfterErasure: { until } }, erased: true, settled: true });
    expect(screen.getByText(text)).toBeInTheDocument();
    // Issue #905 — the name for the transfer.
    expect(screen.getByText(en['refundAccount.keptAfterErasureName'])).toBeInTheDocument();
    expect(en['refundAccount.keptAfterErasureName']).toMatch(/on the order/);
    expect(screen.queryByRole('button', { name: 'Change the account number' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show the whole number' })).toBeInTheDocument();
  });

  it('says that a wrong number was not kept', () => {
    show({ account: { accountNumberMasked: null, accountNumberRejected: true, consent: null } });
    expect(screen.getByText(/was not kept/)).toBeInTheDocument();
  });

  it('records a number alone, and never submits the form around it', async () => {
    const { onChanged, outerSubmit } = show();
    await userEvent.click(button('Record an account number'));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('checkbox')).not.toBeChecked();
    await userEvent.type(dialog.getByLabelText('Account number'), '61 1090 1014 0000 0712 1981 2874{Enter}');
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(putSpy).toHaveBeenCalledWith(URL, { accountNumber: '61 1090 1014 0000 0712 1981 2874' });
    expect(outerSubmit).not.toHaveBeenCalled();
    expect(await screen.findByText('Account number saved.')).toBeInTheDocument();
  });

  it('says what is wrong beside the field and moves the focus to it', async () => {
    show();
    await userEvent.click(button('Record an account number'));
    const dialog = within(await screen.findByRole('dialog'));
    const number = dialog.getByLabelText('Account number');
    await userEvent.type(number, '4111 1111 1111 1111');
    await userEvent.click(dialog.getByRole('checkbox'));
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(number).toHaveFocus();
    expect(number).toHaveAccessibleDescription(/not a valid account number/);
    expect(dialog.getByText('Say where the consent is documented.')).toBeInTheDocument();
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('records the consent with its date and evidence', async () => {
    const { onChanged } = show();
    await userEvent.click(button('Record an account number'));
    const dialog = within(await screen.findByRole('dialog'));
    await userEvent.type(dialog.getByLabelText('Account number'), 'DE89370400440532013000');
    await userEvent.click(dialog.getByRole('checkbox'));
    await userEvent.type(dialog.getByLabelText('Evidence'), 'Phone call');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(putSpy).toHaveBeenCalledWith(URL, {
      accountNumber: 'DE89370400440532013000',
      consent: { givenAt: expect.stringMatching(/Z$/), note: 'Phone call' },
    });
  });

  it('asks before it deletes both', async () => {
    const { onChanged } = show({ account: ON_RECORD });
    await userEvent.click(button('Delete the number and the consent'));
    const dialog = within(await screen.findByRole('dialog'));
    expect(deleteSpy).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('button', { name: 'Delete the number and the consent' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(deleteSpy).toHaveBeenCalledWith(URL);
  });
});
