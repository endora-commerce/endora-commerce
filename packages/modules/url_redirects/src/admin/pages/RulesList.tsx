import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Ban, CheckCircle2, Plus, Signpost, Trash2, Undo2, X } from 'lucide-react';
import type { UrlRedirectChannelStatus, UrlRedirectIssue, UrlRedirectRule, UrlRedirectUndoConflict } from '@endora-commerce/contracts';
import { ApiError, formatDateTime, useAdminName, useAuth, withReturnTo } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Badge, Button, Checkbox, EmptyState, InlineStatus, Select, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import {
  adminLanguageToLocale,
  ListPage,
  ListToolbar,
  ListToolbarSearch,
  ResponsiveTable,
  contentLanguageName,
  useChannelLanguages,
  useConfirmDialog,
  useCursorPagination,
  type ListPageLoad,
  type ResponsiveColumn,
} from '@endora-commerce/admin-kit/components';
import { RefusalItem, issueOfError } from '../components/IssueList.js';
import { RemovalMessage } from '../components/RemovalMessage.js';
import { LoopNote } from '../components/LoopNote.js';
import { SectionTabs } from '../components/SectionTabs.js';
import { UndoConflictList } from '../components/UndoConflictList.js';
import { bulkRules, listChannelStatus, listRules, removalWarnings, undoOperation, type RuleListParams } from '../lib/api.js';
import { LIST_PATH, ruleNoticeFrom } from '../lib/routes.js';
import {
  OWNER_ORIGINS,
  RULE_ORIGINS,
  entityTypeLabels,
  healthLabels,
  healthTone,
  isRuleOrigin,
  matchTypeLabels,
  originLabels,
  statusCodeLabels,
  statusCodeShortLabels,
  type StatusCodeValue,
} from '../lib/labels.js';

/** `GET /rules` serves at most 200 rows a page (`contracts/admin-api.md` §1). */
const MAX_PAGE_SIZE = 200;
const SEARCH_DEBOUNCE_MS = 300;

type SortChoice = RuleListParams['sort'];

/** The order each sort reads best in: a source A–Z, the busiest and the newest first. */
const SORT_ORDER: Record<SortChoice, 'asc' | 'desc'> = { createdAt: 'desc', hits: 'desc', lastHitAt: 'desc', source: 'asc' };

interface Filters {
  readonly channelId: string;
  readonly origin: string;
  readonly matchType: string;
  readonly statusCode: string;
  readonly enabled: string;
  readonly health: string;
  readonly languageCode: string;
}

/**
 * How many further pages one load follows past an empty capped page before it stops and offers
 * "search further" (review of #2760): with the 5 000-rule health window, that is about 100 000 rules.
 */
const EMPTY_PAGE_FOLLOW_UPS = 20;

const NO_FILTERS: Filters = { channelId: '', origin: '', matchType: '', statusCode: '', enabled: '', health: '', languageCode: '' };
const FILTER_KEYS = Object.keys(NO_FILTERS) as Array<keyof Filters>;
const DEFAULT_SORT: SortChoice = 'createdAt';

function filtersFrom(params: URLSearchParams): Filters {
  const out: Record<keyof Filters, string> = { ...NO_FILTERS };
  for (const key of FILTER_KEYS) out[key] = params.get(key) ?? '';
  return out;
}

function sortFrom(params: URLSearchParams): SortChoice {
  const sort = params.get('sort');
  return sort !== null && Object.prototype.hasOwnProperty.call(SORT_ORDER, sort) ? (sort as SortChoice) : DEFAULT_SORT;
}

/** The list's state as its address: only what differs from the defaults. */
function paramsOf(filters: Filters, q: string, sort: SortChoice): URLSearchParams {
  const params = new URLSearchParams();
  if (q !== '') params.set('q', q);
  for (const key of FILTER_KEYS) if (filters[key] !== '') params.set(key, filters[key]);
  if (sort !== DEFAULT_SORT) params.set('sort', sort);
  return params;
}
const STATUS_CODES: readonly StatusCodeValue[] = ['301', '302', '307', '308', '410'];
type BulkAction = 'enable' | 'disable' | 'delete';

const BULK_DONE: Record<BulkAction, string> = {
  enable: 'bulk.done.enable',
  disable: 'bulk.done.disable',
  delete: 'bulkDelete.done',
};

