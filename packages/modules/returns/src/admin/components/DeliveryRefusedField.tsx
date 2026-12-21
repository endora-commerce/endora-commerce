import { useId, useState, type ReactNode } from 'react';
import { ApiError, useAuth } from '@endora-commerce/admin-kit/lib';
import { InlineStatus, Switch, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import type { ReturnCaseDetail } from '@endora-commerce/contracts';
import { returnsClient } from '../api/returns-client.js';

/**
 * Issue #2787 — *Parcel refused, never delivered*, as a row of the case card.
 *
 * The mark decides whether the goods stay off the order's first VAT invoice,
 * so the switch says what it does in a description beside it, saves at once
 * (DEC-04: an immediate toggle is a `Switch`) and says so beside itself
 * (README rule from #1499). While the write runs the switch is busy and
 * ignores further presses (Doherty). A failed write leaves the mark as it was
 * and is reported through `onError`, as the screen's other errors are.
 *
 * Once the case is settled, or closed by a terminal status, or for an operator
 * without `returns:write`, the mark is a read-only fact, with the reason it can
 * no longer change. A complaint never renders this field: its caller decides.
 */
export function DeliveryRefusedField(props: {
  rc: ReturnCaseDetail;
  closed: boolean;
  onChanged: (detail: ReturnCaseDetail) => void | Promise<void>;
  onError: (message: string | null) => void;
}): ReactNode {
  const { rc, closed, onChanged, onError } = props;
  const t = useTranslation('core');
  const tr = useTranslation('returns');
  const { hasPermission } = useAuth();
  const switchId = useId();
  const hintId = useId();
  const status = useInlineStatus();
  const [busy, setBusy] = useState(false);

  const marked = rc.deliveryRefused === true;
  const settled = rc.resolutionType != null;
  const editable = !settled && !closed && hasPermission('returns:write');

  if (!editable) {
    const reason = settled ? tr('detail.deliveryRefused.frozen') : closed ? tr('detail.deliveryRefused.closed') : null;
    return (
      <>
        <dt className="text-muted-foreground">{tr('detail.deliveryRefused.label')}</dt>
        <dd>
          {marked ? tr('detail.deliveryRefused.yes') : tr('detail.deliveryRefused.no')}
          {reason && <p className="text-xs text-muted-foreground">{reason}</p>}
        </dd>
      </>
    );
  }

  const change = (next: boolean): void => {
    void (async () => {
      setBusy(true);
      onError(null);
      status.clear();
      try {
        const detail = await returnsClient.setDeliveryRefused(rc.id, next);
        await onChanged(detail);
        status.show(detail.deliveryRefused === true ? tr('detail.deliveryRefused.markedInfo') : tr('detail.deliveryRefused.clearedInfo'));
      } catch (err) {
        onError(withheldOnRefusedParcel(err, tr) ?? (err instanceof ApiError ? err.envelope.error.message : t('returns.detail.actionFailed')));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <>
      <dt className="text-muted-foreground">
        <label htmlFor={switchId}>{tr('detail.deliveryRefused.label')}</label>
      </dt>
      <dd className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Switch id={switchId} checked={marked} busy={busy} aria-describedby={hintId} onCheckedChange={change} />
          <InlineStatus {...status.props} />
        </div>
        <p id={hintId} className="text-xs text-muted-foreground">
          {tr('detail.deliveryRefused.hint')}
        </p>
      </dd>
    </>
  );
}

/**
 * Coordinator's ruling on PR 2 (issue #2787) — a refused parcel is refunded in
 * full: the backend refuses an amount withheld on one, from the mark and from
 * the settlement, with `VALIDATION_FAILED` and `details.code`
 * `delivery_refused_withheld`. That code is never translated by the envelope,
 * so the operator's sentence, with the way out, is this module's. `null` for
 * any other error.
 */
export function withheldOnRefusedParcel(
  err: unknown,
  tr: (key: string, params?: Record<string, string | number>) => string,
): string | null {
  if (!(err instanceof ApiError)) return null;
  const details = err.envelope.error.details as { code?: unknown } | undefined;
  return details?.code === 'delivery_refused_withheld' ? tr('detail.deliveryRefused.withheld') : null;
}
