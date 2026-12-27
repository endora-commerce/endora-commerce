import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

type StepLike = Readonly<Record<string, unknown>>;

const idOf = (step: StepLike | undefined): string | undefined =>
  typeof step?.['id'] === 'string' ? step['id'] : undefined;

/**
 * The id a step is claimed under. Every step this module stores has one; for one
 * written without it, always the same id for the same place of the same
 * automation, so that this step too is sent once (issue #3185).
 */
export function stepIdOf(automationId: string, step: object, index: number): string {
  const own = idOf(step as StepLike);
  if (own !== undefined) return own;
  const hex = createHash('sha256').update(`${automationId}:${index}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * The submitted steps, each with an id. A step without one is new, except
 * where **no** submitted step has one: such a client does not know of ids, so
 * its list is compared with the stored one. The steps that are the same at the
 * front and at the back keep their ids; between them a step keeps the id of the
 * one with the same content, wherever that was; and when there are as many steps
 * as before, the ones left take over the ids left, in order.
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
  const matches = submitted.map((_step, index) => {
    if (index < front) return index;
    return index >= submitted.length - back ? index + shift : -1;
  });
  const free = new Set(stored.keys());
  for (const match of matches) free.delete(match);
  for (const [index, step] of submitted.entries()) {
    if (matches[index] !== -1) continue;
    const match = [...free].find((candidate) => same(step, stored[candidate]));
    if (match === undefined) continue;
    matches[index] = match;
    free.delete(match);
  }
  const left = [...free];
  return matches.map((match) => idOf(stored[match === -1 && shift === 0 ? left.shift()! : match]));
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
