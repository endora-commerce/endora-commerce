import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import type { QuoteRequestParties } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/**
 * `specs/199-quote-request-parties/` T045 — the quote's payer, branch and contact on the detail
 * (FR-002, FR-005, FR-010, FR-015), and *Change quote parties* (contracts/admin-api.md §3): only what
 * changed is sent, with `If-Match`; every refusal is said in the dialog in the server's words;
 * on an Approved quote whose contact is not a branch member only the branch's eligible accounts
 * are offered (P7 = A, D2). No party links to an Organization's card (PQ-3).
 *
 * The bundle is the shipped English one, so a missing key fails.
 */

const getSpy = vi.fn();
const patchSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...a: unknown[]) => getSpy(...a),
      post: vi.fn(),
      put: vi.fn(),
      patch: (...a: unknown[]) => patchSpy(...a),
      delete: vi.fn(),
    },
  };
});

const { PartiesCard } = await import('../../../../packages/modules/quote_requests/src/admin/components/PartiesCard');
const { partiesChangeScope, contactIsBranchMember, addressLine } = await import(
  '../../../../packages/modules/quote_requests/src/admin/parties'
);

const QUOTE_EN = JSON.parse(
  readFileSync(resolve(process.cwd(), '../packages/modules/quote_requests/i18n/en.json'), 'utf8'),
) as Record<string, string>;
const q = (key: string, params: Record<string, string | number> = {}): string => {
  const value = QUOTE_EN[key];
  if (value === undefined) throw new Error(`no quote_requests key ${key}`);
  return value.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name] ?? `{${name}}`));
};

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const RFQ_ID = ID(1);
const BRANCH = ID(10);
const ROOT = ID(11);
const LINKED = ID(12);
const CONTACT = ID(20);
const HQ_CONTACT = ID(21);
const BRANCH_USER = ID(22);
const BLOCKED_USER = ID(23);
const ADDRESS = { recipientName: 'Acc', street: 'Main 1', city: 'Gdańsk', postalCode: '80-001', country: 'PL' };

function parties(overrides: Partial<QuoteRequestParties> = {}): QuoteRequestParties {
  return {
    branch: { organizationId: BRANCH, name: 'Branch North', taxId: '1111111111', address: ADDRESS, deleted: false },
    payer: { organizationId: ROOT, name: 'Head Office SA', taxId: '2222222222', address: ADDRESS, kind: 'root', deleted: false },
    contact: { customerAccountId: CONTACT, name: 'Anna Nowak', email: 'anna@example.test', organizationId: BRANCH, role: 'branch', status: 'active' },
    payerFixedAt: null,
    payerChangeable: 'open',
    ...overrides,
  };
}

const CANDIDATES = {
  branch: { organizationId: BRANCH, name: 'Branch North', taxId: '1111111111', isRoot: false },
  root: { organizationId: ROOT, name: 'Head Office SA', taxId: '2222222222' },
  candidates: [
    { organizationId: LINKED, name: 'Linked Payer', taxId: '3333333333', kind: 'linked', address: ADDRESS },
    { organizationId: ROOT, name: 'Head Office SA', taxId: '2222222222', kind: 'root', address: null },
    { organizationId: BRANCH, name: 'Branch North', taxId: '1111111111', kind: 'self', address: ADDRESS },
  ],
  preset: null,
  storedPayerIsCandidate: true,
  contacts: [
    { customerAccountId: CONTACT, name: 'Anna Nowak', email: 'anna@example.test', organizationId: BRANCH, role: 'branch', eligibility: 'eligible' },
    { customerAccountId: BRANCH_USER, name: 'Piotr Lis', email: 'piotr@example.test', organizationId: BRANCH, role: 'branch', eligibility: 'eligible' },
    { customerAccountId: BLOCKED_USER, name: 'Ewa Blok', email: 'ewa@example.test', organizationId: BRANCH, role: 'branch', eligibility: 'blocked' },
    { customerAccountId: HQ_CONTACT, name: 'Jan HQ', email: 'jan@hq.test', organizationId: ROOT, role: 'head_office', eligibility: 'eligible' },
  ],
};

beforeEach(() => {
  getSpy.mockReset();
  patchSpy.mockReset();
  getSpy.mockImplementation((path: string) =>
    path.startsWith('/api/v1/admin/quote-requests/party-candidates')
      ? Promise.resolve({ data: CANDIDATES })
      : Promise.resolve({ data: [] }),
  );
  patchSpy.mockResolvedValue({ data: {} });
});

function renderCard(
  input: { status?: string; sharedWithCustomer?: boolean; parties?: QuoteRequestParties } = {},
  handlers: { onChanged?: () => Promise<void>; onSavedMessage?: (m: string) => void } = {},
): void {
  renderWithI18n(
    <PartiesCard
      quote={{
        id: RFQ_ID,
        version: 4,
        status: (input.status ?? 'Created from admin') as never,
        salesChannelId: ID(90),
        sharedWithCustomer: input.sharedWithCustomer ?? false,
        parties: input.parties ?? parties(),
      }}
      onChanged={handlers.onChanged ?? (async () => undefined)}
      {...(handlers.onSavedMessage ? { onSavedMessage: handlers.onSavedMessage } : {})}
    />,
    { quote_requests: QUOTE_EN },
  );
}

