import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { ProductReviewAdminDetail, ProductReviewReportReason } from '@endora-commerce/contracts';
import {
  ImmediateBadge,
  ModalDialog,
  RowActionMenu,
  RowActionMenuItem,
  RowActionMenuSeparator,
  useConfirmDialog,
} from '@endora-commerce/admin-kit/components';
import { formatDateTime } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, FormField, InlineStatus, Textarea, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { productReviewsClient } from '../api/product-reviews-client.js';
import {
  errorCodeOf,
  errorMessage,
  redactionReasonLabels,
  rejectionReasonLabels,
  reportReasonLabels,
  reviewSourceLabels,
} from '../lib/labels.js';
import { useRecordLinks } from '../lib/use-record-links.js';
import { RatingStars } from './RatingStars.js';
import { RedactDialog, type RedactChange } from './RedactDialog.js';
import { RejectDialog, type RejectDecision } from './RejectDialog.js';
import { ReviewStatusBadge } from './ReviewStatusBadge.js';
import { VerificationFact } from './VerificationFact.js';

type Load = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; review: ProductReviewAdminDetail };

export interface ReviewDrawerProps {
  readonly reviewId: string;
  /** `product_reviews:moderate`: without it the drawer reads and offers nothing to do. */
  readonly canModerate: boolean;
  readonly channelName: (salesChannelId: string) => string;
  readonly onClose: () => void;
  /**
   * A write landed, or the review changed under the operator: the list reads again, and answers
   * whether it still shows the review.
   */
  readonly onChanged: () => Promise<boolean>;
  /** The list no longer shows the review, or it was deleted: closes the drawer and says what was done. */
  readonly onLeft: (message: string, tone: 'success' | 'warning') => void;
}

/**
 * One review, in a side drawer (`specs/215-product-reviews/contracts/admin-surfaces.md` §2; FR-021,
 * FR-027): what it says, about which product, on which channel and in which language, who wrote it and
 * whether the purchase is confirmed, the shop's edit and answer, the abuse reports by reason and the
 * internal note — and, for a moderator, the actions, each one immediate.
 *
 * Every write names the version the drawer read. A `409 VERSION_CONFLICT` says the review changed
 * since, reads it again and has the list read again, so the operator decides on what it says now.
 *
 * A decided review that left the list closes the drawer, and no other review opens in its place: a second
 * press would decide one nobody read. An answer not saved yet keeps the drawer open, and closing asks.
 */
