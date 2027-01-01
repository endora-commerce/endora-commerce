import { describe, expect, it } from 'vitest';
import {
  boardAddressRedirect,
  fromSavedOpportunityView,
  opportunityHref,
  opportunityLinkText,
  opportunityTitleBesideLink,
  readListFilters,
  readListSort,
  readOpportunityView,
  toSavedOpportunityView,
  withBoardFilters,
  withListFilters,
  withListSort,
  withOpportunityView,
  withoutOpportunityFilters,
} from './opportunity-address.js';
import { NO_SHARED_FILTERS } from '../components/OpportunityFilterFields.js';

/**
 * Issue #1558 (UX audit WORK-07, DEC-13) — the Opportunities list and the board
 * are one page, `/crm/opportunities`, the board at `?view=board`. **One address
 * holds the filters of both views**: switching view keeps every parameter, so
 * the filters the two views share carry over, and each view's own ones wait in
 * the address for it. Each view writes only the parameters it owns.
 */

const ORG = '00000000-0000-4000-8000-000000000001';
const params = (text: string): URLSearchParams => new URLSearchParams(text);

describe('the view in the address', () => {
  it('is the list without `view`, the board with `view=board`, and the list for anything else', () => {
    expect(readOpportunityView(params(''))).toBe('list');
    expect(readOpportunityView(params('view=board'))).toBe('board');
    expect(readOpportunityView(params('view=kanban'))).toBe('list');
  });

  it('switches view keeping every filter, the list being the bare address', () => {
    const address = params('q=fleet&state=open&f.custom:vip.is=true&cf.segment.in=smb');
    const board = withOpportunityView(address, 'board');
    expect(board.get('view')).toBe('board');
    expect(board.get('q')).toBe('fleet');
    expect(board.get('state')).toBe('open');
    expect(board.get('f.custom:vip.is')).toBe('true');
    expect(board.get('cf.segment.in')).toBe('smb');
    const list = withOpportunityView(board, 'list');
    expect(list.has('view')).toBe(false);
    expect(list.toString()).toBe(address.toString());
  });
});

describe('the list\'s filters in the address', () => {
  it('reads the shared filters the board writes, and the list\'s own state and status', () => {
    const read = readListFilters(params(`q=fleet&organizationId=${ORG}&assignee=me&state=won&status=negotiation`));
    expect(read.shared).toMatchObject({ q: 'fleet', organizationId: ORG, assignee: 'me' });
    expect(read.state).toBe('won');
    expect(read.statusCode).toBe('negotiation');
  });

  it('leaves out a state or a status that is not of its shape', () => {
    const read = readListFilters(params(`state=maybe&status=${'x'.repeat(200)}`));
    expect(read.state).toBe('');
    expect(read.statusCode).toBe('');
  });

  it('writes its filters without touching the board\'s card-field filters, the custom fields, the view or the sort', () => {
    const before = params('view=board&sort=value:desc&f.custom:vip.is=true&cf.segment.in=smb&q=old&state=open');
    const after = withListFilters(before, {
      shared: { ...NO_SHARED_FILTERS, q: 'new', organizationId: ORG },
      state: '',
      statusCode: 'won',
    });
    expect(after.get('view')).toBe('board');
    expect(after.get('sort')).toBe('value:desc');
    expect(after.get('f.custom:vip.is')).toBe('true');
    expect(after.get('cf.segment.in')).toBe('smb');
    expect(after.get('q')).toBe('new');
    expect(after.get('organizationId')).toBe(ORG);
    expect(after.has('state')).toBe(false);
    expect(after.get('status')).toBe('won');
  });

  it('drops the board\'s contact-person filter with the Organization it was chosen in', () => {
    const before = params(`organizationId=${ORG}&f.builtin:contact.in=${ORG}&f.custom:vip.is=true`);
    const same = withListFilters(before, { shared: { ...NO_SHARED_FILTERS, organizationId: ORG }, state: '', statusCode: '' });
    expect(same.get('f.builtin:contact.in')).toBe(ORG);
    const other = withListFilters(before, { shared: NO_SHARED_FILTERS, state: '', statusCode: '' });
    expect(other.has('f.builtin:contact.in')).toBe(false);
    expect(other.get('f.custom:vip.is')).toBe('true');
  });

  it('keeps the sort in the address, the default one out of it', () => {
    expect(readListSort(params(''))).toBe('createdAt:desc');
    expect(readListSort(params('sort=value:desc'))).toBe('value:desc');
    expect(readListSort(params('sort=title:asc'))).toBe('createdAt:desc');
    expect(withListSort(params('q=a'), 'value:desc').toString()).toBe('q=a&sort=value%3Adesc');
    expect(withListSort(params('q=a&sort=value:desc'), 'createdAt:desc').toString()).toBe('q=a');
  });
});

