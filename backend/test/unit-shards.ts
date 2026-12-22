import { relative, sep } from 'node:path';

import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * How `vitest --shard` divides the fast unit run (`vitest.unit.config.ts`).
 *
 * Vitest orders the files by a hash of their path and cuts the list into equal
 * counts. Two files here spawn a check per case and are together more than half
 * of the run's test time, and the hash puts both on one shard: 1486 s of test
 * time against 468 s (issue #2849). So these are dealt out first, one to each
 * shard in turn, and vitest divides the rest as it always does.
 *
 * Every file still belongs to exactly one shard, whatever the shard count.
 */
export const HEAVY_UNIT_TESTS: readonly string[] = [
  'test/unit/scripts/moved-module-tree.test.ts',
  'test/unit/scripts/check-read-size.test.ts',
];

export class UnitShardSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (shard === undefined) return files;
    const heavyRank = (file: TestSpecification): number =>
      HEAVY_UNIT_TESTS.indexOf(relative(root, file.moduleId).split(sep).join('/'));
    const mine = files.filter((file) => {
      const rank = heavyRank(file);
      return rank !== -1 && rank % shard.count === shard.index - 1;
    });
    return [...mine, ...(await super.shard(files.filter((file) => heavyRank(file) === -1)))];
  }
}
