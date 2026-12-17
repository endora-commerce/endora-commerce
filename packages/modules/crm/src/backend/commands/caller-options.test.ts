import { describe, expect, it } from 'vitest';
import type { Command } from '@endora-commerce/platform/commands';
import { withCallerOptions } from './caller-options.js';

/**
 * Issue #1989 — pins what a port caller's `source` does to an outcome. A
 * removal's `null` after-state becomes `{ source }` (a write note, never a
 * field of the removed record: `specs/conventions/audit-state.md` §8), so a
 * reader tells a removal by its action, not by a `null` after-state. A Command
 * that answers `skipAudit` records nothing, `source` included.
 */
describe('withCallerOptions', () => {
  const run = (outcome: Awaited<ReturnType<Command<undefined>['run']>>) =>
    withCallerOptions<undefined>(
      { action: 'crm.opportunity.link_remove', objectType: 'crm_opportunity', objectId: 'o-1', run: async () => outcome },
      { source: 'erp' },
    ).run({} as never);

  it('turns a removal’s null after-state into the caller’s source alone', async () => {
    await expect(run({ result: undefined, before: { linkId: 'l-1' }, after: null })).resolves.toEqual({
      result: undefined,
      before: { linkId: 'l-1' },
      after: { source: 'erp' },
    });
  });

  it('adds the source beside an after-state that has fields', async () => {
    await expect(run({ result: undefined, after: { linkId: 'l-1' } })).resolves.toEqual({
      result: undefined,
      after: { linkId: 'l-1', source: 'erp' },
    });
  });

  it('leaves an outcome that answers skipAudit as it is', async () => {
    const outcome = { result: undefined, skipAudit: true as const };
    await expect(run(outcome)).resolves.toBe(outcome);
  });

  it('returns the Command itself when the caller gives neither source nor extensions', () => {
    const command: Command<undefined> = {
      action: 'crm.opportunity.link_remove',
      objectType: 'crm_opportunity',
      objectId: 'o-1',
      run: async () => ({ result: undefined }),
    };
    expect(withCallerOptions(command, {})).toBe(command);
  });
});
