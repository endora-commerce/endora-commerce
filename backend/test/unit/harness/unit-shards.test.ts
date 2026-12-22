import { existsSync, globSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import type { TestSpecification } from 'vitest/node';

import unitConfig from '../../../vitest.unit.config.js';
import { HEAVY_UNIT_TESTS, UnitShardSequencer } from '../../unit-shards.js';

/**
 * CI runs the fast unit suite in shards (`quality.yml`). A file that no shard
 * takes would run nowhere and nothing would be red, so the division itself is
 * held here, over the files the suite really has.
 */
const BACKEND = fileURLToPath(new URL('../../../', import.meta.url)).replace(/[\\/]$/, '');
const FILES = globSync(['test/unit/**/*.test.ts', 'src/**/*.test.ts'], { cwd: BACKEND })
  .map((file) => file.split(sep).join('/'))
  .sort();

async function shardOf(files: readonly string[], index: number, count: number): Promise<string[]> {
  const config = { root: BACKEND, shard: { index, count } };
  const sequencer = new UnitShardSequencer({ config } as never);
  const specifications = files.map(
    (file) => ({ moduleId: join(BACKEND, file), project: { name: 'backend-unit', config } }) as unknown as TestSpecification,
  );
  return (await sequencer.shard(specifications)).map((file) => file.moduleId.slice(BACKEND.length + 1).split(sep).join('/'));
}
const divide = (files: readonly string[], count: number): Promise<string[][]> =>
  Promise.all(Array.from({ length: count }, (_, at) => shardOf(files, at + 1, count)));

describe('the shards of the fast unit run', () => {
  it('are divided by this sequencer', () => {
    expect(unitConfig.test?.sequence?.sequencer).toBe(UnitShardSequencer);
  });

  it('together hold every file, each exactly once', async () => {
    expect(FILES.length).toBeGreaterThan(400);
    for (const count of [1, 2, 3, 5]) {
      const shards = await divide(FILES, count);
      expect(shards.flat().sort(), `${count} shards`).toEqual(FILES);
    }
  });

  it('keep the two heavy files apart, and stay within one file of equal otherwise', async () => {
    for (const file of HEAVY_UNIT_TESTS) expect(existsSync(join(BACKEND, file)), file).toBe(true);
    const shards = await divide(FILES, 2);
    expect(shards.map((files) => files.filter((file) => HEAVY_UNIT_TESTS.includes(file)))).toEqual(
      HEAVY_UNIT_TESTS.map((file) => [file]),
    );
    expect(Math.abs(shards[0]!.length - shards[1]!.length)).toBeLessThanOrEqual(1);
  });

  it('lose nothing when the run is narrowed to a few files', async () => {
    for (const files of [[HEAVY_UNIT_TESTS[1]!], [HEAVY_UNIT_TESTS[0]!, FILES[0]!], [FILES[0]!]]) {
      expect((await divide(files, 2)).flat().sort()).toEqual([...files].sort());
    }
  });
});
