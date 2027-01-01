import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { MessageSquareText } from 'lucide-react';
import type {
  ProductReviewAdminRow,
  ProductReviewAdminSort,
  ProductReviewSource,
  ProductReviewVerificationMarker,
} from '@endora-commerce/contracts';
import {
  ImmediateBadge,
  ListPage,
  ListToolbar,
  ListToolbarSearch,
  PaginationFooter,
  ProductPicker,
  ResponsiveTable,
  useDebouncedValue,
  useListPagination,
  type ListPageLoad,
  type ResponsiveColumn,
} from '@endora-commerce/admin-kit/components';
import { formatDateTime, useSurfaceVisibility } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  EmptyState,
  InlineStatus,
  Input,
  Select,
  Tabs,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { productReviewsClient } from '../api/product-reviews-client.js';
import {
  errorMessage,
  reviewSortLabels,
  reviewSourceLabels,
  reviewStatusTabLabels,
  verificationLabels,
} from '../lib/labels.js';
import {
  DEFAULT_REVIEW_FILTERS,
  REVIEW_STATUS_TABS,
  bulkIdsOf,
  bulkDecisionBlocked,
  effectiveSort,
  pendingAge,
  ratingControlsOffered,
  reviewListQuery,
  sortOptionsFor,
  type ReviewListFilters,
  type ReviewListScope,
  type ReviewStatusTab,
} from '../lib/review-list.js';
import { useRecordLinks } from '../lib/use-record-links.js';
import { useSalesChannelNames } from '../lib/use-sales-channels.js';
import { RatingStars } from './RatingStars.js';
import { RejectDialog, type RejectDecision } from './RejectDialog.js';
import { ReviewDrawer } from './ReviewDrawer.js';
import { ReviewStatusBadge } from './ReviewStatusBadge.js';
import { VerificationFact } from './VerificationFact.js';

/** `GET /api/v1/admin/product-reviews` serves at most 100 rows a page. */
const MAX_PAGE_SIZE = 100;
const RATINGS = [1, 2, 3, 4, 5] as const;
const BODY_PREVIEW = 140;

export interface ReviewListProps {
  /** `page`: a screen of its own, under a page header; `tab`: a section of a record's tab. */
  readonly layout: 'page' | 'tab';
  readonly scope: ReviewListScope;
  /** The status the list opens on. */
  readonly initialStatus: ReviewStatusTab;
  /** The order the list opens in; the status's own when absent. */
  readonly initialSort?: ProductReviewAdminSort;
  /** The status tabs; the Reported page lists every status and has none. */
  readonly statusTabs: boolean;
  /** The page's title and one-line description; the tab's section heading. */
  readonly title: string;
  readonly description?: string;
  /** What the list holds when nothing at all is in it — the filters aside. The *Pending* tab says its own. */
  readonly empty: { readonly title: string; readonly description: string };
  /** Told after every write, so a summary beside the list can count again. */
  readonly onChanged?: () => void;
}

/** `rejecting`: the dialog is open, and stays open with what was typed while its request runs. */
type Bulk = { rejecting: boolean; running: boolean };
const IDLE: Bulk = { rejecting: false, running: false };

/** Where focus goes once the list was read again: the select-all box, or the row after the opened one. */
type FocusNext = 'select-all' | { readonly following: readonly string[] };

/**
 * The reviews list every surface of the module shows — the queue, the Reported page and the two record
 * tabs (`specs/215-product-reviews/contracts/admin-surfaces.md` §2; FR-020 – FR-023, FR-094).
 *
 * - The *Pending* tab is the queue: oldest first, the age of its oldest review in its header, and
 *   **no rating filter and no rating sort** (review S7). The other tabs offer both, and while either is
 *   active both bulk decisions are withheld with the reason on screen.
 * - Selection is the rows on the page. A bulk request names each with the version this list loaded;
 *   a review that failed shows why on its row, and a version conflict reads the list again so the
 *   operator reads what changed before deciding.
 * - Write controls render only for `product_reviews:moderate`. Every action is immediate.
 */
