import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, useAuth } from '@endora-commerce/admin-kit/lib';
import { Button } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { joinRefusalDetails, ProductChannelKeyForm } from './ProductChannelKeyForm.js';

/** One record the default channel does not accept, as the delete's refusal names it. */
interface RefusedRecord {
  readonly entityId: string;
  readonly entityName: string;
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
}

export interface DefaultRefusal {
  readonly message: string;
  readonly refusals: readonly RefusedRecord[];
  readonly hasMore: boolean;
}

/** The delete refused because the default channel does not accept some records, or `null`. */
export function defaultRefusal(err: unknown): DefaultRefusal | null {
  if (!(err instanceof ApiError)) return null;
  const { code, message, details } = err.envelope.error;
  if (code !== 'ENTITY_WOULD_HAVE_ZERO_CHANNELS') return null;
  const answer = details as { code?: string; refusals?: readonly RefusedRecord[]; hasMore?: boolean } | undefined;
  if (answer?.code !== 'default_channel_refuses') return null;
  return { message, refusals: answer.refusals ?? [], hasMore: answer.hasMore === true };
}

/**
 * Issue #3268 — what stands in the way of deleting a sales channel whose products would move to the
 * default channel: each product whose URL key another product has there, with a field for a key of
 * its own on the default channel, then the delete again.
 */
export function DeleteBlockedByDefault({
  blocked,
  busy,
  onDelete,
  onCancel,
}: {
  blocked: DefaultRefusal;
  busy: boolean;
  onDelete: () => void;
  onCancel: () => void;
}): ReactNode {
  const t = useTranslation('sales_channels');
  const { hasPermission } = useAuth();
  const canSetKeys = hasPermission('catalog:write');
  const heading = useRef<HTMLHeadingElement | null>(null);
  const [done, setDone] = useState<readonly string[]>([]);

  useEffect(() => {
    setDone([]);
    heading.current?.focus();
  }, [blocked]);

  return (
    <section aria-labelledby="delete-blocked-heading" className="mb-6 rounded-md border border-destructive p-4">
      <h2 id="delete-blocked-heading" ref={heading} tabIndex={-1} className="text-base font-semibold outline-none">
        {t('edit.deleteBlocked.title')}
      </h2>
      <p className="mt-1 text-sm">{blocked.message}</p>
      <ul className="mt-4 flex flex-col gap-3">
        {blocked.refusals.map((refusal) => {
          const details = joinRefusalDetails(refusal.code, refusal.details);
          return (
            <li key={refusal.entityId}>
              {done.includes(refusal.entityId) ? (
                <p role="status" className="text-sm">
                  {t('edit.deleteBlocked.keySet', { name: refusal.entityName })}
                </p>
              ) : details && canSetKeys ? (
                <ProductChannelKeyForm
                  productId={refusal.entityId}
                  productName={refusal.entityName}
                  message={t(`edit.deleteBlocked.reason.${details.code}`, {
                    key: details.key ?? '',
                    language: details.language ?? '',
                    channel: details.channel ?? '',
                    product: details.product ?? '',
                  })}
                  details={details}
                  submitLabel={t('edit.deleteBlocked.setKey')}
                  onKeySet={async () => { setDone((previous) => [...previous, refusal.entityId]); }}
                />
              ) : (
                <p className="text-sm">{`${refusal.entityName}: ${refusal.message}`}</p>
              )}
            </li>
          );
        })}
      </ul>
      {blocked.hasMore ? <p className="mt-3 text-sm text-muted-foreground">{t('edit.deleteBlocked.more')}</p> : null}
      <div className="mt-4 flex gap-2">
        <Button variant="destructive" onClick={onDelete} disabled={busy}>
          {t('edit.deleteBlocked.deleteAgain')}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          {t('membership.key.cancel')}
        </Button>
      </div>
    </section>
  );
}
