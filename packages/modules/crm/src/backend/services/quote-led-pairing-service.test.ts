import { describe, expect, it, vi } from 'vitest';
import type { Command } from '@endora-commerce/platform/commands';
import {
  PAIRING_ERROR_MAX,
  PAIRING_MAX_ATTEMPTS,
  QuoteLedPairingService,
  pairingBackoffMs,
  pairingErrorColumns,
  pairingExhausted,
} from './quote-led-pairing-service.js';

/**
 * `specs/209-quote-led-crm/` T022 (research R-03) — the pairing row's writes, over a fake
 * Command bus whose `em.execute` answers from a script and records every statement.
 */
const QUOTE = { id: '11111111-1111-4111-8111-111111111111', businessId: 'QR-1', organizationId: '22222222-2222-4222-8222-222222222222' };
const NOW = new Date('2026-12-08T12:00:00Z');

function fakeBus(answers: unknown[][]) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const audits: unknown[] = [];
  const em = {
    execute: vi.fn(async (sql: string, params: unknown[]) => {
      statements.push({ sql, params });
      return answers.shift() ?? [];
    }),
  };
  const bus = {
    run: async <T>(command: Command<T>): Promise<T> => {
      const out = (await command.run({ em, actor: { actorAdminUserId: null } } as never)) as {
        result: T;
        skipAudit?: boolean;
        after?: unknown;
      };
      if (!out.skipAudit) audits.push({ action: command.action, after: out.after });
      return out.result;
    },
  };
  return { bus, statements, audits };
}

function service(answers: unknown[][]) {
  const fake = fakeBus(answers);
  const error = vi.fn();
  return { ...fake, error, pairing: new QuoteLedPairingService({ commandBus: fake.bus, error, now: () => NOW }) };
}

describe('quote-led pairing — pure rules', () => {
  it('backs off 30 s doubling, capped at an hour', () => {
    expect([1, 2, 3, 4, 7, 8, 20].map(pairingBackoffMs)).toEqual([
      30_000, 60_000, 120_000, 240_000, 1_920_000, 3_600_000, 3_600_000,
    ]);
  });

  it('gives up after ten attempts or a day of failing', () => {
    expect(pairingExhausted(PAIRING_MAX_ATTEMPTS - 1, NOW, NOW)).toBe(false);
    expect(pairingExhausted(PAIRING_MAX_ATTEMPTS, NOW, NOW)).toBe(true);
    expect(pairingExhausted(2, new Date(NOW.getTime() - 24 * 3_600_000), NOW)).toBe(true);
    expect(pairingExhausted(2, new Date(NOW.getTime() - 23 * 3_600_000), NOW)).toBe(false);
  });

  it('keeps the code and a capped message of what was thrown', () => {
    const error = Object.assign(new Error('x'.repeat(5000)), { code: 'CRM_SOMETHING' });
    const columns = pairingErrorColumns(error);
    expect(columns.code).toBe('CRM_SOMETHING');
    expect(columns.message).toHaveLength(PAIRING_ERROR_MAX);
    expect(pairingErrorColumns('plain')).toEqual({ code: null, message: 'plain' });
  });
});

describe('quote-led pairing — claim', () => {
  it('claims once: the insert is idempotent on the quote and a second claim writes nothing', async () => {
    const first = service([[{ id: 'row' }]]);
    expect(await first.pairing.claim(QUOTE)).toBe('claimed');
    expect(first.statements[0]?.sql).toMatch(/on conflict \("quote_request_id"\) do nothing/);
    expect(first.statements[0]?.sql).toMatch(/'pending'/);
    expect(first.audits).toEqual([{ action: 'crm.quote_opportunity.claim', after: expect.objectContaining({ state: 'pending' }) }]);

    const again = service([[]]);
    expect(await again.pairing.claim(QUOTE)).toBe('exists');
    expect(again.audits).toEqual([]);
  });
});

