import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { installOffsetParentShim } from '../../helpers/layout-shim';

/**
 * Issue #905 — *Record inbound shipment* asks for the tracking number first, in a design-system
 * dialog: the number may be left out, and while it is the dialog says that the reimbursement
 * deadline goes on waiting for the goods. One confirmation is one shipment: the button is disabled
 * while the request runs.
 */

installOffsetParentShim();

const getSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const CASE = {
  id: 'r1',
  rmaNumber: 'RMA-1',
  kind: 'return',
  orderId: '00000000-0000-4000-8000-000000000001',
  statusCode: 'authorized',
  statusLabel: 'Authorized',
  totalRefundAmount: 0,
  currency: 'PLN',
  submittedAt: '2026-12-01T10:00:00Z',
  salesChannelId: '00000000-0000-4000-8000-000000000001',
  customerAccountId: '00000000-0000-4000-8000-000000000002',
  organizationId: '00000000-0000-4000-8000-000000000003',
  returnDeliveryMethodId: null,
  appliedReturnCost: 0,
  returnCostBearer: 'customer',
  freeReturnEligible: true,
  resolutionType: null,
  rejectionReason: null,
  consumerWithdrawal: true,
  alternativeResolutionConsent: null,
  items: [],
  comments: [],
  correctiveInvoice: null,
};

const WAITING = {
  dueAt: '2026-12-15T10:00:00Z',
  pastDue: false,
  state: 'awaiting_goods',
  receivedAt: '2026-12-01T10:00:00Z',
  receivedNote: null,
  goodsNotExpected: false,
  goodsStatement: null,
  excluded: null,
};

const OPEN = 'shipments.recordInbound';
const TITLE = 'shipments.dialog.title';
const FIELD = 'shipments.dialog.tracking';
const NOTE = 'shipments.dialog.noTracking';
const CONFIRM = 'shipments.dialog.confirm';

const BUNDLE = passthroughBundle('returns', [
  'shipments.title',
  'shipments.none',
  'shipments.recordInbound',
  'shipments.recorded',
  'shipments.dialog.title',
  'shipments.dialog.tracking',
  'shipments.dialog.trackingHint',
  'shipments.dialog.noTracking',
  'shipments.dialog.confirm',
  'shipments.dialog.cancel',
]);

let currentCase: Record<string, unknown> = CASE;

beforeEach(() => {
  currentCase = { ...CASE, reimbursement: WAITING };
  getSpy.mockReset();
  postSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: currentCase });
    if (path === '/api/v1/admin/returns/statuses') return Promise.resolve({ data: { statuses: [], transitions: [] } });
    return Promise.resolve({ data: [] });
  });
});

function renderDetail(): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/returns/r1']}>
        <Routes>
          <Route path="/returns/:id" element={<ReturnDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: ['returns:read', 'returns:write'] }), presence: modulePresence({ present: ['returns'] }) },
    ),
    BUNDLE,
  );
}

async function openDialog(): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole('button', { name: OPEN }));
  return screen.findByRole('dialog', { name: TITLE });
}

const shipmentPosts = () => postSpy.mock.calls.filter(([path]) => path === '/api/v1/admin/returns/r1/shipments');

describe('ReturnDetail — recording an inbound shipment asks for the tracking number (#905)', () => {
  it('opens a dialog with an optional tracking-number field focused, and sends nothing yet', async () => {
    renderDetail();
    const dialog = await openDialog();
    const field = within(dialog).getByRole('textbox', { name: FIELD });
    expect(field).not.toHaveAttribute('required');
    expect(field).toHaveFocus();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('says, while the field is empty, that the deadline goes on waiting for the goods', async () => {
    renderDetail();
    const dialog = await openDialog();
    expect(within(dialog).getByText(NOTE)).toBeInTheDocument();
    await userEvent.type(within(dialog).getByRole('textbox', { name: FIELD }), 'TRACK-1');
    expect(within(dialog).queryByText(NOTE)).not.toBeInTheDocument();
    await userEvent.clear(within(dialog).getByRole('textbox', { name: FIELD }));
    expect(within(dialog).getByText(NOTE)).toBeInTheDocument();
  });

  it('does not say it of a case whose deadline waits for no goods', async () => {
    currentCase = { ...CASE, consumerWithdrawal: false };
    renderDetail();
    const dialog = await openDialog();
    expect(within(dialog).queryByText(NOTE)).not.toBeInTheDocument();
  });

  it('records one shipment with the trimmed number, the button disabled while the request runs', async () => {
    let answer: (value: unknown) => void = () => undefined;
    postSpy.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    renderDetail();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByRole('textbox', { name: FIELD }), '  TRACK-905  ');
    const confirm = within(dialog).getByRole('button', { name: CONFIRM });
    await userEvent.click(confirm);
    await waitFor(() => expect(confirm).toBeDisabled());
    await userEvent.click(confirm);
    expect(shipmentPosts()).toEqual([['/api/v1/admin/returns/r1/shipments', { direction: 'inbound', externalReference: 'TRACK-905' }]]);
    answer({ data: { id: 's1' } });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('shipments.recorded')).toBeInTheDocument();
    expect(shipmentPosts()).toHaveLength(1);
  });

  it('records one shipment without a number when the field is left empty', async () => {
    postSpy.mockResolvedValue({ data: { id: 's1' } });
    renderDetail();
    const dialog = await openDialog();
    await userEvent.click(within(dialog).getByRole('button', { name: CONFIRM }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(shipmentPosts()).toEqual([['/api/v1/admin/returns/r1/shipments', { direction: 'inbound' }]]);
  });

  it('keeps the dialog and the number when the request fails', async () => {
    postSpy.mockRejectedValue(new Error('network'));
    renderDetail();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByRole('textbox', { name: FIELD }), 'TRACK-2');
    await userEvent.click(within(dialog).getByRole('button', { name: CONFIRM }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: CONFIRM })).not.toBeDisabled());
    expect(screen.getByRole('dialog', { name: TITLE })).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: FIELD })).toHaveValue('TRACK-2');
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();
  });
});