export function ReviewDrawer({ reviewId, canModerate, channelName, onClose, onChanged, onLeft }: ReviewDrawerProps): ReactNode {
  const t = useTranslation('product_reviews');
  const core = useTranslation('core');
  const { language } = useTranslationContext();
  const replyId = useId();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ readonly tone: 'warning' | 'error'; readonly text: string } | null>(null);
  const [dialog, setDialog] = useState<'reject' | 'redact' | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  /** The answer being written; `null` shows the stored one, so no other write or reload discards it. */
  const [draft, setDraft] = useState<string | null>(null);
  const [replyError, setReplyError] = useState<string | null>(null);
  const status = useInlineStatus();
  const { confirm, confirmDialog } = useConfirmDialog();
  const links = useRecordLinks();
  const closeRef = useRef<HTMLButtonElement>(null);
  /** A live region says what changes in it, so it is mounted empty and filled after. */
  const [announcing, setAnnouncing] = useState(false);
  useEffect(() => setAnnouncing(true), []);

  const read = useCallback(async (): Promise<void> => {
    try {
      const review = await productReviewsClient.detail(reviewId);
      setLoad({ kind: 'ready', review });
    } catch (err) {
      setLoad({ kind: 'error', message: errorMessage(err, t('detail.loadError')) });
    }
  }, [reviewId, t]);

  useEffect(() => {
    setLoad({ kind: 'loading' });
    void read();
  }, [read]);

  const review = load.kind === 'ready' ? load.review : null;
  const reply = draft ?? review?.reply?.body ?? '';
  const unsaved = draft !== null && draft !== (review?.reply?.body ?? '');

  // A decision can take away the button that held focus: it moves to *Close*, still in the drawer.
  useEffect(() => {
    if (!busy && dialog === null && document.activeElement === document.body) closeRef.current?.focus();
  }, [busy, dialog, review?.status]);

  const requestClose = async (): Promise<void> => {
    if (unsaved) {
      const discard = await confirm({
        title: t('reply.discard.title'),
        message: t('reply.discard.message'),
        confirmLabel: t('reply.discard.confirm'),
        destructive: true,
      });
      if (!discard) return;
    }
    onClose();
  };
  /** A dismissed or closed report no longer counts against the review. */
  const openReports = review?.reports.filter((report) => report.status === 'open') ?? [];

  /**
   * Runs one write. `done` is said on success; a version conflict reads the review and the list again
   * and says why; any other refusal is the backend's own sentence. Answers whether it succeeded.
   */
  const write = async (action: () => Promise<unknown>, done: string, inDialog = false): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    setDialogError(null);
    status.clear();
    try {
      await action();
      status.show(done);
      const listed = await onChanged();
      if (!listed && !unsaved) {
        onLeft(done, 'success');
        return true;
      }
      await read();
      return true;
    } catch (err) {
      if (errorCodeOf(err) === 'VERSION_CONFLICT') {
        setDialog(null);
        setProblem({ tone: 'warning', text: t('conflict.single') });
        await read();
        await onChanged();
        return false;
      }
      const message = errorMessage(err, t('action.failed'));
      if (inDialog) setDialogError(message);
      else setProblem({ tone: 'error', text: message });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const approve = (): void => {
    if (!review) return;
    void write(() => productReviewsClient.approve(review.id, review.version), t('action.approved'));
  };

  const reject = async (decision: RejectDecision): Promise<void> => {
    if (!review) return;
    const ok = await write(
      () => productReviewsClient.reject(review.id, { expectedVersion: review.version, ...decision }),
      t('action.rejected'),
      true,
    );
    if (ok) setDialog(null);
  };

  const redact = async (change: RedactChange): Promise<void> => {
    if (!review) return;
    const ok = await write(
      () => productReviewsClient.redact(review.id, { expectedVersion: review.version, ...change }),
      t('action.redacted'),
      true,
    );
    if (ok) setDialog(null);
  };

  const saveReply = async (): Promise<void> => {
    if (!review) return;
    if (reply.trim() === '') {
      setReplyError(t('reply.required'));
      return;
    }
    setReplyError(null);
    if (await write(() => productReviewsClient.setReply(review.id, reply.trim()), t('reply.saved'))) setDraft(null);
  };

  const removeReply = async (): Promise<void> => {
    if (!review) return;
    if (await write(() => productReviewsClient.removeReply(review.id), t('reply.removed'))) setDraft(null);
  };

  const dismissReports = async (): Promise<void> => {
    if (!review) return;
    const ok = await confirm({
      title: t('confirmDismiss.title'),
      message: t('confirmDismiss.message'),
      confirmLabel: t('action.dismissReports'),
    });
    if (ok) await write(() => productReviewsClient.dismissReports(review.id), t('action.dismissed'));
  };

  const remove = async (): Promise<void> => {
    if (!review) return;
    const ok = await confirm({
      title: t('confirmDelete.title'),
      message: t('confirmDelete.message'),
      confirmLabel: t('confirmDelete.confirm'),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await productReviewsClient.remove(review.id);
      await onChanged();
      onLeft(t('action.deleted'), 'success');
    } catch (err) {
      if (errorCodeOf(err) === 'PRODUCT_REVIEW_NOT_FOUND') {
        await onChanged();
        onLeft(t('action.alreadyDeleted'), 'warning');
        return;
      }
      setProblem({ tone: 'error', text: errorMessage(err, t('action.failed')) });
    } finally {
      setBusy(false);
    }
  };

  const date = (iso: string): ReactNode => <time dateTime={iso}>{formatDateTime(iso, language)}</time>;

  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      <InlineStatus {...status.props} className="mr-auto max-w-xs" />
      <Button ref={closeRef} type="button" variant="ghost" onClick={(): void => void requestClose()} disabled={busy}>
        {core('common.action.close')}
      </Button>
      {review && canModerate ? (
        <>
          {review.status !== 'approved' ? (
            <Button type="button" onClick={approve} disabled={busy}>
              {t('action.approve')}
            </Button>
          ) : null}
          {review.status !== 'rejected' ? (
            <Button type="button" variant="outline" onClick={(): void => setDialog('reject')} disabled={busy}>
              {t('action.reject')}
            </Button>
          ) : null}
          <RowActionMenu label={t('action.more')} showLabel disabled={busy}>
            <RowActionMenuItem onSelect={(): void => setDialog('redact')}>{t('action.edit')}</RowActionMenuItem>
            {openReports.length > 0 ? (
              <RowActionMenuItem onSelect={(): void => void dismissReports()}>{t('action.dismissReports')}</RowActionMenuItem>
            ) : null}
            <RowActionMenuSeparator />
            <RowActionMenuItem destructive onSelect={(): void => void remove()}>
              {t('action.delete')}
            </RowActionMenuItem>
          </RowActionMenu>
        </>
      ) : null}
    </div>
  );

  return (
    <>
      <ModalDialog
        title={
          <span className="inline-flex items-center">
            {t('detail.title')}
            {canModerate ? <ImmediateBadge /> : null}
          </span>
        }
        onClose={(): void => void requestClose()}
        placement="end"
        widthClassName="max-w-xl"
        busy={busy}
        dismissOnScrim={!unsaved}
        footer={actions}
      >
        <p role="status" aria-live="polite" data-review-loading="" className="text-sm text-muted-foreground">
          {announcing && load.kind === 'loading' ? core('common.state.loading') : null}
        </p>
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
        {review ? (
          <div className="space-y-5 text-sm" aria-busy={busy || undefined}>
            {problem ? (
              <Alert variant={problem.tone === 'error' ? 'destructive' : 'warning'}>
                <AlertDescription>{problem.text}</AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <RatingStars rating={review.rating} />
                <ReviewStatusBadge status={review.status} />
              </div>
              <div>
                <h3 className="font-medium">{review.title ?? t('list.untitled')}</h3>
                {review.body ? (
                  <p className="mt-1 whitespace-pre-wrap break-words">{review.body}</p>
                ) : (
                  <p className="mt-1 text-muted-foreground">{t('detail.noText')}</p>
                )}
              </div>
            </div>

            <dl className="grid grid-cols-[minmax(8rem,auto)_1fr] items-baseline gap-x-4 gap-y-2">
              <dt className="text-muted-foreground">{t('detail.product')}</dt>
              <dd>
                {review.productName === null ? (
                  t('list.productGone')
                ) : !links.product ? (
                  review.productName
                ) : (
                  <Link className="underline underline-offset-2" to={`/catalog/products/${review.productId}`}>
                    {review.productName}
                  </Link>
                )}
                {review.productSku ? <span className="ml-2 font-mono text-xs text-muted-foreground">{review.productSku}</span> : null}
              </dd>
              <dt className="text-muted-foreground">{t('detail.channel')}</dt>
              <dd>{channelName(review.salesChannelId)}</dd>
              <dt className="text-muted-foreground">{t('detail.language')}</dt>
              <dd className="font-mono text-xs">{review.language}</dd>
              <dt className="text-muted-foreground">{t('detail.displayName')}</dt>
              <dd>{review.displayName ?? t('list.anonymous')}</dd>
              {links.customer ? (
                <>
                  <dt className="text-muted-foreground">{t('detail.customer')}</dt>
                  <dd>
                    {review.customerAccountId ? (
                      <Link className="underline underline-offset-2" to={`/customers/${review.customerAccountId}`}>
                        {review.customerName ?? t('detail.customerUnnamed')}
                      </Link>
                    ) : (
                      t('detail.customerNone')
                    )}
                  </dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">{t('detail.written')}</dt>
              <dd>{date(review.createdAt)}</dd>
              <dt className="text-muted-foreground">{t('detail.source')}</dt>
              <dd>
                {reviewSourceLabels.label(t, review.source)}
                {review.externalSource ? <span className="ml-2 text-muted-foreground">{review.externalSource}</span> : null}
              </dd>
              <dt className="text-muted-foreground">{t('detail.verification')}</dt>
              <dd>
                <VerificationFact review={review} />
              </dd>
              {review.redactedAt ? (
                <>
                  <dt className="text-muted-foreground">{t('detail.edited')}</dt>
                  <dd>
                    {t('detail.editedDetail', {
                      reason: redactionReasonLabels.label(t, review.redactionReason),
                      date: formatDateTime(review.redactedAt, language),
                    })}
                  </dd>
                </>
              ) : null}
              {review.rejectionReason ? (
                <>
                  <dt className="text-muted-foreground">{t('detail.rejectionReason')}</dt>
                  <dd>{rejectionReasonLabels.label(t, review.rejectionReason)}</dd>
                </>
              ) : null}
              {review.internalNote ? (
                <>
                  <dt className="text-muted-foreground">{t('detail.internalNote')}</dt>
                  <dd className="whitespace-pre-wrap break-words">{review.internalNote}</dd>
                </>
              ) : null}
            </dl>

            <section aria-labelledby={`${replyId}-reports`} className="space-y-1 border-t pt-4">
              <h3 id={`${replyId}-reports`} className="font-medium">
                {t('detail.reports')}
              </h3>
              {openReports.length === 0 ? (
                <p className="text-muted-foreground">{t('detail.reportsNone')}</p>
              ) : (
                <>
                  <p>{t('detail.reportsOpen', { count: openReports.length })}</p>
                  <ul className="list-inside list-disc text-muted-foreground">
                    {reportCounts(openReports).map(([reason, count]) => (
                      <li key={reason}>{t('detail.reportCount', { reason: reportReasonLabels.label(t, reason), count })}</li>
                    ))}
                  </ul>
                </>
              )}
            </section>

            <section aria-labelledby={`${replyId}-reply`} className="space-y-2 border-t pt-4">
              <h3 id={`${replyId}-reply`} className="font-medium">
                {t('reply.heading')}
              </h3>
              {canModerate ? (
                <>
                  <FormField label={t('reply.label')} hint={t('reply.hint')} error={replyError ?? undefined}>
                    <Textarea value={reply} maxLength={2000} rows={3} onChange={(event): void => setDraft(event.target.value)} />
                  </FormField>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={(): void => void saveReply()} disabled={busy}>
                      {t('reply.save')}
                    </Button>
                    {review.reply ? (
                      <Button type="button" variant="ghost" size="sm" onClick={(): void => void removeReply()} disabled={busy}>
                        {t('reply.remove')}
                      </Button>
                    ) : null}
                  </div>
                </>
              ) : review.reply ? (
                <p className="whitespace-pre-wrap break-words">{review.reply.body}</p>
              ) : (
                <p className="text-muted-foreground">{t('reply.none')}</p>
              )}
            </section>
          </div>
        ) : null}
      </ModalDialog>
      {dialog === 'reject' ? (
        <RejectDialog
          busy={busy}
          error={dialogError}
          onCancel={(): void => {
            setDialog(null);
            setDialogError(null);
          }}
          onSubmit={(decision): void => void reject(decision)}
        />
      ) : null}
      {dialog === 'redact' && review ? (
        <RedactDialog
          review={review}
          busy={busy}
          error={dialogError}
          onCancel={(): void => {
            setDialog(null);
            setDialogError(null);
          }}
          onSubmit={(change): void => void redact(change)}
        />
      ) : null}
      {confirmDialog}
    </>
  );
}

/** The open reports by reason, most first; who reported is never shown (admin-api.md, *Detail*). */
function reportCounts(reports: ProductReviewAdminDetail['reports']): Array<[ProductReviewReportReason, number]> {
  const counts = new Map<ProductReviewReportReason, number>();
  for (const report of reports) counts.set(report.reason, (counts.get(report.reason) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}