describe('quote-led pairing — a failed create', () => {
  it('records the failure with the full error in the log and schedules the next attempt', async () => {
    const run = service([[{ attempts: 0, first_failed_at: null, state: 'pending' }], []]);
    const thrown = Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
    expect(await run.pairing.recordFailure(QUOTE.id, thrown)).toEqual({ state: 'failed', attempts: 1 });
    const update = run.statements[1]!;
    expect(update.params.slice(0, 4)).toEqual(['failed', null, 1, 'ECONNRESET']);
    expect(update.params[4]).toContain('connection reset');
    expect(update.params[6]).toEqual(new Date(NOW.getTime() + 30_000));
    // The whole error object, not a summary of it.
    expect(run.error).toHaveBeenCalledWith(expect.objectContaining({ quoteRequestId: QUOTE.id, err: thrown }), expect.any(String));
  });

  it('schedules the next attempt no earlier than a floor the caller sets (a timed-out create)', async () => {
    const run = service([[{ attempts: 1, first_failed_at: null, state: 'pending' }], []]);
    expect(
      await run.pairing.recordFailure(QUOTE.id, new Error('timeout'), { attemptCounted: true, minBackoffMs: 120_000 }),
    ).toEqual({ state: 'failed', attempts: 1 });
    expect(run.statements[1]!.params[6]).toEqual(new Date(NOW.getTime() + 120_000));
  });

  it('keeps the longer backoff when it exceeds the floor', async () => {
    const run = service([[{ attempts: 5, first_failed_at: NOW, state: 'failed' }], []]);
    await run.pairing.recordFailure(QUOTE.id, new Error('timeout'), { attemptCounted: true, minBackoffMs: 120_000 });
    expect(run.statements[1]!.params[6]).toEqual(new Date(NOW.getTime() + pairingBackoffMs(5)));
  });

  it('abandons the row at the tenth attempt', async () => {
    const run = service([[{ attempts: PAIRING_MAX_ATTEMPTS - 1, first_failed_at: NOW, state: 'failed' }], []]);
    expect(await run.pairing.recordFailure(QUOTE.id, new Error('again'))).toEqual({
      state: 'abandoned',
      attempts: PAIRING_MAX_ATTEMPTS,
    });
    expect(run.statements[1]!.params.slice(0, 2)).toEqual(['abandoned', 'attempts_exhausted']);
    expect(run.statements[1]!.params[6]).toBeNull();
  });

  it('abandons the row a day after its first failure', async () => {
    const run = service([[{ attempts: 3, first_failed_at: new Date(NOW.getTime() - 25 * 3_600_000), state: 'failed' }], []]);
    expect((await run.pairing.recordFailure(QUOTE.id, new Error('again')))?.state).toBe('abandoned');
  });

  it('leaves a row that is no longer pending or failed alone', async () => {
    const run = service([[{ attempts: 0, first_failed_at: null, state: 'created' }]]);
    expect(await run.pairing.recordFailure(QUOTE.id, new Error('late'))).toBeNull();
    expect(run.statements).toHaveLength(1);
    expect(run.audits).toEqual([]);
    expect(run.error).toHaveBeenCalledTimes(1);
    // Its own line, the error in full: not the "the sweep retries it" a reader would act on.
    const late = run.error.mock.calls[0] as unknown as [Record<string, unknown>, string];
    expect(late[0]).toEqual({ quoteRequestId: QUOTE.id, err: expect.objectContaining({ message: 'late' }) });
    expect(late[1]).toMatch(/no longer pending or failed; nothing was recorded/);
  });
});

describe('quote-led pairing — settled without an Opportunity', () => {
  it('abandons with mode_off, never overwriting a created row', async () => {
    const run = service([[{ id: 'row' }]]);
    expect(await run.pairing.settle(QUOTE, 'abandoned', 'mode_off')).toBe(true);
    expect(run.statements[0]!.sql).toMatch(/where "crm_quote_opportunities"\."state" in \('pending', 'failed'\)/);
    expect(run.statements[0]!.params.slice(3)).toEqual(['abandoned', 'mode_off']);

    const created = service([[]]);
    expect(await created.pairing.settle(QUOTE, 'skipped', 'no_currency')).toBe(false);
  });
});
