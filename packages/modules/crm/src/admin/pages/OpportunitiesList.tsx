import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { StallBadge } from '../components/StallBadge.js';
import { OverdueBadge } from '../components/OverdueBadge.js';
import { OpportunityLink } from '../components/OpportunityLink.js';
import { CircleDollarSign, Plus } from 'lucide-react';
import {
  opportunityBoardCustomFieldRef,
  type CustomFieldFilters,
  type OpportunityFieldFilters,
  type OpportunitySummary,
  type OpportunityWorkflowStatus,
} from '@endora-commerce/contracts';
import {
  formatDateTime,
  statusBadgeStyle,
  useAuth,
  usePageSizePreference,
} from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EmptyState,
  Select,
} from '@endora-commerce/admin-kit/ui';
import {
  CustomFieldListFilters,
  ListPage,
  ListToolbar,
  ListToolbarSearch,
  ResponsiveTable,
  customFieldDisplayName,
  customFieldFilterRefusal,
  fitPageSize,
  pageSizesUpTo,
  pruneRemovedOptions,
  readCustomFieldFilterParams,
  toCustomFieldFiltersParam,
  useCustomFieldListFilterFields,
  withCustomFieldFilter,
  writeCustomFieldFilterParams,
  TagChips,
  ViewModeToggle,
  type ListPageLoad,
  type ResponsiveColumn,
} from '@endora-commerce/admin-kit/components';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { crmApi, MAX_PAGE_LIMIT, type OpportunityListParams, type OpportunitySort } from '../api.js';
import { AssigneeName } from '../components/AssigneeName.js';
import { OpportunitySavedViews } from '../components/OpportunitySavedViews.js';
import {
  LIST_MORE_FILTERS,
  LIST_PRIMARY_FILTERS,
  OpportunityFilterFields,
  hasSharedFilters,
  hiddenSharedFilterCount,
  sharedFilterParams,
  type SharedOpportunityFilters,
} from '../components/OpportunityFilterFields.js';
import {
  calendarDateLabel,
  errorMessage,
  moneyLabel,
  workflowStatusLabel,
} from '../lib/labels.js';
import {
  OPPORTUNITIES_PATH,
  OPPORTUNITY_LIST_SORTS,
  readListFilters,
  readListSort,
  withListFilters,
  withListSort,
  withOpportunityView,
  withoutOpportunityFilters,
  type ListFilters,
  type OpportunityListSort,
} from '../lib/opportunity-address.js';
import { useAddressSearch, useOpportunityAddress } from '../lib/use-opportunity-address.js';

const STATES = ['open', 'won', 'lost'] as const;

/** The custom fields this list offers as filters (feature 157). */
const CUSTOM_FIELD_FILTERS_ENDPOINT = '/api/v1/admin/crm/opportunities/custom-field-filters';

/**
 * The custom-field filters as the list's `fieldFilters`: one `custom:<key>`
 * reference each. Sent without `cardValues`, so the server applies the
 * list-filter option, not the board card's rule (FR-011a).
 */
function customFieldReferences(filters: CustomFieldFilters): OpportunityFieldFilters | undefined {
  const keys = Object.keys(filters);
  if (keys.length === 0) return undefined;
  const references: OpportunityFieldFilters = {};
  for (const key of keys) {
    const filter = filters[key];
    if (filter !== undefined) references[opportunityBoardCustomFieldRef(key)] = filter;
  }
  return references;
}

/** The filters shared with the board, plus the two only a list has — flat, as the fields edit them. */
type Filters = SharedOpportunityFilters & Omit<ListFilters, 'shared'>;

function hasFilters(filters: Filters): boolean {
  return hasSharedFilters(filters) || filters.state !== '' || filters.statusCode !== '';
}

/** No cursor followed yet: the first page. */
const FIRST_PAGE: readonly string[] = [];

/** The rows-per-page choices the list endpoint serves. */
const PAGE_SIZES = pageSizesUpTo(MAX_PAGE_LIMIT);

