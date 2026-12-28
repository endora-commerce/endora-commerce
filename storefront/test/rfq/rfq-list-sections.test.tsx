import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { RfqSection, RfqSectionList, RfqSummary } from '../../lib/api/rfq';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * `specs/225-quote-decline-reasons/` (FR-038, US3 #6) — the account quote list in two sections,
 * *Current* at `/quote-requests` and *Closed* at `/quote-requests/closed`: current first, both
 * counts on the navigation, the open section marked for assistive technology, and an empty
 * sentence of each section's own.
 */
function summary(id: string, status: RfqSummary['status']): RfqSummary {
  return {
    id,
    businessId: `RFQ-${id}`,
    organizationId: 'org-1',
    customerAccountId: 'acc-1',
    status,
    awaitingCustomerRevisionAcceptance: false,
    lineCount: 1,
    totalAtCustomerPrice: null,
    totalAtAgreedPrice: null,
    currency: 'PLN',
    submittedAt: '2026-10-01T10:00:00.000Z',
    expiresAt: null,
    createdAt: '2026-10-01T10:00:00.000Z',
    updatedAt: '2026-10-01T10:00:00.000Z',
    version: 1,
  };
}

let sections: Record<RfqSection, RfqSectionList>;

vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'session-cookie' }));
vi.mock('../../lib/server-context', () => ({ getServerContext: async () => ({ locale: 'pl' }) }));
vi.mock('../../lib/api/rfq', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api/rfq')>('../../lib/api/rfq');
  return { ...actual, listRfqSection: async (_session: string, section: RfqSection) => sections[section] };
});

async function render(section: RfqSection): Promise<string> {
  const page =
    section === 'current'
      ? (await import('../../app/(account)/quote-requests/page')).default
      : (await import('../../app/(account)/quote-requests/closed/page')).default;
  return renderToString((await page()) as React.ReactElement);
}

/** The section links in document order: their target, whether marked current, and their text. */
function sectionLinks(html: string): Array<{ href: string; current: boolean; text: string }> {
  const nav = /<nav[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '';
  return [...nav.matchAll(/<a([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({
    href: /href="([^"]*)"/.exec(m[1] ?? '')?.[1] ?? '',
    current: /aria-current="page"/.test(m[1] ?? ''),
    text: (m[2] ?? '').replace(/<[^>]*>/g, ''),
  }));
}

const t = tForLocale('pl');

describe('account quote-request list — Current and Closed sections (FR-038)', () => {
  beforeEach(() => {
    sections = {
      current: { data: [summary('c1', 'Pending'), summary('c2', 'Completed')], counts: { current: 2, closed: 3 } },
      closed: {
        data: [summary('x1', 'Canceled'), summary('x2', 'Expired'), summary('x3', 'Superseded')],
        counts: { current: 2, closed: 3 },
      },
    };
  });

  it('opens on the current quotes: current link first and marked, both counts shown, only current rows listed', async () => {
    const html = await render('current');
    const links = sectionLinks(html);
    expect(links.map((l) => [l.href.replace(/^\/pl/, ''), l.current])).toEqual([
      ['/quote-requests', true],
      ['/quote-requests/closed', false],
    ]);
    expect(links[0]!.text).toContain('2');
    expect(links[1]!.text).toContain('3');
    expect(html).toContain('RFQ-c1');
    expect(html).toContain('RFQ-c2');
    expect(html).not.toContain('RFQ-x1');
  });

  it('marks Closed as the open section on its own address and lists only closed rows', async () => {
    const html = await render('closed');
    expect(sectionLinks(html).map((l) => l.current)).toEqual([false, true]);
    expect(html).toContain('RFQ-x3');
    expect(html).not.toContain('RFQ-c1');
  });

  it('says that the current section is empty while closed quotes exist, and keeps the navigation to them', async () => {
    sections.current = { data: [], counts: { current: 0, closed: 3 } };
    const html = await render('current');
    expect(html).toContain(t('account.quoteRequests.emptyCurrent'));
    expect(html).not.toContain('<table');
    expect(sectionLinks(html)).toHaveLength(2);
  });

  it('says that the closed section is empty with a sentence of its own', async () => {
    sections.closed = { data: [], counts: { current: 2, closed: 0 } };
    const html = await render('closed');
    expect(html).toContain(t('account.quoteRequests.emptyClosed'));
    expect(html).not.toContain(t('account.quoteRequests.emptyCurrent'));
    expect(html).not.toContain('<table');
  });
});
