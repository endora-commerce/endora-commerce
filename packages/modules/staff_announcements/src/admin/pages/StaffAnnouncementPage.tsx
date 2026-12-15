import { useCallback, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { FileX2 } from 'lucide-react';
import { useDetailResource } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Button, Card, CardContent, DetailSkeleton, EmptyState, PageHeader } from '@endora-commerce/admin-kit/ui';
import { staffAnnouncementsApi } from '../api.js';
import { errorMessage, errorStatusOf } from '../lib/errors.js';
import { StaffAnnouncementDetailPage } from './StaffAnnouncementDetailPage.js';
import { StaffAnnouncementEditorPage } from './StaffAnnouncementEditorPage.js';

const LIST_PATH = '/staff-announcements';

/**
 * `/staff-announcements/:id` (`contracts/admin-ui.md` §1): the editor while the
 * announcement is a draft, the read-only detail once it is published or
 * withdrawn — chosen by the status the server answers. A publication from the
 * editor, or a withdrawal from the detail, hands the new state back here and the
 * screen follows it without a reload.
 */
export function StaffAnnouncementPage(): ReactNode {
  const t = useTranslation('staff_announcements');
  const tCore = useTranslation('core');
  const { id = '' } = useParams<{ id: string }>();
  const load = useCallback(() => staffAnnouncementsApi.get(id), [id]);
  const resource = useDetailResource(id, load);
  const back = { label: t('nav.manage.label'), to: LIST_PATH };

  if (resource.initialLoading) {
    return (
      <>
        <PageHeader title={t('nav.manage.label')} back={back} />
        <DetailSkeleton tabs={false} rows={5} />
      </>
    );
  }
  if (resource.data === null) {
    const status = errorStatusOf(resource.error);
    if (status === 403 || status === 404) {
      return (
        <>
          <PageHeader title={t('nav.manage.label')} back={back} />
          <Card>
            <CardContent className="pt-6">
              <EmptyState icon={<FileX2 size={20} />} title={errorMessage(resource.error, t, 'detail.error.load')} />
            </CardContent>
          </Card>
        </>
      );
    }
    return (
      <>
        <PageHeader title={t('nav.manage.label')} back={back} />
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{t('detail.error.load')}</span>
            <Button type="button" variant="outline" size="sm" onClick={(): void => void resource.refresh()}>
              {tCore('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      </>
    );
  }

  const announcement = resource.data;
  return announcement.status === 'draft' ? (
    <StaffAnnouncementEditorPage key={announcement.id} announcement={announcement} onChange={resource.setData} />
  ) : (
    <StaffAnnouncementDetailPage announcement={announcement} onChange={resource.setData} />
  );
}

/** The default export the route declaration's dynamic-import factory resolves. */
export default StaffAnnouncementPage;
