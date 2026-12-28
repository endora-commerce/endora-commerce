import { describe, expect, it } from 'vitest';
import { recordedNamesOnly } from './recorded-names.js';

/** What a record's history serves of an entry itself (issues #1031, #3627). */
const recorded = recordedNamesOnly({ servedKeys: new Set(['status']), namedFields: ['name', 'email'] });

describe('recordedNamesOnly', () => {
  it('serves the listed keys and the names the entry carries, and nothing else', () => {
    expect(
      recorded({
        before: { status: 'active', roleId: 'r1' },
        after: { status: 'blocked', roleId: 'r2', reason: 'secret', changedFields: ['name'], changedCustomFields: ['tier'] },
      }),
    ).toEqual({ before: { status: 'active' }, after: { status: 'blocked', changedFields: ['name'], changedCustomFields: ['tier'] } });
  });

  it('names what differs in an entry that holds the values, and serves none of them', () => {
    const served = recorded({
      before: { name: 'Jan', email: 'a@example.test', customFieldValues: { tier: 'gold', kept: 1 } },
      after: { name: 'Janina', email: 'a@example.test', customFieldValues: { kept: 1, added: 'x' } },
    });
    expect(served).toEqual({ before: {}, after: { changedFields: ['name'], changedCustomFields: ['added', 'tier'] } });
  });

  it('passes on an entry without states, and one that is not an object', () => {
    expect(recorded({ before: null, after: null })).toEqual({ before: null, after: null });
    expect(recorded({ before: 'x', after: ['y'] })).toEqual({ before: null, after: null });
  });
});