describe('the board\'s filters in the address', () => {
  it('writes the shared and card-field filters without touching the list\'s own, the view or the sort', () => {
    const before = params('view=board&sort=value:desc&state=open&status=won&cf.segment.in=smb&q=old&f.custom:vip.is=true');
    const after = withBoardFilters(before, {
      shared: { ...NO_SHARED_FILTERS, assignee: 'unassigned' },
      fields: { 'custom:seats': { min: '5' } },
    });
    expect(after.get('view')).toBe('board');
    expect(after.get('sort')).toBe('value:desc');
    expect(after.get('state')).toBe('open');
    expect(after.get('status')).toBe('won');
    expect(after.get('cf.segment.in')).toBe('smb');
    expect(after.has('q')).toBe(false);
    expect(after.has('f.custom:vip.is')).toBe(false);
    expect(after.get('assignee')).toBe('unassigned');
    expect(after.get('f.custom:seats.min')).toBe('5');
  });
});

describe('clearing the filters', () => {
  it('clears every filter of both views and keeps the view and the sort', () => {
    const cleared = withoutOpportunityFilters(
      params(`view=board&sort=value:desc&q=a&organizationId=${ORG}&state=open&status=won&cf.segment.in=smb&f.custom:vip.is=true`),
    );
    expect(cleared.toString()).toBe('view=board&sort=value%3Adesc');
  });
});

describe('the board\'s former address', () => {
  it('lands a bookmark on the board view of the one page, its filters kept', () => {
    expect(boardAddressRedirect('')).toBe('/crm/opportunities?view=board');
    expect(boardAddressRedirect('?assignee=me&f.custom:lead_source.in=referral')).toBe(
      '/crm/opportunities?assignee=me&f.custom%3Alead_source.in=referral&view=board',
    );
  });
});

/**
 * Issue #1734 — a saved view of the Opportunities page. One view serves the
 * list and the board, as the address does: it stores every filter of both
 * views and the list's sort, never the view itself, and applying it replaces
 * every filter and the sort while the page stays in the view it is in.
 */
describe('a saved view of the page', () => {
  const EVERYTHING =
    `view=board&sort=value:desc&q=a&organizationId=${ORG}&assignee=me&tagId=t1&tagId=t2` +
    '&state=open&status=won&cf.segment.in=smb&f.custom:vip.is=true';

  it('stores every filter of both views and the list sort, and not the view', () => {
    expect(toSavedOpportunityView(params(EVERYTHING))).toEqual({
      filters: {
        q: 'a',
        organizationId: ORG,
        assignee: 'me',
        tagId: ['t1', 't2'],
        state: 'open',
        status: 'won',
        'cf.segment.in': 'smb',
        'f.custom:vip.is': 'true',
      },
      sort: { field: 'value', dir: 'desc' },
    });
  });

  it('stores no sort for the default order, and nothing the page does not read', () => {
    expect(toSavedOpportunityView(params('state=lost&page=2&colour=red'))).toEqual({
      filters: { state: 'lost' },
      sort: null,
    });
  });

  it('applies a view: every filter and the sort replaced, the view kept', () => {
    const next = fromSavedOpportunityView(
      {
        filters: { state: 'won', tagId: ['t1', 't2'], 'f.custom:vip.is': 'true', 'cf.segment.in': 'smb' },
        sort: { field: 'expectedCloseDate', dir: 'asc' },
      },
      params(`view=board&q=old&organizationId=${ORG}&state=open&sort=value:desc`),
    );
    expect(next.get('view')).toBe('board');
    expect(next.get('q')).toBeNull();
    expect(next.get('organizationId')).toBeNull();
    expect(next.get('state')).toBe('won');
    expect(next.getAll('tagId')).toEqual(['t1', 't2']);
    expect(next.get('f.custom:vip.is')).toBe('true');
    expect(next.get('cf.segment.in')).toBe('smb');
    expect(readListSort(next)).toBe('expectedCloseDate:asc');
  });

  it('drops what the page does not read: an unknown key, a non-text value, a sort it does not offer', () => {
    const next = fromSavedOpportunityView(
      { filters: { colour: 'red', state: 7, q: 'kept' }, sort: { field: 'title', dir: 'asc' } },
      params('sort=value:desc'),
    );
    expect(next.toString()).toBe('q=kept');
  });

  it('reopens the address it was saved from', () => {
    const saved = toSavedOpportunityView(params(EVERYTHING));
    const reopened = fromSavedOpportunityView(saved, params('view=board'));
    expect(readListFilters(reopened)).toEqual(readListFilters(params(EVERYTHING)));
    expect(readListSort(reopened)).toBe('value:desc');
    expect(reopened.get('f.custom:vip.is')).toBe('true');
  });
});

