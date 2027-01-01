import { describe, expect, it } from 'vitest';
import { consumeFromLevel } from './stock-consumption.js';

const orderable = (level: { onHand: number; reserved: number }): number => Math.max(0, level.onHand - level.reserved);

/** Issue #3841 — the sold pieces of a sent order leave both counters, and what can be ordered never rises. */
describe('consumeFromLevel', () => {
  it('takes the quantity off on hand and reserved alike', () => {
    expect(consumeFromLevel({ onHand: 10, reserved: 4 }, 3)).toEqual({ onHand: 7, reserved: 1 });
  });

  it('clamps both at 0', () => {
    expect(consumeFromLevel({ onHand: 2, reserved: 1 }, 5)).toEqual({ onHand: 0, reserved: 0 });
  });

  it('never raises what can be ordered, and keeps it while the quantity fits both counters', () => {
    for (let onHand = 0; onHand <= 12; onHand += 1) {
      for (let reserved = 0; reserved <= 12; reserved += 1) {
        for (let quantity = 1; quantity <= 14; quantity += 1) {
          const level = { onHand, reserved };
          const after = consumeFromLevel(level, quantity);
          expect(orderable(after)).toBeLessThanOrEqual(orderable(level));
          if (quantity <= Math.min(onHand, reserved)) expect(orderable(after)).toBe(orderable(level));
          expect(after.onHand).toBeGreaterThanOrEqual(0);
          expect(after.reserved).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });
});
