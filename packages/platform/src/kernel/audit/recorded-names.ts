import { isDeepStrictEqual } from 'node:util';
import type { RecordHistoryStates } from './record-history.js';

type State = Readonly<Record<string, unknown>>;

function asState(value: unknown): State | null {
  return value === null || typeof value !== 'object' || Array.isArray(value) ? null : (value as State);
}

function names(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];
}

function differing(before: State, after: State, keys: Iterable<string>): string[] {
  return [...keys].filter((key) => !isDeepStrictEqual(before[key] ?? null, after[key] ?? null));
}

/**
 * What a record's history serves of an entry itself: that it happened, the keys in `servedKeys`,
 * and the **names** of what changed — never another value, whatever the entry holds. For
 * `readRecordHistory`'s `recorded`.
 *
 * For a record whose entries are written by many Commands, other modules' among them, and hold ids
 * and codes meant for the audit log, behind `audit_log:read`; a reader of the history holds only the
 * page's own permission. And an entry from before names-only recording (#470) holds the values: both
 * sides are compared here, and only the names of what differs among `namedFields` and the custom
 * fields go on.
 */
export function recordedNamesOnly(options: {
  readonly servedKeys: ReadonlySet<string>;
  readonly namedFields: readonly string[];
}): (entry: RecordHistoryStates) => RecordHistoryStates {
  const served = (state: State | null): State | null =>
    state === null ? null : Object.fromEntries(Object.entries(state).filter(([key]) => options.servedKeys.has(key)));
  return (entry) => {
    const before = asState(entry.before);
    const after = asState(entry.after);
    const fields = new Set(names(after?.['changedFields']));
    const customFields = new Set(names(after?.['changedCustomFields']));
    if (before !== null && after !== null) {
      for (const name of differing(before, after, options.namedFields)) fields.add(name);
      const was = asState(before['customFieldValues']) ?? {};
      const is = asState(after['customFieldValues']) ?? {};
      for (const key of differing(was, is, new Set([...Object.keys(was), ...Object.keys(is)]))) customFields.add(key);
    }
    const shown = served(after);
    return {
      before: served(before),
      after:
        shown === null
          ? null
          : {
              ...shown,
              ...(fields.size > 0 ? { changedFields: [...fields].sort() } : {}),
              ...(customFields.size > 0 ? { changedCustomFields: [...customFields].sort() } : {}),
            },
    };
  };
}