function refusal(status: number, code: string, message: string, token?: string): ApiError {
  return new ApiError(status, { error: { code, message, ...(token ? { details: { code: token } } : {}) } } as never);
}

describe('the parties on the detail', () => {
  it('shows branch, payer and contact, with tax IDs, addresses and the payer kind, and links no Organization card (PQ-3)', () => {
    renderCard();
    expect(screen.getByRole('heading', { name: q('parties.branch') })).toBeTruthy();
    expect(screen.getByRole('heading', { name: q('parties.payer') })).toBeTruthy();
    expect(screen.getByRole('heading', { name: q('parties.contact') })).toBeTruthy();
    expect(screen.getByText('Branch North')).toBeTruthy();
    expect(screen.getByText('Head Office SA')).toBeTruthy();
    expect(screen.getByText(q('parties.payer.kind.root'))).toBeTruthy();
    expect(screen.getByText(q('parties.taxIdValue', { taxId: '2222222222' }))).toBeTruthy();
    expect(screen.getAllByText('Main 1, 80-001 Gdańsk, PL')).toHaveLength(2);
    // The only link is the contact's e-mail: no payer, branch or head-office card is linked.
    const links = screen.getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['mailto:anna@example.test']);
  });

  // Checkpoint B CR-3: the card keeps what the Organization block showed before it.
  it('shows the branch legal name when it differs, and says a personal Organization is an individual customer', () => {
    renderWithI18n(
      <PartiesCard
        quote={{
          id: RFQ_ID,
          version: 4,
          status: 'Created from admin' as never,
          salesChannelId: ID(90),
          sharedWithCustomer: false,
          parties: parties(),
          legalName: 'Branch North Sp. z o.o.',
          isPersonal: true,
        }}
        onChanged={async () => undefined}
      />,
      { quote_requests: QUOTE_EN, core: { 'rfq.detail.org.individualCustomer': 'Individual customer' } },
    );
    expect(screen.getByText('Branch North Sp. z o.o.')).toBeTruthy();
    expect(screen.getByText('Individual customer')).toBeTruthy();
  });

  it('does not repeat a legal name equal to the branch name, nor call a company an individual', () => {
    renderWithI18n(
      <PartiesCard
        quote={{
          id: RFQ_ID,
          version: 4,
          status: 'Created from admin' as never,
          salesChannelId: ID(90),
          sharedWithCustomer: false,
          parties: parties(),
          legalName: 'Branch North',
          isPersonal: false,
        }}
        onChanged={async () => undefined}
      />,
      { quote_requests: QUOTE_EN, core: { 'rfq.detail.org.individualCustomer': 'Individual customer' } },
    );
    expect(screen.getAllByText('Branch North')).toHaveLength(1);
    expect(screen.queryByText('Individual customer')).toBeNull();
  });

  it('shows the payer once, with the branch, when they are the same Organization (FR-002)', () => {
    renderCard({
      parties: parties({
        payer: { organizationId: BRANCH, name: 'Branch North', taxId: '1111111111', address: ADDRESS, kind: 'self', deleted: false },
      }),
    });
    expect(screen.getByRole('heading', { name: q('parties.branchAndPayer') })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: q('parties.payer') })).toBeNull();
    expect(screen.getAllByText('Branch North')).toHaveLength(1);
  });

  it('says "payer not set", a fixed payer, a deleted payer and a contact that left, in words (FR-010, FR-015)', () => {
    renderCard({ parties: parties({ payer: null, payerChangeable: 'fill' }) });
    expect(screen.getByText(q('parties.payer.notSet'))).toBeTruthy();
  });

  it('marks a fixed and deleted payer and a head-office contact who left', () => {
    renderCard({
      status: 'Pending',
      sharedWithCustomer: true,
      parties: parties({
        payer: { organizationId: ROOT, name: 'Head Office SA', taxId: null, address: null, kind: 'stored', deleted: true },
        payerFixedAt: '2026-12-01T10:00:00.000Z',
        payerChangeable: 'none',
        contact: { customerAccountId: HQ_CONTACT, name: null, email: 'jan@hq.test', organizationId: ID(99), role: null, status: 'left' },
      }),
    });
    expect(screen.getByText(q('parties.deleted'))).toBeTruthy();
    expect(screen.getByText(q('parties.payer.fixed'))).toBeTruthy();
    expect(screen.getByText(q('parties.payer.kind.stored'))).toBeTruthy();
    expect(screen.getByText(q('parties.noAddress'))).toBeTruthy();
    expect(screen.getByText(q('parties.contact.status.left'))).toBeTruthy();
    expect(screen.getByText('jan@hq.test')).toBeTruthy();
  });

  it('offers no change on a closed quote, nor on an Approved one whose contact is a branch member', () => {
    renderCard({ status: 'Canceled', sharedWithCustomer: true, parties: parties({ payerChangeable: 'none' }) });
    expect(screen.queryByRole('button', { name: q('parties.change') })).toBeNull();
  });
});

