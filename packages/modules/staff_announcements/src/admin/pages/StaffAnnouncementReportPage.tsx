import { useEffect, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { CheckCircle2, ShieldX, Users } from 'lucide-react';
import type {
  StaffAnnouncementRecipientState,
  StaffAnnouncementReportFilter,
  StaffAnnouncementReportResponse,
  StaffAnnouncementReportRow,
} from '@endora-commerce/contracts';
import { formatDateTime } from '@endora-commerce/admin-kit/lib';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Badge, Button, Card, CardContent, DetailSkeleton, EmptyState, PageHeader, Tabs } from '@endora-commerce/admin-kit/ui';
import { ResponsiveTable, type ResponsiveColumn } from '@endora-commerce/admin-kit/components';
import { staffAnnouncementsApi } from '../api.js';
import { ReportTotals } from '../components/ReportTotals.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { TitleText } from '../components/TitleText.js';
import { errorMessage, errorStatusOf } from '../lib/errors.js';

const LIST_PATH = '/staff-announcements';
const FILTERS: readonly StaffAnnouncementReportFilter[] = ['all', 'outstanding'];

const STATE_VARIANT: Record<StaffAnnouncementRecipientState, 'secondary' | 'outline' | 'warning' | 'success'> = {
  not_read: 'warning',
  read: 'success',
  read_not_acknowledged: 'secondary',
  acknowledged: 'success',
  former: 'outline',
};

type Failure = { kind: 'refused'; message: string; icon: ReactNode } | { kind: 'error' } | null;

/**
 * The read report (`specs/212-staff-announcements/contracts/admin-ui.md` §3.4;
 * US3, FR-013–FR-015b).
 *
 * The totals first, then every recipient — the outstanding first, as the
 * server orders them — with *Outstanding* one click away (SC-003). An erased
 * recipient is "Former staff member", with no dates; a deactivated one is
 * marked *No longer active*. A withdrawn announcement's report is frozen and
 * says so. A refusal (no report access) or a draft (404) is said in words, never
 * with the server's text.
 */
export function StaffAnnouncementReportPage(): ReactNode {
  const t = useTranslation('staff_announcements');
  const tCore = useTranslation('core');
  const { language } = useAppLanguage();
  const { id = '' } = useParams<{ id: string }>();
  const [filter, setFilter] = useState<StaffAnnouncementReportFilter>('all');
  const [report, setReport] = useState<StaffAnnouncementReportResponse | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [failure, setFailure] = useState<Failure>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setRefreshing(true);
    staffAnnouncementsApi
      .report(id, filter)
      .then((answer) => {
        if (!alive) return;
        setReport(answer);
        setFailure(null);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        const status = errorStatusOf(error);
        setFailure(
          status === 403 || status === 404
            ? { kind: 'refused', message: errorMessage(error, t, 'report.error.load'), icon: <ShieldX size={20} /> }
            : { kind: 'error' },
        );
      })
      .finally(() => {
        if (alive) setRefreshing(false);
      });
    return (): void => {
      alive = false;
    };
  }, [id, filter, reloadKey, t]);

  const date = (value: string | null): ReactNode =>
    value ? formatDateTime(value, language) : <span className="text-muted-foreground" aria-hidden="true">—</span>;

  const requiresAcknowledgement = report?.announcement.requiresAcknowledgement ?? false;
  const columns: ResponsiveColumn<StaffAnnouncementReportRow>[] = [
    {
      id: 'name',
      header: t('report.column.name'),
      primary: true,
      render: (row) =>
        row.person === null ? (
          <span className="italic text-muted-foreground">{t('report.formerName')}</span>
        ) : (
          <span className="font-medium">{row.person.name ?? t('person.unknown')}</span>
        ),
    },
    {
      id: 'role',
      header: t('report.column.role'),
      render: (row) =>
        row.roleAtPublication?.name ?? <span className="text-muted-foreground">{t('report.role.none')}</span>,
    },
    {
      id: 'state',
      header: t('report.column.state'),
      render: (row) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge variant={STATE_VARIANT[row.state]} className="font-medium">
            {t(`report.state.${row.state}`)}
          </Badge>
          {row.noLongerActive ? (
            <Badge variant="outline" className="font-normal text-muted-foreground">
              {t('report.noLongerActive')}
            </Badge>
          ) : null}
        </span>
      ),
    },
    { id: 'read', header: t('report.column.read'), render: (row) => date(row.firstReadAt) },
    ...(requiresAcknowledgement
      ? [{ id: 'acknowledged', header: t('report.column.acknowledged'), render: (row: StaffAnnouncementReportRow) => date(row.acknowledgedAt) }]
      : []),
  ];

  const announcement = report?.announcement;
  const back = announcement
    ? { label: <TitleText>{announcement.title}</TitleText>, to: `${LIST_PATH}/${announcement.id}` }
    : { label: t('nav.manage.label'), to: LIST_PATH };

  if (failure?.kind === 'refused') {
    return (
      <>
        <PageHeader title={t('nav.manage.label')} back={{ label: t('nav.manage.label'), to: LIST_PATH }} />
        <Card>
          <CardContent>
            <EmptyState icon={failure.icon} title={failure.message} />
          </CardContent>
        </Card>
      </>
    );
  }
  if (report === null && failure?.kind === 'error') {
    return (
      <>
        <PageHeader title={t('nav.manage.label')} back={back} />
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{t('report.error.load')}</span>
            <Button type="button" variant="outline" size="sm" onClick={(): void => setReloadKey((key) => key + 1)}>
              {tCore('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      </>
    );
  }
  if (report === null || announcement === undefined) {
    return (
      <>
        <PageHeader title={t('nav.manage.label')} back={back} />
        <DetailSkeleton tabs={false} rows={5} />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={<TitleText>{t('report.title', { title: announcement.title })}</TitleText>}
        description={t('report.publishedOn', { date: formatDateTime(announcement.publishedAt, language) })}
        titleActions={
          announcement.status === 'withdrawn' ? (
            <Badge variant="outline" className="shrink-0 font-medium">
              {t('report.withdrawnFrozen')}
            </Badge>
          ) : (
            <StatusBadge status={announcement.status} />
          )
        }
        back={back}
      />
      <div className="space-y-6">
        <ReportTotals totals={report.totals} requiresAcknowledgement={announcement.requiresAcknowledgement} />
        <Tabs
          idBase="staff-announcement-report-filter"
          aria-label={t('report.filter.label')}
          controlsPanel={false}
          value={filter}
          onValueChange={setFilter}
          items={FILTERS.map((value) => ({ value, label: t(`report.filter.${value}`) }))}
        />
        {failure?.kind === 'error' ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>{t('report.error.load')}</span>
              <Button type="button" variant="outline" size="sm" onClick={(): void => setReloadKey((key) => key + 1)}>
                {tCore('common.action.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        <Card aria-busy={refreshing || undefined}>
          <CardContent className="p-4">
            <ResponsiveTable
              columns={columns}
              data={report.rows}
              keyExtractor={(row) => row.recipientId}
              label={t('report.title', { title: announcement.title })}
              emptyState={
                filter === 'outstanding' ? (
                  <EmptyState icon={<CheckCircle2 size={20} />} title={t('report.empty.outstanding')} />
                ) : (
                  <EmptyState icon={<Users size={20} />} title={t('report.empty.all')} />
                )
              }
            />
          </CardContent>
        </Card>
      </div>
    </>
  );
}

/** The default export the route declaration's dynamic-import factory resolves. */
export default StaffAnnouncementReportPage;
