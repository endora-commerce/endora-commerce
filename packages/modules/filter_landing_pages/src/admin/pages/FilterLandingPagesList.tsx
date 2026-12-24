import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, SearchCheck } from 'lucide-react';
import type { AdminFilterLandingPageListItem, FilterLandingPageState } from '@endora-commerce/contracts';
import { ApiError, useAuth, withReturnTo } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Badge, Button, EmptyState, InlineStatus, Select, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import {
  ListPage,
  ListToolbar,
  ListToolbarSearch,
  ResponsiveTable,
  contentLanguageName,
  useCursorPagination,
  type ListPageLoad,
  type ResponsiveColumn,
} from '@endora-commerce/admin-kit/components';
import { LandingCategorySelect } from '../components/LandingCategorySelect.js';
import { listLandingPages } from '../lib/api.js';
import { stateLabels, stateReasonLabels, stateTone } from '../lib/labels.js';
import { LIST_PATH, NEW_PATH, landingNoticeFrom, pagePath } from '../lib/routes.js';
import { useLandingReferences } from '../lib/use-references.js';

/**
 * `specs/218-filter-landing-pages/` T032 (US5, FR-040, FR-041) — the landing pages at
 * `/filter-landing-pages`: the kit's list page over `GET /filter-landing-pages`, one row per page
 * with its code (the link to the editor), its category and filters by name, its channel, the address
 * of each version and its state with the reasons it is not served.
 *
 * The filters and the search live in the address, so a filtered list can be shared and comes back
 * with the Back of the editor (`?returnTo=`). Saved views are not offered in this release
 * (tasks.md T032 note): they need a store this module does not have.
 */

const MAX_PAGE_SIZE = 100;
const SEARCH_DEBOUNCE_MS = 300;

interface Filters {
  salesChannelId: string;
  categoryId: string;
  state: FilterLandingPageState | '';
  isActive: string;
  languageMissing: string;
}

const FILTER_KEYS = ['salesChannelId', 'categoryId', 'state', 'isActive', 'languageMissing'] as const;
const NO_FILTERS: Filters = { salesChannelId: '', categoryId: '', state: '', isActive: '', languageMissing: '' };

function filtersFrom(params: URLSearchParams): Filters {
  const read = (key: keyof Filters): string => params.get(key) ?? '';
  const state = read('state');
  return {
    salesChannelId: read('salesChannelId'),
    categoryId: read('categoryId'),
    state: stateLabels.has(state) ? state : '',
    isActive: read('isActive') === 'true' || read('isActive') === 'false' ? read('isActive') : '',
    languageMissing: read('languageMissing'),
  };
}

/** The heading of the version in the admin language (`pl` matches `pl-PL`), else of the first version. */
function headingOf(row: AdminFilterLandingPageListItem, adminLanguage: string): string | null {
  const primary = adminLanguage.toLowerCase().split('-')[0];
  const version = row.languages.find((candidate) => candidate.languageCode.toLowerCase().split('-')[0] === primary) ?? row.languages[0];
  return version === undefined || version.heading.trim() === '' ? null : version.heading;
}

function paramsOf(filters: Filters, q: string): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) if (filters[key] !== '') params.set(key, filters[key]);
  if (q !== '') params.set('q', q);
  return params;
}