/**
 * The URL redirect rules (`specs/213-url-redirects/` T068, US1): the kit's list page over
 * `GET /rules` with every filter the route takes, a sort by source, hits, last hit or creation,
 * and bulk enable, disable and delete through `POST /rules/bulk`.
 *
 * The *Kept by products and blog* origins list the former keys those modules keep themselves.
 * Each such row is read-only by its own origin, whatever the filter: its id is no rule's, so it
 * can be neither selected nor opened (`contracts/admin-api.md` §1, T155).
 *
 * Designer review (T067): six columns — the redirect type heads the new address and the last hit
 * sits under the hits (S2); the bulk delete asks through the kit dialog, which shows a refusal in
 * place, and every bulk action returns focus to the results (M3); the pressed bulk button says it
 * is busy (S14). The filters, search and sort live in the address, so a link, a reload and the
 * way back from a rule keep them; the form hands back what it saved or deleted (S4).
 *
 * A bulk delete can be undone (owner ruling OD-1, T126): the confirmation says so for 180 days, and
 * the inline status region then offers **Undo** — no timer takes it away; the next bulk action or
 * leaving the list does. The undo's result replaces the message, a partial one listing each rule
 * left out by its source and reason, and focus stays on the region.
 */
export function RulesList(): ReactNode {
  const t = useTranslation('url_redirects');
  const tc = useTranslation('core');
  const { language } = useTranslationContext();
  const adminName = useAdminName();
  const number = useMemo(() => new Intl.NumberFormat(adminLanguageToLocale(language)), [language]);
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('url_redirects:write');
  const pager = useCursorPagination({ scope: 'url_redirects.rules', maxPageSize: MAX_PAGE_SIZE });
  const { resetPage, syncPage } = pager;
  const { cursor, limit } = pager.query;
  const { confirm, confirmDialog } = useConfirmDialog();
  const status = useInlineStatus();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [arrived] = useState(() => ruleNoticeFrom(location.state));
  const arrivalSaid = useRef(false);

  const [rows, setRows] = useState<UrlRedirectRule[]>([]);
  const [load, setLoad] = useState<ListPageLoad>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [filters, setFilters] = useState<Filters>(() => filtersFrom(searchParams));
  const [search, setSearch] = useState(() => searchParams.get('q') ?? '');
  const [q, setQ] = useState(() => (searchParams.get('q') ?? '').trim());
  const [sort, setSort] = useState<SortChoice>(() => sortFrom(searchParams));
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [acting, setActing] = useState<BulkAction | null>(null);
  const [refusal, setRefusal] = useState<UrlRedirectIssue | null>(null);
  const [channels, setChannels] = useState<readonly UrlRedirectChannelStatus[]>([]);
  const [channelsRead, setChannelsRead] = useState(false);
  // The switch-off or delete whose warnings are being read, before its question (T140).
  const checking = useRef(false);
  const [checkingAction, setCheckingAction] = useState<BulkAction | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  // The bulk deletion the inline Undo runs on, until the next bulk action or until the list is left.
  const [undoable, setUndoable] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [undoConflicts, setUndoConflicts] = useState<UrlRedirectUndoConflict[]>([]);
  const channelLanguages = useChannelLanguages(filters.languageCode === '' ? undefined : filters.languageCode);
  const firstFilterRef = useRef<HTMLInputElement>(null);

  const readOnlyOrigin = (OWNER_ORIGINS as readonly string[]).includes(filters.origin);
  const selectable = canWrite && !readOnlyOrigin;
  const filtered = q !== '' || Object.values(filters).some((value) => value !== '');

  useEffect(() => {
    let live = true;
    listChannelStatus()
      .then((list) => {
        if (live) setChannels(list);
      })
      .catch(() => {
        if (live) setChannels([]);
      })
      .finally(() => {
        if (live) setChannelsRead(true);
      });
    return () => {
      live = false;
    };
  }, []);

  // What the form saved or deleted, said once; the navigation state is dropped so a reload does not repeat it.
  useEffect(() => {
    if (arrived === null || arrivalSaid.current) return;
    arrivalSaid.current = true;
    status.show(t(arrived.kind === 'saved' ? 'form.saved' : 'form.deleted', { source: arrived.source }), 'success');
    void navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [arrived, status, t, navigate, location.pathname, location.search]);

  // The filters, search and sort are written to the address, replacing the entry rather than adding one.
  useEffect(() => {
    const next = paramsOf(filters, q, sort);
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
  }, [filters, q, sort, searchParams, setSearchParams]);

  // The search is sent once typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(search.trim());
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    resetPage();
    setSelected(new Set());
  }, [filters, q, sort, resetPage]);

  // The query the page on screen answers; a "search further" belongs to it alone, so any change drops it.
  const scanKey = JSON.stringify([filters, q, sort, limit, cursor, reloadKey]);
  const [scan, setScan] = useState<{ key: string; from: string } | null>(null);
  const scanFrom = scan !== null && scan.key === scanKey ? scan.from : null;
  // Where the scan stopped with nothing found and more to read: the cursor "search further" goes on from.
  const [further, setFurther] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setBusy(true);
    // A capped read (a health filter, a product or blog origin) can answer an empty page that
    // still has a cursor (admin-api.md §1): the next pages are followed here, up to a bound,
    // rather than shown as "no results" with the matches beyond them out of reach.
    const read = async (): Promise<void> => {
      let from = scanFrom ?? cursor;
      let page = await listRules({ ...filters, q, sort, order: SORT_ORDER[sort], limit, cursor: from });
      for (let followed = 0; page.data.length === 0 && page.nextCursor !== null && followed < EMPTY_PAGE_FOLLOW_UPS; followed += 1) {
        if (!live) return;
        from = page.nextCursor;
        page = await listRules({ ...filters, q, sort, order: SORT_ORDER[sort], limit, cursor: from });
      }
      if (!live) return;
      setRows(page.data);
      if (page.data.length === 0 && page.nextCursor !== null) {
        setFurther(page.nextCursor);
      } else {
        setFurther(null);
        syncPage({ cursor: page.nextCursor, hasMore: page.nextCursor !== null }, page.data.length);
      }
      setLoad({ kind: 'ready' });
    };
    read()
      .catch((error: unknown) => {
        if (!live) return;
        setLoad({ kind: 'error', ...(error instanceof ApiError ? { message: error.envelope.error.message } : {}) });
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [filters, q, sort, limit, cursor, reloadKey, scanFrom, syncPage]);

  const searchFurther = (): void => {
    if (further !== null) setScan({ key: scanKey, from: further });
  };

  const setFilter = useCallback(<K extends keyof Filters>(key: K, value: string): void => {
    setFilters((current) => ({ ...current, [key]: value }));
  }, []);

  const clearFilters = useCallback((): void => {
    setFilters(NO_FILTERS);
    setSearch('');
    setQ('');
  }, []);

  const toggleOne = (id: string): void => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  // Only a rule of this module is selected: a former key's id would mean nothing to a bulk action.
  const editableRows = rows.filter((row) => isRuleOrigin(row.origin));
  const allSelected = editableRows.length > 0 && editableRows.every((row) => selected.has(row.id));
  const someSelected = editableRows.some((row) => selected.has(row.id)) && !allSelected;
  const toggleAll = (): void => setSelected(allSelected ? new Set() : new Set(editableRows.map((row) => row.id)));

  const bulkDone = (action: BulkAction, affected: number): void => {
    setSelected(new Set());
    status.show(t(BULK_DONE[action], { count: affected }), 'success');
    setReloadKey((key) => key + 1);
  };

  const runBulk = async (action: BulkAction): Promise<void> => {
    const ids = editableRows.filter((row) => selected.has(row.id)).map((row) => row.id);
    if (ids.length === 0 || acting !== null || undoing || checking.current) return;
    setRefusal(null);
    setUndoable(null);
    setUndoConflicts([]);
    status.clear();
    // What it would leave behind is read before the question; the button keeps focus for the dialog to return it to (T140).
    let left: UrlRedirectIssue[] | null = [];
    if (action !== 'enable') {
      checking.current = true;
      setCheckingAction(action);
      left = await removalWarnings({ ids, action });
      checking.current = false;
      setCheckingAction(null);
    }
    if (action === 'delete') {
      // The kit dialog runs the delete, keeps a refusal in place, and hands focus to the results.
      let affected = 0;
      let operationId: string | null = null;
      const ok = await confirm({
        title: t('bulk.deleteTitle'),
        message: <RemovalMessage question={t('bulkDelete.confirm', { count: ids.length })} warnings={left} />,
        confirmLabel: t('bulk.delete'),
        destructive: true,
        action: async () => {
          const result = await bulkRules({ ids, action });
          affected = result.affected;
          operationId = result.operationId;
        },
        describeError: (error) => {
          const issue = issueOfError(error);
          return issue === null ? t('bulk.failed') : <RefusalItem issue={issue} />;
        },
        returnFocusTo: resultsRef,
      });
      if (ok) {
        bulkDone(action, affected);
        setUndoable(operationId);
      }
      return;
    }
    // Switching off asks only when it would leave something behind.
    if (left !== null && left.length > 0) {
      const ok = await confirm({
        title: t('bulk.disableTitle'),
        message: <RemovalMessage question={t('bulk.disableConfirm', { count: ids.length })} warnings={left} />,
        confirmLabel: t('bulk.disable'),
      });
      if (!ok) return;
    }
    setActing(action);
    try {
      const { affected } = await bulkRules({ ids, action });
      bulkDone(action, affected);
      // The bar and the button that was pressed go with the selection: focus stays on the results.
      resultsRef.current?.focus();
    } catch (error: unknown) {
      const issue = issueOfError(error);
      if (issue === null) status.show(t('bulk.failed'), 'error');
      else setRefusal(issue);
    } finally {
      setActing(null);
    }
  };

  // The inline Undo: its result replaces the message, and focus stays on the region it was in.
  const undoDelete = async (operationId: string): Promise<void> => {
    if (undoing) return;
    setUndoing(true);
    try {
      const result = await undoOperation(operationId);
      setUndoConflicts(result.conflicts);
      if (result.conflicts.length === 0) status.show(t('bulkDelete.undone', { count: result.restored }), 'success');
      else status.show(t('bulkDelete.undonePartly', { restored: result.restored, conflicts: result.conflicts.length }), 'warning');
      setReloadKey((key) => key + 1);
    } catch {
      setUndoConflicts([]);
      status.show(t('bulkDelete.undoFailed'), 'error');
    } finally {
      setUndoable(null);
      setUndoing(false);
      statusRef.current?.focus();
    }
  };

  // Each rule leads back to the list as it is now: its filters, search and sort.
  const ruleHref = (id: string): string =>
    location.search === '' ? `${LIST_PATH}/${id}` : withReturnTo(`${LIST_PATH}/${id}`, `${LIST_PATH}${location.search}`);

  const channelName = (id: string): string | null => {
    const channel = channels.find((c) => c.salesChannelId === id);
    if (channel !== undefined) return adminName(channel.name, channel.code);
    return channelsRead ? t('channel.unknown') : null;
  };

  const columns = ((): ResponsiveColumn<UrlRedirectRule>[] => {
    const list: ResponsiveColumn<UrlRedirectRule>[] = [];
    if (selectable) {
      list.push({
        id: 'select',
        header: (
          <Checkbox
            aria-label={t('bulk.selectPage')}
            checked={allSelected}
            ref={(element): void => {
              if (element) element.indeterminate = someSelected;
            }}
            onChange={toggleAll}
          />
        ),
        primary: true,
        className: 'w-8 pl-3.5',
        render: (row) =>
          isRuleOrigin(row.origin) ? (
            <Checkbox
              aria-label={t('bulk.selectRow', { source: row.sourceDisplay })}
              checked={selected.has(row.id)}
              onChange={(): void => toggleOne(row.id)}
            />
          ) : null,
      });
    }
    list.push(
      {
        id: 'source',
        header: t('list.column.source'),
        primary: true,
        render: (row) => (
          <div className="min-w-0">
            {!isRuleOrigin(row.origin) ? (
              <code className="font-mono text-xs">{row.sourceDisplay}</code>
            ) : (
              <Link to={ruleHref(row.id)} className="font-mono text-xs font-medium text-primary hover:underline">
                {row.sourceDisplay}
              </Link>
            )}
            {row.matchType === 'exact' && row.languageCode === null ? null : (
              <div className="mt-0.5 flex flex-wrap gap-1 text-xs text-muted-foreground">
                {row.matchType === 'exact' ? null : <span>{matchTypeLabels.label(t, row.matchType)}</span>}
                {row.languageCode === null ? null : (
                  <span>
                    {row.matchType === 'exact' ? null : '· '}
                    {contentLanguageName(row.languageCode, language)}
                  </span>
                )}
              </div>
            )}
          </div>
        ),
      },
      {
        id: 'channel',
        header: t('list.column.channel'),
        render: (row) =>
          row.salesChannelId === null ? (
            <span className="text-muted-foreground">{t('form.channel.all')}</span>
          ) : channels.some((c) => c.salesChannelId === row.salesChannelId) ? (
            channelName(row.salesChannelId)
          ) : (
            <span className="text-muted-foreground">{channelName(row.salesChannelId)}</span>
          ),
      },
      { id: 'target', header: t('list.column.target'), render: (row) => <TargetCell rule={row} /> },
      {
        id: 'state',
        header: t('list.column.state'),
        render: (row) => (
          <div className="flex flex-col items-start gap-1">
            <Badge variant={healthTone(row.health)}>{healthLabels.label(t, row.health)}</Badge>
            <LoopNote loopWith={row.loopWith} />
            {row.health === 'source_protected' ? <span className="text-xs text-muted-foreground">{t('health.source_protected.hint')}</span> : null}
            {/* Only the exception is named: a rule served to everyone needs no line (ruling on S3). */}
            {row.tier === 'lazy' ? (
              <span className="text-xs text-muted-foreground" title={t('tier.lazy')}>
                {t('list.tier.lazy')}
              </span>
            ) : null}
          </div>
        ),
      },
      {
        id: 'hits',
        header: t('list.column.hits'),
        className: 'text-right tabular-nums',
        render: (row) => (
          <div className="flex flex-col items-end">
            <span>{number.format(row.hitCount)}</span>
            <span className="text-xs text-muted-foreground" data-testid="last-hit">
              <span className="sr-only">{`${t('list.column.lastHit')}: `}</span>
              {formatDateTime(row.lastHitAt, language)}
            </span>
          </div>
        ),
      },
    );
    return list;
  })();

  const selectedCount = editableRows.filter((row) => selected.has(row.id)).length;

  const toolbar = (
    <ListToolbar
      className="min-w-0 flex-1"
      label={t('list.toolbar')}
      search={<ListToolbarSearch ref={firstFilterRef} label={t('list.search')} placeholder={t('list.search')} value={search} onValueChange={setSearch} />}
      filters={
        <>
          <Select aria-label={t('list.filter.channel')} className="w-auto" value={filters.channelId} onChange={(e) => setFilter('channelId', e.target.value)}>
            <option value="">{t('list.filter.channel.any')}</option>
            <option value="all">{t('list.filter.channel.allOnly')}</option>
            {channels.map((channel) => (
              <option key={channel.salesChannelId} value={channel.salesChannelId}>
                {adminName(channel.name, channel.code)}
              </option>
            ))}
          </Select>
          <Select aria-label={t('list.filter.origin')} className="w-auto" value={filters.origin} onChange={(e) => setFilter('origin', e.target.value)}>
            <option value="">{t('list.filter.origin.any')}</option>
            {RULE_ORIGINS.map((origin) => (
              <option key={origin} value={origin}>
                {originLabels.label(t, origin)}
              </option>
            ))}
            <optgroup label={t('origin.group.keptByOwners')}>
              {OWNER_ORIGINS.map((origin) => (
                <option key={origin} value={origin}>
                  {originLabels.label(t, origin)}
                </option>
              ))}
            </optgroup>
          </Select>
          <Select aria-label={t('list.sort.label')} className="w-auto" value={sort} onChange={(e) => setSort(e.target.value as SortChoice)}>
            <option value="createdAt">{t('list.sort.createdAt')}</option>
            <option value="hits">{t('list.sort.hits')}</option>
            <option value="lastHitAt">{t('list.sort.lastHitAt')}</option>
            <option value="source">{t('list.sort.source')}</option>
          </Select>
        </>
      }
      moreFilters={
        <>
          <Select aria-label={t('list.filter.matchType')} value={filters.matchType} onChange={(e) => setFilter('matchType', e.target.value)}>
            <option value="">{t('list.filter.matchType.any')}</option>
            {matchTypeLabels.options(t).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <Select aria-label={t('list.filter.statusCode')} value={filters.statusCode} onChange={(e) => setFilter('statusCode', e.target.value)}>
            <option value="">{t('list.filter.statusCode.any')}</option>
            {STATUS_CODES.map((code) => (
              <option key={code} value={code}>
                {statusCodeLabels.label(t, code)}
              </option>
            ))}
          </Select>
          <Select aria-label={t('list.filter.enabled')} value={filters.enabled} onChange={(e) => setFilter('enabled', e.target.value)}>
            <option value="">{t('list.filter.enabled.any')}</option>
            <option value="true">{t('list.filter.enabled.true')}</option>
            <option value="false">{t('list.filter.enabled.false')}</option>
          </Select>
          <Select aria-label={t('list.filter.health')} value={filters.health} onChange={(e) => setFilter('health', e.target.value)}>
            <option value="">{t('list.filter.health.any')}</option>
            {healthLabels.options(t).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <Select aria-label={t('list.filter.language')} value={filters.languageCode} onChange={(e) => setFilter('languageCode', e.target.value)}>
            <option value="">{t('list.filter.language.any')}</option>
            {channelLanguages.languages.map((code) => (
              <option key={code} value={code}>
                {contentLanguageName(code, language)}
              </option>
            ))}
          </Select>
        </>
      }
      moreFiltersActiveCount={[filters.matchType, filters.statusCode, filters.enabled, filters.health, filters.languageCode].filter(Boolean).length}
      filtersActive={filtered}
      onClearFilters={clearFilters}
    />
  );

  return (
    <>
      <ListPage
        title={t('pages.rules.title')}
        actions={
          canWrite ? (
            <Button asChild size="sm">
              <Link to="/url-redirects/new">
                <Plus aria-hidden="true" /> {t('list.new')}
              </Link>
            </Button>
          ) : null
        }
        tabs={<SectionTabs />}
        toolbar={toolbar}
        load={load}
        resultsRef={resultsRef}
        busy={busy && load.kind === 'ready'}
        onRetry={() => setReloadKey((key) => key + 1)}
        pagination={pager.footer(rows.length)}
        notice={
          <>
            <div
              ref={statusRef}
              tabIndex={-1}
              data-testid="url-redirects-bulk-status"
              className="flex flex-wrap items-center gap-x-3 gap-y-2 outline-none"
            >
              {/* Mounted before it has text, so a result is announced (WCAG 2.2 SC 4.1.3). */}
              <InlineStatus {...status.props} />
              {undoable !== null && canWrite ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="max-lg:min-h-11"
                  aria-busy={undoing}
                  disabled={undoing}
                  onClick={() => void undoDelete(undoable)}
                >
                  <Undo2 aria-hidden="true" /> {undoing ? t('bulkDelete.undoing') : t('bulkDelete.undo')}
                </Button>
              ) : null}
              {undoConflicts.length > 0 ? (
                <div className="basis-full">
                  <UndoConflictList conflicts={undoConflicts} label={t('deletions.column.lastConflicts')} />
                </div>
              ) : null}
            </div>
            {readOnlyOrigin ? <p className="text-sm text-muted-foreground">{t('list.readOnlyOrigin')}</p> : null}
            {refusal === null ? null : (
              <Alert variant="destructive">
                <AlertDescription>
                  <RefusalItem issue={refusal} />
                </AlertDescription>
              </Alert>
            )}
            {selectable && selectedCount > 0 ? (
              <div
                data-testid="url-redirects-bulk-bar"
                className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted px-3 py-2 text-sm"
              >
                <span className="font-medium">{t('bulk.selected', { count: selectedCount })}</span>
                <div className="ml-auto flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={acting !== null}
                    aria-busy={acting === 'enable' || undefined}
                    onClick={() => void runBulk('enable')}
                  >
                    <CheckCircle2 aria-hidden="true" /> {acting === 'enable' ? tc('common.state.saving') : t('bulk.enable')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={acting !== null}
                    aria-busy={acting === 'disable' || checkingAction === 'disable' || undefined}
                    onClick={() => void runBulk('disable')}
                  >
                    <Ban aria-hidden="true" /> {acting === 'disable' ? tc('common.state.saving') : t('bulk.disable')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="text-destructive hover:text-destructive"
                    disabled={acting !== null}
                    aria-busy={checkingAction === 'delete' || undefined}
                    onClick={() => void runBulk('delete')}
                  >
                    <Trash2 aria-hidden="true" /> {t('bulk.delete')}
                  </Button>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8 max-lg:size-11"
                  aria-label={t('bulk.clear')}
                  onClick={() => setSelected(new Set())}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
            ) : null}
          </>
        }
      >
        <ResponsiveTable
          columns={columns}
          data={rows}
          keyExtractor={(row) => row.id}
          isRowSelected={(row) => selected.has(row.id)}
          label={t('list.table')}
          emptyState={
            further !== null ? (
              <div data-testid="url-redirects-scan-further" className="flex flex-col items-center gap-3 px-4 py-8 text-center text-sm">
                <p className="text-muted-foreground">{t('list.scan.notice')}</p>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={searchFurther}>
                  {t('list.scan.further')}
                </Button>
              </div>
            ) : filtered ? (
              <EmptyState variant="no-results" title={t('list.empty.filtered')} onClearFilters={clearFilters} focusAfterClear={firstFilterRef} />
            ) : (
              <EmptyState
                icon={<Signpost size={20} />}
                title={t('list.empty.title')}
                description={t('list.empty.body')}
                action={
                  canWrite ? (
                    <Button asChild size="sm">
                      <Link to="/url-redirects/new">{t('list.new')}</Link>
                    </Button>
                  ) : undefined
                }
              />
            )
          }
        />
      </ListPage>
      {confirmDialog}
    </>
  );
}

/**
 * Where the rule sends the visitor. An entity target is named by its type and shown by its address
 * on the row's channel (`resolvedTarget`), whether or not the operator may see the entity — never by
 * its id (`contracts/admin-api.md` §1, T156). Its name (`targetLabel`) leads when the API gives one.
 */
function TargetCell({ rule }: { readonly rule: UrlRedirectRule }): ReactNode {
  const t = useTranslation('url_redirects');
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs font-medium text-muted-foreground">{statusCodeShortLabels.label(t, String(rule.statusCode))}</span>
      {/* A 410 has no new address; its short type already says it is gone. */}
      {rule.target.kind === 'none' ? null : <TargetLine rule={rule} />}
    </div>
  );
}

function TargetLine({ rule }: { readonly rule: UrlRedirectRule }): ReactNode {
  const t = useTranslation('url_redirects');
  const target = rule.target;
  switch (target.kind) {
    case 'path':
      return (
        <span className="flex flex-wrap items-center gap-1">
          <code className="font-mono text-xs">{target.path}</code>
          {target.keepRemainder === true ? <span className="text-xs text-muted-foreground">{t('target.keepRemainder')}</span> : null}
        </span>
      );
    case 'url':
      return <code className="break-all font-mono text-xs">{target.url}</code>;
    case 'entity':
      return (
        <span className="flex flex-col">
          <span className="text-xs text-muted-foreground">{entityTypeLabels.label(t, target.entityType)}</span>
          {rule.targetLabel === undefined ? null : <span>{rule.targetLabel}</span>}
          <EntityAddresses rule={rule} />
        </span>
      );
    default:
      return null;
  }
}

/** An entity target's address per language; with more than one, each is named by its language. */
function EntityAddresses({ rule }: { readonly rule: UrlRedirectRule }): ReactNode {
  const t = useTranslation('url_redirects');
  const { language } = useTranslationContext();
  const addresses = (rule.resolvedTarget ?? []).filter(
    (entry): entry is { languageCode: string | null; location: string } => entry.location !== null,
  );
  if (addresses.length === 0) return <span className="text-muted-foreground">{t('target.noAddress')}</span>;
  return addresses.map((entry) => (
    <span key={`${entry.languageCode ?? ''}:${entry.location}`} className="flex flex-wrap items-baseline gap-1">
      <code className="break-all font-mono text-xs">{entry.location}</code>{' '}
      {addresses.length > 1 && entry.languageCode !== null ? (
        <span className="text-xs text-muted-foreground">{contentLanguageName(entry.languageCode, language)}</span>
      ) : null}
    </span>
  ));
}
