import { useId, type ReactNode, type Ref } from 'react';
import type { DeductionKind } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { Input, Label } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { ResolutionRadioGroup } from './ResolutionRadioGroup.js';

/** The reason's column width (`return_case_items.deduction_reason`). */
export const DEDUCTION_REASON_MAX_LENGTH = 200;

/** What the operator declared of one reduced line, while the form is open. */
export interface DeclaredDeduction {
  kind?: DeductionKind;
  reason?: string;
}

export interface DeductionKindFieldProps {
  itemId: string;
  productName: string;
  /** The kinds the prefill allows on the line: both, or damages alone on a refused parcel. */
  allowed: readonly DeductionKind[];
  value: DeclaredDeduction;
  onChange: (next: DeclaredDeduction) => void;
  /** Which part the last attempt to settle found missing. */
  missing: 'kind' | 'reason' | null;
  /** Receives the first radio: where focus goes when the kind is missing. */
  kindRef?: Ref<HTMLInputElement>;
  reasonRef?: Ref<HTMLInputElement>;
}

/**
 * Issue #2787 (PR 3) — what was withheld on a return line refunded below its
 * default, declared at settlement: a fee, which stays in the sale with its VAT
 * on the invoice or its correction, or damages, which a debit note documents
 * outside VAT. Nothing is chosen for the operator: the two are settled
 * differently, and a default would decide for them. The reason is required
 * and is printed on the document. A refused parcel offers damages alone, and
 * says why.
 */
export function DeductionKindField(props: DeductionKindFieldProps): ReactNode {
  const { itemId, productName, allowed, value, onChange, missing, kindRef, reasonRef } = props;
  const tr = useTranslation('returns');
  const id = useId();
  const hintId = `${id}-hint`;
  const kindErrorId = `${id}-kind-error`;
  const reasonId = `${id}-reason`;
  const reasonErrorId = `${id}-reason-error`;
  const refusedOnly = allowed.length === 1 && allowed[0] === 'damages';
  const describedBy = [refusedOnly ? hintId : '', missing === 'kind' ? kindErrorId : ''].filter(Boolean).join(' ');
  return (
    <div className="space-y-2">
      <ResolutionRadioGroup<DeductionKind>
        name={`deduction-${itemId}`}
        legend={tr('detail.settlement.deductionKind.legend', { product: productName })}
        options={allowed}
        value={value.kind ?? null}
        onChange={(kind) => onChange({ ...value, kind })}
        label={(kind) => tr(`detail.settlement.deductionKind.${kind}`)}
        required
        invalid={missing === 'kind'}
        {...(describedBy ? { describedBy } : {})}
        {...(kindRef ? { focusRef: kindRef } : {})}
      />
      {refusedOnly && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {tr('detail.settlement.deductionKind.refusedDamagesOnly')}
        </p>
      )}
      {missing === 'kind' && (
        <p id={kindErrorId} className="text-sm text-destructive">
          {tr('detail.settlement.deductionKind.required')}
        </p>
      )}
      <div className="space-y-1">
        <Label htmlFor={reasonId}>{tr('detail.settlement.deductionReason')}</Label>
        <Input
          id={reasonId}
          ref={reasonRef}
          required
          maxLength={DEDUCTION_REASON_MAX_LENGTH}
          className="max-w-md"
          value={value.reason ?? ''}
          aria-invalid={missing === 'reason'}
          {...(missing === 'reason' ? { 'aria-describedby': reasonErrorId } : {})}
          onChange={(e) => onChange({ ...value, reason: e.target.value })}
        />
        {missing === 'reason' && (
          <p id={reasonErrorId} className="text-sm text-destructive">
            {tr('detail.settlement.deductionReasonRequired')}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * A settlement refused over a deduction, in the operator's language rather
 * than the thrower's English; `null` for any other refusal.
 */
export function deductionRefusal(err: unknown, tr: (key: string) => string): string | null {
  if (!(err instanceof ApiError)) return null;
  const code = (err.envelope.error.details as { code?: unknown } | undefined)?.code;
  if (code === 'deduction_reason_required') return tr('detail.settlement.deductionReasonRequired');
  if (code === 'deduction_not_applicable') return tr('detail.settlement.deductionNotApplicable');
  return null;
}
