import { useId, useState, type ReactNode } from 'react';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, Checkbox, DateInput, Input, Label } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import type { CorrectionReplacement, SettlementDecisionView, SettlementPrefill, SettlementRequest } from '@endora-commerce/contracts';
import { NO_REFUND_MADE, RefundMadeFields, completeRefundMade, type RefundMade } from './RefundStatements.js';

const NO_DOCUMENT: CorrectionReplacement = { number: '', date: '' };

/** The document ready to send; `null` while a part of it is missing. */
function complete(document: CorrectionReplacement): CorrectionReplacement | null {
  const number = document.number.trim();
  return number && document.date ? { number, date: document.date } : null;
}

const isEmpty = (document: CorrectionReplacement): boolean => !document.number.trim() && !document.date;

/** The number and the date of the document that replaces a case's corrective invoice (issue #3412). */
function DocumentFields({
  value,
  onChange,
  required,
}: {
  value: CorrectionReplacement;
  onChange: (value: CorrectionReplacement) => void;
  required: boolean;
}): ReactNode {
  const tr = useTranslation('returns');
  const id = useId();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1">
        <Label htmlFor={`${id}-number`}>{tr('detail.correctionReplacement.number')}</Label>
        <Input
          id={`${id}-number`}
          value={value.number}
          maxLength={128}
          autoComplete="off"
          required={required}
          onChange={(e) => onChange({ ...value, number: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-date`}>{tr('detail.correctionReplacement.date')}</Label>
        <DateInput id={`${id}-date`} value={value.date} required={required} onChange={(date) => onChange({ ...value, date })} />
      </div>
    </div>
  );
}

/** On a settled case: enter the document that replaces the correction, or correct what was entered. */
export function ReplaceCorrectionForm({
  current,
  onSave,
}: {
  current: CorrectionReplacement | null;
  /** Saves and re-reads the case. */
  onSave: (document: CorrectionReplacement) => Promise<void>;
}): ReactNode {
  const t = useTranslation('core');
  const tr = useTranslation('returns');
  const [document, setDocument] = useState<CorrectionReplacement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!document) {
    return (
      <Button size="sm" variant="outline" onClick={() => setDocument(current ?? NO_DOCUMENT)}>
        {tr(current ? 'detail.correctionReplacement.edit' : 'detail.correctionReplacement.open')}
      </Button>
    );
  }
  const save = async (): Promise<void> => {
    if (busy) return;
    const ready = complete(document);
    if (!ready) return setError(tr('detail.correctionReplacement.missing'));
    setBusy(true);
    setError(null);
    try {
      await onSave(ready);
      setDocument(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('returns.detail.actionFailed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="space-y-3"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <DocumentFields value={document} onChange={setDocument} required />
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" disabled={busy} aria-busy={busy}>
          {tr('detail.correctionReplacement.save')}
        </Button>
        <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={() => setDocument(null)}>
          {t('common.action.cancel')}
        </Button>
      </div>
    </form>
  );
}

/**
 * On an unfinished settlement whose corrective invoice is refused now (issue
 * #3412): finish it without. No money is sent, so the page first makes sure
 * that the money has moved, by its own record or by the operator's word.
 */
export function FinishWithoutCorrection({
  prefill,
  decision,
  busy,
  onFinish,
  onIncomplete,
}: {
  prefill: SettlementPrefill;
  decision: SettlementDecisionView;
  busy: boolean;
  onFinish: (statements: Pick<SettlementRequest, 'withoutCorrectiveInvoice' | 'refundMade'>) => void;
  onIncomplete: (message: string) => void;
}): ReactNode {
  const tr = useTranslation('returns');
  const hintId = useId();
  const [open, setOpen] = useState(false);
  const [paidByHand, setPaidByHand] = useState(false);
  const [made, setMade] = useState<RefundMade>(NO_REFUND_MADE);
  const [document, setDocument] = useState<CorrectionReplacement>(NO_DOCUMENT);
  if (!decision.correctionRefused) return null;

  /** A gateway was asked and nothing confirms the refund: the operator states it with its reference. */
  const statesMade = decision.moneyState === 'unknown' && prefill.refundUnconfirmed !== undefined;
  /** Nothing on the platform records the refund: the operator states that they paid it. */
  const statesPaid = decision.moneyState === 'not_recorded' && decision.resolutionType === 'refund' && decision.creditDebt?.rest !== 0;
  const possible = decision.moneyState === 'moved' || statesMade || (decision.moneyState === 'not_recorded' && decision.resolutionType === 'refund');

  const submit = (): void => {
    const refundMade = statesMade ? completeRefundMade(made) : null;
    if (statesMade && !refundMade) return onIncomplete(tr('detail.refundMade.missing'));
    if (statesPaid && !paidByHand) return onIncomplete(tr('detail.withoutCorrection.paidByHandMissing'));
    const replacement = complete(document);
    if (!replacement && !isEmpty(document)) return onIncomplete(tr('detail.correctionReplacement.missing'));
    onFinish({
      ...(refundMade ? { refundMade } : {}),
      withoutCorrectiveInvoice: {
        ...(statesPaid ? { refundPaidByHand: true } : {}),
        ...(replacement ? { document: replacement } : {}),
      },
    });
  };

  return (
    <div className="space-y-2 border-t pt-3">
      <p id={hintId} className="text-sm">
        {tr(possible ? 'detail.withoutCorrection.hint' : 'detail.withoutCorrection.moneyUnknown')}
      </p>
      {possible && !open && (
        <Button size="sm" variant="outline" disabled={busy} aria-describedby={hintId} onClick={() => setOpen(true)}>
          {tr('detail.withoutCorrection.open')}
        </Button>
      )}
      {possible && open && (
        <form
          className="space-y-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {statesMade && (
            <>
              <p className="text-sm">{tr('detail.refundMade.check')}</p>
              <RefundMadeFields value={made} onChange={setMade} />
            </>
          )}
          {statesPaid && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={paidByHand} onChange={(e) => setPaidByHand(e.target.checked)} />
              {tr('detail.withoutCorrection.paidByHand')}
            </label>
          )}
          <p className="text-sm">{tr('detail.withoutCorrection.documentHint')}</p>
          <DocumentFields value={document} onChange={setDocument} required={false} />
          <Button size="sm" type="submit" disabled={busy} aria-busy={busy}>
            {tr('detail.withoutCorrection.finish')}
          </Button>
        </form>
      )}
    </div>
  );
}
