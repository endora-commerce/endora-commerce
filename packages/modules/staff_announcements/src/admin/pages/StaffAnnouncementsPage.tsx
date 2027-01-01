import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Megaphone, Plus } from 'lucide-react';
import type {
  StaffAnnouncementAudienceOptions,
  StaffAnnouncementListItem,
  StaffAnnouncementStatus,
} from '@endora-commerce/contracts';
import { formatDate } from '@endora-commerce/admin-kit/lib';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Button, EmptyState, Tabs } from '@endora-commerce/admin-kit/ui';
import {
  ListPage,
  ResponsiveTable,
  useCursorPagination,
  type ListPageLoad,
  type ResponsiveColumn,
} from '@endora-commerce/admin-kit/components';
import { staffAnnouncementsApi } from '../api.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { roleNamesOf } from '../lib/audience.js';
import { personName } from '../lib/format.js';

/** `GET /staff-announcements` serves at most 100 rows a page. */
const MAX_PAGE_SIZE = 100;

type Filter = 'all' | StaffAnnouncementStatus;
const FILTERS: readonly Filter[] = ['all', 'draft', 'published', 'withdrawn'];

/**
 * The first audience role, and the others behind a `+n` disclosure button
 * (review B4): a `title` reaches neither the keyboard, nor touch, nor a screen
 * reader, so the button shows the rest in place and hides them again. Its
 * visible `+n` starts its accessible name (WCAG 2.5.3), and it stays the same
 * element when toggled, so the focus stays on it.
 */
function AudienceNames(props: { names: readonly string[] }): ReactNode {
  const t = useTranslation('staff_announcements');
  const [open, setOpen] = useState(false);
  const listId = useId();
  const [first, ...rest] = props.names;
  return (
    <span className="flex flex-wrap items-center gap-1">
      <span>{open ? `${first},` : first}</span>
      {open ? <span id={listId}>{rest.join(', ')}</span> : null}
      {rest.length > 0 ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={(): void => setOpen((value) => !value)}
          className="inline-flex min-h-6 min-w-6 items-center rounded px-1 text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {open ? (
            t('list.recipients.less')
          ) : (
            <>
              {t('list.recipients.more', { count: rest.length })}
              <span className="sr-only">{` ${t('list.recipients.moreHint')}`}</span>
            </>
          )}
        </button>
      ) : null}
    </span>
  );
}

/**
 * Every announcement, for those who manage them
 * (`specs/212-staff-announcements/contracts/admin-ui.md` §3.1; US6 AS-3, AS-4).
 *
 * Title (the way in), author, status in words, publication date, who it went to
 * and how far it got — "12 of 15 read", with the acknowledgements when they
 * are asked for. Status tabs filter on the server. There is no delete control
 * here: a draft is deleted from its own screen, and a published or withdrawn
 * announcement never (FR-018).
 */
