import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { RotateCw } from 'lucide-react';
import type { UrlRedirectChannelStatus } from '@endora-commerce/contracts';
import { ApiError, formatDateTime } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Badge, Button, Card, CardContent, DetailSkeleton, PageHeader } from '@endora-commerce/admin-kit/ui';
import { adminLanguageToLocale, useBreadcrumbTrail } from '@endora-commerce/admin-kit/components';
import { SectionTabs } from '../components/SectionTabs.js';
import { listChannelStatus } from '../lib/api.js';
import { channelWarningLabels, healthLabels } from '../lib/labels.js';

/** The warnings listed per channel; the rest are counted, as the compile counts what it did not keep. */
const WARNINGS_SHOWN = 50;

type Load = { kind: 'loading' } | { kind: 'ready'; channels: UrlRedirectChannelStatus[] } | { kind: 'error'; message: string | null };

/**
 * The channel status (`specs/213-url-redirects/` T068, US1; `contracts/admin-api.md` §4): per
 * sales channel, the last compile's revision and time, how many rules of each kind it put in force
 * against the per-channel limits, and the warnings it recorded — each linking to the rule it names.
 */
export function ChannelStatus(): ReactNode {
  const t = useTranslation('url_redirects');
  const tc = useTranslation('core');
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  // The shell would name the screen after its last address segment; it is named after its title.
  useBreadcrumbTrail([{ label: t('pages.status.title') }]);

  useEffect(() => {
    let live = true;
    setLoad({ kind: 'loading' });
    listChannelStatus()
      .then((channels) => {
        if (live) setLoad({ kind: 'ready', channels });
      })
      .catch((error: unknown) => {
        if (live) setLoad({ kind: 'error', message: error instanceof ApiError ? error.envelope.error.message : null });
      });
    return () => {
      live = false;
    };
  }, [reloadKey]);

  return (
    <>
      <PageHeader title={t('pages.status.title')} />
      <SectionTabs />
      {load.kind === 'loading' ? <DetailSkeleton /> : null}
      {load.kind === 'error' ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{load.message ?? t('status.loadFailed')}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
              <RotateCw size={14} aria-hidden="true" />
              {tc('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {load.kind === 'ready' ? (
        load.channels.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('status.noChannels')}</p>
        ) : (
          <div className="space-y-4">
            {load.channels.map((channel) => (
              <ChannelCard key={channel.salesChannelId} channel={channel} />
            ))}
          </div>
        )
      ) : null}
    </>
  );
}

function ChannelCard({ channel }: { readonly channel: UrlRedirectChannelStatus }): ReactNode {
  const t = useTranslation('url_redirects');
  const { language } = useTranslationContext();
  const headingId = useId();
  const number = useMemo(() => new Intl.NumberFormat(adminLanguageToLocale(language)), [language]);
  const shown = channel.warnings.slice(0, WARNINGS_SHOWN);
  const more = channel.warnings.length - shown.length + channel.truncatedWarnings;

  return (
    <Card>
      <CardContent className="p-4">
        <section aria-labelledby={headingId} className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={headingId} className="font-mono text-base font-semibold">
              {channel.code}
            </h2>
            {channel.active ? null : <Badge variant="secondary">{t('status.inactive')}</Badge>}
            {channel.anonymousAccess ? null : <Badge variant="outline">{t('status.closed')}</Badge>}
          </div>

          {channel.revision === null ? (
            <p className="text-sm text-muted-foreground">{t('status.notCompiled')}</p>
          ) : (
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-muted-foreground">{t('status.revision')}</dt>
                <dd className="tabular-nums">{channel.revision}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('status.compiledAt')}</dt>
                <dd data-testid="compiled-at">{formatDateTime(channel.compiledAt, language)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('status.count.exact')}</dt>
                <dd className="tabular-nums" data-testid="count-exact">
                  {number.format(channel.exactCount)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('status.count.prefixAndPattern')}</dt>
                <dd className="tabular-nums" data-testid="count-patterns">
                  {number.format(channel.prefixCount + channel.patternCount)}
                </dd>
              </div>
            </dl>
          )}

          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">{t('status.limit.rules')}</dt>
              <dd className="tabular-nums" data-testid="limit-rules">
                {`${number.format(channel.limits.rules.used)} / ${number.format(channel.limits.rules.max)}`}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t('status.limit.patterns')}</dt>
              <dd className="tabular-nums" data-testid="limit-patterns">
                {`${number.format(channel.limits.patterns.used)} / ${number.format(channel.limits.patterns.max)}`}
              </dd>
            </div>
          </dl>

          <div className="space-y-2">
            <h3 className="text-sm font-medium">{t('status.warnings')}</h3>
            {shown.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('status.noWarnings')}</p>
            ) : (
              <ul aria-label={t('status.warnings')} className="divide-y text-sm">
                {shown.map((warning, index) => (
                  // A rule may carry several warnings, so the position keys the entry.
                  <li key={`${index}:${warning.ruleId ?? ''}:${warning.code}`} className="flex flex-wrap items-center gap-2 py-1.5">
                    <span>
                      {healthLabels.has(warning.code)
                        ? healthLabels.label(t, warning.code)
                        : channelWarningLabels.label(t, warning.code)}
                    </span>
                    {warning.ruleId === null ? null : (
                      <Link to={`/url-redirects/${warning.ruleId}`} className="text-primary hover:underline">
                        {t('status.openRule')}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {more > 0 ? <p className="text-sm text-muted-foreground">{t('status.truncatedWarnings', { count: number.format(more) })}</p> : null}
          </div>
        </section>
      </CardContent>
    </Card>
  );
}
