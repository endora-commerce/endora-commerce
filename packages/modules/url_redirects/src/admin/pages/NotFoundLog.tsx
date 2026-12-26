import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { EyeOff, Plus, SearchX } from 'lucide-react';
import type { UrlRedirectChannelStatus, UrlRedirectNotFoundEntry } from '@endora-commerce/contracts';
import { ApiError, formatDateTime, useAdminName, useAuth, withReturnTo } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Badge, Button, Checkbox, EmptyState, InlineStatus, Select, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import {
  adminLanguageToLocale,
  ListPage,
  ListToolbar,
  ResponsiveTable,
  useBreadcrumbTrail,
  useCursorPagination,
  type ListPageLoad,
  type ResponsiveColumn,
} from '@endora-commerce/admin-kit/components';
import { SectionTabs } from '../components/SectionTabs.js';
import { dismissNotFound, listChannelStatus, listNotFound, type NotFoundListParams } from '../lib/api.js';
import { ruleNoticeFrom } from '../lib/routes.js';

/** The largest page the API serves (`urlRedirectNotFoundQuerySchema`). */
const MAX_PAGE_SIZE = 200;

const NEW_RULE_PATH = '/url-redirects/new';

type Sort = NotFoundListParams['sort'];

const sortFrom = (params: URLSearchParams): Sort => (params.get('sort') === 'lastSeenAt' ? 'lastSeenAt' : 'hits');

/**
 * The not-found log (`specs/213-url-redirects/` T099, US6; `contracts/admin-api.md` §3): per sales
 * channel, the storefront addresses visitors asked for and did not find, most hit first or most
 * recently seen first, each with its first and last time.
 *
 * **Create redirect** opens the rule form prefilled with the address, the channel and the entry,
 * and comes back here; saving the rule resolves the entry, which then leaves the open list.
 * **Dismiss** runs one `url_redirect.not_found.dismiss` Command. Dismissed and resolved entries are
 * shown only behind the include-dismissed filter. The paths the storefront's reports could not keep
 * over the last day — over a quota or the channel's bound — are counted above the list. The channel,
 * the sort and the filter are kept in the address, so the form can return to the same view.
 */