/**
 * `specs/209-quote-led-crm/` research R-13, A-4 — one decision for every link to an Opportunity:
 * its own page, the quote page for an active quote's Opportunity, or no link at all for a reader
 * who may not open quotes.
 */
describe('where a link to an Opportunity leads', () => {
  const OPP = '00000000-0000-4000-8000-0000000000b1';
  const QUOTE = '00000000-0000-4000-8000-0000000000a1';
  const classic = { id: OPP };
  const quotes = { id: OPP, quoteRequest: { id: QUOTE, businessId: 'RFQ-0042' } };
  const everything = (): boolean => true;
  const noQuotes = (code: string): boolean => code !== 'rfqs:handle' && code !== 'rfqs:read';
  const readsQuotes = (code: string): boolean => code === 'rfqs:read';

  it('leads a classic Opportunity to its own page, with the tab and the Event asked for', () => {
    expect(opportunityHref(classic, noQuotes)).toBe(`/crm/opportunities/${OPP}`);
    expect(opportunityHref(classic, everything, { tab: 'events', event: 'e1' })).toBe(
      `/crm/opportunities/${OPP}?tab=events&event=e1`,
    );
    expect(opportunityHref(classic, everything, { tab: 'overview' })).toBe(`/crm/opportunities/${OPP}`);
  });

  it("leads a quote's Opportunity to the quote page, its tabs mapped to the quote page's ids", () => {
    expect(opportunityHref(quotes, everything)).toBe(`/quote-requests/${QUOTE}`);
    expect(opportunityHref(quotes, everything, { tab: 'events', event: 'e1' })).toBe(
      `/quote-requests/${QUOTE}?tab=crm.events&event=e1`,
    );
    for (const tab of ['notes', 'messages', 'attachments', 'history']) {
      expect(opportunityHref(quotes, everything, { tab })).toBe(`/quote-requests/${QUOTE}?tab=crm.${tab}`);
    }
    // The overview and links have no place on the quote page; a contributed tab keeps its id.
    expect(opportunityHref(quotes, everything, { tab: 'links' })).toBe(`/quote-requests/${QUOTE}`);
    expect(opportunityHref(quotes, everything, { tab: 'tasks' })).toBe(`/quote-requests/${QUOTE}?tab=tasks`);
  });

  it('issue #3238 — leads a reader holding rfqs:read alone to the quote page', () => {
    expect(opportunityHref(quotes, readsQuotes)).toBe(`/quote-requests/${QUOTE}`);
  });

  it("gives no link to a reader who may not open quotes (A-4), and names the quote's number", () => {
    expect(opportunityHref(quotes, noQuotes)).toBeNull();
    expect(opportunityHref(quotes, noQuotes, { tab: 'events', event: 'e1' })).toBeNull();
    const t = (key: string, params?: Record<string, string | number>): string => `${key}:${params?.['number']}`;
    expect(opportunityLinkText(quotes, 'OPP-7', t)).toBe('quoteLed.quoteName:RFQ-0042');
    expect(opportunityLinkText(classic, 'OPP-7', t)).toBe('OPP-7');
  });

  it.each([
    ["CRM's own title of a quote", { ...quotes, title: 'RFQ-0042 — Acme' }, 'Acme'],
    ['that title without an Organization', { ...quotes, title: 'RFQ-0042' }, ''],
    ["another quote's number", { ...quotes, title: 'RFQ-00421 — Acme' }, 'RFQ-00421 — Acme'],
    ['a title somebody wrote', { ...quotes, title: 'Fleet renewal' }, 'Fleet renewal'],
    ['no quote', { ...classic, title: 'RFQ-0042 — Acme' }, 'RFQ-0042 — Acme'],
  ])("beside the link, a title does not repeat the quote's number: %s", (_case, opportunity, shown) => {
    expect(opportunityTitleBesideLink(opportunity)).toBe(shown);
  });
});
