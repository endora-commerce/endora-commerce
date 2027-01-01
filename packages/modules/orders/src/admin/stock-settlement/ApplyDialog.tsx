import { useId, useRef, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { ModalDialog } from '@endora-commerce/admin-kit/components';
import { Button, Checkbox, Label } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { formatNumber } from '@endora-commerce/admin-kit/lib';

/**
 * Issue #3898, part 3 — the question before applying: how many pieces on hand loses, how many
 * reserved loses, across how many products, that each line is checked again first, and that it
 * cannot be undone. **Apply** stays
 * refused until the operator ticks that they have read the preview; the dialog opens on **Keep the
 * preview**, the safe choice.
 */
export function ApplyDialog({
  consume,
  reserved,
  products,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  consume: number;
  reserved: number;
  products: number;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}): ReactNode {
  const t = useTranslation('orders');
  const { language } = useTranslationContext();
  const [acknowledged, setAcknowledged] = useState(false);
  const checkboxId = useId();
  const messageId = useId();
  const errorId = useId();
  const keepRef = useRef<HTMLButtonElement>(null);
  const refused = busy || !acknowledged;

  return (
    <ModalDialog
      title={t('stockSettlement.apply.title')}
      onClose={(): void => {
        if (!busy) onCancel();
      }}
      busy={busy}
      initialFocusRef={keepRef}
      aria-describedby={`${messageId} ${errorId}`}
      footer={
        <>
          <Button ref={keepRef} type="button" variant="outline" aria-disabled={busy || undefined} onClick={(): void => (busy ? undefined : onCancel())}>
            {t('stockSettlement.apply.keep')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            aria-disabled={refused || undefined}
            aria-busy={busy || undefined}
            onClick={(): void => {
              if (!refused) onConfirm();
            }}
          >
            {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
            {t('stockSettlement.apply.confirm')}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <div id={messageId} className="space-y-2">
          <p>{t('stockSettlement.apply.message', {
            consume: formatNumber(consume, language),
            reserved: formatNumber(reserved, language),
            products: formatNumber(products, language),
          })}</p>
          <p>{t('stockSettlement.apply.recheck')}</p>
          <p className="font-medium">{t('stockSettlement.apply.irreversible')}</p>
        </div>
        <div className="flex items-start gap-2">
          <Checkbox
            id={checkboxId}
            checked={acknowledged}
            disabled={busy}
            onChange={(event): void => setAcknowledged(event.target.checked)}
          />
          <Label htmlFor={checkboxId} className="leading-snug">
            {t('stockSettlement.apply.acknowledge')}
          </Label>
        </div>
        <p id={errorId} role="alert" className="text-destructive">
          {error ?? null}
        </p>
      </div>
    </ModalDialog>
  );
}
