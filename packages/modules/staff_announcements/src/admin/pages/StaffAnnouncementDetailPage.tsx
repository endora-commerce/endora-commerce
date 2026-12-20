import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BarChart3, Info, Undo2 } from 'lucide-react';
import type { StaffAnnouncementDetail } from '@endora-commerce/contracts';
import { formatDateTime, useAuth } from '@endora-commerce/admin-kit/lib';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { useConfirmDialog } from '@endora-commerce/admin-kit/components';
import { Alert, AlertDescription, Button, Card, CardContent, CardHeader, CardTitle, PageHeader } from '@endora-commerce/admin-kit/ui';
import { staffAnnouncementsApi } from '../api.js';
import { AnnouncementBody } from '../components/AnnouncementBody.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { TitleText } from '../components/TitleText.js';
import { roleNamesOf } from '../lib/audience.js';
import { errorMessage } from '../lib/errors.js';
import { personName } from '../lib/format.js';
import { REPORT_ACCESS_PERMISSIONS } from '../lib/permissions.js';

const LIST_PATH = '/staff-announcements';

export interface StaffAnnouncementDetailPageProps {
  announcement: StaffAnnouncementDetail;
  /** Hands the withdrawn announcement back to the route. */
  onChange: (announcement: StaffAnnouncementDetail) => void;
}

/**
 * A published or withdrawn announcement, read-only
 * (`specs/212-staff-announcements/contracts/admin-ui.md` §3.3; US6, FR-016,
 * FR-018): no edit and no delete. *View report* for a holder of report access;
 * *Withdraw* while it is published, behind a confirmation that says what it
 * does. Reading it here never records a read (FR-006).
 */
export function StaffAnnouncementDetailPage(props: StaffAnnouncementDetailPageProps): ReactNode {
  const t = useTranslation('staff_announcements');
  const { language } = useAppLanguage();
  const { hasPermission } = useAuth();
  const { confirm, confirmDialog } = useConfirmDialog();
  const [notice, setNotice] = useState('');
  const { announcement } = props;
  const canSeeReport = REPORT_ACCESS_PERMISSIONS.some((code) => hasPermission(code));

  const withdraw = async (): Promise<void> => {
    const result: { withdrawn: StaffAnnouncementDetail | null } = { withdrawn: null };
    const yes = await confirm({
      title: t('detail.withdrawConfirm.title'),
      message: t('detail.withdrawConfirm.body'),
      confirmLabel: t('detail.withdrawConfirm.confirm'),
      destructive: true,
      action: async () => {
        result.withdrawn = await staffAnnouncementsApi.withdraw(announcement.id);
      },
      describeError: (error) => errorMessage(error, t, 'failure.generic'),
    });
    if (yes && result.withdrawn) {
      setNotice(t('detail.withdrawn'));
      props.onChange(result.withdrawn);
    }
  };

  const recipients = announcement.audience.some((entry) => entry.kind === 'everyone')
    ? [t('list.recipients.everyone')]
    : roleNamesOf(announcement.audience, null).map((name) => name ?? t('list.recipients.deletedRole'));

  const facts: Array<{ key: string; value: ReactNode }> = [
    {
      key: 'recipients',
      value: (
        <ul className="flex flex-wrap gap-x-3 gap-y-1">
          {recipients.map((name, index) => (
            <li key={index}>{name}</li>
          ))}
        </ul>
      ),
    },
    ...(announcement.recipientCount !== null ? [{ key: 'recipientCount', value: announcement.recipientCount }] : []),
    {
      key: 'acknowledgement',
      value: t(announcement.requiresAcknowledgement ? 'detail.acknowledgement.required' : 'detail.acknowledgement.notRequired'),
    },
    { key: 'author', value: personName(announcement.author, t) },
    ...(announcement.publishedAt
      ? [
          { key: 'published', value: formatDateTime(announcement.publishedAt, language) },
          { key: 'publishedBy', value: personName(announcement.publishedBy, t) },
        ]
      : []),
    ...(announcement.withdrawnAt
      ? [
          { key: 'withdrawn', value: formatDateTime(announcement.withdrawnAt, language) },
          { key: 'withdrawnBy', value: personName(announcement.withdrawnBy, t) },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        title={<TitleText>{announcement.title}</TitleText>}
        titleActions={<StatusBadge status={announcement.status} />}
        back={{ label: t('nav.manage.label'), to: LIST_PATH }}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {announcement.status === 'published' ? (
              <Button type="button" variant="ghost" className="min-h-11 text-destructive hover:text-destructive sm:min-h-9" onClick={(): void => void withdraw()}>
                <Undo2 aria-hidden="true" />
                {t('detail.withdraw')}
              </Button>
            ) : null}
            {canSeeReport ? (
              <Button asChild className="min-h-11 sm:min-h-9">
                <Link to={`${LIST_PATH}/${announcement.id}/report`}>
                  <BarChart3 aria-hidden="true" />
                  {t('detail.viewReport')}
                </Link>
              </Button>
            ) : null}
          </div>
        }
      />
      <p role="status" className="sr-only">
        {notice}
      </p>
      {announcement.status === 'withdrawn' ? (
        <Alert className="mb-4">
          <Info aria-hidden="true" />
          <AlertDescription>{t('detail.withdrawnNotice')}</AlertDescription>
        </Alert>
      ) : null}
      {/* One explicit track below lg: an implicit auto column grows to a long URL's width (review B1). */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>{t('detail.body')}</CardTitle>
          </CardHeader>
          <CardContent>
            <AnnouncementBody text={announcement.body} />
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>{t('detail.details')}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="space-y-3 text-sm">
              {facts.map((fact) => (
                <div key={fact.key} className="space-y-0.5">
                  <dt className="text-muted-foreground">{t(`detail.facts.${fact.key}`)}</dt>
                  <dd className="[overflow-wrap:anywhere]">{fact.value}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      </div>
      {confirmDialog}
    </>
  );
}

/** The default export the route declaration's dynamic-import factory resolves. */
export default StaffAnnouncementDetailPage;