export function NotFoundLog(): ReactNode {
  const t = useTranslation('url_redirects');
  const { language } = useTranslationContext();
  const adminName = useAdminName();
  const number = useMemo(() => new Intl.NumberFormat(adminLanguageToLocale(language)), [language]);
  const canWrite = useAuth().hasPermission('url_redirects:write');
  const pager = useCursorPagination({ scope: 'url_redirects.not_found', maxPageSize: MAX_PAGE_SIZE });
  const { resetPage, syncPage } = pager;
  const { cursor, limit } = pager.query;
  const status = useInlineStatus();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [arrived] = useState(() => ruleNoticeFrom(location.state));
  const arrivalSaid = useRef(false);
  const resultsRef = useRef<HTMLDivElement>(null);
  useBreadcrumbTrail([{ label: t('pages.notFound.title') }]);

  const [channels, setChannels] = useState<readonly UrlRedirectChannelStatus[] | null>(null);
  const [channelId, setChannelId] = useState(() => searchParams.get('channelId') ?? '');
  const [sort, setSort] = useState<Sort>(() => sortFrom(searchParams));
  const [includeDismissed, setIncludeDismissed] = useState(() => searchParams.get('includeDismissed') === 'true');
  const [rows, setRows] = useState<UrlRedirectNotFoundEntry[]>([]);
  const [droppedLastDay, setDroppedLastDay] = useState(0);
  const [load, setLoad] = useState<ListPageLoad>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [dismissing, setDismissing] = useState<string | null>(null);

  // The channels are the status screen's list; the first is read when the address names none.
  useEffect(() => {
    let live = true;
    listChannelStatus()
      .then((list) => {
        if (!live) return;
        setChannels(list);
        setChannelId((current) => (list.some((c) => c.salesChannelId === current) ? current : (list[0]?.salesChannelId ?? '')));
        if (list.length === 0) setLoad({ kind: 'ready' });
      })
      .catch((error: unknown) => {
        if (live) setLoad({ kind: 'error', ...(error instanceof ApiError ? { message: error.envelope.error.message } : {}) });
      });
    return () => {
      live = false;
    };
  }, [reloadKey]);

  // What the rule form saved, said once; the navigation state is dropped so a reload does not repeat it.
  useEffect(() => {
    if (arrived === null || arrivalSaid.current || arrived.kind !== 'saved') return;
    arrivalSaid.current = true;
    status.show(t('form.saved', { source: arrived.source }), 'success');
    void navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [arrived, status, t, navigate, location.pathname, location.search]);

  // The channel, the sort and the filter are written to the address, replacing the entry.
  useEffect(() => {
    const next = new URLSearchParams();
    if (channelId !== '') next.set('channelId', channelId);
    if (sort !== 'hits') next.set('sort', sort);
    if (includeDismissed) next.set('includeDismissed', 'true');
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
  }, [channelId, sort, includeDismissed, searchParams, setSearchParams]);

  useEffect(() => {
    resetPage();
  }, [channelId, sort, includeDismissed, resetPage]);

  useEffect(() => {
    if (channels === null || channelId === '') return;
    let live = true;
    setBusy(true);
    listNotFound({ channelId, sort, includeDismissed, limit, cursor })
      .then((page) => {
        if (!live) return;
        setRows(page.data);
        setDroppedLastDay(page.droppedLastDay);
        syncPage({ cursor: page.nextCursor, hasMore: page.nextCursor !== null }, page.data.length);
        setLoad({ kind: 'ready' });
      })
      .catch((error: unknown) => {
        if (live) setLoad({ kind: 'error', ...(error instanceof ApiError ? { message: error.envelope.error.message } : {}) });
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [channels, channelId, sort, includeDismissed, limit, cursor, reloadKey, syncPage]);

  const dismiss = async (entry: UrlRedirectNotFoundEntry): Promise<void> => {
    status.clear();
    setDismissing(entry.id);
    try {
      await dismissNotFound(entry.id);
      status.show(t('notFound.dismissed', { path: entry.path }), 'success');
      setReloadKey((key) => key + 1);
    } catch {
      status.show(t('notFound.dismissFailed'), 'error');
    } finally {
      setDismissing(null);
    }
  };

  const here = `${location.pathname}${location.search}`;
  const createHref = (entry: UrlRedirectNotFoundEntry): string => {
    const query = new URLSearchParams({ notFoundEntryId: entry.id, source: entry.path, channelId: entry.salesChannelId });
    return withReturnTo(`${NEW_RULE_PATH}?${query.toString()}`, here);
  };

  const stateCell = (entry: UrlRedirectNotFoundEntry): ReactNode =>
    entry.resolvedRuleId !== null ? (
      <Badge variant="secondary">{t('notFound.state.resolved')}</Badge>
    ) : entry.dismissedAt !== null ? (
      <Badge variant="secondary">{t('notFound.state.dismissed')}</Badge>
    ) : null;

  const actionsCell = (entry: UrlRedirectNotFoundEntry): ReactNode => {
    if (!canWrite || entry.dismissedAt !== null || entry.resolvedRuleId !== null) return null;
    return (
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button asChild variant="outline" size="sm" className="max-lg:min-h-11">
          <Link to={createHref(entry)}>
            <Plus size={14} aria-hidden="true" />
            {t('notFound.createRedirect')}
          </Link>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="max-lg:min-h-11"
          disabled={dismissing !== null}
          aria-busy={dismissing === entry.id || undefined}
          onClick={() => {
            void dismiss(entry);
          }}
        >
          <EyeOff size={14} aria-hidden="true" />
          {t('notFound.dismiss')}
        </Button>
      </div>
    );
  };

  const columns: ResponsiveColumn<UrlRedirectNotFoundEntry>[] = [
    {
      id: 'path',
      header: t('notFound.column.path'),
      primary: true,
      className: 'break-all',
      render: (entry) => (
        <div className="flex flex-wrap items-center gap-2">
          <code className="font-mono text-xs">{entry.path}</code>
          {entry.truncated ? <Badge variant="outline">{t('notFound.truncated')}</Badge> : null}
          {stateCell(entry)}
        </div>
      ),
    },
    {
      id: 'hits',
      header: t('notFound.column.hits'),
      className: 'text-right tabular-nums',
      render: (entry) => <span data-testid="not-found-hits">{number.format(entry.hits)}</span>,
    },
    {
      id: 'firstSeen',
      header: t('notFound.column.firstSeen'),
      render: (entry) => <span data-testid="not-found-first-seen">{formatDateTime(entry.firstSeenAt, language)}</span>,
    },
    {
      id: 'lastSeen',
      header: t('notFound.column.lastSeen'),
      render: (entry) => <span data-testid="not-found-last-seen">{formatDateTime(entry.lastSeenAt, language)}</span>,
    },
    {
      id: 'actions',
      header: <span className="sr-only">{t('notFound.column.actions')}</span>,
      className: 'text-right',
      render: (entry) => actionsCell(entry),
    },
  ];

  const toolbar =
    channels !== null && channels.length > 0 ? (
      <ListToolbar
        className="min-w-0 flex-1"
        label={t('notFound.toolbar')}
        filters={
          <>
            <Select aria-label={t('notFound.filter.channel')} className="w-auto" value={channelId} onChange={(e) => setChannelId(e.target.value)}>
              {channels.map((channel) => (
                <option key={channel.salesChannelId} value={channel.salesChannelId}>
                  {adminName(channel.name, channel.code)}
                </option>
              ))}
            </Select>
            <Select aria-label={t('notFound.sort.label')} className="w-auto" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="hits">{t('notFound.sort.hits')}</option>
              <option value="lastSeenAt">{t('notFound.sort.lastSeenAt')}</option>
            </Select>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={includeDismissed} onChange={(e) => setIncludeDismissed(e.target.checked)} />
              {t('notFound.filter.includeDismissed')}
            </label>
          </>
        }
      />
    ) : null;

  return (
    <ListPage
      title={t('pages.notFound.title')}
      description={t('notFound.description')}
      tabs={<SectionTabs />}
      toolbar={toolbar}
      // A failure the server did not explain is this screen's, not the kit's generic one.
      load={load.kind === 'error' && load.message === undefined ? { kind: 'error', message: t('notFound.loadFailed') } : load}
      resultsRef={resultsRef}
      busy={busy && load.kind === 'ready'}
      onRetry={() => setReloadKey((key) => key + 1)}
      {...(channels !== null && channels.length > 0 ? { pagination: pager.footer(rows.length) } : {})}
      notice={
        <>
          {/* Mounted before it has text, so a dismissal is announced (WCAG 2.2 SC 4.1.3). */}
          <InlineStatus {...status.props} data-testid="url-redirects-not-found-status" />
          {droppedLastDay > 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="not-found-dropped">
              {t('notFound.droppedLastDay', { count: number.format(droppedLastDay) })}
            </p>
          ) : null}
        </>
      }
    >
      {channels !== null && channels.length === 0 ? (
        <EmptyState icon={<SearchX size={20} />} title={t('status.noChannels')} />
      ) : (
        <ResponsiveTable
          columns={columns}
          data={rows}
          keyExtractor={(entry) => entry.id}
          label={t('pages.notFound.title')}
          emptyState={<EmptyState icon={<SearchX size={20} />} title={t('notFound.empty')} description={t('notFound.emptyBody')} />}
        />
      )}
    </ListPage>
  );
}
