import { describe, expect, it } from 'vitest';
import { CartBusy } from '../commands/cart-row-lock.js';
import { ConversionSlots } from './conversion-slots.js';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('ConversionSlots', () => {
  it('runs no more than its size at a time, in the order they came', async () => {
    const slots = new ConversionSlots(2, 5_000);
    let running = 0;
    let most = 0;
    const order: number[] = [];
    await Promise.all(
      Array.from({ length: 7 }, (_, n) =>
        slots.run(async () => {
          order.push(n);
          most = Math.max(most, (running += 1));
          await pause(5);
          running -= 1;
        }),
      ),
    );
    expect(most).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('gives the place back when a body fails', async () => {
    const slots = new ConversionSlots(1, 1_000);
    await expect(slots.run(() => Promise.reject(new Error('failed')))).rejects.toThrow('failed');
    await expect(slots.run(async () => 'next')).resolves.toBe('next');
  });

  it('refuses with cart_busy, unstarted, one that got no place in time, and keeps working', async () => {
    const slots = new ConversionSlots(1, 30);
    const first = slots.run(() => pause(120));
    let started = false;
    await expect(
      slots.run(async () => {
        started = true;
      }),
    ).rejects.toBeInstanceOf(CartBusy);
    await first;
    expect(started).toBe(false);
    await expect(slots.run(async () => 'next')).resolves.toBe('next');
  });

  it('hands the body the time that is left of the one wait', async () => {
    const slots = new ConversionSlots(1, 1_000);
    const first = slots.run(() => pause(100));
    const left = await slots.run(async (ms) => ms);
    await first;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(950);
  });
});
