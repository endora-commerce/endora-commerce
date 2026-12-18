import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Inbox } from 'lucide-react';
import type { MyStaffAnnouncementItem } from '@endora-commerce/contracts';
import { formatDate } from '@endora-commerce/admin-kit/lib';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Badge, Button, EmptyState, Tabs } from '@endora-commerce/admin-kit/ui';
import {
  ListPage,
  ResponsiveTable,
  useCursorPagination,
  type ListPageLoad,
  type ResponsiveColumn,
} from '@endora-commerce/admin-kit/components';
import { staffAnnouncementsApi, type MyAnnouncementsFilter } from '../api.js';

const MAX_PAGE_SIZE = 100;
const FILTERS: readonly MyAnnouncementsFilter[] = ['all', 'unread', 'unacknowledged'];

type MyState = 'unread' | 'needsAcknowledgement' | 'acknowledged' | 'read';

/** Where the caller stands with one announcement. */
export function myStateOf(item: Pick<MyStaffAnnouncementItem, 'firstReadAt' | 'acknowledgedAt' | 'requiresAcknowledgement'>): MyState {
  if (item.firstReadAt === null) return 'unread';
  if (!item.requiresAcknowledgement) return 'read';
  return item.acknowledgedAt === null ? 'needsAcknowledgement' : 'acknowledged';
}

const STATE_VARIANT: Record<MyState, 'default' | 'warning' | 'success' | 'outline'> = {
  unread: 'default',
  needsAcknowledgement: 'warning',
  acknowledged: 'success',
  read: 'outline',
};

/**
 * *My announcements* — the durable inbox of what was addressed to the caller
 * (`specs/212-staff-announcements/contracts/admin-ui.md` §3.5; US5, research
 * R-19). The bell keeps a short rolling feed; this list keeps every published,
 * non-withdrawn announcement, newest first, with where the caller stands.
 */
export function MyAnnouncementsPage(): ReactNode {
  const t = useTranslation('staff_announcements');
  const { language } = useAppLanguage();
  const pager = useCursorPagination({ scope: 'my-announcements', maxPageSize: MAX_PAGE_SIZE });
  const { resetPage, syncPage } = pager;
  const { cursor, limit } = pager.query;
  const [filter, setFilter] = useState<MyAnnouncementsFilter>('all');
  const [rows, setRows] = useState<MyStaffAnnouncementItem[]>([]);
  const [load, setLoad] = useState<ListPageLoad>({ kind: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoad((previous) => (previous.kind === 'ready' ? previous : { kind: 'loading' }));
    staffAnnouncementsApi
      .listMine({ ...(filter === 'all' ? {} : { state: filter }), limit, ...(cursor ? { cursor } : {}) })
      .then((answer) => {
        if (!alive) return;
        setRows(answer.items);
        syncPage({ cursor: answer.nextCursor, hasMore: answer.nextCursor !== null }, answer.items.length);
        setLoad({ kind: 'ready' });
      })
      .catch(() => {
        if (alive) setLoad({ kind: 'error', message: t('mine.error.load') });
      });
    return (): void => {
      alive = false;
    };
  }, [filter, cursor, limit, reloadKey, syncPage, t]);

  const chooseFilter = (next: MyAnnouncementsFilter): void => {
    setFilter(next);
    resetPage();
  };

  const stateBadge = (row: MyStaffAnnouncementItem): ReactNode => {
    const state = myStateOf(row);
    return (
      <Badge variant={STATE_VARIANT[state]} className="shrink-0 font-medium">
        {t(`mine.state.${state}`)}
      </Badge>
    );
  };

  const columns: ResponsiveColumn<MyStaffAnnouncementItem>[] = [
    {
      id: 'title',
      header: t('mine.column.title'),
      primary: true,
      render: (row) => (
        <Link
          to={`/my-announcements/${row.id}`}
          className={`inline-block min-w-40 text-primary [overflow-wrap:anywhere] hover:underline ${row.firstReadAt === null ? 'font-semibold' : 'font-medium'}`}
        >
          {row.title}
        </Link>
      ),
      meta: (row) => formatDate(row.publishedAt, language),
    },
    { id: 'published', header: t('mine.column.published'), hideOnMobile: true, render: (row) => formatDate(row.publishedAt, language) },
    { id: 'state', header: t('mine.column.state'), render: stateBadge },
  ];

  return (
    <ListPage
      title={t('mine.page.title')}
      tabs={
        <Tabs
          idBase="my-announcements-state"
          aria-label={t('mine.filter.label')}
          controlsPanel={false}
          className="mb-4"
          value={filter}
          onValueChange={chooseFilter}
          items={FILTERS.map((value) => ({ value, label: t(`mine.filter.${value}`) }))}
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
        label={t('mine.page.title')}
        emptyState={
          filter === 'all' ? (
            <EmptyState icon={<Inbox size={20} />} title={t('mine.empty.title')} description={t('mine.empty.body')} />
          ) : (
            <EmptyState
              icon={<Inbox size={20} />}
              title={t('mine.emptyFiltered.title')}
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
export default MyAnnouncementsPage;