export function FilterLandingPagesList() {
  const t = useTranslation('filter_landing_pages');
  const { language } = useTranslationContext();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('filter_landing_pages:write');
  const pager = useCursorPagination({ scope: 'filter_landing_pages.list', maxPageSize: MAX_PAGE_SIZE });
  const { resetPage, syncPage } = pager;
  const { cursor, limit } = pager.query;
  const status = useInlineStatus();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [arrived] = useState(() => landingNoticeFrom(location.state));
  const arrivalSaid = useRef(false);
  const references = useLandingReferences(language);
  const channelLanguages = [...new Set(references.channels.flatMap((channel) => channel.languages))].sort();

  const [rows, setRows] = useState<AdminFilterLandingPageListItem[]>([]);
  const [load, setLoad] = useState<ListPageLoad>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [filters, setFilters] = useState<Filters>(() => filtersFrom(searchParams));
  const [search, setSearch] = useState(() => searchParams.get('q') ?? '');
  const [q, setQ] = useState(() => (searchParams.get('q') ?? '').trim());
  const resultsRef = useRef<HTMLDivElement>(null);
  const firstFilterRef = useRef<HTMLInputElement>(null);
  const filtered = q !== '' || FILTER_KEYS.some((key) => filters[key] !== '');

  // What the editor saved or deleted, said once; the navigation state is dropped so a reload does not repeat it.
  useEffect(() => {
    if (arrived === null || arrivalSaid.current) return;
    arrivalSaid.current = true;
    status.show(t(arrived.kind === 'saved' ? 'list.saved' : 'list.deleted', { code: arrived.code }), 'success');
    void navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [arrived, status, t, navigate, location.pathname, location.search]);

  useEffect(() => {
    const next = paramsOf(filters, q);
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
  }, [filters, q, searchParams, setSearchParams]);

  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    resetPage();
  }, [filters, q, resetPage]);

  useEffect(() => {
    let live = true;
    setBusy(true);
    listLandingPages({ ...filters, q, limit, cursor })
      .then((page) => {
        if (!live) return;
        setRows(page.data);
        syncPage({ cursor: page.pagination.cursor, hasMore: page.pagination.hasMore }, page.data.length);
        setLoad({ kind: 'ready' });
      })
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
  }, [filters, q, limit, cursor, reloadKey, syncPage]);

  const setFilter = useCallback(<K extends keyof Filters>(key: K, value: Filters[K]): void => {
    setFilters((current) => ({ ...current, [key]: value }));
  }, []);

  const clearFilters = useCallback((): void => {
    setFilters(NO_FILTERS);
    setSearch('');
    setQ('');
  }, []);

  const returnTo = `${LIST_PATH}${location.search}`;

  const columns: ResponsiveColumn<AdminFilterLandingPageListItem>[] = [
    {
      id: 'page',
      header: t('list.column.page'),
      primary: true,
      // On a phone the channel column is hidden: the channel moves under the headline, so the same
      // code in two channels can be told apart (T038 S11).
      meta: (row) => references.channelName(row.salesChannelId) ?? references.channelFallback(row.salesChannelId),
      render: (row) => (
        <div className="min-w-0">
          <Link to={withReturnTo(pagePath(row.id), returnTo)} className="font-mono text-xs font-medium text-primary hover:underline">
            {row.code}
          </Link>
          {/* The heading the search also covers, in the operator's language where the page has one. */}
          {headingOf(row, language) === null ? null : <div className="mt-0.5 text-sm font-medium">{headingOf(row, language)}</div>}
          <div className="mt-0.5 text-xs text-muted-foreground">{references.categoryName(row.categoryId) ?? references.categoryFallback(row.categoryId)}</div>
          <ul className="mt-0.5 text-xs text-muted-foreground">
            {references.read.attributes === 'loading' ? null : row.filters.map((filter) => <li key={filter.attributeKey}>{references.describeFilter(filter)}</li>)}
          </ul>
        </div>
      ),
    },
    {
      id: 'channel',
      header: t('list.column.channel'),
      hideOnMobile: true,
      render: (row) => references.channelName(row.salesChannelId) ?? <span className="text-muted-foreground">{references.channelFallback(row.salesChannelId)}</span>,
    },
    {
      id: 'addresses',
      header: t('list.column.addresses'),
      render: (row) =>
        row.languages.length === 0 ? (
          <span className="text-muted-foreground">{t('list.noVersion')}</span>
        ) : (
          <ul className="space-y-0.5">
            {row.languages.map((version) => (
              <li key={version.languageCode} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs">
                <span className="text-muted-foreground">{contentLanguageName(version.languageCode, language)}</span>
                {version.path !== null && version.servable ? (
                  <code className="break-all font-mono">{version.path}</code>
                ) : (
                  <span className="text-muted-foreground">{t('list.notServed')}</span>
                )}
              </li>
            ))}
          </ul>
        ),
    },
    {
      id: 'state',
      header: t('list.column.state'),
      render: (row) => (
        <div className="flex flex-col items-start gap-1">
          <Badge variant={stateTone(row.state)}>{stateLabels.label(t, row.state)}</Badge>
          {row.state === 'inactive'
            ? null
            : [...new Set(row.stateReasons)].map((reason) => (
                <span key={reason} className="text-xs text-muted-foreground">
                  {stateReasonLabels.label(t, reason)}
                </span>
              ))}
        </div>
      ),
    },
  ];

  const toolbar = (
    <ListToolbar
      className="min-w-0 flex-1"
      label={t('list.toolbar')}
      search={<ListToolbarSearch ref={firstFilterRef} label={t('list.search')} placeholder={t('list.search.placeholder')} value={search} onValueChange={setSearch} />}
      filters={
        <>
          <Select aria-label={t('list.filter.channel')} className="w-auto" value={filters.salesChannelId} onChange={(e) => setFilter('salesChannelId', e.target.value)}>
            <option value="">{t('list.filter.channel.any')}</option>
            {references.channels.map((channel) => (
              <option key={channel.id} value={channel.id}>
                {references.channelName(channel.id)}
              </option>
            ))}
          </Select>
          <Select aria-label={t('list.filter.state')} className="w-auto" value={filters.state} onChange={(e) => setFilter('state', e.target.value as Filters['state'])}>
            <option value="">{t('list.filter.state.any')}</option>
            {stateLabels.options(t).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </>
      }
      moreFilters={
        <>
          <div className="min-w-56">
            <LandingCategorySelect references={references} value={filters.categoryId} onChange={(id) => setFilter('categoryId', id)} label={t('list.filter.category')} placeholder={t('list.filter.category.any')} />
          </div>
          <Select aria-label={t('list.filter.active')} value={filters.isActive} onChange={(e) => setFilter('isActive', e.target.value)}>
            <option value="">{t('list.filter.active.any')}</option>
            <option value="true">{t('list.filter.active.true')}</option>
            <option value="false">{t('list.filter.active.false')}</option>
          </Select>
          <Select aria-label={t('list.filter.languageMissing')} value={filters.languageMissing} onChange={(e) => setFilter('languageMissing', e.target.value)}>
            <option value="">{t('list.filter.languageMissing.any')}</option>
            {[...new Set([...channelLanguages, ...(filters.languageMissing === '' ? [] : [filters.languageMissing])])].map((code) => (
              <option key={code} value={code}>
                {t('list.filter.languageMissing.option', { language: contentLanguageName(code, language) })}
              </option>
            ))}
          </Select>
        </>
      }
      moreFiltersActiveCount={[filters.categoryId, filters.isActive, filters.languageMissing].filter(Boolean).length}
      filtersActive={filtered}
      onClearFilters={clearFilters}
    />
  );

  const newLink = (
    <Button asChild size="sm">
      <Link to={withReturnTo(NEW_PATH, returnTo)}>
        <Plus aria-hidden="true" /> {t('list.new')}
      </Link>
    </Button>
  );

  return (
    <ListPage
      title={t('pages.list.title')}
      help={t('pages.list.help')}
      actions={canWrite ? newLink : null}
      toolbar={toolbar}
      load={load}
      resultsRef={resultsRef}
      busy={busy && load.kind === 'ready'}
      onRetry={() => setReloadKey((key) => key + 1)}
      pagination={pager.footer(rows.length)}
      notice={<InlineStatus {...status.props} />}
    >
      <ResponsiveTable
        columns={columns}
        data={rows}
        keyExtractor={(row) => row.id}
        label={t('list.table')}
        emptyState={
          filtered ? (
            <EmptyState variant="no-results" title={t('list.empty.filtered')} onClearFilters={clearFilters} focusAfterClear={firstFilterRef} />
          ) : (
            <EmptyState icon={<SearchCheck size={20} />} title={t('list.empty.title')} description={t('list.empty.body')} action={canWrite ? newLink : undefined} />
          )
        }
      />
    </ListPage>
  );
}
