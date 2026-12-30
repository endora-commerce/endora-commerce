/**
 * Issue #3841 — what taking `quantity` sold pieces off one stock row leaves: `onHand` and
 * `reserved` both go down by it, each clamped at 0 as a release clamps `reserved`.
 *
 * What can be ordered, `max(0, onHand − reserved)`, never rises by it, and stays the same while
 * `quantity` is at most both counters. A counter corrected by hand is not driven negative.
 */
export function consumeFromLevel(
  level: { readonly onHand: number; readonly reserved: number },
  quantity: number,
): { onHand: number; reserved: number } {
  return { onHand: Math.max(0, level.onHand - quantity), reserved: Math.max(0, level.reserved - quantity) };
}
