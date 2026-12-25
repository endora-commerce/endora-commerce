import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { AutomationStep } from '@endora-commerce/contracts';

/** A step as it is stored: every one has the id that tells it from the others after an edit. */
export type StoredAutomationStep = AutomationStep & { readonly id: string };

type StepLike = Readonly<Record<string, unknown>>;

const idOf = (step: StepLike | undefined): string | undefined =>
  typeof step?.['id'] === 'string' ? step['id'] : undefined;

/**
 * The submitted steps, each with an id. A step without one is new, except
 * where **no** submitted step has one: such a client does not know of ids, so
 * its list is compared with the stored one. The steps that are the same at the
 * front and at the back keep their ids, and what is between them takes the
 * stored ids over by position when there are as many steps as before.
 */
export function withStepIds(
  submitted: ReadonlyArray<StepLike>,
  stored: ReadonlyArray<StepLike> = [],
): Array<Record<string, unknown>> {
  const known = submitted.some((step) => idOf(step) !== undefined) ? [] : idsByComparison(submitted, stored);
  return submitted.map((step, index) => ({ ...step, id: idOf(step) ?? known[index] ?? randomUUID() }));
}

function idsByComparison(submitted: ReadonlyArray<StepLike>, stored: ReadonlyArray<StepLike>): Array<string | undefined> {
  const same = (step: StepLike | undefined, other: StepLike | undefined): boolean =>
    step !== undefined && other !== undefined && isDeepStrictEqual({ ...step, id: null }, { ...other, id: null });
  const shorter = Math.min(submitted.length, stored.length);
  let front = 0;
  while (front < shorter && same(submitted[front], stored[front])) front += 1;
  let back = 0;
  while (back < shorter - front && same(submitted.at(-1 - back), stored.at(-1 - back))) back += 1;
  const shift = stored.length - submitted.length;
  return submitted.map((_step, index) => {
    if (index < front) return idOf(stored[index]);
    if (index >= submitted.length - back) return idOf(stored[index + shift]);
    return shift === 0 ? idOf(stored[index]) : undefined;
  });
}

/**
 * Where a run that waits for step `position` of `before` stands in `after`:
 *
 * 1. its own step, wherever that is now;
 * 2. its step is gone — the place its step had: right after the nearest step
 *    before it that is still there (the first place, for a run that has not
 *    begun), else at the nearest one after it;
 * 3. nothing of the old list is left — the same number, as a list replaced as
 *    a whole gives nothing better to go by.
 *
 * `after.length` or more is the end of the list: the run has no step to wait
 * for, and stays open until the automation is active again.
 */
export function positionAfterEdit(
  before: ReadonlyArray<StepLike>,
  after: ReadonlyArray<StepLike>,
  position: number,
): number {
  const indexNow = (step: StepLike | undefined): number => {
    const id = idOf(step);
    return id === undefined ? -1 : after.findIndex((candidate) => idOf(candidate) === id);
  };
  const own = indexNow(before[position]);
  if (own >= 0) return own;
  if (position === 0) return 0;
  for (let i = Math.min(position, before.length) - 1; i >= 0; i -= 1) {
    const index = indexNow(before[i]);
    if (index >= 0) return index + 1;
  }
  for (let i = position + 1; i < before.length; i += 1) {
    const index = indexNow(before[i]);
    if (index >= 0) return index;
  }
  return position;
}
