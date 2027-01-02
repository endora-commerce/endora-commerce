import { describe, expect, it } from 'vitest';
import { CheckoutBusy, connectionBudget, ConnectionTurns } from './connection-turns.js';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const turnsOf = (max: number, waitMs = 5_000) => new ConnectionTurns(async () => max, waitMs);

describe('ConnectionTurns', () => {
  it.each([
    [1, 2],
    [3, 2],
    [5, 3],
    [10, 6],
    [30, 18],
  ])('gives a pool of %i a budget of %i', (max, budget) => {
    expect(connectionBudget(max)).toBe(budget);
  });

  it('holds no more connections than the budget, and starts in the order asked', async () => {
    const turns = turnsOf(5);
    let held = 0;
    let most = 0;
    const order: number[] = [];
    await Promise.all(
      [1, 1, 2, 1, 2, 1, 1].map((need, n) =>
        turns.run(need, async () => {
          order.push(n);
          most = Math.max(most, (held += need));
          await pause(5);
          held -= need;
        }),
      ),
    );
    expect(most).toBe(3);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('lets no later order pass a conversion that waits for both its connections', async () => {
    const turns = turnsOf(3);
    const started: string[] = [];
    const run = (name: string, need: number, ms: number) =>
      turns.run(need, async () => {
        started.push(name);
        await pause(ms);
      });
    await Promise.all([run('order 1', 1, 40), run('conversion', 2, 5), run('order 2', 1, 5), run('order 3', 1, 5)]);
    expect(started).toEqual(['order 1', 'conversion', 'order 2', 'order 3']);
  });

  it('frees the turn when a body fails', async () => {
    const turns = turnsOf(3, 1_000);
    await expect(turns.run(2, () => Promise.reject(new Error('failed')))).rejects.toThrow('failed');
    await expect(turns.run(2, async () => 'next')).resolves.toBe('next');
  });

  it('refuses, unstarted, one that got no turn in time, and lets in those behind it', async () => {
    const turns = turnsOf(3, 60);
    const first = turns.run(1, () => pause(200));
    let started = false;
    const conversion = turns.run(2, async () => {
      started = true;
    });
    await pause(30);
    const behind = turns.run(1, async () => 'behind');
    await expect(conversion).rejects.toBeInstanceOf(CheckoutBusy);
    await expect(behind).resolves.toBe('behind');
    await first;
    expect(started).toBe(false);
    await expect(turns.run(2, async () => 'next')).resolves.toBe('next');
  });

  it('runs a body that asks again within the turn it has, and takes no other', async () => {
    const turns = turnsOf(3, 100);
    const both = [1, 2].map((n) => turns.run(1, () => turns.run(1, async () => n)));
    await expect(Promise.all(both)).resolves.toEqual([1, 2]);
  });

  it('makes work a body left behind wait for a turn of its own', async () => {
    const turns = turnsOf(3, 50);
    let later: Promise<unknown> | undefined;
    await turns.run(1, async () => {
      later = pause(20).then(() => turns.run(1, async () => 'later'));
      later.catch(() => undefined);
    });
    const holding = turns.run(2, () => pause(150));
    await expect(later).rejects.toBeInstanceOf(CheckoutBusy);
    await holding;
  });

  it('hands the body the time that is left of the one wait', async () => {
    const turns = turnsOf(3, 1_000);
    const first = turns.run(2, () => pause(100));
    const left = await turns.run(2, async (ms) => ms);
    await first;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(950);
  });
});
