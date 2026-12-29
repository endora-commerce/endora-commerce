import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { answerEveryLine, type ResolveBody } from './price-resolve-answer';

/**
 * `specs/199-quote-request-parties/` T044 — the create screen chooses the customer branch first
 * (FR-003): a branch search naming each match "branch — head office"; then the contact, grouped
 * branch / head office with a `no_rollup` hint (FR-004), and the payer, preset when there is one
 * and required when there is none (R3-R1). Only the branch's own assigned channels are offered
 * (US2-6). The payer is always named on the create.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const navigateSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...a: unknown[]) => getSpy(...a),
      post: (...a: unknown[]) => postSpy(...a),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigateSpy };
});

const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const { RfqCreatePage } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqCreatePage');

const QUOTE_EN = JSON.parse(
  readFileSync(resolve(process.cwd(), '../packages/modules/quote_requests/i18n/en.json'), 'utf8'),
) as Record<string, string>;
const q = (key: string, params: Record<string, string | number> = {}): string => {
  const value = QUOTE_EN[key];
  if (value === undefined) throw new Error(`no quote_requests key ${key}`);
  return value.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name] ?? `{${name}}`));
};

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BRANCH = ID(10);
const ROOT = ID(11);
const LINKED = ID(12);
const BRANCH_USER = ID(20);
const HQ_USER = ID(21);
const HQ_NO_ROLLUP = ID(22);
const PLN = ID(30);
const EUR = ID(31);
const CREATE = '/api/v1/admin/quote-requests';
const ADDRESS = { recipientName: 'Acc', street: 'Main 1', city: 'Gdańsk', postalCode: '80-001', country: 'PL' };

const SEARCH = {
  items: [
    { organizationId: BRANCH, name: 'Branch North', taxId: '1111111111', depth: 1, isRoot: false, root: { organizationId: ROOT, name: 'Head Office SA', taxId: '2222222222' } },
    { organizationId: ROOT, name: 'Head Office SA', taxId: '2222222222', depth: 0, isRoot: true, root: { organizationId: ROOT, name: 'Head Office SA', taxId: '2222222222' } },
  ],
};

let preset: string | null = null;
let candidatesFail = false;
/** Every account the branch lists is inactive or blocked (D-3). */
let noEligibleContacts = false;
/** The branch search also finds a company with no tree under it (checkpoint B nit). */
let standaloneInSearch = false;
const SOLO = ID(14);
/** When set, the candidates answer depends on the channel read (CR-2): see `channelCandidates`. */
let byChannel: ((salesChannelId: string) => { candidates: unknown[]; preset: string | null }) | null = null;
/** Holds the next candidates answer for this channel until released (D-5: a re-read in flight). */
let holdChannel: { id: string; release: () => void } | null = null;
const LINKED_2 = ID(13);

const PAYER = {
  linked: { organizationId: LINKED, name: 'Linked Payer', taxId: '3333333333', kind: 'linked', address: ADDRESS },
  linked2: { organizationId: LINKED_2, name: 'Second Payer', taxId: '4444444444', kind: 'linked', address: ADDRESS },
  root: { organizationId: ROOT, name: 'Head Office SA', taxId: '2222222222', kind: 'root', address: null },
  self: { organizationId: BRANCH, name: 'Branch North', taxId: '1111111111', kind: 'self', address: ADDRESS },
};

function candidates(salesChannelId = ''): unknown {
  if (byChannel !== null) {
    const answer = byChannel(salesChannelId);
    return { ...(base() as object), candidates: answer.candidates, preset: answer.preset };
  }
  return base();
}

function base(): unknown {
  if (noEligibleContacts) {
    return {
      ...(baseAnswer() as object),
      contacts: [
        { customerAccountId: BRANCH_USER, name: 'Piotr Lis', email: 'piotr@example.test', organizationId: BRANCH, role: 'branch', eligibility: 'inactive' },
        { customerAccountId: HQ_USER, name: 'Jan HQ', email: 'jan@hq.test', organizationId: ROOT, role: 'head_office', eligibility: 'blocked' },
      ],
    };
  }
  return baseAnswer();
}