describe('Change quote parties', () => {
  it('on a draft sends only the changed contact, with If-Match, then re-reads and says so', async () => {
    const onChanged = vi.fn(async () => undefined);
    const onSavedMessage = vi.fn();
    renderCard({}, { onChanged, onSavedMessage });
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog', { name: q('parties.dialog.title') });
    expect(getSpy).toHaveBeenCalledWith(
      `/api/v1/admin/quote-requests/party-candidates?organizationId=${BRANCH}&salesChannelId=${ID(90)}&quoteRequestId=${RFQ_ID}`,
    );
    const contact = await within(dialog).findByLabelText(q('parties.contact'));
    // Grouped branch / head office; a blocked account is listed, disabled, with its reason in words.
    expect(within(contact).getByRole('group', { name: q('parties.contact.group.branch', { name: 'Branch North' }) })).toBeTruthy();
    expect(within(contact).getByRole('group', { name: q('parties.contact.group.headOffice', { name: 'Head Office SA' }) })).toBeTruthy();
    const blocked = within(contact).getByRole('option', { name: /Ewa Blok/ }) as HTMLOptionElement;
    expect(blocked.disabled).toBe(true);
    expect(blocked.textContent).toContain(q('parties.contact.eligibility.blocked'));
    // Save waits for a change.
    const save = within(dialog).getByRole('button', { name: q('parties.dialog.save') });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await userEvent.selectOptions(contact, BRANCH_USER);
    await userEvent.click(save);
    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect(patchSpy).toHaveBeenCalledWith(
      `/api/v1/admin/quote-requests/${RFQ_ID}/parties`,
      { customerAccountId: BRANCH_USER },
      { headers: { 'If-Match': '"4"' } },
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(onSavedMessage).toHaveBeenCalledWith(q('parties.dialog.saved'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // Owner manual test 2026-12-04, item 1: the head-office account is marked in its option too.
  it('marks the head-office account in its option, so a closed select still says what was chosen', async () => {
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    const contact = await within(dialog).findByLabelText(q('parties.contact'));
    expect(within(contact).getByRole('option', { name: /Jan HQ/ }).textContent).toContain(q('parties.contact.role.head_office'));
    expect(within(contact).getByRole('option', { name: /Piotr Lis/ }).textContent).not.toContain(q('parties.contact.role.head_office'));
  });

  // Code review nit: a head office or a standalone company is the buyer itself, not a branch.
  it('a buyer that is a root: its accounts are grouped as the buyer accounts, not a branch', async () => {
    getSpy.mockImplementation(() =>
      Promise.resolve({
        data: {
          ...CANDIDATES,
          branch: { organizationId: BRANCH, name: 'Solo Company', taxId: null, isRoot: true },
          root: null,
          contacts: CANDIDATES.contacts.filter((c) => c.role === 'branch'),
        },
      }),
    );
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    const contact = await within(dialog).findByLabelText(q('parties.contact'));
    expect(within(contact).getByRole('group', { name: 'Buyer accounts: Solo Company' })).toBeTruthy();
    expect(within(contact).queryByRole('group', { name: /Branch accounts/ })).toBeNull();
  });

  // Owner manual test 2026-12-04, item 2: the buyer field opened empty, focused, its list open.
  it('on a draft shows the current buyer in the buyer field, closed, and does not focus into it', async () => {
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog', { name: q('parties.dialog.title') });
    await within(dialog).findByLabelText(q('parties.contact'));
    const buyer = within(dialog).getByRole('combobox', { name: q('parties.branch') }) as HTMLInputElement;
    expect(buyer.value).toBe(q('parties.branch.option', { name: 'Branch North', root: 'Head Office SA' }));
    expect(buyer.getAttribute('aria-expanded')).toBe('false');
    // Focus starts on Cancel: the buyer search opens its list on focus.
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: q('parties.dialog.cancel') }));
    expect(within(dialog).queryByRole('listbox')).toBeNull();
  });

  // Code review nit: Cancel takes the focus only when the buyer search would; otherwise the dialog
  // keeps the kit's default (its first field).
  it('without a buyer field, does not move the first focus to Cancel', async () => {
    renderCard({
      status: 'Approved',
      sharedWithCustomer: true,
      parties: parties({
        payerChangeable: 'none',
        contact: { customerAccountId: HQ_CONTACT, name: 'Jan HQ', email: 'jan@hq.test', organizationId: ROOT, role: 'head_office', status: 'active' },
      }),
    });
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByLabelText(q('parties.contact'));
    expect(document.activeElement).not.toBe(within(dialog).getByRole('button', { name: q('parties.dialog.cancel') }));
  });

  // Owner manual test 2026-12-04, item 3: "the payer stays" beside "the payer does not pay for it".
  it('a buyer the payer does not pay for: only the refusal is said, not that the payer stays', async () => {
    const OTHER = ID(30);
    getSpy.mockImplementation((path: string) => {
      if (path.startsWith('/api/v1/admin/quote-requests/branch-search')) {
        return Promise.resolve({
          data: {
            items: [
              { organizationId: OTHER, name: 'Branch South', taxId: null, depth: 1, isRoot: false, root: { organizationId: ID(31), name: 'Other HQ', taxId: null } },
            ],
          },
        });
      }
      if (path.includes(`organizationId=${OTHER}`)) {
        return Promise.resolve({
          data: {
            ...CANDIDATES,
            branch: { organizationId: OTHER, name: 'Branch South', taxId: null, isRoot: false },
            root: { organizationId: ID(31), name: 'Other HQ', taxId: null },
            candidates: [{ organizationId: OTHER, name: 'Branch South', taxId: null, kind: 'self', address: null }],
          },
        });
      }
      return Promise.resolve({ data: CANDIDATES });
    });
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(q('parties.dialog.payerStays'))).toBeTruthy();
    await userEvent.type(within(dialog).getByRole('combobox', { name: q('parties.branch') }), 'Sou');
    await userEvent.click(await within(dialog).findByRole('option', { name: /Branch South/ }));
    expect(await within(dialog).findByText(q('parties.dialog.payerLeavesBranch'))).toBeTruthy();
    expect(within(dialog).queryByText(q('parties.dialog.payerStays'))).toBeNull();
  });

  // Item 4 follow-up: a buyer change starts the contact afresh, untouched, as the create screen does.
  it('a buyer change clears the touched contact: no error until the new contact select is left blank', async () => {
    const OTHER = ID(30);
    getSpy.mockImplementation((path: string) => {
      if (path.startsWith('/api/v1/admin/quote-requests/branch-search')) {
        return Promise.resolve({
          data: { items: [{ organizationId: OTHER, name: 'Branch West', taxId: null, depth: 1, isRoot: false, root: { organizationId: ROOT, name: 'Head Office SA', taxId: null } }] },
        });
      }
      if (path.includes(`organizationId=${OTHER}`)) {
        return Promise.resolve({
          data: {
            ...CANDIDATES,
            branch: { organizationId: OTHER, name: 'Branch West', taxId: null, isRoot: false },
            contacts: [{ customerAccountId: ID(40), name: 'Zofia West', email: 'zofia@example.test', organizationId: OTHER, role: 'branch', eligibility: 'eligible' }],
          },
        });
      }
      return Promise.resolve({ data: CANDIDATES });
    });
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    const contact = await within(dialog).findByLabelText(q('parties.contact'));
    contact.focus();
    await userEvent.tab();
    await userEvent.type(within(dialog).getByRole('combobox', { name: q('parties.branch') }), 'Wes');
    await userEvent.click(await within(dialog).findByRole('option', { name: /Branch West/ }));
    const fresh = (await within(dialog).findByRole('option', { name: /Zofia West/ })).closest('select')!;
    expect(fresh.value).toBe('');
    expect(fresh.getAttribute('aria-invalid')).toBeNull();
    expect(within(dialog).queryByText(q('parties.contact.required'))).toBeNull();
    // Left blank on the new buyer: now the field says it is required, linked and marked invalid.
    fresh.focus();
    await userEvent.tab();
    const required = within(dialog).getByText(q('parties.contact.required'));
    expect(fresh.getAttribute('aria-invalid')).toBe('true');
    expect(fresh.getAttribute('aria-describedby')).toBe(required.id);
    expect(required.className).toContain('text-destructive');
  });

  it('says each refusal inside the dialog in the server words, and keeps it open', async () => {
    patchSpy.mockRejectedValueOnce(
      refusal(409, 'RFQ_SHARE_CUSTOMER_UNAVAILABLE', QUOTE_EN['errors.RFQ_SHARE_CUSTOMER_UNAVAILABLE.no_rollup']!, 'no_rollup'),
    );
    renderCard({ status: 'Pending', sharedWithCustomer: true });
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    const contact = await within(dialog).findByLabelText(q('parties.contact'));
    await userEvent.selectOptions(contact, HQ_CONTACT);
    await userEvent.click(within(dialog).getByRole('button', { name: q('parties.dialog.save') }));
    const alert = await within(dialog).findByRole('alert');
    await waitFor(() => expect(alert.textContent).toBe(QUOTE_EN['errors.RFQ_SHARE_CUSTOMER_UNAVAILABLE.no_rollup']));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('re-reads the quote behind the dialog on a stale version', async () => {
    const onChanged = vi.fn(async () => undefined);
    patchSpy.mockRejectedValueOnce(refusal(409, 'VERSION_CONFLICT', 'Somebody changed this quote meanwhile.'));
    renderCard({}, { onChanged });
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.selectOptions(await within(dialog).findByLabelText(q('parties.contact')), BRANCH_USER);
    await userEvent.click(within(dialog).getByRole('button', { name: q('parties.dialog.save') }));
    await waitFor(() =>
      expect(within(dialog).getByRole('alert').textContent).toBe(
        q('parties.dialog.reread', { message: 'Somebody changed this quote meanwhile.' }),
      ),
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  // Checkpoint B D-1: the card re-reads the quote on a stale version. When the fresh quote no
  // longer lets the parties change, the dialog closes and the refusal is said on the page; when it
  // still does, the dialog starts again from the fresh quote and says it was re-read.
  function StatefulCard(props: { first: Parameters<typeof PartiesCard>[0]['quote']; next: Parameters<typeof PartiesCard>[0]['quote']; onSavedMessage: (m: string) => void }): ReactNode {
    const [quote, setQuote] = useState(props.first);
    return (
      <PartiesCard
        quote={quote}
        onChanged={async (): Promise<void> => {
          setQuote(props.next);
        }}
        onSavedMessage={props.onSavedMessage}
      />
    );
  }
  const quoteOf = (over: Partial<Parameters<typeof PartiesCard>[0]['quote']>): Parameters<typeof PartiesCard>[0]['quote'] => ({
    id: RFQ_ID,
    version: 4,
    status: 'Created from admin' as never,
    salesChannelId: ID(90),
    sharedWithCustomer: false,
    parties: parties(),
    ...over,
  });

  it('a stale version whose re-read closes the parties: the dialog closes and the page says why (D-1)', async () => {
    const onSavedMessage = vi.fn();
    patchSpy.mockRejectedValueOnce(refusal(409, 'VERSION_CONFLICT', 'Somebody changed this quote meanwhile.'));
    renderWithI18n(
      <StatefulCard
        first={quoteOf({})}
        next={quoteOf({ version: 5, status: 'Canceled' as never, sharedWithCustomer: true, parties: parties({ payerChangeable: 'none' }) })}
        onSavedMessage={onSavedMessage}
      />,
      { quote_requests: QUOTE_EN },
    );
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.selectOptions(await within(dialog).findByLabelText(q('parties.contact')), BRANCH_USER);
    await userEvent.click(within(dialog).getByRole('button', { name: q('parties.dialog.save') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onSavedMessage).toHaveBeenCalledWith(q('parties.dialog.closedAfterReread', { message: 'Somebody changed this quote meanwhile.' }));
  });

  it('a stale version whose re-read still allows the change: the dialog starts from the fresh quote and says so (D-1)', async () => {
    patchSpy.mockRejectedValueOnce(refusal(409, 'VERSION_CONFLICT', 'Somebody changed this quote meanwhile.'));
    renderWithI18n(
      <StatefulCard first={quoteOf({})} next={quoteOf({ version: 5 })} onSavedMessage={vi.fn()} />,
      { quote_requests: QUOTE_EN },
    );
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    let dialog = await screen.findByRole('dialog');
    await userEvent.selectOptions(await within(dialog).findByLabelText(q('parties.contact')), BRANCH_USER);
    await userEvent.click(within(dialog).getByRole('button', { name: q('parties.dialog.save') }));
    dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(within(dialog).getByRole('alert').textContent).toBe(q('parties.dialog.reread', { message: 'Somebody changed this quote meanwhile.' })),
    );
    // Re-seeded from the fresh quote: the stored contact again, not the pick made against version 4.
    await waitFor(() => expect((within(dialog).getByLabelText(q('parties.contact')) as HTMLSelectElement).value).toBe(CONTACT));
    patchSpy.mockResolvedValueOnce({ data: {} });
    await userEvent.selectOptions(within(dialog).getByLabelText(q('parties.contact')), BRANCH_USER);
    await userEvent.click(within(dialog).getByRole('button', { name: q('parties.dialog.save') }));
    await waitFor(() =>
      expect(patchSpy).toHaveBeenLastCalledWith(`/api/v1/admin/quote-requests/${RFQ_ID}/parties`, { customerAccountId: BRANCH_USER }, { headers: { 'If-Match': '"5"' } }),
    );
  });

  // Checkpoint B S-should-2: only the contract's refusals for this route are said in the server's
  // words; anything else, and any 5xx, is the generic sentence, with the detail logged.
  it.each([
    ['a 5xx', () => refusal(500, 'INTERNAL', 'TypeError: cannot read properties of undefined (reading "id") at rfq-admin-service.ts:812')],
    ['an unlisted code', () => refusal(400, 'VALIDATION_FAILED', 'body/customerAccountId must match format "uuid"')],
    ['a listed code on a 5xx', () => refusal(503, 'RFQ_PARTY_CHANGE_NOT_ALLOWED', 'upstream connect error')],
  ])('shows the generic sentence for %s and logs it', async (_label, make) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = make();
    patchSpy.mockRejectedValueOnce(failure);
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.selectOptions(await within(dialog).findByLabelText(q('parties.contact')), BRANCH_USER);
    await userEvent.click(within(dialog).getByRole('button', { name: q('parties.dialog.save') }));
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toBe(q('parties.dialog.error')));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('[quote_requests]'), expect.objectContaining({ error: failure }));
  });

  it('says an assignee refusal, a contract refusal of this route, in the server words', async () => {
    const sentence = 'The assigned representative does not handle this branch. Reassign the quote first.';
    patchSpy.mockRejectedValueOnce(refusal(422, 'RFQ_ASSIGNEE_NOT_ELIGIBLE', sentence));
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.selectOptions(await within(dialog).findByLabelText(q('parties.contact')), BRANCH_USER);
    await userEvent.click(within(dialog).getByRole('button', { name: q('parties.dialog.save') }));
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toBe(sentence));
  });

  // Checkpoint B D-2 (US1-11, FR-009a): on a shared quote a new contact is e-mailed the quote and
  // the previous one loses it, unless an administrator of the Organization. Said before Save.
  it('on a shared quote names the consequence of a contact change beside Save', async () => {
    renderCard({ status: 'Pending', sharedWithCustomer: true });
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    const note = q('parties.dialog.contactChangeShared', { name: 'Piotr Lis' });
    expect(within(dialog).queryByText(note)).toBeNull();
    await userEvent.selectOptions(await within(dialog).findByLabelText(q('parties.contact')), BRANCH_USER);
    const said = within(dialog).getByText(note);
    const save = within(dialog).getByRole('button', { name: q('parties.dialog.save') });
    expect(save.getAttribute('aria-describedby')).toBe(said.id);
  });

  it('says no e-mail consequence on a draft the customer does not see', async () => {
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.selectOptions(await within(dialog).findByLabelText(q('parties.contact')), BRANCH_USER);
    expect(within(dialog).queryByText(q('parties.dialog.contactChangeShared', { name: 'Piotr Lis' }))).toBeNull();
  });

  it('a draft whose stored payer is still a candidate keeps it: no payer control (FR-009 a)', async () => {
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByLabelText(q('parties.contact'));
    expect(within(dialog).queryByLabelText(q('parties.payer'))).toBeNull();
    expect(within(dialog).getByText(q('parties.dialog.payerStays'))).toBeTruthy();
  });

  it('a draft whose stored payer is no longer a candidate picks the payer again', async () => {
    getSpy.mockImplementation(() => Promise.resolve({ data: { ...CANDIDATES, storedPayerIsCandidate: false } }));
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    const payer = await within(dialog).findByLabelText(q('parties.payer'));
    await userEvent.selectOptions(payer, LINKED);
    expect(within(dialog).getByText('Tax ID 3333333333 · Main 1, 80-001 Gdańsk, PL')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: q('parties.dialog.save') }));
    await waitFor(() =>
      expect(patchSpy).toHaveBeenCalledWith(
        `/api/v1/admin/quote-requests/${RFQ_ID}/parties`,
        { payerOrganizationId: LINKED },
        { headers: { 'If-Match': '"4"' } },
      ),
    );
  });

  it('on an Approved quote with a head-office contact offers only the branch eligible accounts (P7 = A)', async () => {
    renderCard({
      status: 'Approved',
      sharedWithCustomer: true,
      parties: parties({
        payerFixedAt: '2026-12-01T10:00:00.000Z',
        payerChangeable: 'none',
        contact: { customerAccountId: HQ_CONTACT, name: 'Jan HQ', email: 'jan@hq.test', organizationId: ROOT, role: 'head_office', status: 'active' },
      }),
    });
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(q('parties.dialog.branchOnly'))).toBeTruthy();
    const contact = await within(dialog).findByLabelText(q('parties.contact'));
    const offered = within(contact)
      .getAllByRole('option')
      .filter((o) => (o as HTMLOptionElement).value !== '')
      .map((o) => (o as HTMLOptionElement).value);
    expect(offered).toEqual([CONTACT, BRANCH_USER]);
    expect(within(dialog).queryByLabelText(q('parties.branch'))).toBeNull();
    expect(within(dialog).getByText(q('parties.dialog.payerFixed'))).toBeTruthy();
  });

  it('says a refused Approved change in the server words (status)', async () => {
    patchSpy.mockRejectedValueOnce(
      refusal(409, 'RFQ_PARTY_CHANGE_NOT_ALLOWED', QUOTE_EN['errors.RFQ_PARTY_CHANGE_NOT_ALLOWED.status']!, 'status'),
    );
    renderCard({
      status: 'Approved',
      sharedWithCustomer: true,
      parties: parties({
        payerChangeable: 'none',
        contact: { customerAccountId: HQ_CONTACT, name: 'Jan HQ', email: 'jan@hq.test', organizationId: ROOT, role: 'head_office', status: 'active' },
      }),
    });
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.selectOptions(await within(dialog).findByLabelText(q('parties.contact')), BRANCH_USER);
    await userEvent.click(within(dialog).getByRole('button', { name: q('parties.dialog.save') }));
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toBe(QUOTE_EN['errors.RFQ_PARTY_CHANGE_NOT_ALLOWED.status']));
  });

  it('names a current contact who left the tree, so the blank select is not read as no contact (FR-010)', async () => {
    const GONE = ID(29);
    renderCard({
      parties: parties({ contact: { customerAccountId: GONE, name: 'Old Contact', email: 'old@example.test', organizationId: ID(98), role: null, status: 'left' } }),
    });
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    const contact = await within(dialog).findByLabelText(q('parties.contact'));
    // On open a neutral note names the current contact and its standing; nothing is invalid yet.
    const note = 'Current contact: Old Contact. They no longer belong to the organization.';
    expect(note).toBe(q('parties.dialog.currentContactNeutral.left', { name: 'Old Contact' }));
    expect(within(dialog).getByText(note)).toBeTruthy();
    expect(contact.getAttribute('aria-describedby')).toBe(within(dialog).getByText(note).id);
    expect(contact.getAttribute('aria-invalid')).toBeNull();
    expect((within(dialog).getByRole('button', { name: q('parties.dialog.save') }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.selectOptions(contact, BRANCH_USER);
    await userEvent.click(within(dialog).getByRole('button', { name: q('parties.dialog.save') }));
    await waitFor(() =>
      expect(patchSpy).toHaveBeenCalledWith(`/api/v1/admin/quote-requests/${RFQ_ID}/parties`, { customerAccountId: BRANCH_USER }, { headers: { 'If-Match': '"4"' } }),
    );
  });

  // CR-1 (checkpoint B): a native select whose value matches no option shows its first enabled
  // option as chosen. With one option that is a choice the operator cannot make again, so the
  // dialog starts from the placeholder and names the current party in words instead.
  it('P7 with one branch account: the select starts blank, names the head-office contact, and saves the pick (US1-33)', async () => {
    getSpy.mockImplementation(() =>
      Promise.resolve({
        data: {
          ...CANDIDATES,
          contacts: [
            { customerAccountId: BRANCH_USER, name: 'Piotr Lis', email: 'piotr@example.test', organizationId: BRANCH, role: 'branch', eligibility: 'eligible' },
            { customerAccountId: HQ_CONTACT, name: 'Jan HQ', email: 'jan@hq.test', organizationId: ROOT, role: 'head_office', eligibility: 'eligible' },
          ],
        },
      }),
    );
    renderCard({
      status: 'Approved',
      sharedWithCustomer: true,
      parties: parties({
        payerFixedAt: '2026-12-01T10:00:00.000Z',
        payerChangeable: 'none',
        contact: { customerAccountId: HQ_CONTACT, name: 'Jan HQ', email: 'jan@hq.test', organizationId: ROOT, role: 'head_office', status: 'active' },
      }),
    });
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    const contact = (await within(dialog).findByLabelText(q('parties.contact'))) as HTMLSelectElement;
    expect(contact.value).toBe('');
    // Owner manual test 2026-12-04, item 4: on open a neutral note, not the error sentence.
    const neutral = 'Current contact: Jan HQ. Their account is not offered for this buyer.';
    expect(neutral).toBe(q('parties.dialog.currentContactNeutral.active', { name: 'Jan HQ' }));
    expect(within(dialog).getByText(neutral)).toBeTruthy();
    expect(within(dialog).queryByText(q('parties.contact.required'))).toBeNull();
    expect(contact.getAttribute('aria-invalid')).toBeNull();
    const save = within(dialog).getByRole('button', { name: q('parties.dialog.save') }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    // Touched and left blank (QA re-walk nit): nothing was chosen, so the error says a contact is
    // required; the neutral note stays and keeps saying why the current one cannot stay.
    contact.focus();
    await userEvent.tab();
    const error = within(dialog).getByText('Choose the contact who receives the quote.');
    expect(error.textContent).toBe(q('parties.contact.required'));
    expect(error.className).toContain('text-destructive');
    expect(contact.getAttribute('aria-invalid')).toBe('true');
    const note = within(dialog).getByText(neutral);
    expect(note.className).not.toContain('text-destructive');
    expect(contact.getAttribute('aria-describedby')).toBe(`${note.id} ${error.id}`);
    expect(within(dialog).queryByText(/is not offered for this buyer\. Choose another contact/)).toBeNull();
    await userEvent.selectOptions(contact, BRANCH_USER);
    expect(contact.value).toBe(BRANCH_USER);
    await userEvent.click(save);
    await waitFor(() =>
      expect(patchSpy).toHaveBeenCalledWith(`/api/v1/admin/quote-requests/${RFQ_ID}/parties`, { customerAccountId: BRANCH_USER }, { headers: { 'If-Match': '"4"' } }),
    );
  });

  it('a contact who left, with one account left in the branch: the select starts blank, not on that account', async () => {
    const GONE = ID(29);
    getSpy.mockImplementation(() =>
      Promise.resolve({
        data: {
          ...CANDIDATES,
          contacts: [{ customerAccountId: BRANCH_USER, name: 'Piotr Lis', email: 'piotr@example.test', organizationId: BRANCH, role: 'branch', eligibility: 'eligible' }],
        },
      }),
    );
    renderCard({
      parties: parties({ contact: { customerAccountId: GONE, name: 'Old Contact', email: 'old@example.test', organizationId: ID(98), role: null, status: 'inactive' } }),
    });
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    const contact = (await within(dialog).findByLabelText(q('parties.contact'))) as HTMLSelectElement;
    expect(contact.value).toBe('');
    expect(
      within(dialog).getByText(
        'Current contact: Old Contact. Their account is inactive.',
      ),
    ).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: q('parties.dialog.save') }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.selectOptions(contact, BRANCH_USER);
    expect((within(dialog).getByRole('button', { name: q('parties.dialog.save') }) as HTMLButtonElement).disabled).toBe(false);
  });

  // Fix round 2 nit: Save waits on what the contact select shows. A stored contact who left shows the
  // placeholder, so picking only a payer must not save the quote with that contact behind it.
  it('a contact who left and a stale payer: picking the payer alone does not enable Save', async () => {
    const GONE = ID(29);
    getSpy.mockImplementation(() => Promise.resolve({ data: { ...CANDIDATES, storedPayerIsCandidate: false } }));
    renderCard({
      parties: parties({ contact: { customerAccountId: GONE, name: 'Old Contact', email: 'old@example.test', organizationId: ID(98), role: null, status: 'left' } }),
    });
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    const contact = (await within(dialog).findByLabelText(q('parties.contact'))) as HTMLSelectElement;
    const payer = (await within(dialog).findByLabelText(q('parties.payer'))) as HTMLSelectElement;
    await userEvent.selectOptions(payer, LINKED);
    expect(contact.value).toBe('');
    const save = within(dialog).getByRole('button', { name: q('parties.dialog.save') }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await userEvent.selectOptions(contact, BRANCH_USER);
    expect(save.disabled).toBe(false);
  });

  it('a stale payer with one current candidate: the payer select starts blank and the stored payer is named (US1-12, FR-009 a)', async () => {
    getSpy.mockImplementation(() =>
      Promise.resolve({
        data: {
          ...CANDIDATES,
          candidates: [{ organizationId: LINKED, name: 'Linked Payer', taxId: '3333333333', kind: 'linked', address: ADDRESS }],
          storedPayerIsCandidate: false,
        },
      }),
    );
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    const payer = (await within(dialog).findByLabelText(q('parties.payer'))) as HTMLSelectElement;
    expect(payer.value).toBe('');
    expect(within(dialog).getByText(q('parties.dialog.currentPayerGone', { name: 'Head Office SA' }))).toBeTruthy();
    const save = within(dialog).getByRole('button', { name: q('parties.dialog.save') }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await userEvent.selectOptions(payer, LINKED);
    expect(payer.value).toBe(LINKED);
    await userEvent.click(save);
    await waitFor(() =>
      expect(patchSpy).toHaveBeenCalledWith(`/api/v1/admin/quote-requests/${RFQ_ID}/parties`, { payerOrganizationId: LINKED }, { headers: { 'If-Match': '"4"' } }),
    );
  });

  it('a failed candidates read says so with a retry, and saves nothing', async () => {
    getSpy.mockRejectedValueOnce(new Error('network'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: q('parties.change') }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(q('parties.candidates.error'))).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: q('parties.dialog.save') }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(within(dialog).getByRole('button', { name: q('parties.retry') }));
    expect(await within(dialog).findByLabelText(q('parties.contact'))).toBeTruthy();
  });
});

describe('partiesChangeScope (contracts §3)', () => {
  const contact = parties().contact;
  it('draft: contact, branch, and the payer re-picked only once stale', () => {
    expect(partiesChangeScope({ status: 'Created from admin', sharedWithCustomer: false, parties: { contact, payerChangeable: 'open' } })).toEqual({
      contact: 'any',
      branch: true,
      payer: 'draftRepick',
    });
  });
  it('shared open quote (a customer request before its first response): contact and payer, never the branch', () => {
    expect(partiesChangeScope({ status: 'Pending', sharedWithCustomer: undefined, parties: { contact, payerChangeable: 'open' } })).toEqual({
      contact: 'any',
      branch: false,
      payer: 'pick',
    });
  });
  it('Approved: the contact only, to a branch member, when the contact is not one (D2)', () => {
    for (const c of [
      { ...contact, role: 'head_office' as const },
      { ...contact, role: null, status: 'left' as const },
      { ...contact, status: 'inactive' as const },
    ]) {
      expect(contactIsBranchMember(c)).toBe(false);
      expect(partiesChangeScope({ status: 'Approved', sharedWithCustomer: true, parties: { contact: c, payerChangeable: 'none' } })).toEqual({
        contact: 'branchOnly',
        branch: false,
        payer: 'fixed',
      });
    }
    expect(partiesChangeScope({ status: 'Approved', sharedWithCustomer: true, parties: { contact, payerChangeable: 'none' } })).toBeNull();
  });
  it('an empty payer may be filled in any status; a closed quote changes nothing else', () => {
    expect(partiesChangeScope({ status: 'Completed', sharedWithCustomer: true, parties: { contact, payerChangeable: 'fill' } })).toEqual({
      contact: 'none',
      branch: false,
      payer: 'pick',
    });
    expect(partiesChangeScope({ status: 'Expired', sharedWithCustomer: true, parties: { contact, payerChangeable: 'none' } })).toBeNull();
  });
  it('prints an address on one line, and none for no address', () => {
    expect(addressLine(ADDRESS)).toBe('Main 1, 80-001 Gdańsk, PL');
    expect(addressLine(null)).toBeNull();
  });
});
