import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * `specs/202-product-visibility-rules/` T087a (FR-041, FR-042, Q2, US3-2) — *Save revision*
 * refused with `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`. `items.<i>` is the index in the
 * `items` the card **sent**: each group's lines first, then the ungrouped ones, without the
 * lines it leaves out (no product, quantity not above 0) — not the order the card holds them in.
 * The card says the server's sentence once beside *Save revision*, marks each named line in words
 * and with an icon, ties the mark to the line's product field and moves there. A line switched to
 * another product, or removed, is no longer marked.
 *
 * The product picker is a stub that renders the field the card hands it and picks what the case
 * says; that the kit picker forwards `invalid` and `ariaDescribedBy` is
 * `admin/test/kit/kit-pickers.test.tsx`'s.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const patchSpy = vi.fn();

const picker = vi.hoisted(() => ({ next: null as null | Record<string, unknown> }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: vi.fn(),
    },
  };
});

vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return {
    ...actual,
    CustomFieldValuesPanel: () => null,
    ProductPicker: (props: Record<string, unknown>): ReactNode => (
      <span>
        <input
          role="combobox"
          aria-label={`product ${String(props['value'])}`}
          id={props['id'] as string | undefined}
          aria-invalid={props['invalid'] === true || undefined}
          aria-describedby={props['ariaDescribedBy'] as string | undefined}
          readOnly
          value={String(props['value'] ?? '')}
        />
        <button
          type="button"
          aria-label={`pick for ${String(props['value'])}`}
          onClick={(): void => {
            const next = picker.next;
            if (!next) return;
            (props['onChange'] as (id: string) => void)(String(next['id']));
            (props['onPickProduct'] as ((item: unknown) => void) | undefined)?.(next);
          }}
        />
      </span>
    ),
  };
});

const { RfqDetail } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqDetail');

function bundle(module: string): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/${module}/i18n/en.json`), 'utf8'),
  ) as Record<string, string>;
}
const CORE_EN = bundle('_i18n');
const QUOTE_EN = bundle('quote_requests');
const core = (key: string): string => {
  const value = CORE_EN[key];
  if (value === undefined) throw new Error(`no core key ${key}`);
  return value;
};
const quote = (key: string): string => {
  const value = QUOTE_EN[key];
  if (value === undefined) throw new Error(`no quote_requests key ${key}`);
  return value;
};

const SENTENCE = 'Some lines name a product outside your visibility category. Remove the marked lines and try again.';
const RFQ_ID = '00000000-0000-4000-8000-0000000000r1';
const HALL = '00000000-0000-4000-8000-0000000000g1';
const WASHER = { id: '00000000-0000-4000-8000-0000000000l1', productId: '00000000-0000-4000-8000-0000000000p1', name: 'Washer', groupId: null };
const BOLT = { id: '00000000-0000-4000-8000-0000000000l2', productId: '00000000-0000-4000-8000-0000000000p2', name: 'Bolt', groupId: HALL };
const NUT = { id: '00000000-0000-4000-8000-0000000000l3', productId: '00000000-0000-4000-8000-0000000000p3', name: 'Nut', groupId: null };

/** Held in this order — Washer, Bolt, Nut — and shown (and sent) Bolt (in *Hall*), Washer, Nut. */
function rfqPayload(): Record<string, unknown> {
  return {
    id: RFQ_ID,
    businessId: 'RFQ-0193',
    organizationId: '00000000-0000-4000-8000-0000000000a1',
    customerAccountId: '00000000-0000-4000-8000-0000000000c1',
    salesChannelId: '00000000-0000-4000-8000-0000000000d1',
    organization: null,
    customer: null,
    createdByAdminUserId: null,
    assignedAdminUserId: null,
    status: 'Pending',
    awaitingCustomerRevisionAcceptance: false,
    currentRevisionNumber: 1,
    headerNote: null,
    cancellationReason: null,
    customFieldValues: {},
    itemGroups: [{ id: HALL, name: 'Hall', position: 0 }],
    items: [WASHER, BOLT, NUT].map((line, index) => ({
      id: line.id,
      productId: line.productId,
      productName: line.name,
      productSlug: null,
      variantId: null,
      variantLabel: null,
      quantity: 2,
      desiredUnitPrice: null,
      agreedUnitPrice: 10,
      lineNote: null,
      lineCurrency: 'PLN',
      discountPercent: null,
      referencePrice: null,
      customerProposedUnitPrice: null,
      groupId: line.groupId,
      position: index,
    })),
    events: [],
    submittedAt: '2026-11-20T10:00:00.000Z',
    approvedAt: null,
    canceledAt: null,
    completedAt: null,
    expiredAt: null,
    expiresAt: null,
    convertedOrderId: null,
    taxRate: 0,
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
    version: 3,
  };
}

function refusal(details: unknown): ApiError {
  return new ApiError(422, {
    error: { code: 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY', message: SENTENCE, details: details as never },
  });
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  patchSpy.mockReset();
  picker.next = null;
  postSpy.mockResolvedValue({ data: [] });
  getSpy.mockImplementation((url: string) =>
    url === `/api/v1/admin/quote-requests/${RFQ_ID}` ? Promise.resolve({ data: rfqPayload() }) : Promise.resolve({ data: [] }),
  );
});

async function openModify(): Promise<void> {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/quote-requests/${RFQ_ID}`]}>
        <Routes>
          <Route path="/quote-requests/:id" element={<RfqDetail />} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['rfqs:handle'] }),
        presence: modulePresence({ present: ['quote_requests'] }),
        contributions: [],
      },
    ),
    { core: CORE_EN, quote_requests: QUOTE_EN },
  );
  await userEvent.click(await screen.findByRole('tab', { name: new RegExp(core('rfq.detail.tabs.modify')) }));
  await screen.findByRole('group', { name: 'Bolt' });
}

