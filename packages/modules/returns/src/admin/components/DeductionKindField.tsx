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
  /** The amount withheld on the line, formatted in the case's currency. */
  withheldAmount: string;
  /**
   * The kinds the prefill allows on the line: both, or damages alone on a
   * refused parcel. The caller passes a single allowed kind as already chosen
   * (`declaredWithOnlyKind`).
   */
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
 * outside VAT. Where both are allowed nothing is chosen for the operator: the
 * two are settled differently, and a default would decide for them. Each
 * option says in one line what it does to the documents. The reason is
 * required, and its label names the document that prints it: the corrective
 * invoice's line for a fee, the debit note for damages — except on a refused
 * parcel, whose note prints a fixed wording, so the reason stays on the case.
 * A refused parcel offers damages alone, chosen already, and says why.
 */
export function DeductionKindField(props: DeductionKindFieldProps): ReactNode {
  const { itemId, productName, withheldAmount, allowed, value, onChange, missing, kindRef, reasonRef } = props;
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
        legend={tr('detail.settlement.deductionKind.legend', { product: productName, amount: withheldAmount })}
        options={allowed}
        value={value.kind ?? null}
        onChange={(kind) => onChange({ ...value, kind })}
        label={(kind) => tr(`detail.settlement.deductionKind.${kind}`)}
        hint={(kind) => tr(`detail.settlement.deductionKind.${kind}Hint`)}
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
          {refusedOnly ? tr('detail.settlement.deductionKind.requiredDamages') : tr('detail.settlement.deductionKind.required')}
        </p>
      )}
      <div className="space-y-1">
        <Label htmlFor={reasonId}>{tr(reasonLabelKey(value.kind, refusedOnly))}</Label>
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

/** Which document prints the reason, as the reason's label says it. */
function reasonLabelKey(kind: DeductionKind | undefined, refusedOnly: boolean): string {
  if (refusedOnly) return 'detail.settlement.deductionReasonRefused';
  if (kind === 'fee') return 'detail.settlement.deductionReasonFee';
  if (kind === 'damages') return 'detail.settlement.deductionReasonDamages';
  return 'detail.settlement.deductionReason';
}

/**
 * What the operator declared of a line, with its one allowed kind chosen
 * already: there is nothing to decide when only one kind is allowed. A kind
 * the line no longer allows — a fee picked before the parcel was marked
 * refused — is not kept.
 */
export function declaredWithOnlyKind(said: DeclaredDeduction, allowed: readonly DeductionKind[]): DeclaredDeduction {
  const { kind: saidKind, ...rest } = said;
  const kind = saidKind !== undefined && allowed.includes(saidKind) ? saidKind : allowed.length === 1 ? allowed[0] : undefined;
  return kind === undefined ? rest : { ...rest, kind };
}

/**
 * The line a settlement refusal over a deduction names, and the part of it
 * to mark; `null` when the refusal names no line.
 */
export function deductionRefusalTarget(err: unknown): { itemId: string; part: 'kind' | 'reason' } | null {
  if (!(err instanceof ApiError)) return null;
  const details = err.envelope.error.details as { code?: unknown; returnCaseItemId?: unknown } | undefined;
  if (typeof details?.returnCaseItemId !== 'string') return null;
  if (details.code === 'deduction_reason_required') return { itemId: details.returnCaseItemId, part: 'reason' };
  if (details.code === 'delivery_refused_withheld') return { itemId: details.returnCaseItemId, part: 'kind' };
  return null;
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
