import { describe, expect, it } from 'vitest';
import { aggregateCommandSourceSchema } from '@endora-commerce/contracts';
import { callerSourceOfHookModule } from './hook-caller-source.js';

/**
 * Issue #2672, PR #2717 review — the `assign` a hook calls inside the buyer's
 * submission records the hook's module id as the entry's `callerSource`. The
 * Command Bus refuses a code outside `aggregateCommandSourceSchema` with 422,
 * which would roll the buyer's submission back, while a module id may start
 * with `_` and has no length limit. The id is mapped to a code the bus admits.
 */
describe('callerSourceOfHookModule', () => {
  it('passes a module id that is already a valid code through unchanged', () => {
    for (const id of ['acme_routing', 'crm', 'erp.sync', 'a', 'x'.repeat(64)]) {
      expect(callerSourceOfHookModule(id)).toBe(id);
    }
  });

  it('strips leading characters until the code starts with a letter', () => {
    expect(callerSourceOfHookModule('_internal_hooks')).toBe('internal_hooks');
    expect(callerSourceOfHookModule('__9_lifecycle')).toBe('lifecycle');
  });

  it('truncates an over-long id to 64 characters', () => {
    const id = `acme_${'routing_'.repeat(20)}`;
    const code = callerSourceOfHookModule(id);
    expect(code).toHaveLength(64);
    expect(code).toBe(id.slice(0, 64));
  });

  it('lowercases the id and replaces every character outside [a-z0-9_.-] with `_`', () => {
    expect(callerSourceOfHookModule('Acme Routing/v2')).toBe('acme_routing_v2');
    expect(callerSourceOfHookModule('acme:routing+eu')).toBe('acme_routing_eu');
  });

  it('falls back to `module` when nothing is left', () => {
    expect(callerSourceOfHookModule('_')).toBe('module');
    expect(callerSourceOfHookModule('___123')).toBe('module');
    expect(callerSourceOfHookModule('')).toBe('module');
  });

  it('always yields a code the Command Bus admits', () => {
    for (const id of ['_internal_hooks', `_${'Z'.repeat(100)}`, '9lives', 'Ünïcødé module', '', '_', 'ok-id.v1']) {
      expect(aggregateCommandSourceSchema.safeParse(callerSourceOfHookModule(id)).success, id).toBe(true);
    }
  });
});
