import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { SubscriberConsentRecord, SubscriberDetail } from '@endora-commerce/contracts';
import { useSalesChannelOptions, type MethodSalesChannelOptions } from '@endora-commerce/admin-kit/components';
import { ApiError, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Badge, Card, CardContent, CardHeader, CardTitle, PageHeader } from '@endora-commerce/admin-kit/ui';
import { InlineRich } from '@endora-commerce/cms-components/components/InlineRich';
import { newsletterClient } from '../api/newsletter-client.js';
import { consentSourceLabels, consentTypeLabels, subscriberStatusLabels } from '../lib/labels.js';

type Load =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly subscriber: SubscriberDetail }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'error'; readonly message: string };

/**
 * One newsletter subscriber and the evidence of what they consented to
 * (`specs/196-newsletter-consents/` US4, FR-022). Each consent record shows the
 * definition's code and type, the text exactly as it was shown — rendered, so a
 * link reads as one — the language, the sales channel (issue #3176), when and through which surface it was
 * given, and when it was withdrawn; newest first, as the server orders them. A
 * subscriber whose consent predates itemised records is told so (US4-2), and no
 * record is invented for it.
 *
 * Read-only: the list's actions stay on the list. Out of reach and gone answer
 * the same 404, so the screen says the same for both.
 */
export function SubscriberDetailPage(): React.ReactElement {
  const { id } = useParams<{ id: string }>();
  const { hasPermission } = useAuth();
  const t = useTranslation('newsletter');
  const { language } = useTranslationContext();
  const canRead = hasPermission('newsletter:read');
  const channels = useSalesChannelOptions('/api/v1/admin/newsletter/sales-channels', canRead);
  const [load, setLoad] = useState<Load>({ kind: 'loading' });

  useEffect(() => {
    if (!id || !canRead) return;
    let alive = true;
    setLoad({ kind: 'loading' });
    newsletterClient
      .getSubscriber(id)
      .then((subscriber) => {
        if (alive) setLoad({ kind: 'ready', subscriber });
      })
      .catch((err: unknown) => {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 404) setLoad({ kind: 'not-found' });
        else setLoad({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      alive = false;
    };
  }, [id, canRead]);

  if (!canRead) {
    return (
      <Alert>
        <AlertDescription>{t('common.noPermission')}</AlertDescription>
      </Alert>
    );
  }

  const dateTime = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });
  const when = (iso: string | null): string => (iso ? dateTime.format(new Date(iso)) : '—');
  const subscriber = load.kind === 'ready' ? load.subscriber : null;

  return (
    <div className="space-y-4">
      <PageHeader
        title={subscriber?.email ?? t('subscribers.title')}
        back={{ label: t('subscriber.back'), to: '/newsletter/subscribers' }}
      />
      {load.kind === 'not-found' ? (
        <Alert>
          <AlertDescription>{t('subscriber.notFound')}</AlertDescription>
        </Alert>
      ) : null}
      {load.kind === 'error' ? (
        <Alert variant="destructive">
          <AlertDescription>{load.message}</AlertDescription>
        </Alert>
      ) : null}
      {load.kind === 'loading' ? <p className="text-sm text-muted-foreground" aria-busy="true">…</p> : null}
      {subscriber?.verifiedBy ? (
        <Alert>
          <AlertDescription>
            <p>{t(subscriber.customerAccountId ? 'subscriber.verifiedBy.other' : 'subscriber.verifiedBy.unowned')}</p>
            <CustomerLink id={subscriber.verifiedBy.customerAccountId}>{t('subscriber.verifiedBy.open')}</CustomerLink>
          </AlertDescription>
        </Alert>
      ) : null}
      {subscriber ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-1">
            <CardHeader>
              <CardTitle>{t('subscriber.details')}</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="space-y-2 text-sm">
                <Row label={t('subscriber.field.status')}>{subscriberStatusLabels.label(t, subscriber.status)}</Row>
                <Row label={t('subscriber.field.customer')}>
                  {subscriber.customerAccountId
                    ? <CustomerLink id={subscriber.customerAccountId} fallback={t('subscriber.customer.linked')}>{t('subscriber.customer.open')}</CustomerLink>
                    : t('subscriber.customer.none')}
                </Row>
                <Row label={t('subscriber.field.source')}>{subscriber.source ?? '—'}</Row>
                <Row label={t('subscriber.field.language')}>{subscriber.language ?? t('subscriber.field.languageUnknown')}</Row>
                <Row label={t('subscriber.field.createdAt')}>{when(subscriber.createdAt)}</Row>
                <Row label={t('subscriber.field.consentAt')}>{when(subscriber.consentAt)}</Row>
                <Row label={t('subscriber.field.confirmedAt')}>{when(subscriber.confirmedAt)}</Row>
                <Row label={t('subscriber.field.unsubscribedAt')}>{when(subscriber.unsubscribedAt)}</Row>
              </dl>
            </CardContent>
          </Card>
          <section aria-labelledby="subscriber-consents-title" className="lg:col-span-2">
            <Card>
              <CardHeader>
                <CardTitle id="subscriber-consents-title">{t('subscriber.consents.title')}</CardTitle>
                <p className="text-sm text-muted-foreground">{t('subscriber.consents.description')}</p>
              </CardHeader>
              <CardContent>
                {subscriber.consents.length > 0 ? (
                  <ul className="space-y-4">
                    {subscriber.consents.map((record) => (
                      <ConsentRecord key={record.id} record={record} channels={channels} when={when} />
                    ))}
                  </ul>
                ) : subscriber.consentWithoutRecords ? (
                  <p className="text-sm">{t('subscriber.consents.legacy', { date: when(subscriber.consentAt) })}</p>
                ) : (
                  <p className="text-sm text-muted-foreground">{t('subscriber.consents.empty')}</p>
                )}
              </CardContent>
            </Card>
          </section>
        </div>
      ) : null}
    </div>
  );
}

