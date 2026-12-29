import type { ReturnCaseDetail } from '@endora-commerce/contracts';

/** `YYYY-MM-DDTHH:mm` in the browser's zone, the value a `datetime-local` input holds. */
export function localDateTimeValue(at: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** The browser's IANA zone, the one a `datetime-local` value is read in. */
export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** When the consumer withdrew: by filing the return, or on the day an operator stated (issue #3722). */
export function withdrawalStatedAt(rc: Pick<ReturnCaseDetail, 'submittedAt' | 'reimbursement' | 'withdrawalMark'>): string {
  return (rc.withdrawalMark && rc.reimbursement?.receivedAt) || rc.submittedAt;
}

export type ConsentDateError = 'givenAtMissing' | 'givenAtFuture' | 'givenAtBeforeFiled';

/**
 * What is wrong with the moment a consent was given. The rules mirror the server's
 * (`consentDateRefusal`), so the operator meets them beside the field instead of in a `422`.
 */
export function consentDateError(input: { givenAt: string; submittedAt: string; now: Date }): ConsentDateError | null {
  const givenAt = input.givenAt ? new Date(input.givenAt) : null;
  if (!givenAt || Number.isNaN(givenAt.getTime())) return 'givenAtMissing';
  if (givenAt.getTime() > input.now.getTime()) return 'givenAtFuture';
  return givenAt.getTime() < new Date(input.submittedAt).getTime() ? 'givenAtBeforeFiled' : null;
}