/**
 * The Opportunities list (`specs/143-crm-sales-opportunities/`, User Story 1 —
 * FR-003 – FR-005): every Opportunity the operator may see, filtered by text,
 * state, status, Organization, Sales Channel and creation date.
 *
 * The fields the board has too are one component, `OpportunityFilterFields`;
 * the state and the status are the list's alone, because the board's columns
 * *are* the statuses. They sit on the kit `ListToolbar`: the search, the
 * state, the status and the assignee always shown, the rest — custom-field
 * filters included — behind *More filters (n)* (issue #1505, WORK-05).
 *
 * Custom-field filters (feature 157) are the definitions whose list-filter
 * option is on, whatever the board card shows. They live in the address as
 * `cf.<key>.<op>` and reach the server as `custom:<key>` references in
 * `fieldFilters`; a filter the server refuses is reported by name with a way
 * to remove it. The board and its card-field filters are untouched.
 *
 * The kit's `ListPage` since issue #1749: the toolbar a row, not a card; a
 * reload `busy` over the rows on screen; a refused filter the list's error,
 * its way out *Remove filter*, after which focus goes to the results region.
 *
 * Since issue #1558 (UX audit WORK-07, DEC-13) the list is the *List* view of
 * the one Opportunities page, the board its *Board* view (`?view=board`).
 * **Every filter, the sort included, lives in the address**, which the two
 * views share (`lib/opportunity-address.ts`): switching view carries the
 * shared filters over, a filtered list can be reloaded and sent on, and the
 * page restarts from its first page whenever the address changes.
 */
export interface OpportunitiesListProps {
  /**
   * `specs/224-crm-stalled-opportunities/` — the stalled route: *Stalled only* fixed on, under
   * the heading *Stalled opportunities*. Switching to the board leads to the Opportunities page
   * with the toggle carried in its address.
   */
  stalledOnly?: boolean;
}

