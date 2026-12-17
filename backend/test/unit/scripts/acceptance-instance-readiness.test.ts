/**
 * When a boot of the created instance counts as answered (issue #2343).
 *
 * `bootOnce` used to take the first answer `/api/v1/_health` gave on the boot's port as the
 * boot being up. An answer is not an answer from the process the boot started: a server an
 * earlier boot left behind on the same port answered A21's run with health 200 and its own
 * tree's 404 for the route the scaffolded module registers — the module the earlier tree never
 * had. The wait now asks for the condition itself: the process that answered started after this
 * boot spawned its own (`uptimeSeconds` is the answering process' age), and the process this
 * boot started is still running.
 *
 * The clock and the sleep are injected, so every case below is decided by the arithmetic and
 * not by how fast the machine running it is.
 */

import { describe, expect, it } from 'vitest';

import {
  answeredBy,
  describeUnready,
  waitForThisBoot,
  type HealthAnswer,
} from '../../../scripts/acceptance/instance-readiness.js';

/** A virtual clock that only the wait's own sleeps move. */
function clock(start = 1_000_000): { now: () => number; sleep: (ms: number) => Promise<void> } {
  let current = start;
  return {
    now: () => current,
    sleep: async (ms: number) => {
      current += ms;
    },
  };
}

const health = (uptimeSeconds: unknown, status = 200): HealthAnswer => ({
  status,
  body: { status: 'ok', uptimeSeconds },
});

describe('answeredBy — whose process answered the health probe', () => {
  it('is this boot when the answering process is no older than the boot', () => {
    expect(answeredBy(health(3), 10_000, 13_200)).toBe('this-boot');
    // `uptimeSeconds` is rounded, so half a second over the boot's age is still this boot.
    expect(answeredBy(health(4), 10_000, 13_600)).toBe('this-boot');
  });

  it('is another process when the answering one is older than the boot', () => {
    expect(answeredBy(health(95), 10_000, 13_000)).toEqual({ uptimeSeconds: 95, bootAgeSeconds: 3 });
  });

  it('cannot tell when the health body carries no age', () => {
    expect(answeredBy({ status: 200, body: 'ok' }, 10_000, 13_000)).toBe('unidentified');
    expect(answeredBy(health('soon'), 10_000, 13_000)).toBe('unidentified');
  });
});

describe('waitForThisBoot — the readiness wait', () => {
  it('does not take an older server still on the port for the boot it is waiting for', async () => {
    // The shape of the failing run: health answers at once, from a process that has been up for
    // minutes. The previous wait returned here, and A21 then asked that process for a route its
    // tree never had.
    const time = clock();
    const spawnedAt = time.now();
    const outcome = await waitForThisBoot({
      health: async () => health(600),
      exitCode: () => null,
      spawnedAt,
      timeoutMs: 10_000,
      intervalMs: 1_000,
      ...time,
    });
    expect(outcome.kind).toBe('timeout');
    expect(outcome.kind === 'timeout' ? outcome.foreign : null).toMatchObject({ uptimeSeconds: 600 });
    const said = describeUnready(outcome, 4321);
    expect(said).toContain('server not restarted');
    expect(said).toContain('4321');
  });

  it('is ready once the process this boot started answers, after an older one did', async () => {
    const time = clock();
    const spawnedAt = time.now();
    const answers = [health(600), health(600), health(2)];
    const outcome = await waitForThisBoot({
      health: async () => answers.shift() ?? health(3),
      exitCode: () => null,
      spawnedAt,
      timeoutMs: 10_000,
      intervalMs: 1_000,
      ...time,
    });
    expect(outcome).toMatchObject({ kind: 'ready', health: { status: 200 } });
  });

  it('is ready on a degraded health answer from this boot — the status is A4\'s finding, not the wait\'s', async () => {
    const time = clock();
    const outcome = await waitForThisBoot({
      health: async () => health(0, 503),
      exitCode: () => null,
      spawnedAt: time.now(),
      timeoutMs: 10_000,
      intervalMs: 1_000,
      ...time,
    });
    expect(outcome).toMatchObject({ kind: 'ready', health: { status: 503 } });
  });

  it('reports the started process exiting, and what held the port while it did', async () => {
    const time = clock();
    const spawnedAt = time.now();
    let polls = 0;
    const outcome = await waitForThisBoot({
      health: async () => {
        polls += 1;
        return health(900);
      },
      exitCode: () => (polls >= 2 ? 1 : null),
      spawnedAt,
      timeoutMs: 10_000,
      intervalMs: 1_000,
      ...time,
    });
    expect(outcome).toMatchObject({ kind: 'exited', code: 1, foreign: { uptimeSeconds: 900 } });
    expect(describeUnready(outcome, 4321)).toContain('server not restarted');
  });

  it('times out, bounded, when nothing answers at all', async () => {
    const time = clock();
    const spawnedAt = time.now();
    const outcome = await waitForThisBoot({
      health: async () => null,
      exitCode: () => null,
      spawnedAt,
      timeoutMs: 5_000,
      intervalMs: 1_000,
      ...time,
    });
    expect(outcome).toMatchObject({ kind: 'timeout', foreign: null, unidentified: false });
    expect(time.now() - spawnedAt).toBeLessThanOrEqual(6_000);
    expect(describeUnready(outcome, 4321)).toContain('nothing answered');
  });

  it('times out rather than guessing when the answer cannot be attributed', async () => {
    const time = clock();
    const outcome = await waitForThisBoot({
      health: async () => ({ status: 200, body: 'ok' }),
      exitCode: () => null,
      spawnedAt: time.now(),
      timeoutMs: 3_000,
      intervalMs: 1_000,
      ...time,
    });
    expect(outcome).toMatchObject({ kind: 'timeout', unidentified: true });
    expect(describeUnready(outcome, 4321)).toContain('uptimeSeconds');
  });
});