/** A link to a customer account, for an operator who may open one; `fallback` for the others. */
function CustomerLink({
  id,
  fallback = null,
  children,
}: {
  readonly id: string | null;
  readonly fallback?: ReactNode;
  readonly children: ReactNode;
}): React.ReactElement {
  const { hasPermission } = useAuth();
  if (!id || !hasPermission('customers:read')) return <>{fallback}</>;
  return (
    <Link className="underline underline-offset-2" to={`/customers/${id}`}>
      {children}
    </Link>
  );
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }): React.ReactElement {
  return (
    <div className="flex flex-wrap justify-between gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

function channelName(id: string | null, channels: MethodSalesChannelOptions, t: (key: string) => string): string {
  if (id === null) return t('subscriber.consents.channelUnknown');
  const known = channels.channels.find((channel) => channel.id === id);
  if (known) return known.label;
  return channels.status === 'ready' ? t('subscriber.consents.channelGone') : '—';
}

function ConsentRecord({
  record,
  channels,
  when,
}: {
  readonly record: SubscriberConsentRecord;
  readonly channels: MethodSalesChannelOptions;
  readonly when: (iso: string | null) => string;
}): React.ReactElement {
  const t = useTranslation('newsletter');
  return (
    <li className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <code className="text-sm font-medium">{record.code}</code>
        <Badge variant="secondary">{consentTypeLabels.label(t, record.type)}</Badge>
      </div>
      <div className="text-sm [&_a]:underline">
        <InlineRich value={record.text} />
      </div>
      <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
        <div className="flex gap-2">
          <dt className="text-muted-foreground">{t('subscriber.consents.language')}</dt>
          <dd>{record.language}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-muted-foreground">{t('subscriber.consents.channel')}</dt>
          <dd>{channelName(record.salesChannelId, channels, t)}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-muted-foreground">{t('subscriber.consents.grantedAt')}</dt>
          <dd>{when(record.grantedAt)}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-muted-foreground">{t('subscriber.consents.source')}</dt>
          <dd>{consentSourceLabels.label(t, record.source)}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-muted-foreground">{t('subscriber.consents.withdrawnAt')}</dt>
          <dd>{record.withdrawnAt ? when(record.withdrawnAt) : t('subscriber.consents.notWithdrawn')}</dd>
        </div>
      </dl>
    </li>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013).
 */
export default SubscriberDetailPage;
