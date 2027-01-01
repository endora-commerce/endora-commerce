import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { CheckCircle2, EyeOff, RotateCw } from 'lucide-react';
import type { MyStaffAnnouncementOpenResponse } from '@endora-commerce/contracts';
import { formatDateTime } from '@endora-commerce/admin-kit/lib';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Badge, Button, Card, CardContent, DetailSkeleton, EmptyState, PageHeader } from '@endora-commerce/admin-kit/ui';
import { staffAnnouncementsApi } from '../api.js';
import { AnnouncementBody } from '../components/AnnouncementBody.js';
import { TitleText } from '../components/TitleText.js';
import { errorCodeOf, errorMessage, errorStatusOf } from '../lib/errors.js';
import { personName } from '../lib/format.js';

const MINE_PATH = '/my-announcements';

type View =
  | { kind: 'loading' }
  | { kind: 'ready'; announcement: MyStaffAnnouncementOpenResponse }
  | { kind: 'unavailable' }
  | { kind: 'error' };

/**
 * One announcement as its recipient reads it — where the bell's entry leads
 * (`specs/212-staff-announcements/contracts/admin-ui.md` §3.6; US2).
 *
 * Opening it **is** the read: the page calls `POST /:id/open` once per mount
 * (the request is kept in a ref, so React's StrictMode re-run of the effect
 * reuses it instead of asking twice) and that answer carries everything the
 * page shows. *I have read it* is offered only when the author asked for it and
 * it has not been given; once given it is replaced by its date.
 *
 * Any 404 — withdrawn, not addressed to the caller, erased — is one message, so
 * the page tells nobody anything about an announcement they cannot see (FR-006).
 */
export function MyAnnouncementPage(): ReactNode {
  const t = useTranslation('staff_announcements');
  const tCore = useTranslation('core');
  const { language } = useAppLanguage();
  const { id = '' } = useParams<{ id: string }>();
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [acknowledging, setAcknowledging] = useState(false);
  const [ackError, setAckError] = useState('');
  const [withdrawn, setWithdrawn] = useState(false);
  const request = useRef<{ id: string; attempt: number; answer: Promise<MyStaffAnnouncementOpenResponse> } | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Opening the page is the read: the POST records it and answers everything the page shows, so it
  // runs on mount. It is kept in a ref because StrictMode runs this effect twice, and a second POST
  // would be a second open; the re-run reuses the first request's answer instead.
  useEffect(() => {
    let live = true;
    if (request.current === null || request.current.id !== id || request.current.attempt !== attempt) {
      request.current = { id, attempt, answer: staffAnnouncementsApi.open(id) };
    }
    request.current.answer.then(
      (announcement) => {
        if (live) setView({ kind: 'ready', announcement });
      },
      (error: unknown) => {
        if (!live) return;
        setView(errorStatusOf(error) === 404 ? { kind: 'unavailable' } : { kind: 'error' });
      },
    );
    return (): void => {
      live = false;
    };
  }, [id, attempt]);

  const retry = useCallback((): void => {
    setView({ kind: 'loading' });
    setAttempt((count) => count + 1);
  }, []);

  const acknowledge = async (announcement: MyStaffAnnouncementOpenResponse): Promise<void> => {
    setAcknowledging(true);
    setAckError('');
    try {
      const dates = await staffAnnouncementsApi.acknowledge(announcement.id);
      setView({ kind: 'ready', announcement: { ...announcement, ...dates } });
    } catch (error) {
      if (errorCodeOf(error) === 'STAFF_ANNOUNCEMENT_WITHDRAWN') setWithdrawn(true);
      else if (errorStatusOf(error) === 404) setView({ kind: 'unavailable' });
      else setAckError(errorMessage(error, t, 'announcement.error.acknowledge'));
    } finally {
      setAcknowledging(false);
    }
  };

  const back = { label: t('nav.mine.label'), to: MINE_PATH };

  if (view.kind === 'loading') {
    return (
      <>
        <PageHeader title={t('nav.mine.label')} back={back} />
        <DetailSkeleton tabs={false} rows={4} />
      </>
    );
  }
  if (view.kind === 'unavailable') {
    return (
      <>
        <PageHeader title={t('nav.mine.label')} back={back} />
        <Card>
          <CardContent>
            <EmptyState
              icon={<EyeOff size={20} />}
              title={t('announcement.notAvailable.title')}
              description={t('announcement.notAvailable.body')}
            />
          </CardContent>
        </Card>
      </>
    );
  }
  if (view.kind === 'error') {
    return (
      <>
        <PageHeader title={t('nav.mine.label')} back={back} />
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{t('announcement.error.load')}</span>
            <Button type="button" variant="outline" size="sm" onClick={retry}>
              <RotateCw size={14} aria-hidden="true" />
              {tCore('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      </>
    );
  }

  const { announcement } = view;
  const needsAcknowledgement = announcement.requiresAcknowledgement && announcement.acknowledgedAt === null && !withdrawn;

  return (
    <>
      <PageHeader
        title={<TitleText>{announcement.title}</TitleText>}
        description={t('announcement.meta', {
          author: personName(announcement.author, t),
          date: formatDateTime(announcement.publishedAt, language),
        })}
        back={back}
      />
      <Card className="min-w-0 max-w-3xl">
        <CardContent className="space-y-6">
          <AnnouncementBody text={announcement.body} />
          {/* Mounted whatever the state, so the acknowledgement's outcome is announced (WCAG 4.1.3). */}
          <div className={needsAcknowledgement || withdrawn || announcement.acknowledgedAt !== null || ackError ? 'border-t pt-4' : ''} aria-live="polite">
            {withdrawn ? (
              <Alert>
                <AlertDescription>{t('errors.STAFF_ANNOUNCEMENT_WITHDRAWN')}</AlertDescription>
              </Alert>
            ) : announcement.acknowledgedAt !== null ? (
              <p>
                <Badge variant="success" className="gap-1.5 whitespace-normal py-1 text-sm">
                  <CheckCircle2 size={16} aria-hidden="true" className="shrink-0" />
                  {t('announcement.acknowledgedOn', { date: formatDateTime(announcement.acknowledgedAt, language) })}
                </Badge>
              </p>
            ) : needsAcknowledgement ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">{t('announcement.ackPrompt')}</p>
                <Button
                  type="button"
                  className="min-h-11 sm:min-h-9"
                  disabled={acknowledging}
                  aria-busy={acknowledging}
                  onClick={(): void => void acknowledge(announcement)}
                >
                  <CheckCircle2 aria-hidden="true" />
                  {acknowledging ? t('announcement.acknowledging') : t('announcement.acknowledge')}
                </Button>
              </div>
            ) : null}
            {ackError ? <p role="alert" className="mt-2 text-sm text-destructive">{ackError}</p> : null}
          </div>
        </CardContent>
      </Card>
    </>
  );
}

/** The default export the route declaration's dynamic-import factory resolves. */
export default MyAnnouncementPage;
