import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { OpportunityDetail } from '@endora-commerce/contracts';
import type { OrderStatusOption } from '../../api.js';

/**
 * The tabs of the Opportunity screen, as data
 * (`specs/143-crm-sales-opportunities/contracts/admin-surfaces.md` §1).
 *
 * **A story adds a tab by adding one file and one line here** — Notes and
 * Messages, Attachments, Change history each arrived that way — so the stories
 * that work on this screen in parallel meet in one array and not in the body of
 * `OpportunityDetail.tsx`. Each component is lazy: a tab nobody opens is never
 * downloaded.
 *
 * **The order is deliberate** (User Story 20, research N-DL3): what the deal is
 * about first, then the documents that make it up, then what is planned for it
 * (User Story 21), then the conversation in the order it is used — notes,
 * messages, files — and the audit trail last,
 * where a list's end is easy to find and nobody passes it on the way to work.
 *
 * **A tab's `id` is part of an address**: the screen selects a tab from
 * `?tab=<id>`, so an id that is renamed breaks every link somebody saved.
 *
 * Other modules add tabs of their own through the `opportunity.detail.tabs`
 * zone (`specs/183-record-tab-contributions/`); the screen puts them after
 * Events and before Notes — they are about what is planned for the deal — and
 * names none of them.
 */

/** What the page hands every tab. */
export interface OpportunityTabProps {
  opportunity: OpportunityDetail;
  /** Put a newer read of the Opportunity on screen (the answer of a write). */
  onChange: (next: OpportunityDetail) => void;
  /** Read the Opportunity again; resolves once the new read is on screen. */
  reload: () => Promise<void>;
  /**
   * `orders`' statuses, read once by the page (they need `orders:read`; without
   * it the list is empty and a status is shown by its code).
   */
  orderStatuses: readonly OrderStatusOption[];
  /**
   * `specs/209-quote-led-crm/` T061 — where the tab is drawn: the Opportunity's own page
   * (omitted) or the quote's page, where a tab words itself for that page (the messages are
   * *Internal messages*, beside the customer's quote messages).
   */
  host?: 'quote';
}

export interface OpportunityTab {
  id: string;
  /** Relative to the module's namespace. */
  labelKey: string;
  component: LazyExoticComponent<ComponentType<OpportunityTabProps>>;
  /**
   * A number to show on the tab's label — how many items are behind it. Zero is
   * not shown. It is read from the Opportunity the page already holds, never
   * from the tab's own list: the strip is drawn before any tab is opened, and a
   * list may be a capped page.
   */
  count?: (opportunity: OpportunityDetail) => number;
  /**
   * What the number is of, for the tab's accessible name — a template taking
   * `{label}` and `{count}`. A count of items needs none — the kit's
   * `RecordTabs` names it "Notes, items: 3" — and a tab that counts something
   * else says what.
   */
  countLabelKey?: string;
}

/** The tab a visit opens on when its address names none. */
export const DEFAULT_TAB_ID = 'overview';

/** The tab holding the linked Orders and Quote Requests. */
export const LINKS_TAB_ID = 'links';

/**
 * The tab holding the Opportunity's Events. A reminder's bell entry and every
 * calendar entry link to `?tab=events&event=<id>`, so this id is in addresses
 * the backend writes and is not renamed.
 */
export const EVENTS_TAB_ID = 'events';

/** The query parameter that names the selected tab. */
export const TAB_PARAM = 'tab';

export const OPPORTUNITY_TABS: readonly OpportunityTab[] = [
  {
    id: DEFAULT_TAB_ID,
    labelKey: 'opportunity.tabs.overview',
    component: lazy(() => import('./tabs/OverviewTab.js')),
  },
  // User Story 20 — the owner named this tab "Powiązania" / "Links".
  {
    id: LINKS_TAB_ID,
    labelKey: 'opportunity.tabs.links',
    component: lazy(() => import('./tabs/LinksTab.js')),
    count: (opportunity) => opportunity.links.length,
  },
  // User Story 21 — third, after what the deal is and what it consists of:
  // what happens next. The label counts the Events that have not ended yet —
  // "is anything planned?" — not a total that only grows (research N-CAL12;
  // kept by the owner on 2026-10-09 when the other tabs got their totals), and
  // its name says so.
  {
    id: EVENTS_TAB_ID,
    labelKey: 'opportunity.tabs.events',
    component: lazy(() => import('./tabs/EventsTab.js')),
    count: (opportunity) => opportunity.upcomingEventCount,
    countLabelKey: 'opportunity.tabs.upcoming',
  },
  {
    id: 'notes',
    labelKey: 'opportunity.tabs.notes',
    component: lazy(() => import('./tabs/NotesTab.js')),
    count: (opportunity) => opportunity.noteCount,
  },
  {
    id: 'messages',
    labelKey: 'opportunity.tabs.messages',
    component: lazy(() => import('./tabs/MessagesTab.js')),
    // Not how many there are: how many the person looking has not read. Opening
    // the tab reads them, and the number goes.
    count: (opportunity) => opportunity.unreadMessageCount,
    countLabelKey: 'opportunity.tabs.unread',
  },
  {
    id: 'attachments',
    labelKey: 'opportunity.tabs.attachments',
    component: lazy(() => import('./tabs/AttachmentsTab.js')),
    count: (opportunity) => opportunity.attachmentCount,
  },
  // User Story 11 — the owner named this tab "Change history" / "Historia zmian".
  {
    id: 'history',
    labelKey: 'opportunity.tabs.history',
    component: lazy(() => import('./tabs/HistoryTab.js')),
  },
];

/**
 * The ids of this screen's own tabs. A tab another module contributes
 * (`opportunity.detail.tabs`, `specs/183-record-tab-contributions/`) may not
 * take one: the screen's own tab wins and the contribution is not drawn.
 *
 * The kit reads those ids from the zone's host declaration
 * (`RECORD_TAB_HOSTS['opportunity.detail.tabs']` in
 * `@endora-commerce/contracts`, `specs/197-universal-record-tabs/` RT7), not
 * from here; `tabs.host-declaration.test.ts` holds the two equal, so a tab
 * added or retired here changes the declaration in the same merge request.
 */
export const OPPORTUNITY_TAB_IDS: readonly string[] = OPPORTUNITY_TABS.map((tab) => tab.id);

/**
 * The tab an address selects.
 *
 * `?tab=<id>` wins when it names a tab — one of this screen's, or one of
 * `contributedIds`, the contributed tabs the reader can see now. Without it, a
 * visit that comes back from creating a document (`?created=…`, the return
 * address this module hands the Order and Quote Request create screens) lands
 * on the Links tab, where the answer to "was it linked?" is. Anything else — a
 * bare address, an id nobody visible declares — is the default tab, and the
 * address is left as it is.
 */
export function tabFromSearch(search: URLSearchParams, contributedIds: readonly string[] = []): string {
  const asked = search.get(TAB_PARAM);
  if (asked && (OPPORTUNITY_TAB_IDS.includes(asked) || contributedIds.includes(asked))) return asked;
  if (search.has('created')) return LINKS_TAB_ID;
  return DEFAULT_TAB_ID;
}

/**
 * The query string that selects `tabId`, keeping every other parameter.
 * The default tab is the bare address, so a link to an Opportunity stays short.
 */
export function searchForTab(search: URLSearchParams, tabId: string): URLSearchParams {
  const next = new URLSearchParams(search);
  if (tabId === DEFAULT_TAB_ID && !next.has('created')) next.delete(TAB_PARAM);
  else next.set(TAB_PARAM, tabId);
  return next;
}
