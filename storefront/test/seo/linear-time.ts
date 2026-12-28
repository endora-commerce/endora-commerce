/**
 * Whether a function's cost grows no faster than its input, for the tests of `llms.txt` and
 * `robots.txt` beside this file. `growthRatio` times one input of `length` against `GROWTH` inputs
 * `GROWTH` times shorter: linear code does the same work on both sides, so the ratio is about 1,
 * and a quadratic path makes it grow with `GROWTH`. It measures the process's CPU time, warms both
 * sides up and keeps the fastest of several turns, so a busy machine does not change the answer.
 *
 * It lives here, and not in a shared package, because `endora new storefront` copies these tests
 * into a shop's own repository, where nothing exists beside `storefront/`. The code below is the
 * same as in the platform's `linear-time.cases.ts`; a test there compares the two.
 */

/** How much longer the large input is than each small one. */
export const GROWTH = 64;

/**
 * The ratio a linear cost stays under. Measured for #250 on 2026-11-08 under
 * load (40 cold runs, half pinned to one core shared with three busy processes,
 * half beside 32 busy processes at load ~55): 0.36-1.41 for a linear function,
 * 9.48-19.65 with the #612 quadratic planted in its place — about 2.5 times
 * clear of each.
 */
export const LINEAR_BOUND = 4;

/** Timings per side, after the warm-up; the fastest is the one compared. */
const SAMPLES = 15;
/** Untimed rounds per side before the first kept sample. */
const WARM_UP = 3;

/**
 * The CPU time this process has spent, in milliseconds — not the wall clock.
 * The process's own CPU time does not advance while it is not scheduled, so
 * what it measures is the work.
 *
 * Every importer runs under Node, while several are type-checked in programs
 * that carry no Node types (this package's, an admin bundle's), so the one
 * call needed is declared here rather than pulling `@types/node` into them.
 */
function cpuNow(): number {
  const { process } = globalThis as unknown as {
    readonly process: { cpuUsage(): { readonly user: number; readonly system: number } };
  };
  const used = process.cpuUsage();
  return (used.user + used.system) / 1000;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * The CPU time `run` takes on an input of `length`, over the time it takes on
 * {@link GROWTH} inputs of `length / GROWTH`. `input` builds a fresh input of
 * about the length it is given; it is called outside the timed region.
 *
 * `run` may be synchronous or return a promise; a promise is awaited inside the
 * timed region, and a plain value is not, so a synchronous function pays no
 * per-call scheduling cost.
 */
export async function growthRatio<T>(
  run: (input: T) => unknown,
  input: (length: number) => T,
  length: number,
): Promise<number> {
  const timed = async (batch: readonly T[]): Promise<number> => {
    const start = cpuNow();
    for (const value of batch) {
      const result = run(value);
      if (isThenable(result)) await result;
    }
    return cpuNow() - start;
  };
  const one = (): T[] => [input(length)];
  const many = (): T[] => Array.from({ length: GROWTH }, () => input(Math.ceil(length / GROWTH)));
  for (let round = 0; round < WARM_UP; round += 1) {
    await timed(one());
    await timed(many());
  }
  let fastestOne = Number.POSITIVE_INFINITY;
  let fastestMany = Number.POSITIVE_INFINITY;
  for (let sample = 0; sample < SAMPLES; sample += 1) {
    const longer = one();
    const shorter = many();
    fastestOne = Math.min(fastestOne, await timed(longer));
    fastestMany = Math.min(fastestMany, await timed(shorter));
  }
  return fastestOne / fastestMany;
}
