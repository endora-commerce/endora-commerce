import type {
  RfqStatus,
  AdminSearchFieldDescriptor,
  AdminSearchProvider,
  AdminSearchProviderQuery,
  TranslationLanguage,
} from '@endora-commerce/contracts';

/** What the Quote Request record type offers global search (`specs/150-admin-global-search/` FR-022). */
export const QUOTE_REQUEST_ADMIN_SEARCH_FIELDS: readonly AdminSearchFieldDescriptor[] = [
  { code: 'number', labelKey: 'adminSearch.field.number', defaultSelected: true, identifier: true },
  { code: 'organizationName', labelKey: 'adminSearch.field.organizationName', defaultSelected: true, identifier: false },
  { code: 'customer', labelKey: 'adminSearch.field.customer', defaultSelected: true, identifier: false },
  { code: 'customerNote', labelKey: 'adminSearch.field.customerNote', defaultSelected: false, identifier: false },
];

/** The bundle key of each status's label (the stored codes are English words with spaces). */
export const QUOTE_REQUEST_ADMIN_SEARCH_STATUS_KEYS: Readonly<Record<string, string>> = {
  'Created from admin': 'adminSearch.status.createdFromAdmin',
  Pending: 'adminSearch.status.pending',
  Canceled: 'adminSearch.status.canceled',
  Approved: 'adminSearch.status.approved',
  Completed: 'adminSearch.status.completed',
  Expired: 'adminSearch.status.expired',
  // `specs/219-quote-base-document/` (FR-050).
  Superseded: 'adminSearch.status.superseded',
} satisfies Record<RfqStatus, string>;

/**
 * `Created from admin` says who made the quote request, not where it stands;
 * the list names such a quote by its state instead (`rfqListStatus`). A result
 * has room for one label, so it names the sharing state, in the words of the
 * list's sharing filter.
 */
function statusKeyOf(row: QuoteRequestAdminSearchRow): string | undefined {
  if (row.status === 'Created from admin') {
    return row.sharedWithCustomer ? 'list.sharing.shared' : 'list.sharing.unshared';
  }
  return QUOTE_REQUEST_ADMIN_SEARCH_STATUS_KEYS[row.status];
}

export interface QuoteRequestAdminSearchQuery {
  readonly text: string;
  readonly likeEscaped: string;
  readonly isUuid: boolean;
  readonly fields: readonly string[];
  readonly limit: number;
}

export interface QuoteRequestAdminSearchRow {
  readonly id: string;
  readonly businessId: string;
  readonly organizationName: string | null;
  /** Submitted, or created when it never was. */
  readonly submittedAt: string | null;
  readonly status: string;
  readonly sharedWithCustomer: boolean;
}

export interface QuoteRequestAdminSearchProviderDeps {
  /** Ranked, `limit` rows at most, with the quote request list's visibility for `adminUserId`. */
  search(
    query: QuoteRequestAdminSearchQuery,
    adminUserId: string,
  ): Promise<{ rows: QuoteRequestAdminSearchRow[]; hasMore: boolean }>;
  /** This module's own bundle, in the request language. */
  translate(key: string, language: TranslationLanguage): Promise<string>;
}

/**
 * The Quote Request provider. Visibility is the quote request list's: the
 * `rfqs:read` or `rfqs:handle` gate its route enforces, and its organization visibility
 * (tenant scope, then the sales-representative rule for any role other than
 * the platform administrator) applied in the service's statement.
 */
export function createQuoteRequestAdminSearchProvider(
  deps: QuoteRequestAdminSearchProviderDeps,
): AdminSearchProvider {
  return {
    entityType: 'quote_requests.quote_request',
    moduleId: 'quote_requests',
    labelKey: 'adminSearch.group.label',
    icon: 'ClipboardList',
    requiredPermission: ['rfqs:read', 'rfqs:handle'],
    weight: 200,
    fields: QUOTE_REQUEST_ADMIN_SEARCH_FIELDS,
    async search(query: AdminSearchProviderQuery) {
      const { rows, hasMore } = await deps.search(
        {
          text: query.text,
          likeEscaped: query.likeEscaped,
          isUuid: query.isUuid,
          fields: query.fields,
          limit: query.limit,
        },
        query.adminUserId,
      );
      // The admin's medium date; the server does not know the browser's zone, so the day is UTC's.
      const day = new Intl.DateTimeFormat(query.language, { dateStyle: 'medium', timeZone: 'UTC' });
      const hits = await Promise.all(
        rows.map(async (row) => {
          const statusKey = statusKeyOf(row);
          const subtitle = [row.organizationName, row.submittedAt && day.format(new Date(row.submittedAt))]
            .filter((part): part is string => Boolean(part))
            .join(' · ');
          return {
            id: row.id,
            title: `#${row.businessId}`,
            subtitle: subtitle === '' ? null : subtitle,
            status: {
              code: row.status,
              label: statusKey === undefined ? row.status : await deps.translate(statusKey, query.language),
            },
            targetRoute: `/quote-requests/${row.id}`,
          };
        }),
      );
      return { hits, hasMore };
    },
  };
}
