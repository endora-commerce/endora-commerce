// @vitest-environment jsdom
import axe from 'axe-core';
import { renderToString } from 'react-dom/server';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RelatedQuote } from '@endora-commerce/contracts';
import { RfqRelatedQuotes } from '../../components/rfq/RfqRelatedQuotes';
import type { RfqDetail, RfqEvent } from '../../lib/api/rfq';
import { StorefrontApiError } from '../../lib/api/client';
import { QUOTE_REQUEST_ERRORS } from '../../lib/quote-requests/quote-request-errors';
import { quoteRequestErrorText } from '../../lib/quote-requests/error-notice';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * `specs/219-quote-base-document/` (FR-021 – FR-023, FR-050, FR-054, DR-9; contracts/ui.md §1, §3) —
 * the customer's quote page shows the other quotes of the chain the reply names, and nothing it
 * does not: the base quote, the newer quotes, the history entries naming them, and on every
 * *Superseded* quote one note saying it was replaced, with or without a link to the newer one.
 */

const t = tForLocale('en-US');
const REPLACED = t('account.quoteRequest.error.RFQ_SUPERSEDED');

const A: RelatedQuote = { id: 'aaaaaaaa-0000-4000-8000-000000000001', businessId: 'RFQ-0005', status: 'Superseded' };
const B1: RelatedQuote = { id: 'bbbbbbbb-0000-4000-8000-000000000001', businessId: 'RFQ-0009', status: 'Pending' };
const B2: RelatedQuote = { id: 'bbbbbbbb-0000-4000-8000-000000000002', businessId: 'RFQ-0012', status: 'Approved' };

function dom(markup: string): HTMLElement {
  const host = document.createElement('main');
  host.innerHTML = markup;
  document.body.replaceChildren(host);
  return host;
}

function links(root: ParentNode): Array<{ name: string; href: string | null }> {
  return [...root.querySelectorAll('a')].map((a) => ({ name: a.textContent?.trim() ?? '', href: a.getAttribute('href') }));
}

function section(props: Partial<Parameters<typeof RfqRelatedQuotes>[0]>): HTMLElement {
  return dom(renderToString(<RfqRelatedQuotes status="Approved" locale="en-US" {...props} />));
}

describe('RfqRelatedQuotes — the chain the reply names', () => {
  it.each([
    ['no related quote', { baseQuote: null, derivedQuotes: [] }],
    ['an older backend that sends neither key', {}],
  ])('renders nothing for %s', (_label, reply) => {
    expect(renderToString(<RfqRelatedQuotes status="Approved" locale="en-US" {...reply} />)).toBe('');
  });

  it('names each quote by a real link to its page, base first, newer ones newest first, with the status as text', () => {
    const root = section({ baseQuote: { ...A, status: 'Canceled' }, derivedQuotes: [B2, B1] });
    expect(links(root)).toEqual([
      { name: '#RFQ-0005', href: `/quote-requests/${A.id}` },
      { name: '#RFQ-0012', href: `/quote-requests/${B2.id}` },
      { name: '#RFQ-0009', href: `/quote-requests/${B1.id}` },
    ]);
    // Each link sits under its own term, so a base quote never reads as a newer one.
    const terms = [...root.querySelectorAll('dt')].map((dt) => dt.textContent);
    expect(terms).toEqual([t('account.quoteRequest.basedOn'), t('account.quoteRequest.newerQuote')]);
    const [based, newer] = [...root.querySelectorAll('dd')];
    expect(based!.textContent).toContain(t('account.quoteRequestStatus.canceled'));
    expect(newer!.textContent).toContain(t('account.quoteRequestStatus.approved'));
    expect(newer!.textContent).toContain(t('account.quoteRequestStatus.pending'));
  });

  it.each([
    ['with the newer quote readable', [B1], [{ name: '#RFQ-0009', href: `/quote-requests/${B1.id}` }]],
    ['without it (DR-9)', [], []],
  ])('says a Superseded quote was replaced, once and before any link, %s', (_label, derivedQuotes, expected) => {
    const root = section({ status: 'Superseded', baseQuote: null, derivedQuotes });
    const notes = root.querySelectorAll('[role="note"]');
    expect(notes).toHaveLength(1);
    expect(notes[0]!.textContent).toBe(REPLACED);
    expect(links(root)).toEqual(expected);
    const first = root.querySelector('a');
    if (first) expect(notes[0]!.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says nothing about replacement on a quote that is not Superseded', () => {
    const root = section({ status: 'Approved', derivedQuotes: [B1] });
    expect(links(root)).toHaveLength(1);
    expect(root.querySelector('[role="note"]')).toBeNull();
  });

  it('has no WCAG 2.2 AA violation axe can find', async () => {
    const root = section({ status: 'Superseded', baseQuote: { ...A, status: 'Completed' }, derivedQuotes: [B2, B1] });
    const result = await axe.run(root, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      // jsdom computes no colour; the badge tone's contrast is `test/theme`'s.
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  }, 60_000);
});

describe('a refused action on a Superseded quote (FR-054)', () => {
  it('carries RFQ_SUPERSEDED to the page, which says the quote was replaced', () => {
    const refusal = new StorefrontApiError(409, 'RFQ_SUPERSEDED', 'This quote was replaced by a newer one.');
    const code = QUOTE_REQUEST_ERRORS.failureCode(refusal, 'ACCEPT_FAILED');
    expect(code).toBe('RFQ_SUPERSEDED');
    expect(quoteRequestErrorText({ error: code }, {}, 'en-US')).toBe(REPLACED);
  });
});

// ── The page the router calls ────────────────────────────────────────────────────────────────────

const RFQ_ID = 'cccccccc-0000-4000-8000-000000000001';

const event = (over: Partial<RfqEvent> & Pick<RfqEvent, 'id' | 'eventType'>): RfqEvent => ({
  actorCustomerAccountId: null,
  actorRoleLabel: null,
  payload: {},
  revisionId: null,
  createdAt: '2026-10-02T10:00:00.000Z',
  ...over,
});

const detail: RfqDetail = {
  id: RFQ_ID,
  businessId: 'RFQ-0007',
  organizationId: 'org-1',
  customerAccountId: 'acc-1',
  status: 'Superseded',
  awaitingCustomerRevisionAcceptance: false,
  currentRevisionNumber: 1,
  lastCustomerSeenRevisionNumber: 1,
  headerNote: null,
  cancellationReason: null,
  items: [],
  events: [],
  comparisonAgainstLastSeen: null,
  submittedAt: null,
  approvedAt: null,
  canceledAt: null,
  completedAt: null,
  expiredAt: null,
  expiresAt: null,
  convertedOrderId: null,
  currency: 'EUR',
  parties: {
    branch: { organizationId: 'org-1', name: 'Branch North Ltd', taxId: null, address: null, deleted: false },
    payer: null,
    contact: { customerAccountId: 'acc-1', name: 'Anna Nowak', email: 'anna@example.test', organizationId: 'org-1', role: 'branch', status: 'active' },
  },
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-02T10:00:00.000Z',
  version: 3,
};

const reply = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'session-cookie' }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale: 'en-US', ctx: { locale: 'en-US' } }),
}));
vi.mock('../../lib/actions/cart', () => ({
  getCommerceViewerAction: async () => ({ abilities: { editCart: true, requestQuote: true }, organizationId: 'org-1' }),
}));
vi.mock('../../lib/api/rfq', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api/rfq')>('../../lib/api/rfq');
  return { ...actual, getRfqById: async () => reply.current };
});

