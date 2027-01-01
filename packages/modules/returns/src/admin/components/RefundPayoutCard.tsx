import { useState, type ReactNode } from 'react';
import { ApiError, formatDateTime, formatMoney } from '@endora-commerce/admin-kit/lib';
import { useConfirmDialog } from '@endora-commerce/admin-kit/components';
import { Button, Card, CardContent, CardHeader, CardTitle, InlineStatus, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import type { ReturnRefundPayout } from '@endora-commerce/contracts';
import { returnsClient } from '../api/returns-client.js';

/**
 * On a settled case whose money a person sends (issue #905): what is still to
 * be sent, and the operator's confirmation that it went out, which they may
 * take back. No card when a gateway sent it.
 */
export function RefundPayoutCard({
  caseId,
  payout,
  currency,
  timeZone,
  canWrite,
  accountGone = false,
  onChanged,
}: {
  caseId: string;
  payout: ReturnRefundPayout;
  currency: string;
  timeZone?: string | undefined;
  canWrite: boolean;
  /**
   * Issue #905 — the customer deleted their account and the refund's account number is no longer on the
   * case: taking the confirmation back asks first, and says so.
   */
  accountGone?: boolean;
  /** Reads the case again. */
  onChanged: () => Promise<void>;
}): ReactNode {
  const t = useTranslation('core');
  const tr = useTranslation('returns');
  const { language } = useTranslationContext();
  const [busy, setBusy] = useState(false);
  const status = useInlineStatus();
  const { confirm, confirmDialog } = useConfirmDialog();
  const amount = formatMoney(payout.amount, currency, language);
  const { paidOutAt, by } = payout;

  const record = async (): Promise<void> => {
    if (busy) return;
    if (paidOutAt !== null && accountGone) {
      const yes = await confirm({
        title: tr('detail.refundPayout.takeBackTitle'),
        message: tr('detail.refundPayout.takeBackAccountGone'),
        confirmLabel: tr('detail.refundPayout.takeBack'),
      });
      if (!yes) return;
    }
    setBusy(true);
    status.clear();
    try {
      const stored = await returnsClient.recordRefundPayout(caseId, paidOutAt === null);
      await onChanged();
      status.show(tr(stored.paidOutAt ? 'detail.refundPayout.marked' : 'detail.refundPayout.takenBack'));
    } catch (err) {
      status.show(err instanceof ApiError ? err.envelope.error.message : t('returns.detail.actionFailed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-refund-payout-card="">
      <CardHeader>
        <CardTitle>{tr('detail.refundPayout.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <p>
          {paidOutAt === null
            ? tr('detail.refundPayout.due', { amount })
            : tr(by ? 'detail.refundPayout.paidOutBy' : 'detail.refundPayout.paidOut', {
                amount,
                at: formatDateTime(paidOutAt, language, timeZone),
                by: by ?? '',
              })}
        </p>
        {canWrite && (
          <Button size="sm" variant={paidOutAt === null ? 'default' : 'outline'} disabled={busy} aria-busy={busy} onClick={() => void record()}>
            {tr(paidOutAt === null ? 'detail.refundPayout.mark' : 'detail.refundPayout.takeBack')}
          </Button>
        )}
        <InlineStatus {...status.props} />
        {confirmDialog}
      </CardContent>
    </Card>
  );
}
