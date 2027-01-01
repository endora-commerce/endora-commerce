import { describe, expect, it } from 'vitest';
import type { Command } from './command.js';
import { assertCallerSource, withCallerOptions } from './caller-options.js';
import { HttpError } from '../http/error-envelope.js';

/**
 * Issues #2672 and #1961 — the one helper every aggregate port applies to the
 * Command it runs. It is pure: it names the caller on the Command
 * (`callerSource`, recorded by the bus in its own column) and hands over the
 * extension input, and it never wraps `run`, so the after-state is the
 * Command's own.
 */
describe('withCallerOptions', () => {
  const removal: Command<undefined> = {
    action: 'thing.link_remove',
    objectType: 'thing',
    objectId: 't-1',
    run: async () => ({ result: undefined, before: { linkId: 'l-1' }, after: null }),
  };

  it('names the caller on the Command and leaves run as it is', () => {
    const wrapped = withCallerOptions(removal, { source: 'erp' });

    expect(wrapped).toEqual({ ...removal, callerSource: 'erp' });
    expect(wrapped.run).toBe(removal.run);
    expect(wrapped).not.toBe(removal);
  });

  it('keeps a removal’s null after-state null', async () => {
    const outcome = await withCallerOptions(removal, { source: 'erp' }).run({} as never);

    expect(outcome).toEqual({ result: undefined, before: { linkId: 'l-1' }, after: null });
  });

  it('keeps a record field named `source` as the Command wrote it', async () => {
    const create: Command<undefined> = {
      ...removal,
      action: 'thing.create',
      run: async () => ({ result: undefined, after: { number: 'T-1', source: 'manual' } }),
    };

    const outcome = await withCallerOptions(create, { source: 'erp' }).run({} as never);

    expect(outcome.after).toEqual({ number: 'T-1', source: 'manual' });
  });

  it('hands over the extension input', () => {
    const extensions = { acme_erp: { code: 'A-1' } };

    expect(withCallerOptions(removal, { extensions })).toEqual({ ...removal, extensions });
  });

  it('does not mutate the Command it is given', () => {
    withCallerOptions(removal, { source: 'erp', extensions: { acme_erp: {} } });

    expect(removal).not.toHaveProperty('callerSource');
    expect(removal).not.toHaveProperty('extensions');
  });

  it('returns the Command itself when the caller gives neither source nor extensions', () => {
    expect(withCallerOptions(removal, {})).toBe(removal);
  });
});

describe('assertCallerSource', () => {
  it('accepts a lower-case code and an absent source', () => {
    expect(() => assertCallerSource({ source: 'erp.sync-1' })).not.toThrow();
    expect(() => assertCallerSource({})).not.toThrow();
  });

  it('refuses a code outside the aggregate source shape with 422 VALIDATION_FAILED', () => {
    const err = (() => {
      try {
        assertCallerSource({ source: 'ERP Sync' });
      } catch (e) {
        return e;
      }
      return undefined;
    })();

    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
  });
});