async function renderPage(rfq: RfqDetail, search: { error?: string } = {}): Promise<HTMLElement> {
  reply.current = rfq;
  const { default: Page } = await import('../../app/(account)/quote-requests/[id]/page');
  const element = await Page({ params: Promise.resolve({ id: RFQ_ID }), searchParams: Promise.resolve(search) });
  return dom(renderToString(element as ReactElement));
}

beforeEach(() => {
  reply.current = null;
});

describe('quote page — a Superseded quote', () => {
  it('shows the status as text in the draft tone, the note under the meta line, and only Submit again', async () => {
    const root = await renderPage({ ...detail, derivedQuotes: [B1] });
    const badge = root.querySelector('h1 + .industria-status')!;
    expect(badge.textContent).toBe(t('account.quoteRequestStatus.superseded'));
    expect(badge.classList.contains('industria-status--draft')).toBe(true);

    const note = root.querySelector('[role="note"]')!;
    expect(note.textContent).toBe(REPLACED);
    // Reading order: heading, meta line, the note, then who the quote is for.
    const meta = root.querySelector('h1')!.parentElement!.nextElementSibling!;
    expect(meta.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const parties = [...root.querySelectorAll('*')].find((el) => el.textContent === 'Branch North Ltd')!;
    expect(note.compareDocumentPosition(parties) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const buttons = [...root.querySelectorAll('button')].map((b) => b.textContent);
    expect(buttons).toEqual([t('quoteRequests.resubmit')]);
  });

  it('an action refused for it says the sentence once, in the alert, not again in the note', async () => {
    const root = await renderPage({ ...detail, derivedQuotes: [B1] }, { error: 'RFQ_SUPERSEDED' });
    const said = [...root.querySelectorAll('*')].filter((el) => el.childElementCount === 0 && el.textContent === REPLACED);
    expect(said).toHaveLength(1);
    expect(said[0]!.closest('[role="alert"]')).not.toBeNull();
    expect(root.querySelector('[role="note"]')).toBeNull();
  });

  it('links the history entries that name a readable quote, and says a link-less replacement without one', async () => {
    const root = await renderPage({
      ...detail,
      events: [
        event({ id: 'e1', eventType: 'shared', relatedQuote: A }),
        event({ id: 'e2', eventType: 'derived-quote-created', relatedQuote: B2 }),
        event({ id: 'e3', eventType: 'superseded', relatedQuote: null }),
        event({ id: 'e4', eventType: 'note-added' }),
      ],
    });
    const heading = [...root.querySelectorAll('h2')].find((h) => h.textContent === t('account.quoteRequest.history'))!;
    const history = [...heading.parentElement!.querySelectorAll('li')];
    expect(history.map((li) => links(li))).toEqual([
      [{ name: '#RFQ-0005', href: `/quote-requests/${A.id}` }],
      [{ name: '#RFQ-0012', href: `/quote-requests/${B2.id}` }],
      [],
      [],
    ]);
    expect(history[0]!.textContent).toContain(t('account.quoteRequest.event.createdBasedOn'));
    expect(history[1]!.textContent).toContain(t('account.quoteRequest.event.derivedQuoteCreated'));
    expect(history[2]!.textContent).toContain(t('account.quoteRequest.event.superseded'));
  });
});
