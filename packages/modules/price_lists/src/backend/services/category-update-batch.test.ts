import { describe, expect, it } from 'vitest';
import { CategoryUpdateBatch } from './category-update-batch.js';
import type { SurfaceChange } from './surface-change.js';

describe('CategoryUpdateBatch', () => {
  it('bumps once for all the categories collected, and then not again', async () => {
    const bumps: SurfaceChange[] = [];
    const batch = new CategoryUpdateBatch(async (change) => void bumps.push(change));
    for (const id of ['a', 'b', 'a']) batch.collect(id);
    await batch.markCollected();
    await batch.markCollected();
    expect(bumps).toEqual([{ kind: 'category_tree', categoryIds: ['a', 'b'] }]);
  });

  it('marks every profile when a payload names no category', async () => {
    const bumps: SurfaceChange[] = [];
    const batch = new CategoryUpdateBatch(async (change) => void bumps.push(change));
    batch.collect('a');
    batch.collect(null);
    await batch.markCollected();
    expect(bumps).toEqual([{ kind: 'all' }]);
  });

  it('of two commits at once, the second answers only when its change is marked', async () => {
    const log: string[] = [];
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const batch = new CategoryUpdateBatch(async (change) => {
      await held;
      log.push(`marked ${change.kind === 'category_tree' ? change.categoryIds.join(',') : change.kind}`);
    });
    // Both commits' events are collected before the first signal is handled, so its pass takes both.
    batch.collect('a');
    batch.collect('b');
    const first = batch.markCollected().then(() => log.push('first answered'));
    const second = batch.markCollected().then(() => log.push('second answered'));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(log).toEqual([]);
    release();
    await Promise.all([first, second]);
    expect(log).toEqual(['marked a,b', 'first answered', 'second answered']);
  });

  it('a pass that fails leaves the next one working', async () => {
    let fail = true;
    const bumps: SurfaceChange[] = [];
    const batch = new CategoryUpdateBatch(async (change) => {
      if (fail) throw new Error('no container');
      bumps.push(change);
    });
    batch.collect('a');
    await expect(batch.markCollected()).rejects.toThrow('no container');
    fail = false;
    batch.collect('b');
    await batch.markCollected();
    expect(bumps).toEqual([{ kind: 'category_tree', categoryIds: ['b'] }]);
  });
});
