import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Loader2 } from 'lucide-react';
import { ModalDialog } from '@endora-commerce/admin-kit/components';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, Input, Label } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/** The longest tracking number the shipments endpoint accepts (`createReturnShipmentRequestSchema`). */
export const TRACKING_NUMBER_MAX = 128;

/**
 * Issue #905 — *Record inbound shipment* asks for the parcel's tracking number before anything is
 * sent. The number may be left out; a shipment with one is the proof that the goods were sent back,
 * so while the field is empty on a case whose reimbursement deadline waits for the goods, the dialog
 * says that it goes on waiting. One confirmation records one shipment: the button stays busy and
 * disabled while the request runs, and a failure keeps the dialog and the number.
 */
export function RecordInboundShipmentDialog(props: {
  /** Records the shipment with the trimmed number, or without one; a rejection keeps the dialog open. */
  onRecord: (externalReference: string | undefined) => Promise<void>;
  onClose: () => void;
  /** The case's reimbursement deadline waits for the goods. */
  deadlineWaitsForGoods: boolean;
  /** Where focus goes when the dialog closes — the button that opened it. */
  returnFocusRef: RefObject<HTMLElement | null>;
}): ReactNode {
  const { onRecord, onClose, deadlineWaitsForGoods, returnFocusRef } = props;
  const t = useTranslation('returns');
  const tc = useTranslation('core');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hintId = useId();
  const noteId = useId();
  const fieldRef = useRef<HTMLInputElement>(null);
  const trimmed = reference.trim();
  const showNote = deadlineWaitsForGoods && trimmed === '';

  const submit = async (): Promise<void> => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await onRecord(trimmed === '' ? undefined : trimmed);
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : tc('returns.detail.actionFailed'));
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      title={t('shipments.dialog.title')}
      onClose={onClose}
      busy={busy}
      dismissOnScrim={false}
      initialFocusRef={fieldRef}
      finalFocusRef={returnFocusRef}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={busy}>
            {t('shipments.dialog.cancel')}
          </Button>
          <Button type="button" size="sm" onClick={() => void submit()} disabled={busy} aria-busy={busy}>
            {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
            {t('shipments.dialog.confirm')}
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="space-y-1">
          <Label htmlFor="return-inbound-tracking">{t('shipments.dialog.tracking')}</Label>
          <Input
            id="return-inbound-tracking"
            ref={fieldRef}
            maxLength={TRACKING_NUMBER_MAX}
            autoComplete="off"
            aria-describedby={showNote ? `${hintId} ${noteId}` : hintId}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
          />
          <p id={hintId} className="text-xs text-muted-foreground">
            {t('shipments.dialog.trackingHint')}
          </p>
        </div>
        {showNote && (
          <p id={noteId} className="text-sm text-muted-foreground">
            {t('shipments.dialog.noTracking')}
          </p>
        )}
      </form>
    </ModalDialog>
  );
}