export function ReviewList(props: ReviewListProps): ReactNode {
  const { layout, scope, initialStatus, initialSort, statusTabs, title, description, empty, onChanged } = props;
  const t = useTranslation('product_reviews');
  const core = useTranslation('core');
  const { language } = useTranslationContext();
  const idBase = useId();
  const isVisible = useSurfaceVisibility();
  const canModerate = isVisible({ module: 'product_reviews', requiredPermission: 'product_reviews:moderate' });
  const links = useRecordLinks();
  const channels = useSalesChannelNames();
  const pager = useListPagination({ scope: 'product-reviews', maxPageSize: MAX_PAGE_SIZE });
  const { resetPage, syncTotal } = pager;
  const searchRef = useRef<HTMLInputElement>(null);

  const [filters, setFilters] = useState<ReviewListFilters>({ ...DEFAULT_REVIEW_FILTERS, status: initialStatus, sort: initialSort ?? null });
  const debouncedQ = useDebouncedValue(filters.q);
  const debouncedLanguage = useDebouncedValue(filters.language);
  const [rows, setRows] = useState<ProductReviewAdminRow[]>([]);
  const [total, setTotal] = useState(0);
  const [oldestPendingAt, setOldestPendingAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  /** Why each review of the last bulk request was not decided, by id. */
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map());
  const [notice, setNotice] = useState<{ tone: 'warning' | 'error'; text: string } | null>(null);
  const [bulk, setBulk] = useState<Bulk>(IDLE);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const bulkStatus = useInlineStatus();
  const listRef = useRef<HTMLDivElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  /** The rows under the opened one when it was opened. */
  const following = useRef<readonly string[]>([]);
  const [focusNext, setFocusNext] = useState<FocusNext | null>(null);

  const query = useMemo(
    () => reviewListQuery({ ...filters, q: debouncedQ, language: debouncedLanguage }, scope, pager.query),
    // `scope` is a literal at every call site; its values are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filters, debouncedQ, debouncedLanguage, scope.productId, scope.customerAccountId, scope.reported, pager.query.page, pager.query.pageSize],
  );

  /** The last list asked for: an earlier answer that arrives later is dropped. */
  const asked = useRef(0);
  /** The query of now, for a reload that was started by an action and runs after a filter changed. */
  const latestQuery = useRef(query);
  latestQuery.current = query;
  /** Reads the list; answers its rows, or `null` when it could not be read or was asked again. */
  const reload = useCallback(async (): Promise<ProductReviewAdminRow[] | null> => {
    asked.current += 1;
    const mine = asked.current;
    setLoading(true);
    setLoadError(null);
    try {
      const page = await productReviewsClient.list(latestQuery.current);
      if (mine !== asked.current) return null;
      setRows(page.reviews);
      setTotal(page.total);
      setOldestPendingAt(page.oldestPendingAt);
      syncTotal(page.total);
      setLoaded(true);
      return page.reviews;
    } catch (err) {
      if (mine === asked.current) setLoadError(errorMessage(err, t('list.loadError')));
      return null;
    } finally {
      if (mine === asked.current) setLoading(false);
    }
  }, [syncTotal, t]);

  useEffect(() => {
    void reload();
  }, [reload, query]);

  // A decision takes its row, its button or its panel away. Focus that was on one of them would be on
  // the page's body; focus the operator has moved since stays where it is.
  useEffect(() => {
    if (focusNext === null || loading || openId !== null) return;
    setFocusNext(null);
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const next = focusNext === 'select-all' ? undefined : focusNext.following.find((id) => rows.some((row) => row.id === id));
    const target =
      focusNext === 'select-all'
        ? selectAllRef.current
        : next === undefined
          ? null
          : listRef.current?.querySelector<HTMLElement>(`[data-review-open="${next}"]`);
    (target ?? listRef.current)?.focus();
  }, [focusNext, loading, openId, rows]);

  const open = (id: string): void => {
    following.current = rows.slice(rows.findIndex((row) => row.id === id) + 1).map((row) => row.id);
    setOpenId(id);
  };
  const close = (): void => {
    setOpenId(null);
    // Set even when the row is still there: the drawer has then given focus back to it.
    setFocusNext({ following: following.current });
  };

  /** A changed filter starts on page 1 with nothing selected. */
  const update = (patch: Partial<ReviewListFilters>): void => {
    setFilters((current) => ({ ...current, ...patch }));
    setSelected(new Set());
    setFailures(new Map());
    resetPage();
  };

  const offerRating = ratingControlsOffered(filters.status);
  const decisionBlocked = bulkDecisionBlocked(filters);
  const sort = effectiveSort(filters);

  const toggleOne = (id: string): void =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const toggleAll = (): void => setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.id)));

  /** What a bulk decision would name: the selected rows on screen, never one of another page. */
  const ids = bulkIdsOf(rows, selected);
  const runBulk = async (action: 'approve' | 'reject', decision?: RejectDecision): Promise<void> => {
    if (ids.length === 0) return;
    setBulk({ rejecting: decision !== undefined, running: true });
    setBulkError(null);
    setNotice(null);
    bulkStatus.clear();
    try {
      const result = await productReviewsClient.bulk({ action, ids, ...(decision ?? {}) });
      setFailures(new Map(result.failed.map((failure) => [failure.id, failure.code])));
      setSelected(new Set());
      setBulk(IDLE);
      bulkStatus.show(
        t('bulk.done', { succeeded: result.succeeded.length, failed: result.failed.length }),
        result.failed.length > 0 ? 'error' : 'success',
      );
      if (result.failed.some((failure) => failure.code === 'VERSION_CONFLICT')) {
        setNotice({ tone: 'warning', text: t('bulk.reloaded') });
      }
      onChanged?.();
      await reload();
      setFocusNext('select-all');
    } catch (err) {
      const message = errorMessage(err, t('bulk.error'));
      if (decision) {
        // The rejection's own refusal (a note required with *Other*) belongs in its dialog.
        setBulkError(message);
        setBulk({ rejecting: true, running: false });
      } else {
        setNotice({ tone: 'error', text: message });
        setBulk(IDLE);
      }
    }
  };

  const failureText = (code: string): string =>
    ['VERSION_CONFLICT', 'PRODUCT_REVIEW_NOT_FOUND', 'PRODUCT_REVIEW_INVALID_TRANSITION'].includes(code)
      ? t(`failure.${code}`)
      : t('failure.other', { code });

  const productLabel = (row: ProductReviewAdminRow): string => row.productName ?? t('list.productGone');

  const columns: ResponsiveColumn<ProductReviewAdminRow>[] = [
    ...(canModerate
      ? [
          {
            id: 'select',
            header: (
              <Checkbox ref={selectAllRef} aria-label={t('list.selectAll')} checked={allSelected} onChange={toggleAll} />
            ),
            // Primary, so a narrow screen's card keeps the row's own checkbox beside the title.
            primary: true,
            className: 'w-8 pl-3.5',
            render: (row: ProductReviewAdminRow): ReactNode => (
              <Checkbox
                aria-label={t('list.selectRow', { product: productLabel(row) })}
                checked={selected.has(row.id)}
                onChange={(): void => toggleOne(row.id)}
              />
            ),
          } satisfies ResponsiveColumn<ProductReviewAdminRow>,
        ]
      : []),
    {
      id: 'review',
      header: t('list.col.review'),
      primary: true,
      render: (row) => (
        <span className="grid max-w-md gap-0.5">
          <Button
            type="button"
            variant="link"
            className="h-auto justify-start whitespace-normal p-0 text-left"
            aria-label={t('list.openRow', { product: productLabel(row) })}
            data-review-open={row.id}
            onClick={(): void => open(row.id)}
          >
            {row.title ?? t('list.untitled')}
          </Button>
          {row.body ? <span className="text-xs font-normal text-muted-foreground">{preview(row.body)}</span> : null}
          <span className="flex flex-wrap gap-1">
            {row.reply ? <Badge variant="outline">{t('list.replied')}</Badge> : null}
            {row.redactedAt ? <Badge variant="outline">{t('list.edited')}</Badge> : null}
          </span>
          {failures.has(row.id) ? (
            <span className="text-xs font-medium text-destructive" data-review-failure={failures.get(row.id)}>
              {failureText(failures.get(row.id)!)}
            </span>
          ) : null}
        </span>
      ),
      meta: (row) => (
        <span className="flex flex-wrap items-center gap-2">
          <RatingStars rating={row.rating} />
          <VerificationFact review={row} compact standalone />
          {row.openReportCount > 0 ? <Badge variant="outline">{t('detail.reportsOpen', { count: row.openReportCount })}</Badge> : null}
        </span>
      ),
    },
    ...(scope.productId
      ? []
      : [
          {
            id: 'product',
            header: t('list.col.product'),
            render: (row: ProductReviewAdminRow): ReactNode => (
              <span className={row.productName === null ? 'text-muted-foreground' : undefined}>{productLabel(row)}</span>
            ),
          } satisfies ResponsiveColumn<ProductReviewAdminRow>,
        ]),
    {
      id: 'rating',
      header: t('list.col.rating'),
      hideOnMobile: true,
      render: (row) => <RatingStars rating={row.rating} />,
    },
    {
      id: 'channel',
      header: t('list.col.channel'),
      hideOnMobile: true,
      render: (row) => (
        <span>
          {channels.nameOf(row.salesChannelId)}
          <span className="ml-1 font-mono text-xs text-muted-foreground">{row.language}</span>
        </span>
      ),
    },
    {
      id: 'author',
      header: t('list.col.author'),
      render: (row) => row.displayName ?? <span className="text-muted-foreground">{t('list.anonymous')}</span>,
    },
    {
      id: 'verification',
      header: t('list.col.verification'),
      hideOnMobile: true,
      render: (row) => <VerificationFact review={row} compact />,
    },
    {
      id: 'status',
      header: t('list.col.status'),
      render: (row) => <ReviewStatusBadge status={row.status} />,
    },
    {
      id: 'reports',
      header: t('list.col.reports'),
      hideOnMobile: true,
      render: (row) => (row.openReportCount > 0 ? <Badge variant="outline">{row.openReportCount}</Badge> : null),
    },
    {
      id: 'written',
      header: t('list.col.written'),
      hideOnMobile: true,
      render: (row) => <time dateTime={row.createdAt}>{formatDateTime(row.createdAt, language)}</time>,
    },
  ];

  // The picker reads the catalogue, and a product's own tab lists that product already.
  const offerProduct = !scope.productId && links.product;

  const filtersActive =
    filters.productId !== null ||
    filters.salesChannelId !== null ||
    filters.language.trim() !== '' ||
    (offerRating && filters.rating !== null) ||
    filters.verification !== null ||
    filters.source !== null ||
    filters.reportedOnly ||
    filters.q.trim() !== '';
  const clearFilters = (): void =>
    update({
      productId: null,
      salesChannelId: null,
      language: '',
      rating: null,
      verification: null,
      source: null,
      reportedOnly: false,
      q: '',
      sort: initialSort ?? null,
    });

  const age = filters.status === 'pending' ? pendingAge(oldestPendingAt, new Date()) : null;
  const tabsNode = statusTabs ? (
    <div className="mb-4 space-y-2">
      <Tabs
        idBase={`${idBase}-status`}
        aria-label={t('list.tabs.label')}
        controlsPanel={false}
        items={REVIEW_STATUS_TABS.map((status) => ({ value: status, label: reviewStatusTabLabels.label(t, status) }))}
        value={filters.status}
        onValueChange={(status): void => update({ status, sort: null })}
      />
      {age ? (
        <p className="text-sm text-muted-foreground" data-testid="oldest-pending">
          {t('list.oldestPending', {
            age: new Intl.RelativeTimeFormat(language, { numeric: 'always' }).format(-age.count, age.unit),
          })}
        </p>
      ) : null}
    </div>
  ) : null;

  const toolbar = (
    <ListToolbar
      className="min-w-0 flex-1"
      label={t('list.toolbar.label')}
      search={
        <ListToolbarSearch
          ref={searchRef}
          label={t('list.search.label')}
          placeholder={t('list.search.placeholder')}
          value={filters.q}
          onValueChange={(q): void => update({ q })}
        />
      }
      filters={
        <>
          {offerRating ? (
            <Select
              aria-label={t('list.filter.rating')}
              className="w-auto"
              value={filters.rating === null ? '' : String(filters.rating)}
              onChange={(event): void => update({ rating: event.target.value === '' ? null : Number(event.target.value) })}
            >
              <option value="">{t('list.filter.ratingAny')}</option>
              {RATINGS.map((rating) => (
                <option key={rating} value={rating}>
                  {t('list.filter.ratingValue', { rating })}
                </option>
              ))}
            </Select>
          ) : null}
          <Select
            aria-label={t('list.filter.sort')}
            className="w-auto"
            value={sort}
            onChange={(event): void => update({ sort: event.target.value as ProductReviewAdminSort })}
          >
            {sortOptionsFor(filters.status).map((option) => (
              <option key={option} value={option}>
                {reviewSortLabels.label(t, option)}
              </option>
            ))}
          </Select>
          {scope.reported ? null : (
            <label className="inline-flex min-h-9 items-center gap-2 text-sm">
              <Checkbox
                checked={filters.reportedOnly}
                onChange={(event): void => update({ reportedOnly: event.target.checked })}
              />
              {t('list.filter.reportedOnly')}
            </label>
          )}
        </>
      }
      moreFilters={
        <>
          {offerProduct ? (
            <ProductPicker
              mode="select"
              includeArchived
              ariaLabel={t('list.filter.product')}
              placeholder={t('list.filter.productAny')}
              value={filters.productId}
              onChange={(productId): void => update({ productId })}
            />
          ) : null}
          <Select
            aria-label={t('list.filter.channel')}
            value={filters.salesChannelId ?? ''}
            onChange={(event): void => update({ salesChannelId: event.target.value === '' ? null : event.target.value })}
          >
            <option value="">{t('list.filter.channelAny')}</option>
            {channels.options.map((channel) => (
              <option key={channel.id} value={channel.id}>
                {channel.label}
              </option>
            ))}
          </Select>
          <Input
            aria-label={t('list.filter.language')}
            placeholder={t('list.filter.languagePlaceholder')}
            value={filters.language}
            maxLength={16}
            onChange={(event): void => update({ language: event.target.value })}
          />
          <Select
            aria-label={t('list.filter.verification')}
            value={filters.verification ?? ''}
            onChange={(event): void =>
              update({ verification: event.target.value === '' ? null : (event.target.value as ProductReviewVerificationMarker) })
            }
          >
            <option value="">{t('list.filter.verificationAny')}</option>
            {verificationLabels.options(t).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <Select
            aria-label={t('list.filter.source')}
            value={filters.source ?? ''}
            onChange={(event): void =>
              update({ source: event.target.value === '' ? null : (event.target.value as ProductReviewSource) })
            }
          >
            <option value="">{t('list.filter.sourceAny')}</option>
            {reviewSourceLabels.options(t).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </>
      }
      moreFiltersActiveCount={
        [
          filters.productId !== null,
          filters.salesChannelId !== null,
          filters.language.trim() !== '',
          filters.verification !== null,
          filters.source !== null,
        ].filter(Boolean).length
      }
      filtersActive={filtersActive}
      onClearFilters={clearFilters}
    />
  );

  /** An empty queue is good news, not "no reviews yet". */
  const emptyNow =
    statusTabs && filters.status === 'pending'
      ? { title: t('list.empty.pending.title'), description: t('list.empty.pending.description') }
      : empty;
  const hintId = `${idBase}-decision-hint`;
  /** Rows of the previous filters stay on screen while the next ones load; they are not decided then. */
  const decisionOff = decisionBlocked || bulk.running || loading;
  const noticeNode =
    notice || (canModerate && ids.length > 0) ? (
      <>
        {notice ? (
          <Alert variant={notice.tone === 'error' ? 'destructive' : 'warning'}>
            <AlertDescription>{notice.text}</AlertDescription>
          </Alert>
        ) : null}
        {canModerate && ids.length > 0 ? (
          <div className="flex flex-wrap items-center gap-3 border-b pb-3">
            <span className="text-sm text-muted-foreground">{t('bulk.selected', { count: ids.length })}</span>
            <Button
              size="sm"
              disabled={decisionOff}
              aria-describedby={decisionBlocked ? hintId : undefined}
              onClick={(): void => void runBulk('approve')}
            >
              {t('bulk.approve')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={decisionOff}
              aria-describedby={decisionBlocked ? hintId : undefined}
              onClick={(): void => {
                setBulkError(null);
                setBulk({ rejecting: true, running: false });
              }}
            >
              {t('bulk.reject')}
            </Button>
            {decisionBlocked ? (
              <span id={hintId} className="text-xs text-muted-foreground">
                {t('bulk.decisionBlocked')}
              </span>
            ) : null}
          </div>
        ) : null}
      </>
    ) : null;

  const table = (
    <div ref={listRef} role="group" aria-label={title} tabIndex={-1} className="outline-none">
      <ResponsiveTable
        label={title}
        data={rows}
        keyExtractor={(row) => row.id}
        columns={columns}
        isRowSelected={(row) => selected.has(row.id)}
        emptyState={
          filtersActive ? (
            <EmptyState variant="no-results" title={t('list.emptyFiltered')} onClearFilters={clearFilters} focusAfterClear={searchRef} />
          ) : (
            <EmptyState icon={<MessageSquareText size={20} />} title={emptyNow.title} description={emptyNow.description} />
          )
        }
      />
    </div>
  );

  const load: ListPageLoad = !loaded && loading ? { kind: 'loading' } : loadError !== null ? { kind: 'error', message: loadError } : { kind: 'ready' };
  const pagination = pager.footer(total);

  const overlays = (
    <>
      {openId ? (
        <ReviewDrawer
          reviewId={openId}
          canModerate={canModerate}
          channelName={channels.nameOf}
          onClose={close}
          onChanged={async (): Promise<boolean> => {
            onChanged?.();
            const listed = await reload();
            return listed === null || listed.some((row) => row.id === openId);
          }}
          onLeft={(message, tone): void => {
            bulkStatus.show(message, tone);
            close();
          }}
        />
      ) : null}
      {bulk.rejecting ? (
        <RejectDialog
          count={ids.length}
          busy={bulk.running}
          error={bulkError}
          onCancel={(): void => setBulk(IDLE)}
          onSubmit={(decision): void => void runBulk('reject', decision)}
        />
      ) : null}
    </>
  );

  if (layout === 'page') {
    return (
      <>
        <ListPage
          title={title}
          description={description}
          actions={<InlineStatus {...bulkStatus.props} className="max-w-sm" />}
          tabs={tabsNode}
          toolbar={toolbar}
          count={t('list.count', { count: total })}
          notice={noticeNode}
          load={load}
          busy={loading && loaded}
          onRetry={(): void => void reload()}
          pagination={pagination}
        >
          {table}
        </ListPage>
        {overlays}
      </>
    );
  }

  return (
    <section aria-labelledby={`${idBase}-heading`} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`${idBase}-heading`} className="inline-flex items-center text-base font-semibold">
          {title}
          {/* Every action here is its own write, at once (Record-tab hosts item 7). */}
          {canModerate ? <ImmediateBadge /> : null}
        </h3>
        <InlineStatus {...bulkStatus.props} className="ml-auto max-w-sm" />
      </div>
      {tabsNode}
      <div className="flex flex-wrap items-end gap-3">
        {toolbar}
        <p role="status" aria-live="polite" className="ml-auto self-center text-sm text-muted-foreground">
          {load.kind === 'ready' && !loading ? t('list.count', { count: total }) : null}
        </p>
      </div>
      <div aria-busy={loading || undefined} className="space-y-3">
        {noticeNode}
        {load.kind === 'loading' ? <div className="h-24 animate-pulse rounded-md bg-muted motion-reduce:animate-none" aria-hidden="true" /> : null}
        {load.kind === 'error' ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{load.message}</span>
              <Button type="button" variant="outline" size="sm" onClick={(): void => void reload()}>
                {core('common.action.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {load.kind === 'ready' ? table : null}
        {load.kind === 'ready' && total > 0 ? <PaginationFooter {...pagination} /> : null}
      </div>
      {overlays}
    </section>
  );
}

function preview(body: string): string {
  return body.length > BODY_PREVIEW ? `${body.slice(0, BODY_PREVIEW).trimEnd()}…` : body;
}
