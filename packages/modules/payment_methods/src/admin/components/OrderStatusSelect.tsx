import type { ReactNode } from 'react';
import { orderStatusName, type OrderStatusOption } from '@endora-commerce/contracts';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Label, Select } from '@endora-commerce/admin-kit/ui';

/**
 * Whether a stored status code is one the shop no longer has (issue #3976).
 * Unknowable — and so `false` — while the status list could not be read.
 */
export function isDeletedOrderStatus(code: string, statuses: readonly OrderStatusOption[] | null): boolean {
  return statuses !== null && code !== '' && !statuses.some((s) => s.code === code);
}

/**
 * One order-status picker of the method form (issue #3976): the shop's own
 * statuses, named the way the shop names them in the admin's language.
 *
 * - A stored code the shop has since deleted stays selected, shown as
 *   "Deleted status (`code`)", with a warning under the field. It does not
 *   block saving the rest of the method (review of #3976); silently picking
 *   another would change what the method does.
 * - `refuseTerminal` (the pending picker): a terminal status selected — stored
 *   or newly chosen — is warned about under the field. The server refuses a
 *   newly set one; a stored one is only warned about.
 * - `statuses` `null` — the list could not be read — disables the picker and
 *   shows the stored code as it is; the save keeps it.
 */
export function OrderStatusSelect({
  id,
  label,
  value,
  onChange,
  statuses,
  emptyLabel,
  refuseTerminal = false,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  statuses: readonly OrderStatusOption[] | null;
  /** What the empty option says — the status the server defaults to, or nothing. */
  emptyLabel: string;
  /** Warn when the selected status is terminal — the pending picker (review of #3976). */
  refuseTerminal?: boolean;
}): ReactNode {
  const tm = useTranslation('payment_methods');
  const { language } = useTranslationContext();
  const deleted = isDeletedOrderStatus(value, statuses);
  const unlisted = value !== '' && (statuses === null || deleted);
  const terminal = refuseTerminal ? (statuses ?? []).find((s) => s.code === value && s.isTerminal) : undefined;
  const warningId = `${id}-deleted`;
  const terminalId = `${id}-terminal`;
  const describedBy = [deleted ? warningId : null, terminal ? terminalId : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Select
        id={id}
        value={value}
        disabled={statuses === null}
        aria-invalid={deleted || terminal ? true : undefined}
        aria-describedby={describedBy}
        onChange={(e): void => onChange(e.target.value)}
      >
        <option value="">{emptyLabel}</option>
        {unlisted ? (
          <option value={value}>{deleted ? tm('methods.orderStatus.deleted', { code: value }) : value}</option>
        ) : null}
        {(statuses ?? []).map((s) => (
          <option key={s.code} value={s.code}>
            {orderStatusName(s, language)}
          </option>
        ))}
      </Select>
      {deleted ? (
        <p id={warningId} className="text-sm text-destructive">
          {tm('methods.orderStatus.deletedWarning', { code: value })}
        </p>
      ) : null}
      {terminal ? (
        <p id={terminalId} className="text-sm text-destructive">
          {tm('methods.orderStatus.terminalPending', { name: orderStatusName(terminal, language) })}
        </p>
      ) : null}
    </div>
  );
}