const line = (name: string): HTMLElement => screen.getByRole('group', { name });
const productField = (name: string): HTMLElement => within(line(name)).getByRole('combobox');
const saveButton = (): HTMLButtonElement =>
  screen.getByRole('button', { name: core('rfq.detail.modify.saveRevision') }) as HTMLButtonElement;
const sentItems = (): Array<Record<string, unknown>> =>
  (patchSpy.mock.calls.at(-1)?.[1] as { items: Array<Record<string, unknown>> }).items;

describe('RfqDetail Modify — a line outside the visibility category (FR-041)', () => {
  it('marks the line at the index sent — the grouped line first — not the one held first', async () => {
    patchSpy.mockRejectedValue(refusal([{ path: 'items.0' }]));
    await openModify();
    await userEvent.click(saveButton());
    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect(sentItems().map((item) => item['id'])).toEqual([BOLT.id, WASHER.id, NUT.id]);

    const note = quote('visibility.line.outside');
    await waitFor(() => expect(within(line('Bolt')).getByText(note)).toBeInTheDocument());
    expect(within(line('Washer')).queryByText(note)).toBeNull();
    expect(within(line('Nut')).queryByText(note)).toBeNull();
    expect(within(line('Bolt')).getByText(note).closest('[data-visibility-refused]')?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);
    expect(screen.getByText(SENTENCE).closest('[role="alert"]')).not.toBeNull();

    expect(productField('Bolt')).toHaveAttribute('aria-invalid', 'true');
    expect(productField('Bolt')).toHaveAccessibleDescription(note);
    expect(productField('Washer')).not.toHaveAttribute('aria-invalid');
    await waitFor(() => expect(productField('Bolt')).toHaveFocus());
  });

  it('counts only the lines it sent: a line left out moves the index', async () => {
    patchSpy.mockRejectedValue(refusal([{ path: 'items.1' }]));
    await openModify();
    // Washer's quantity 0 leaves it out of the request: Bolt is items.0, Nut items.1.
    const washerQty = within(line('Washer')).getByRole('spinbutton', { name: core('rfq.detail.modify.quantity') });
    await userEvent.clear(washerQty);
    await userEvent.type(washerQty, '0');
    await userEvent.click(saveButton());
    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect(sentItems().map((item) => item['id'])).toEqual([BOLT.id, NUT.id]);

    const note = quote('visibility.line.outside');
    await waitFor(() => expect(within(line('Nut')).getByText(note)).toBeInTheDocument());
    expect(within(line('Washer')).queryByText(note)).toBeNull();
    expect(within(line('Bolt')).queryByText(note)).toBeNull();
  });

  it('holds Save back while the marked line stays; switching its product clears the mark', async () => {
    patchSpy.mockRejectedValueOnce(refusal([{ path: 'items.0' }]));
    await openModify();
    await userEvent.click(saveButton());
    const note = quote('visibility.line.outside');
    await waitFor(() => expect(within(line('Bolt')).getByText(note)).toBeInTheDocument());
    expect(saveButton()).toBeDisabled();

    picker.next = { id: '00000000-0000-4000-8000-0000000000p9', sku: 'S-9', slug: 's9', name: 'Screw', status: 'active', type: 'simple' };
    await userEvent.click(within(line('Bolt')).getByRole('button', { name: /^pick for / }));
    expect(screen.queryByText(note)).toBeNull();
    expect(saveButton()).toBeEnabled();
  });

  it('removing the marked line clears the mark', async () => {
    patchSpy.mockRejectedValueOnce(refusal([{ path: 'items.2' }]));
    await openModify();
    await userEvent.click(saveButton());
    const note = quote('visibility.line.outside');
    await waitFor(() => expect(within(line('Nut')).getByText(note)).toBeInTheDocument());
    await userEvent.click(within(line('Nut')).getByRole('button', { name: core('rfq.detail.modify.remove') }));
    expect(screen.queryByText(note)).toBeNull();
    expect(saveButton()).toBeEnabled();
  });

  it('setting the marked line to quantity 0 leaves it out, so Save goes and the request omits it', async () => {
    patchSpy.mockRejectedValueOnce(refusal([{ path: 'items.2' }]));
    await openModify();
    await userEvent.click(saveButton());
    const note = quote('visibility.line.outside');
    await waitFor(() => expect(within(line('Nut')).getByText(note)).toBeInTheDocument());
    expect(saveButton()).toBeDisabled();

    const nutQty = within(line('Nut')).getByRole('spinbutton', { name: core('rfq.detail.modify.quantity') });
    await userEvent.clear(nutQty);
    await userEvent.type(nutQty, '0');
    expect(within(line('Nut')).queryByText(note)).toBeNull();
    await waitFor(() => expect(saveButton()).toBeEnabled());

    patchSpy.mockResolvedValueOnce({ data: rfqPayload() });
    await userEvent.click(saveButton());
    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(2));
    expect(sentItems().map((item) => item['id'])).toEqual([BOLT.id, WASHER.id]);
  });

  it('a refusal naming no line it can place says the sentence and marks nothing', async () => {
    patchSpy.mockRejectedValue(refusal({ unexpected: true }));
    await openModify();
    await userEvent.click(saveButton());
    await waitFor(() => expect(screen.getAllByText(SENTENCE)).toHaveLength(1));
    expect(screen.queryByText(quote('visibility.line.outside'))).toBeNull();
    expect(saveButton()).toBeEnabled();
  });
});

