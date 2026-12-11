import { describe, expect, it, vi } from 'vitest';
import {
  LAST_ERROR_EXPIRED_WHERE,
  QuoteLedSweepProbe,
  RECONCILE_DUE_AFTER_SECONDS,
  RECONCILE_NEVER_WHERE,
  RECONCILE_STALE_WHERE,
  RETRY_DUE_WHERE,
} from './quote-led-sweep-probe.js';

/**
 * `specs/209-quote-led-crm/` — the one bit quote-led mode's sweep asks before a tick (issue #120).
 * Its row sources are the passes' own predicates; with the mode off only the retry (which
 * abandons) and the retention purge can be work.
 */
function probe(mode: boolean) {
  const execute = vi.fn(async (_sql: string, _params?: unknown[]) => [{ has_work: false }]);
  const service = new QuoteLedSweepProbe({ emFactory: () => ({ execute }) as never, settings: { get: async () => mode } as never });
  return { service, execute };
}

describe('QuoteLedSweepProbe', () => {
  it('asks one statement over the retry, retention, seed and reconcile rows while the mode is on', async () => {
    const { service, execute } = probe(true);
    expect(await service.hasWork()).toBe(false);
    expect(execute).toHaveBeenCalledTimes(1);
    const [sql, params] = execute.mock.calls[0]!;
    expect(sql).toContain(RETRY_DUE_WHERE);
    expect(sql).toContain(LAST_ERROR_EXPIRED_WHERE);
    expect(sql).toContain(RECONCILE_NEVER_WHERE);
    expect(sql).toContain(RECONCILE_STALE_WHERE);
    expect(sql).toMatch(/not exists \(select 1 from "crm_seed_marks"/);
    expect(params).toEqual(['quote_led_defaults']);
  });

  it('with the mode off asks only the retry and the retention rows', async () => {
    const { service, execute } = probe(false);
    await service.hasWork();
    const [sql] = execute.mock.calls[0]!;
    expect(sql).toContain(RETRY_DUE_WHERE);
    expect(sql).toContain(LAST_ERROR_EXPIRED_WHERE);
    expect(sql).not.toContain('crm_seed_marks');
    expect(sql).not.toContain('reconciled_at');
  });

  it('a pair is due for comparison when never compared, or after it rested an hour — two branches, no `or`', () => {
    expect(RECONCILE_DUE_AFTER_SECONDS).toBe(3600);
    expect(RECONCILE_NEVER_WHERE).toContain('"reconciled_at" is null');
    expect(RECONCILE_STALE_WHERE).toContain(`"reconciled_at" < now() - interval '${RECONCILE_DUE_AFTER_SECONDS} seconds'`);
    for (const where of [RECONCILE_NEVER_WHERE, RECONCILE_STALE_WHERE]) {
      expect(where).toContain(`"state" = 'created'`);
      expect(where).not.toMatch(/\bor\b/);
    }
  });
});
