import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { RfqSection, RfqSectionList, RfqSummary } from '../../lib/api/rfq';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * `specs/225-quote-decline-reasons/` (FR-038, US3 #6) — the account quote list in two sections,
 * *Current* at `/quote-requests` and *Closed* at `/quote-requests/closed`: current first, both
 * counts on the navigation, the open section marked for assistive technology, and an empty
 * sentence of each section's own. The API module is the real one, so the request is under test too.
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
let session: string | null;

vi.mock('../../lib/session', () => ({ getSessionCookie: async () => session }));
vi.mock('../../lib/server-context', () => ({ getServerContext: async () => ({ locale: 'pl-PL' }) }));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => { throw new Error(`redirect ${to}`); },
}));

/** The API: a section answers its rows and the counts; without one, every quote and no counts. */
function answer(url: string): RfqSectionList {
  const section = new URL(url).searchParams.get('section');
  if (section === 'current' || section === 'closed') return sections[section];
  return { data: [...sections.current.data, ...sections.closed.data] };
}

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

const t = tForLocale('pl-PL');

describe('account quote-request list — Current and Closed sections (FR-038)', () => {
  beforeEach(() => {
    session = 'session-cookie';
    vi.stubGlobal('fetch', async (url: string) => Response.json(answer(url)));
    sections = {
      current: { data: [summary('c1', 'Pending'), summary('c2', 'Completed')], counts: { current: 2, closed: 3 } },
      closed: {
        data: [summary('x1', 'Canceled'), summary('x2', 'Expired'), summary('x3', 'Superseded')],
        counts: { current: 2, closed: 3 },
      },
    };
  });
  afterEach(() => vi.unstubAllGlobals());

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

  it('returns to the section that was asked for after signing in', async () => {
    session = null;
    await expect(render('closed')).rejects.toThrow('redirect /login?next=/quote-requests/closed');
  });

  it('shows one list without sections while the backend is an older one, which ignores the parameter', async () => {
    vi.stubGlobal('fetch', async (url: string) => Response.json(answer(url.split('?')[0]!)));
    const html = await render('current');
    expect(html).toContain('RFQ-c1');
    expect(html).toContain('RFQ-x1');
    expect(sectionLinks(html)).toEqual([]);
  });
});