export function OpportunitiesList(props: OpportunitiesListProps = {}): ReactNode {
  const { stalledOnly = false } = props;
  const t = useTranslation('crm');
  const navigate = useNavigate();
  /** Where focus returns after *Clear filters* in the empty state (WCAG 2.4.3). */
  const searchRef = useRef<HTMLInputElement>(null);
  const tCore = useTranslation('core');
  const { language } = useAppLanguage();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('crm:write');
  const { pageSize, setPageSize } = usePageSizePreference('crm-opportunities');

  const { address, params: addressParams, update, setView } = useOpportunityAddress();
  const filters = useMemo<Filters>(() => {
    const read = readListFilters(addressParams);
    return {
      ...read.shared,
      ...(stalledOnly ? { stalled: true } : {}),
      state: read.state,
      statusCode: read.statusCode,
    };
  }, [addressParams, stalledOnly]);
  const sort = readListSort(addressParams);
  const customFilters = useMemo<CustomFieldFilters>(
    () => readCustomFieldFilterParams(addressParams),
    [addressParams],
  );
  /**
   * The cursors that led to the page on screen, for the address and page size
   * they were followed under: any other means the first page (FIRST_PAGE).
   */
  const pagingKey = `${address}|${pageSize}`;
  const [paging, setPaging] = useState<{ key: string; trail: readonly string[] }>({ key: pagingKey, trail: FIRST_PAGE });
  const trail = paging.key === pagingKey ? paging.trail : FIRST_PAGE;
  const setTrail = (next: (previous: readonly string[]) => readonly string[]): void =>
    setPaging((previous) => ({ key: pagingKey, trail: next(previous.key === pagingKey ? previous.trail : FIRST_PAGE) }));
  const [rows, setRows] = useState<OpportunitySummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** A failure to read the saved views (issue #1734); the control's dialogs keep their own. */
  const [viewsError, setViewsError] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<OpportunityWorkflowStatus[]>([]);
  const sequence = useRef(0);
  /** The key of a custom-field filter the server refused, until it is removed. */
  const [refusedKey, setRefusedKey] = useState<string | null>(null);
  const {
    fields: customFields,
    status: customFieldsStatus,
    reload: reloadCustomFields,
  } = useCustomFieldListFilterFields(CUSTOM_FIELD_FILTERS_ENDPOINT);
  /** The results region, focused once a refused filter is removed. */
  const resultsRef = useRef<HTMLDivElement | null>(null);
  /**
   * The request last sent. StrictMode mounts effects twice in development, and
   * an unchanged request is not sent again unless the operator retries.
   */
  const lastRequest = useRef<string | null>(null);

  /** The custom-field filters changed: into the address, and so back to the first page. */
  const changeCustom = useCallback(
    (next: CustomFieldFilters): void => {
      setRefusedKey(null);
      update((previous) => writeCustomFieldFilterParams(previous, next));
    },
    [update],
  );

  /** Any change of what is asked for goes into the address, and so starts again from the first page. */
  const change = useCallback(
    (patch: Partial<Filters>): void =>
      update((previous) => {
        const current = readListFilters(previous);
        const { state = current.state, statusCode = current.statusCode, ...shared } = patch;
        return withListFilters(previous, { shared: { ...current.shared, ...shared }, state, statusCode });
      }),
    [update],
  );

  const commitSearch = useCallback((q: string): void => change({ q }), [change]);
  const [search, setSearch, resetSearch] = useAddressSearch(filters.q, commitSearch);

  // Options removed since the address was written are dropped once the fields
  // are known; an unknown key stays for the server to refuse.
  // Through `changeCustom`, so the address loses the removed options too.
  useEffect(() => {
    if (customFieldsStatus !== 'ready') return;
    const pruned = pruneRemovedOptions(customFilters, customFields);
    if (toCustomFieldFiltersParam(pruned) !== toCustomFieldFiltersParam(customFilters)) changeCustom(pruned);
  }, [customFields, customFieldsStatus, customFilters, changeCustom]);

  // The status filter offers the configured workflow. Without it the list is
  // still usable — the filter simply has nothing to offer.
  useEffect(() => {
    let alive = true;
    crmApi
      .getWorkflow()
      .then((workflow) => {
        if (alive) setStatuses([...workflow.statuses].sort((a, b) => a.weight - b.weight));
      })
      .catch(() => {
        if (alive) setStatuses([]);
      });
    return (): void => {
      alive = false;
    };
  }, []);

  const params = useMemo<OpportunityListParams>(() => {
    const [field, order] = sort.split(':') as [OpportunitySort, 'asc' | 'desc'];
    const cursor = trail[trail.length - 1];
    const fieldFilters = customFieldReferences(customFilters);
    return {
      ...sharedFilterParams(filters),
      ...(fieldFilters ? { fieldFilters } : {}),
      ...(filters.state ? { state: filters.state } : {}),
      ...(filters.statusCode ? { statusCode: [filters.statusCode] } : {}),
      sort: field,
      order,
      ...(cursor ? { cursor } : {}),
      limit: Math.min(pageSize, MAX_PAGE_LIMIT),
    };
  }, [filters, customFilters, sort, trail, pageSize]);

  const load = useCallback(async (force = false): Promise<void> => {
    const request = JSON.stringify(params);
    if (!force && request === lastRequest.current) return;
    lastRequest.current = request;
    const current = ++sequence.current;
    setLoading(true);
    setError(null);
    // A refusal belongs to the request that earned it; a new one starts clear.
    setRefusedKey(null);
    try {
      const page = await crmApi.listOpportunities(params);
      // A slower, older answer must not overwrite a newer one.
      if (current !== sequence.current) return;
      setRows(page.data);
      setNextCursor(page.pagination.hasMore ? page.pagination.cursor : null);
      setLoaded(true);
    } catch (failure) {
      if (current !== sequence.current) return;
      const refused = customFieldFilterRefusal(failure);
      setRefusedKey(refused);
      setError(refused === null ? errorMessage(failure, t('opportunity.list.error'), t) : null);
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, [params, t]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Every filter of both views goes; the view and the sort stay. */
  const clear = (): void => {
    resetSearch();
    setRefusedKey(null);
    update(withoutOpportunityFilters);
  };

  const removeRefused = (): void => {
    if (refusedKey === null) return;
    changeCustom(withCustomFieldFilter(customFilters, refusedKey, null));
    // Focus follows the operator to what they are waiting for: the results.
    resultsRef.current?.focus();
  };

  const refusedName = refusedKey === null ? '' : customFieldDisplayName(customFields, refusedKey, language);

  const filtered =
    hasFilters(filters) || search.trim() !== '' || Object.keys(customFilters).length > 0;

  const columns: ResponsiveColumn<OpportunitySummary>[] = [
    {
      id: 'number',
      header: t('opportunity.list.col.number'),
      primary: true,
      // Issue #1808 — "OPP-000002" wrapped onto two lines at 1525 px.
      className: 'whitespace-nowrap',
      // `specs/209-quote-led-crm/` R-13, A-4 — a quote's Opportunity leads to the quote.
      render: (row) => <OpportunityLink opportunity={row} label={row.number} />,
      meta: (row) => row.organization.name,
    },
    {
      id: 'title',
      header: t('opportunity.list.col.title'),
      primary: true,
      render: (row) => (
        <div className="space-y-1">
          <span>{row.title}</span>
          <TagChips tags={row.tags} />
        </div>
      ),
    },
    {
      id: 'organization',
      header: t('opportunity.list.col.organization'),
      hideOnMobile: true,
      // One line, cut with an ellipsis past 16rem; the full name stays in the
      // text a screen reader reads and in the tooltip (issue #1808).
      className: 'whitespace-nowrap',
      render: (row) => (
        <span className="block max-w-64 truncate" title={row.organization.name}>
          {row.organization.name}
        </span>
      ),
    },
    {
      id: 'status',
      header: t('opportunity.list.col.status'),
      render: (row) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge className="font-medium" style={statusBadgeStyle(row.status.color)}>
            {row.status.name}
          </Badge>
          {row.stall ? <StallBadge mark={row.stall} statusName={row.status.name} /> : null}
          {row.overdue && row.expectedCloseDate ? <OverdueBadge expectedCloseDate={row.expectedCloseDate} /> : null}
        </div>
      ),
    },
    {
      id: 'assignee',
      header: t('assignment.label'),
      hideOnMobile: true,
      render: (row) => <AssigneeName assignee={row.assignee} />,
    },
    {
      id: 'value',
      header: t('opportunity.list.col.value'),
      className: 'text-right tabular-nums',
      render: (row) => moneyLabel(row.value, row.currency),
    },
    {
      id: 'expectedClose',
      header: t('opportunity.list.col.expectedClose'),
      render: (row) => calendarDateLabel(row.expectedCloseDate, language),
    },
    {
      id: 'created',
      header: t('opportunity.list.col.created'),
      hideOnMobile: true,
      render: (row) => formatDateTime(row.createdAt, language),
    },
  ];

  const newOpportunity = (
    <Button className="min-h-11 sm:min-h-9" asChild>
      <Link to="/crm/opportunities/new">
        <Plus aria-hidden="true" />
        {t('opportunity.list.new')}
      </Link>
    </Button>
  );

  const emptyState = filtered ? (
    <EmptyState
      variant="no-results"
      title={t('opportunity.list.noResults.title')}
      description={t('opportunity.list.noResults.body')}
      onClearFilters={clear}
      focusAfterClear={searchRef}
    />
  ) : (
    <EmptyState
      icon={<CircleDollarSign size={20} />}
      title={t('opportunity.list.empty.title')}
      description={canWrite ? t('opportunity.list.empty.body') : t('opportunity.list.empty.bodyReadOnly')}
      action={canWrite ? newOpportunity : null}
    />
  );

  const listLoad: ListPageLoad =
    refusedKey !== null
      ? {
          kind: 'error',
          message: tCore('customFieldFilters.error.unavailable', { field: refusedName }),
          action: (
            <Button className="min-h-11 sm:min-h-8" variant="outline" size="sm" onClick={removeRefused}>
              {tCore('customFieldFilters.error.remove')}
            </Button>
          ),
        }
      : error
        ? { kind: 'error', message: error }
        : loaded
          ? { kind: 'ready' }
          : { kind: 'loading' };

  return (
    <ListPage
      title={stalledOnly ? t('opportunity.stalled.title') : t('opportunity.list.title')}
      actions={
        <>
          <ViewModeToggle
            mode="list"
            onChange={
              stalledOnly
                ? (view): void => {
                    const next = withOpportunityView(addressParams, view);
                    next.set('stalled', 'true');
                    navigate(`${OPPORTUNITIES_PATH}?${next.toString()}`);
                  }
                : setView
            }
          />
          {/* With nothing listed the empty state carries the one action; two
              filled buttons for the same thing would compete. */}
          {canWrite && (rows.length > 0 || filtered || !loaded) ? newOpportunity : null}
        </>
      }
      toolbar={
        <div className="min-w-0 flex-1 space-y-3">
          {viewsError ? (
            <Alert variant="destructive">
              <AlertDescription>{viewsError}</AlertDescription>
            </Alert>
          ) : null}
          <ListToolbar
            label={t('opportunity.filter.toolbar')}
            search={
              <ListToolbarSearch
                ref={searchRef}
                id="crm-opportunity-search"
                label={t('opportunity.list.filter.search')}
                placeholder={t('opportunity.list.filter.searchPlaceholder')}
                value={search}
                onValueChange={setSearch}
              />
            }
            filters={
              <>
                <Select
                  id="crm-opportunity-state"
                  aria-label={t('opportunity.list.filter.state')}
                  className="w-auto"
                  value={filters.state}
                  onChange={(event): void =>
                    change({ state: event.target.value as Filters['state'] })
                  }
                >
                  <option value="">{t('opportunity.list.filter.stateAll')}</option>
                  {STATES.map((state) => (
                    <option key={state} value={state}>
                      {t(`opportunity.state.${state}`)}
                    </option>
                  ))}
                </Select>
                <Select
                  id="crm-opportunity-status"
                  aria-label={t('opportunity.list.filter.status')}
                  className="w-auto"
                  value={filters.statusCode}
                  onChange={(event): void => change({ statusCode: event.target.value })}
                >
                  <option value="">{t('opportunity.list.filter.statusAll')}</option>
                  {statuses.map((status) => (
                    <option key={status.code} value={status.code}>
                      {workflowStatusLabel(status, language)}
                    </option>
                  ))}
                </Select>
                <OpportunityFilterFields
                  idPrefix="crm-opportunity"
                  filters={filters}
                  onChange={change}
                  only={LIST_PRIMARY_FILTERS}
                  placement="toolbar"
                  stalledFixed={stalledOnly}
                />
              </>
            }
            actions={
              <>
                <Select
                  id="crm-opportunity-sort"
                  aria-label={t('opportunity.list.sort')}
                  className="w-auto"
                  value={sort}
                  onChange={(event): void =>
                    update((previous) => withListSort(previous, event.target.value as OpportunityListSort))
                  }
                >
                  {OPPORTUNITY_LIST_SORTS.map((option) => (
                    <option key={option} value={option}>
                      {t(`opportunity.list.sortOption.${option.replace(':', '.')}`)}
                    </option>
                  ))}
                </Select>
                <OpportunitySavedViews onError={setViewsError} onApply={(): void => setRefusedKey(null)} />
              </>
            }
            moreFilters={
              <>
                <OpportunityFilterFields
                  idPrefix="crm-opportunity"
                  filters={filters}
                  onChange={change}
                  only={LIST_MORE_FILTERS}
                  placement="panel"
                />
                <CustomFieldListFilters
                  idPrefix="crm-opportunity"
                  fields={customFields}
                  value={customFilters}
                  onChange={(key, filter): void => changeCustom(withCustomFieldFilter(customFilters, key, filter))}
                  language={language}
                  status={customFieldsStatus}
                  onRetry={reloadCustomFields}
                />
              </>
            }
            moreFiltersActiveCount={
              hiddenSharedFilterCount(filters, LIST_PRIMARY_FILTERS) + Object.keys(customFilters).length
            }
            filtersActive={filtered}
            onClearFilters={clear}
          />
        </div>
      }
      load={listLoad}
      busy={loading && loaded}
      onRetry={(): void => void load(true)}
      resultsRef={resultsRef}
      pagination={{
        mode: 'cursor',
        page: trail.length,
        pageSize: fitPageSize(pageSize, PAGE_SIZES),
        pageSizes: PAGE_SIZES,
        rowCount: rows.length,
        hasNext: nextCursor !== null,
        onPageSizeChange: setPageSize,
        onPrev: (): void => setTrail((previous) => previous.slice(0, -1)),
        onNext: (): void => {
          if (nextCursor && !loading) setTrail((previous) => [...previous, nextCursor]);
        },
      }}
    >
      <ResponsiveTable data={rows} columns={columns} keyExtractor={(row): string => row.id} emptyState={emptyState} />
    </ListPage>
  );
}

/** The default export the route declaration's dynamic-import factory resolves. */
export default OpportunitiesList;
