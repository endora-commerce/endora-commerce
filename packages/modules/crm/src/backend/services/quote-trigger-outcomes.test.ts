import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { quoteTriggerOutcomeCommand, type QuoteTriggerOutcomeRow } from './quote-trigger-outcomes.js';

/**
 * `specs/209-quote-led-crm/` T062 — a quote trigger that moved nothing is in the Opportunity's
 * history only when an operator can act on it: a refused move (`skipped`, with the refusal's
 * code) or an Opportunity already closed (`ignored_closed`). `unmapped` is not shown, and a row
 * that was not written (already settled) records nothing.
 */

const OPP = '00000000-0000-4000-8000-0000000000b1';
const QUOTE = '00000000-0000-4000-8000-0000000000a1';

function emInserting(inserted: boolean): EntityManager {
  return { execute: async () => (inserted ? [{ id: 'row' }] : []) } as unknown as EntityManager;
}

async function run(row: Partial<QuoteTriggerOutcomeRow> & Pick<QuoteTriggerOutcomeRow, 'outcome'>, inserted = true) {
  const command = quoteTriggerOutcomeCommand({
    opportunityId: OPP,
    quoteRequestId: QUOTE,
    triggerCode: 'accepted',
    targetStatusCode: 'won',
    ...row,
  });
  const outcome = await command.run({ em: emInserting(inserted) } as never);
  return outcome;
}

describe('crm.quote_trigger.outcome — what the history is told', () => {
  it('audits a refused move with the trigger, the quote, the stage it aimed at and the refusal', async () => {
    const outcome = await run({ outcome: 'skipped', detail: 'CRM_INVALID_TRANSITION' });
    expect(outcome.skipAudit).toBeUndefined();
    expect(outcome.after).toEqual({
      triggerOutcome: 'skipped',
      triggerCode: 'accepted',
      triggerQuoteRequestId: QUOTE,
      triggerTargetStatus: 'won',
      triggerRefusal: 'CRM_INVALID_TRANSITION',
    });
  });

  it('audits a trigger that found the Opportunity closed', async () => {
    const outcome = await run({ outcome: 'ignored_closed', targetStatusCode: null });
    expect(outcome.after).toMatchObject({ triggerOutcome: 'ignored_closed', triggerRefusal: null });
  });

  it('records nothing for an unmapped trigger, an applied one, or a row already settled', async () => {
    expect((await run({ outcome: 'unmapped', targetStatusCode: null })).skipAudit).toBe(true);
    expect((await run({ outcome: 'applied' })).skipAudit).toBe(true);
    expect((await run({ outcome: 'ignored_closed' }, false)).skipAudit).toBe(true);
  });
});