describe('RfqDetail Modify — the refusal around the line (review fixes)', () => {
  it('while a marked line holds Save back, the bar says why, tied to Save; removing it clears the reason and the sentence', async () => {
    patchSpy.mockRejectedValueOnce(refusal([{ path: 'items.2' }]));
    await openModify();
    expect(screen.queryByText(quote('visibility.refused.hint'))).toBeNull();
    await userEvent.click(saveButton());
    await waitFor(() => expect(saveButton()).toBeDisabled());
    expect(saveButton()).toHaveAccessibleDescription(quote('visibility.refused.hint'));
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);

    await userEvent.click(within(line('Nut')).getByRole('button', { name: core('rfq.detail.modify.remove') }));
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(screen.queryByText(quote('visibility.refused.hint'))).toBeNull();
  });

  it('any other refusal of the save stays when a line is removed', async () => {
    patchSpy.mockRejectedValueOnce(new ApiError(409, { error: { code: 'VERSION_CONFLICT', message: 'Someone changed it first.' } }));
    await openModify();
    await userEvent.click(saveButton());
    await waitFor(() => expect(screen.getByText('Someone changed it first.')).toBeInTheDocument());
    await userEvent.click(within(line('Nut')).getByRole('button', { name: core('rfq.detail.modify.remove') }));
    expect(screen.getByText('Someone changed it first.')).toBeInTheDocument();
  });
});