function baseAnswer(): unknown {
  return {
    branch: { organizationId: BRANCH, name: 'Branch North', taxId: '1111111111', isRoot: false },
    root: { organizationId: ROOT, name: 'Head Office SA', taxId: '2222222222' },
    candidates: [
      { organizationId: LINKED, name: 'Linked Payer', taxId: '3333333333', kind: 'linked', address: ADDRESS },
      { organizationId: ROOT, name: 'Head Office SA', taxId: '2222222222', kind: 'root', address: null },
      { organizationId: BRANCH, name: 'Branch North', taxId: '1111111111', kind: 'self', address: ADDRESS },
    ],
    preset,
    contacts: [
      { customerAccountId: BRANCH_USER, name: 'Piotr Lis', email: 'piotr@example.test', organizationId: BRANCH, role: 'branch', eligibility: 'eligible' },
      { customerAccountId: HQ_USER, name: 'Jan HQ', email: 'jan@hq.test', organizationId: ROOT, role: 'head_office', eligibility: 'eligible' },
      { customerAccountId: HQ_NO_ROLLUP, name: 'Ola HQ', email: 'ola@hq.test', organizationId: ROOT, role: 'head_office', eligibility: 'no_rollup' },
    ],
  };
}

const CHANNELS = {
  organizationId: BRANCH,
  // The branch is assigned only to the PLN channel (US2-6).
  assignedSalesChannelIds: [PLN],
  options: [
    { id: PLN, code: 'pl', name: { 'en-US': 'Poland' }, active: true, systemDefault: true },
    { id: EUR, code: 'eu', name: { 'en-US': 'Euro zone' }, active: true, systemDefault: false },
  ],
};

const PRODUCT = { id: 'prod-1', sku: 'SKU-1', slug: 'p1', status: 'active', type: 'simple', name: 'Widget' };

beforeEach(() => {
  preset = null;
  candidatesFail = false;
  noEligibleContacts = false;
  standaloneInSearch = false;
  byChannel = null;
  holdChannel = null;
  getSpy.mockReset();
  postSpy.mockReset();
  navigateSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/admin/quote-requests/branch-search')) {
      return Promise.resolve({
        data: standaloneInSearch
          ? {
              items: [
                ...SEARCH.items,
                { organizationId: SOLO, name: 'Solo Company', taxId: '5555555555', depth: 0, isRoot: true, root: { organizationId: SOLO, name: 'Solo Company', taxId: '5555555555' } },
              ],
            }
          : SEARCH,
      });
    }
    if (path.startsWith('/api/v1/admin/quote-requests/party-candidates')) {
      if (candidatesFail) return Promise.reject(new Error('network'));
      const channel = new URLSearchParams(path.split('?')[1]).get('salesChannelId') ?? '';
      if (holdChannel !== null && holdChannel.id === channel) {
        return new Promise((resolveRead) => {
          holdChannel!.release = (): void => resolveRead({ data: candidates(channel) });
        });
      }
      return Promise.resolve({ data: candidates(channel) });
    }
    if (path === `/api/v1/admin/organizations/${BRANCH}/sales-channels`) {
      return Promise.resolve({ data: byChannel !== null ? { ...CHANNELS, assignedSalesChannelIds: [PLN, EUR] } : CHANNELS });
    }
    if (path === `/api/v1/admin/customers/${BRANCH_USER}`) {
      return Promise.resolve({
        data: { id: BRANCH_USER, email: 'piotr@example.test', firstName: 'Piotr', lastName: 'Lis', organizationId: BRANCH, organizationName: 'Branch North' },
      });
    }
    if (path.startsWith('/api/v1/admin/catalog/products')) return Promise.resolve({ data: [PRODUCT] });
    return Promise.resolve({ data: [] });
  });
  postSpy.mockImplementation((path: string, body?: unknown) =>
    Promise.resolve(
      path === '/api/v1/admin/price-books/resolve'
        ? answerEveryLine(body as ResolveBody, () => '10.00')
        : { data: { id: 'new-rfq-1', version: 1 } },
    ),
  );
});

