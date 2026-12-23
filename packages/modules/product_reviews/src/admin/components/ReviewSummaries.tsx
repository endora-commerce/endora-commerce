import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { BarChart3 } from 'lucide-react';
import type { ProductReviewAdminSummariesResponse } from '@endora-commerce/contracts';
import { Alert, AlertDescription, Button, EmptyState, HelpTip, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@endora-commerce/admin-kit/ui';
import { cn } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { productReviewsClient } from '../api/product-reviews-client.js';
import { errorMessage } from '../lib/labels.js';
import { RatingStars } from './RatingStars.js';

type Channel = ProductReviewAdminSummariesResponse['channels'][number];
type Load = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; channels: Channel[] };

/**
 * A product's reviews counted per writing channel (FR-026, FR-028): the approved ones — count, average,
 * the ratings 1 to 5, the verified — the pending, and **the ratings of the rejected reviews beside the
 * approved ones**, so a pattern of rejecting low ratings shows.
 *
 * An empty answer is a product nobody reviewed yet (or one the operator may not see): it says so as a
 * plain empty state, never as an error (PR B3b).
 */
export function ReviewSummaries({
  productId,
  channelName,
  revision,
}: {
  readonly productId: string;
  readonly channelName: (salesChannelId: string) => string;
  /** Bumped by the list after a write, so the counts follow it. */
  readonly revision: number;
}): ReactNode {
  const t = useTranslation('product_reviews');
  const core = useTranslation('core');
  const { language } = useTranslationContext();
  const headingId = useId();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });

  /** The last question asked: an earlier answer that arrives later is dropped. */
  const asked = useRef(0);
  const read = useCallback(async (): Promise<void> => {
    asked.current += 1;
    const mine = asked.current;
    try {
      const summaries = await productReviewsClient.summaries(productId);
      if (mine === asked.current) setLoad({ kind: 'ready', channels: summaries.channels });
    } catch (err) {
      if (mine === asked.current) setLoad({ kind: 'error', message: errorMessage(err, t('summary.loadError')) });
    }
  }, [productId, t]);

  useEffect(() => {
    void read();
  }, [read, revision]);

  const average = new Intl.NumberFormat(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const distribution = (counts: Channel['distribution']): ReactNode => (
    <span className="whitespace-nowrap text-xs tabular-nums">
      <span className="sr-only">{t('summary.distributionLabel', { counts: counts.join(', ') })}</span>
      {counts.map((count, index) => (
        <span key={index} aria-hidden="true" className={cn('mr-3', count > 0 ? 'font-semibold' : 'text-muted-foreground')}>
          {t('summary.distributionItem', { rating: index + 1, count })}
        </span>
      ))}
    </span>
  );

  return (
    <section className="space-y-3" aria-busy={load.kind === 'loading' || undefined}>
      <h3 id={headingId} className="inline-flex items-center gap-1 text-base font-semibold">
        {t('summary.title')}
        <HelpTip>{t('summary.help')}</HelpTip>
      </h3>
      {load.kind === 'loading' ? <div className="h-16 animate-pulse rounded-md bg-muted motion-reduce:animate-none" aria-hidden="true" /> : null}
      {load.kind === 'error' ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{load.message}</span>
            <Button type="button" variant="outline" size="sm" onClick={(): void => void read()}>
              {core('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {load.kind === 'ready' && load.channels.length === 0 ? (
        <EmptyState icon={<BarChart3 size={20} />} title={t('summary.empty.title')} description={t('summary.empty.description')} />
      ) : null}
      {load.kind === 'ready' && load.channels.length > 0 ? (
        <div className="b2b-table-scroll" role="region" aria-labelledby={headingId} tabIndex={0}>
          <Table aria-labelledby={headingId}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('summary.col.channel')}</TableHead>
                <TableHead>{t('summary.col.approved')}</TableHead>
                <TableHead>{t('summary.col.average')}</TableHead>
                <TableHead>{t('summary.col.verified')}</TableHead>
                <TableHead>{t('summary.col.pending')}</TableHead>
                <TableHead>{t('summary.col.approvedRatings')}</TableHead>
                <TableHead>{t('summary.col.rejectedRatings')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {load.channels.map((channel) => (
                <TableRow key={channel.salesChannelId} data-channel={channel.salesChannelId}>
                  <TableCell>{channelName(channel.salesChannelId)}</TableCell>
                  <TableCell>{channel.reviewCount}</TableCell>
                  <TableCell>
                    {channel.averageRating === null ? (
                      '—'
                    ) : (
                      <span className="inline-flex items-center gap-1">
                        <span aria-hidden="true" className="inline-flex">
                          <RatingStars rating={channel.averageRating} />
                        </span>
                        <span>{average.format(channel.averageRating)}</span>
                      </span>
                    )}
                  </TableCell>
                  <TableCell>{channel.verifiedCount}</TableCell>
                  <TableCell>{channel.pendingCount}</TableCell>
                  <TableCell data-column="approved-ratings">{distribution(channel.distribution)}</TableCell>
                  <TableCell data-column="rejected-ratings">{distribution(channel.rejectedDistribution)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </section>
  );
}