export function StaffAnnouncementsPage(): ReactNode {
  const t = useTranslation('staff_announcements');
  const { language } = useAppLanguage();
  const pager = useCursorPagination({ scope: 'staff-announcements', maxPageSize: MAX_PAGE_SIZE });
  const { resetPage, syncPage } = pager;
  const { cursor, limit } = pager.query;
  const [filter, setFilter] = useState<Filter>('all');
  const [rows, setRows] = useState<StaffAnnouncementListItem[]>([]);
  const [load, setLoad] = useState<ListPageLoad>({ kind: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  // A draft's audience carries no role names yet; the live names come from here.
  const [options, setOptions] = useState<StaffAnnouncementAudienceOptions | null>(null);

  useEffect(() => {
    let alive = true;
    staffAnnouncementsApi
      .audienceOptions()
      .then((answer) => {
        if (alive) setOptions(answer);
      })
      .catch(() => undefined);
    return (): void => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoad((previous) => (previous.kind === 'ready' ? previous : { kind: 'loading' }));
    staffAnnouncementsApi
      .list({ ...(filter === 'all' ? {} : { status: filter }), limit, ...(cursor ? { cursor } : {}) })
      .then((answer) => {
        if (!alive) return;
        setRows(answer.items);
        syncPage({ cursor: answer.nextCursor, hasMore: answer.nextCursor !== null }, answer.items.length);
        setLoad({ kind: 'ready' });
      })
      .catch(() => {
        if (alive) setLoad({ kind: 'error', message: t('list.error.load') });
      });
    return (): void => {
      alive = false;
    };
  }, [filter, cursor, limit, reloadKey, syncPage, t]);

  const recipients = (row: StaffAnnouncementListItem): ReactNode => {
    if (row.audience.some((entry) => entry.kind === 'everyone')) return t('list.recipients.everyone');
    const names = roleNamesOf(row.audience, options);
    if (names.length === 0) return <span className="text-muted-foreground">{t('list.recipients.none')}</span>;
    return <AudienceNames names={names.map((name) => name ?? t('list.recipients.deletedRole'))} />;
  };

  const progress = (row: StaffAnnouncementListItem): ReactNode => {
    if (row.progress === null) return <span className="text-muted-foreground">{t('list.progress.none')}</span>;
    return (
      <span className="flex flex-wrap gap-x-1">
        <span>{t('list.progress.read', { read: row.progress.read, recipients: row.progress.recipients })}</span>
        {row.progress.acknowledged !== null ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{t('list.progress.acknowledged', { count: row.progress.acknowledged })}</span>
          </>
        ) : null}
      </span>
    );
  };

  const columns: ResponsiveColumn<StaffAnnouncementListItem>[] = [
    {
      id: 'title',
      header: t('list.column.title'),
      primary: true,
      render: (row) => (
        <Link to={`/staff-announcements/${row.id}`} className="inline-block min-w-40 font-medium text-primary [overflow-wrap:anywhere] hover:underline">
          {row.title}
        </Link>
      ),
      meta: (row) => <StatusBadge status={row.status} />,
    },
    { id: 'author', header: t('list.column.author'), hideOnMobile: true, render: (row) => personName(row.author, t) },
    { id: 'status', header: t('list.column.status'), hideOnMobile: true, render: (row) => <StatusBadge status={row.status} /> },
    {
      id: 'published',
      header: t('list.column.published'),
      render: (row) =>
        row.publishedAt ? (
          formatDate(row.publishedAt, language)
        ) : (
          <span className="text-muted-foreground">{t('list.notPublished')}</span>
        ),
    },
    { id: 'recipients', header: t('list.column.recipients'), render: recipients },
    { id: 'progress', header: t('list.column.progress'), render: progress },
  ];

  const newAction = (
    <Button asChild className="min-h-11 sm:min-h-9">
      <Link to="/staff-announcements/new">
        <Plus aria-hidden="true" />
        {t('list.new')}
      </Link>
    </Button>
  );

  const chooseFilter = (next: Filter): void => {
    setFilter(next);
    resetPage();
  };

  return (
    <ListPage
      title={t('list.page.title')}
      actions={newAction}
      tabs={
        <Tabs
          idBase="staff-announcements-status"
          aria-label={t('list.filter.label')}
          controlsPanel={false}
          className="mb-4"
          value={filter}
          onValueChange={chooseFilter}
          items={FILTERS.map((value) => ({ value, label: t(`list.filter.${value}`) }))}
        />
      }
      load={load}
      onRetry={() => setReloadKey((key) => key + 1)}
      pagination={pager.footer(rows.length)}
    >
      <ResponsiveTable
        columns={columns}
        data={rows}
        keyExtractor={(row) => row.id}
        label={t('list.page.title')}
        emptyState={
          filter === 'all' ? (
            <EmptyState icon={<Megaphone size={20} />} title={t('list.empty.title')} description={t('list.empty.body')} action={newAction} />
          ) : (
            <EmptyState
              icon={<Megaphone size={20} />}
              title={t('list.emptyFiltered.title')}
              description={t('list.emptyFiltered.body')}
              action={
                <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" onClick={(): void => chooseFilter('all')}>
                  {t('list.showAll')}
                </Button>
              }
            />
          )
        }
      />
    </ListPage>
  );
}

/** The default export the route declaration's dynamic-import factory resolves. */
export default StaffAnnouncementsPage;