function renderPage(params: Record<string, string> = {}): void {
  const query = new URLSearchParams(params).toString();
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/quote-requests/new${query ? `?${query}` : ''}`]}>
        <RfqCreatePage />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['quote_requests'] }) },
    ),
    { ...passthroughBundle('core', ['rfqCreate.submit', 'rfqCreate.items.quickSearch', 'rfqCreate.field.salesChannel']), quote_requests: QUOTE_EN },
  );
}

async function chooseBranch(): Promise<void> {
  const search = screen.getByRole('combobox', { name: q('parties.branch') });
  await userEvent.type(search, 'Nor');
  await userEvent.click(await screen.findByRole('option', { name: new RegExp(q('parties.branch.option', { name: 'Branch North', root: 'Head Office SA' })) }));
}

async function addLine(): Promise<void> {
  const quick = screen.getByRole('combobox', { name: 'rfqCreate.items.quickSearch' });
  await userEvent.type(quick, 'Wid');
  await userEvent.click(await screen.findByRole('option', { name: /Widget/ }));
}

const saveButton = (): HTMLButtonElement => screen.getByRole('button', { name: 'rfqCreate.submit' }) as HTMLButtonElement;
const creates = () => postSpy.mock.calls.filter(([path]) => path === CREATE);

describe('RfqCreatePage — the customer branch first (199 T044)', () => {
  it('finds a branch by the branch search, naming it with its head office, then reads its candidates on the channel', async () => {
    renderPage();
    await chooseBranch();
    expect(getSpy).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/v1\/admin\/quote-requests\/branch-search\?q=Nor&limit=20$/));
    await waitFor(() =>
      expect(getSpy).toHaveBeenCalledWith(`/api/v1/admin/quote-requests/party-candidates?organizationId=${BRANCH}&salesChannelId=${PLN}`),
    );
    expect(await screen.findByLabelText(q('parties.contact'))).toBeTruthy();
  });

  // Owner manual test 2026-12-04, item 10: opened empty, the buyer list said only "Type at least 2
  // characters". The branch search takes no empty query (q.min(2), each match checked against the
  // operator's reach one Organization at a time), so the open list says what to type, and reads nothing.
  it('opened empty, the buyer list says what to type to find a buyer, and searches nothing yet', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('combobox', { name: q('parties.branch') }));
    const list = await screen.findByRole('listbox');
    // The tax ID is matched whole (findByTaxId is an exact match); only the name is a partial search.
    expect(list.textContent).toBe("Type at least 2 characters of the buyer's or its head office's name, or a full tax ID.");
    expect(getSpy.mock.calls.some(([path]) => String(path).includes('branch-search'))).toBe(false);
  });

  // Owner manual test 2026-12-04: the card holds buyer, payer and contact, so it is not "Customer".
  it('titles the parties card "Quote parties", from this module bundle', () => {
    renderPage();
    expect(screen.getByText('Quote parties')).toBeTruthy();
    expect(q('parties.section')).toBe('Quote parties');
  });

  it('groups the contacts branch / head office and hints that a no_rollup account will be refused on share', async () => {
    renderPage();
    await chooseBranch();
    const contact = await screen.findByLabelText(q('parties.contact'));
    expect(within(contact).getByRole('group', { name: q('parties.contact.group.branch', { name: 'Branch North' }) })).toBeTruthy();
    expect(within(contact).getByRole('group', { name: q('parties.contact.group.headOffice', { name: 'Head Office SA' }) })).toBeTruthy();
    await userEvent.selectOptions(contact, HQ_NO_ROLLUP);
    const hint = screen.getByText(q('parties.contact.noRollupHint'));
    expect(contact.getAttribute('aria-describedby')).toBe(hint.id);
  });

  // QA re-walk nit 9: in a half-width column the closed select cut the "— Head-office account" note.
  it('gives the contact select the full width of the card, like the buyer and channel fields', async () => {
    renderPage();
    await chooseBranch();
    const contact = await screen.findByLabelText(q('parties.contact'));
    const row = contact.closest('[aria-busy], .grid');
    expect(row?.className ?? '').not.toMatch(/grid-cols-2/);
  });

  // Owner manual test 2026-12-04, item 1: a closed native select shows only the chosen option's
  // text, so a head-office account is marked in the option itself, not only by its group.
  it('marks each head-office account as one, beside its eligibility, and leaves branch accounts unmarked', async () => {
    renderPage();
    await chooseBranch();
    const contact = await screen.findByLabelText(q('parties.contact'));
    const option = (id: string): string => (within(contact).getAllByRole('option') as HTMLOptionElement[]).find((o) => o.value === id)!.textContent ?? '';
    expect(option(HQ_USER)).toContain(q('parties.contact.role.head_office'));
    expect(option(HQ_NO_ROLLUP)).toContain(q('parties.contact.role.head_office'));
    expect(option(HQ_NO_ROLLUP)).toContain(q('parties.contact.eligibility.no_rollup'));
    expect(option(BRANCH_USER)).not.toContain(q('parties.contact.role.head_office'));
  });

  it('with several payer links and no preset refuses to save until the payer is picked, said at the field (R3-R1)', async () => {
    renderPage();
    await chooseBranch();
    const contact = await screen.findByLabelText(q('parties.contact'));
    await userEvent.selectOptions(contact, BRANCH_USER);
    await addLine();
    const payer = screen.getByLabelText(q('parties.payer')) as HTMLSelectElement;
    expect(payer.value).toBe('');
    const describedBy = payer.getAttribute('aria-describedby');
    expect(describedBy ? document.getElementById(describedBy)?.textContent : null).toBe(q('parties.payer.required'));
    expect(payer.getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(saveButton().disabled).toBe(true));
    // Said beside the disabled Save too, not only at the field.
    expect(screen.getAllByText(q('parties.payer.required')).length).toBe(2);

    await userEvent.selectOptions(payer, LINKED);
    expect(screen.getByText('Tax ID 3333333333 · Main 1, 80-001 Gdańsk, PL')).toBeTruthy();
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    await userEvent.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]![1]).toMatchObject({
      organizationId: BRANCH,
      customerAccountId: BRANCH_USER,
      payerOrganizationId: LINKED,
      salesChannelId: PLN,
    });
  });

  it('preselects the preset payer and names it on the create', async () => {
    preset = ROOT;
    renderPage();
    await chooseBranch();
    await userEvent.selectOptions(await screen.findByLabelText(q('parties.contact')), HQ_USER);
    expect((screen.getByLabelText(q('parties.payer')) as HTMLSelectElement).value).toBe(ROOT);
    expect(screen.queryByText(q('parties.payer.required'))).toBeNull();
    await addLine();
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    await userEvent.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]![1]).toMatchObject({ customerAccountId: HQ_USER, payerOrganizationId: ROOT });
  });

  it('offers only the branch assigned channels: a branch on the PLN channel gets no EUR option (US2-6)', async () => {
    renderPage();
    await chooseBranch();
    await userEvent.click(await screen.findByLabelText('rfqCreate.field.salesChannel'));
    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('Poland')]);
  });

  it('a failed candidates read says so with a retry, and nothing can be sent', async () => {
    candidatesFail = true;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderPage();
    await chooseBranch();
    expect((await screen.findAllByText(q('parties.candidates.error'))).length).toBeGreaterThan(0);
    await addLine();
    expect(saveButton().disabled).toBe(true);
    candidatesFail = false;
    await userEvent.click(screen.getByRole('button', { name: q('parties.retry') }));
    expect(await screen.findByLabelText(q('parties.contact'))).toBeTruthy();
  });

  it('opened with a customer, takes its Organization as the branch and the customer as the contact', async () => {
    preset = BRANCH;
    renderPage({ customerAccountId: BRANCH_USER });
    const contact = (await screen.findByLabelText(q('parties.contact'))) as HTMLSelectElement;
    await waitFor(() => expect(contact.value).toBe(BRANCH_USER));
    const branch = screen.getByRole('combobox', { name: q('parties.branch') }) as HTMLInputElement;
    await waitFor(() => expect(branch.value).toBe(q('parties.branch.option', { name: 'Branch North', root: 'Head Office SA' })));
    expect((screen.getByLabelText(q('parties.payer')) as HTMLSelectElement).value).toBe(BRANCH);
  });
});

// Checkpoint B nits: the gate says why Save waits before any branch is chosen, and the branch
// search calls a company with no tree under it a customer, not a head office.
describe('RfqCreatePage — before a branch, and a company with no tree (checkpoint B nits)', () => {
  it('says beside Save that the branch is to be chosen first', async () => {
    renderPage();
    expect(await screen.findByText(q('parties.branch.required'))).toBeTruthy();
    await chooseBranch();
    await waitFor(() => expect(screen.queryByText(q('parties.branch.required'))).toBeNull());
  });

  it('labels a head office with branches as such, and a standalone company as a customer', async () => {
    standaloneInSearch = true;
    renderPage();
    const search = screen.getByRole('combobox', { name: q('parties.branch') });
    await userEvent.type(search, 'Com');
    const standalone = await screen.findByRole('option', { name: /Solo Company/ });
    expect(standalone.textContent).toContain(q('parties.branch.standalone'));
    expect(standalone.textContent).not.toContain(q('parties.branch.headOffice'));
    const headOffice = screen.getByRole('option', { name: /^Head Office SA/ });
    expect(headOffice.textContent).toContain(q('parties.branch.headOffice'));
  });
});

// Checkpoint B D-3: a branch with no account that may receive the quote cannot be complied with
// by "choose the contact": the hint and the gate beside Save say there is none, and how to get one.
describe('RfqCreatePage — a branch with no eligible contact (D-3)', () => {
  it('says there is none, with a way out, at the field and beside Save', async () => {
    noEligibleContacts = true;
    renderPage();
    await chooseBranch();
    const contact = await screen.findByLabelText(q('parties.contact'));
    const describedBy = contact.getAttribute('aria-describedby');
    expect(describedBy ? document.getElementById(describedBy)?.textContent : null).toBe(q('parties.contact.noneHelp'));
    await addLine();
    expect(screen.getAllByText(q('parties.contact.noneHelp')).length).toBe(2);
    expect(screen.queryByText(q('parties.contact.required'))).toBeNull();
    expect(saveButton().disabled).toBe(true);
  });

  it('marks the contact invalid only once the operator has left it unchosen', async () => {
    renderPage();
    await chooseBranch();
    const contact = await screen.findByLabelText(q('parties.contact'));
    expect(contact.getAttribute('aria-invalid')).toBeNull();
    await userEvent.click(contact);
    await userEvent.tab();
    await waitFor(() => expect(contact.getAttribute('aria-invalid')).toBe('true'));
    await userEvent.selectOptions(contact, BRANCH_USER);
    expect(contact.getAttribute('aria-invalid')).toBeNull();
  });
});

/**
 * CR-2 (checkpoint B): the candidates are read again on each channel, and each answer has its own
 * preset (R3-R1, US1-3, US1-3a). A payer the operator never picked follows the answer; one they
 * picked stays while it is offered, and when it is dropped the screen says so (D-5). The fixture
 * answers differently per `salesChannelId`, so a kept stale preset is visible.
 */
describe('RfqCreatePage — the payer follows each channel answer (CR-2, D-5)', () => {
  async function chooseChannel(name: RegExp): Promise<void> {
    await userEvent.click(await screen.findByLabelText('rfqCreate.field.salesChannel'));
    await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name }));
  }
  const payerSelect = (): HTMLSelectElement => screen.getByLabelText(q('parties.payer')) as HTMLSelectElement;
  const lastCandidatesRead = (channel: string): Promise<void> =>
    waitFor(() =>
      expect(getSpy).toHaveBeenCalledWith(`/api/v1/admin/quote-requests/party-candidates?organizationId=${BRANCH}&salesChannelId=${channel}`),
    );

  it('a root preset on one channel is not kept on a channel with several links: nothing is preset and Save waits', async () => {
    byChannel = (channel) =>
      channel === EUR
        ? { candidates: [PAYER.linked, PAYER.linked2, PAYER.root, PAYER.self], preset: null }
        : { candidates: [PAYER.root, PAYER.self], preset: ROOT };
    renderPage();
    await chooseBranch();
    await userEvent.selectOptions(await screen.findByLabelText(q('parties.contact')), BRANCH_USER);
    await addLine();
    await chooseChannel(/Poland/);
    await lastCandidatesRead(PLN);
    await waitFor(() => expect(payerSelect().value).toBe(ROOT));
    await chooseChannel(/Euro zone/);
    await lastCandidatesRead(EUR);
    await waitFor(() => expect(payerSelect().value).toBe(''));
    expect(payerSelect().getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(saveButton().disabled).toBe(true));
  });

  it('a channel with one link presets that linked payer, not the earlier root (US1-3)', async () => {
    byChannel = (channel) =>
      channel === EUR ? { candidates: [PAYER.linked, PAYER.root, PAYER.self], preset: LINKED } : { candidates: [PAYER.root, PAYER.self], preset: ROOT };
    renderPage();
    await chooseBranch();
    await chooseChannel(/Poland/);
    await lastCandidatesRead(PLN);
    await waitFor(() => expect(payerSelect().value).toBe(ROOT));
    await chooseChannel(/Euro zone/);
    await lastCandidatesRead(EUR);
    await waitFor(() => expect(payerSelect().value).toBe(LINKED));
  });

  it('keeps a payer the operator picked while the new channel still offers it', async () => {
    byChannel = (channel) =>
      channel === EUR
        ? { candidates: [PAYER.linked, PAYER.linked2, PAYER.root, PAYER.self], preset: null }
        : { candidates: [PAYER.root, PAYER.self], preset: ROOT };
    renderPage();
    await chooseBranch();
    await chooseChannel(/Poland/);
    await lastCandidatesRead(PLN);
    await waitFor(() => expect(payerSelect().value).toBe(ROOT));
    await userEvent.selectOptions(payerSelect(), BRANCH);
    await chooseChannel(/Euro zone/);
    await lastCandidatesRead(EUR);
    await waitFor(() => expect(payerSelect().value).toBe(BRANCH));
    expect(screen.queryByText(q('parties.payer.reset'))).toBeNull();
  });

  it('says so when a payer the operator picked is dropped by the new channel, and starts from that answer preset', async () => {
    byChannel = (channel) =>
      channel === EUR
        ? { candidates: [PAYER.linked, PAYER.linked2, PAYER.root, PAYER.self], preset: null }
        : { candidates: [PAYER.root, PAYER.self], preset: ROOT };
    renderPage();
    await chooseBranch();
    await chooseChannel(/Euro zone/);
    await lastCandidatesRead(EUR);
    await waitFor(() => expect(payerSelect().value).toBe(''));
    await userEvent.selectOptions(payerSelect(), LINKED_2);
    await chooseChannel(/Poland/);
    await lastCandidatesRead(PLN);
    await waitFor(() => expect(payerSelect().value).toBe(ROOT));
    const said = screen.getByText(q('parties.payer.reset'));
    expect(said.closest('[role="status"]')).not.toBeNull();
  });

  it('keeps the contact and payer fields on screen while the new channel is read, marked busy (D-5)', async () => {
    byChannel = () => ({ candidates: [PAYER.root, PAYER.self], preset: ROOT });
    renderPage();
    await chooseBranch();
    await chooseChannel(/Poland/);
    await lastCandidatesRead(PLN);
    await userEvent.selectOptions(await screen.findByLabelText(q('parties.contact')), BRANCH_USER);
    holdChannel = { id: EUR, release: () => undefined };
    await chooseChannel(/Euro zone/);
    await lastCandidatesRead(EUR);
    const contact = screen.getByLabelText(q('parties.contact')) as HTMLSelectElement;
    expect(contact.value).toBe(BRANCH_USER);
    expect(contact.closest('[aria-busy="true"]')).not.toBeNull();
    // Nothing is sent on the earlier channel's answer.
    expect(saveButton().disabled).toBe(true);
    holdChannel.release();
    await waitFor(() => expect(contact.closest('[aria-busy="true"]')).toBeNull());
    expect((screen.getByLabelText(q('parties.contact')) as HTMLSelectElement).value).toBe(BRANCH_USER);
  });
});

/**
 * Follow-up to #2291 (PR B, review nit on `RfqCreatePage.tsx:811-815`) — the payer list can go
 * stale between the read and the save (a payer link revoked meanwhile). The create then answers
 * `422 RFQ_PAYER_NOT_CANDIDATE`; the screen re-reads the candidates, so the operator picks from
 * what is true now instead of resending the same refused payer.
 */
describe('RfqCreatePage — a refused payer re-reads the candidates', () => {
  it('after RFQ_PAYER_NOT_CANDIDATE the candidates are read again and the dropped payer is said to be reset', async () => {
    let revoked = false;
    byChannel = () =>
      revoked
        ? { candidates: [PAYER.linked2, PAYER.root, PAYER.self], preset: LINKED_2 }
        : { candidates: [PAYER.linked, PAYER.linked2, PAYER.root, PAYER.self], preset: null };
    postSpy.mockImplementation((path: string, body?: unknown) => {
      if (path === CREATE) {
        revoked = true;
        return Promise.reject(
          new ApiError(422, { error: { code: 'RFQ_PAYER_NOT_CANDIDATE', message: 'The payer is not a candidate.', details: { code: 'not_candidate' } } }),
        );
      }
      return Promise.resolve(answerEveryLine(body as ResolveBody, () => '10.00'));
    });
    const reads = (): number => getSpy.mock.calls.filter(([path]) => String(path).startsWith('/api/v1/admin/quote-requests/party-candidates')).length;
    renderPage();
    await chooseBranch();
    // The branch is on two channels here, so one is chosen (as in the channel tests above).
    await userEvent.click(await screen.findByLabelText('rfqCreate.field.salesChannel'));
    await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: /Poland/ }));
    await userEvent.selectOptions(await screen.findByLabelText(q('parties.contact')), BRANCH_USER);
    await addLine();
    const payer = (): HTMLSelectElement => screen.getByLabelText(q('parties.payer')) as HTMLSelectElement;
    await waitFor(() => expect(within(payer()).queryByRole('option', { name: /Linked Payer/ })).not.toBeNull());
    await userEvent.selectOptions(payer(), LINKED);
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    const before = reads();
    await userEvent.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));
    await waitFor(() => expect(reads()).toBe(before + 1));
    await waitFor(() => expect(payer().value).toBe(LINKED_2));
    expect(within(payer()).queryByRole('option', { name: /Linked Payer/ })).toBeNull();
    expect(screen.getByText(q('parties.payer.reset'))).toBeTruthy();
  });
});

/**
 * Follow-up to #2291 (PR B) — the branch search replaced the customer search on the create
 * screen, and with it the only readers of two core keys. They are gone from both shipped
 * languages, so a deployment override of them is not mistaken for a live string.
 */
describe('RfqCreatePage — the core bundle keeps no key of the old customer search', () => {
  it.each(['en', 'pl'])('%s', (locale) => {
    const core = JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/_i18n/i18n/${locale}.json`), 'utf8')) as Record<string, string>;
    expect(core).not.toHaveProperty(['rfqCreate.empty.customers']);
    expect(core).not.toHaveProperty(['rfqCreate.placeholder.customer']);
  });
});
