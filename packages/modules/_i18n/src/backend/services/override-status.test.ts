import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { baseHashOf, deriveOverrideStatus, keyReferenceOf, OverrideStatusDeriver, type StatusSubject } from './override-status.js';

/**
 * Spec 206, T015 (FR-040, FR-041, FR-042, research R6) — the stale-override
 * report, as a pure function.
 *
 * Each override row records `base_hash`: the sha256 of the text it inherits at
 * its scope when it was saved (the docs-pin model of issue #671 — a hash, never
 * a copy). After anything that can move that text, the status is re-derived:
 *
 *   current       the base hash still matches                         applied
 *   base_changed  the inherited text moved, placeholders/tags/shape    applied, "needs review"
 *                 still compatible with the new default
 *   incompatible  a placeholder the new default does not offer, a tag   not applied
 *                 set that differs, or message ↔ plural group changed
 *   orphaned      the key is gone, its module is not installed, or     not applied, kept
 *                 the override's sales channel no longer exists
 *
 * "The new default" is the key's **reference**: its shipped defaults, the
 * placeholder set being the union over the shipped languages (FR-030), plus
 * `count` for a plural group.
 */

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

describe('baseHashOf — what an override fingerprints (R6)', () => {
  it('is the sha256 hex of a message text', () => {
    expect(baseHashOf('Save')).toBe(sha256('Save'));
  });

  it('is the sha256 of the canonical JSON of a plural group: forms sorted by category', () => {
    const forms = { other: '{count} items', one: '{count} item' };
    expect(baseHashOf(forms)).toBe(sha256(JSON.stringify({ one: '{count} item', other: '{count} items' })));
    expect(baseHashOf({ one: '{count} item', other: '{count} items' })).toBe(baseHashOf(forms));
  });

  it('is 64 lower-case hex characters — the column is char(64)', () => {
    expect(baseHashOf('x')).toMatch(/^[0-9a-f]{64}$/);
  });
});

const message = (text: string): Record<string, string> => ({ other: text });

function subject(over: Partial<StatusSubject> & Pick<StatusSubject, 'override'>): StatusSubject {
  return {
    key: { shape: 'message', defaults: { en: 'Order {number} was shipped', pl: 'Zamówienie {number} zostało wysłane' } },
    inherited: 'Zamówienie {number} zostało wysłane',
    channelExists: true,
    ...over,
  };
}

const savedAgainst = (inherited: string, forms: Record<string, string>, salesChannelId: string | null = null) => ({
  shape: 'message' as const,
  forms,
  baseHash: baseHashOf(inherited),
  salesChannelId,
});

describe('deriveOverrideStatus — the four statuses (R6)', () => {
  it('current: the inherited text is the one the override was saved against', () => {
    const s = subject({
      override: savedAgainst('Zamówienie {number} zostało wysłane', message('Wysłaliśmy zamówienie {number}')),
    });
    expect(deriveOverrideStatus(s)).toBe('current');
  });

  it('base_changed: the default moved and the override still fits it', () => {
    const s = subject({
      override: savedAgainst('Zamówienie {number} wysłane', message('Wysłaliśmy zamówienie {number}')),
    });
    expect(deriveOverrideStatus(s)).toBe('base_changed');
  });

  it('base_changed: an override that omits a placeholder is still compatible (a warning at save, not an error)', () => {
    const s = subject({ override: savedAgainst('old base', message('Wysłaliśmy zamówienie')) });
    expect(deriveOverrideStatus(s)).toBe('base_changed');
  });

  it('incompatible: the override uses a placeholder the new default no longer offers', () => {
    const s = subject({
      key: { shape: 'message', defaults: { en: 'Order {orderNumber} was shipped', pl: 'Zamówienie {orderNumber} wysłane' } },
      inherited: 'Zamówienie {orderNumber} wysłane',
      override: savedAgainst('Zamówienie {number} zostało wysłane', message('Wysłaliśmy zamówienie {number}')),
    });
    expect(deriveOverrideStatus(s)).toBe('incompatible');
  });

  it('a placeholder offered by any shipped language counts as offered (union, FR-030)', () => {
    const s = subject({
      key: { shape: 'message', defaults: { en: 'Order shipped', pl: 'Zamówienie {number} wysłane' } },
      inherited: 'Zamówienie {number} wysłane',
      override: savedAgainst('old base', message('Wysłaliśmy {number}')),
    });
    expect(deriveOverrideStatus(s)).toBe('base_changed');
  });

  it("incompatible: the override's tags differ from the new default's", () => {
    const s = subject({
      key: { shape: 'message', defaults: { en: 'Read the <link>terms</link>', pl: 'Przeczytaj <link>regulamin</link>' } },
      inherited: 'Przeczytaj <link>regulamin</link>',
      override: savedAgainst('Przeczytaj <b>regulamin</b>', message('Zobacz <b>regulamin</b>')),
    });
    expect(deriveOverrideStatus(s)).toBe('incompatible');
  });

  it('tags in another order are still the same set', () => {
    const s = subject({
      key: { shape: 'message', defaults: { en: '<b>Total</b> incl. <i>VAT</i>', pl: '<b>Suma</b> z <i>VAT</i>' } },
      inherited: '<b>Suma</b> z <i>VAT</i>',
      override: savedAgainst('<b>Razem</b> z <i>VAT</i>', message('<i>VAT</i> wliczony w <b>sumę</b>')),
    });
    expect(deriveOverrideStatus(s)).toBe('base_changed');
  });

  it('incompatible: the key changed from a message to a plural group', () => {
    const s = subject({
      key: { shape: 'plural', defaults: { en: { one: '{count} line', other: '{count} lines' } } },
      inherited: { one: '{count} line', other: '{count} lines' },
      override: savedAgainst('Lines', message('Pozycje')),
    });
    expect(deriveOverrideStatus(s)).toBe('incompatible');
  });

  it('a plural override may always use {count}', () => {
    const inherited = { one: 'jedna pozycja', few: 'kilka pozycji', many: 'wiele pozycji', other: 'pozycje' };
    const s = subject({
      key: { shape: 'plural', defaults: { en: { one: 'one line', other: 'some lines' }, pl: inherited } },
      inherited,
      override: {
        shape: 'plural',
        forms: { one: '{count} pozycja', few: '{count} pozycje', many: '{count} pozycji', other: '{count} poz.' },
        baseHash: baseHashOf(inherited),
        salesChannelId: null,
      },
    });
    expect(deriveOverrideStatus(s)).toBe('current');
  });

  it('orphaned: the key is gone from its namespace (or its module is not installed)', () => {
    const s = subject({
      key: null,
      inherited: null,
      override: savedAgainst('Zamówienie {number} zostało wysłane', message('Wysłaliśmy {number}')),
    });
    expect(deriveOverrideStatus(s)).toBe('orphaned');
  });

  it("orphaned: the channel override's sales channel was deleted", () => {
    const s = subject({
      channelExists: false,
      override: savedAgainst(
        'Zamówienie {number} zostało wysłane',
        message('Wysłaliśmy {number}'),
        '00000000-0000-4000-8000-00000000000a',
      ),
    });
    expect(deriveOverrideStatus(s)).toBe('orphaned');
  });

  it('an instance override ignores the channel check', () => {
    const s = subject({
      channelExists: false,
      override: savedAgainst('Zamówienie {number} zostało wysłane', message('Wysłaliśmy {number}')),
    });
    expect(deriveOverrideStatus(s)).toBe('current');
  });

  it('orphaned outranks incompatible: a gone key is reported as gone', () => {
    const s = subject({
      key: null,
      inherited: null,
      override: savedAgainst('x', message('Wysłaliśmy {doesNotExist}')),
    });
    expect(deriveOverrideStatus(s)).toBe('orphaned');
  });

  it('a language no module ships is fingerprinted against English, the text it was translated from', () => {
    // The inherited text of a `de` instance override is the English default.
    const s = subject({
      key: { shape: 'message', defaults: { en: 'Order {number} has shipped', pl: 'Zamówienie {number} zostało wysłane' } },
      inherited: 'Order {number} has shipped',
      override: savedAgainst('Order {number} was shipped', message('Bestellung {number} wurde versandt')),
    });
    expect(deriveOverrideStatus(s)).toBe('base_changed');
  });
});

/**
 * The ruling on #2432 — a key group is a plural group only when the English
 * bundle has `<base>.other` and a sibling category. A lone `.other` (an enum
 * label) is a message: a plural override saved over it is a shape change.
 */
describe('a lone `.other` key is a message (#2432 ruling)', () => {
  const bundles = new Map<string, Record<string, string>>([
    ['en', { 'kind.other': 'Other', 'lines.one': '{count} line', 'lines.other': '{count} lines' }],
    ['pl', { 'kind.other': 'Inne', 'lines.one': '{count} pozycja', 'lines.few': '{count} pozycje', 'lines.many': '{count} pozycji', 'lines.other': '{count} poz.' }],
  ]);

  it('reads `kind.other` as a message under its full key, and `kind` as no key at all', () => {
    expect(keyReferenceOf(bundles, 'kind.other')).toEqual({ shape: 'message', defaults: { en: 'Other', pl: 'Inne' } });
    expect(keyReferenceOf(bundles, 'kind')).toBeNull();
  });

  it('reads a real group as plural, and none of its suffixed keys as a message', () => {
    expect(keyReferenceOf(bundles, 'lines')?.shape).toBe('plural');
    expect(keyReferenceOf(bundles, 'lines.one')).toBeNull();
  });

  it('a plural override over a lone `.other` key is incompatible — the shape changed', () => {
    const s = subject({
      key: keyReferenceOf(bundles, 'kind.other'),
      inherited: 'Inne',
      override: { shape: 'plural', forms: { one: 'x', few: 'y', many: 'z', other: 'Pozostałe' }, baseHash: baseHashOf('Inne'), salesChannelId: null },
    });
    expect(deriveOverrideStatus(s)).toBe('incompatible');
  });
});

describe('OverrideStatusDeriver — one failing override does not stop the run', () => {
  const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

  function fakeEm(rows: Record<string, unknown>[], updates: Array<{ status: string; ids: string[] }>): EntityManager {
    return {
      execute: async (sql: string, params: unknown[] = []) => {
        if (sql.startsWith('select') && sql.includes('"translation_overrides"')) return rows;
        if (sql.startsWith('select') && sql.includes('"translation_bundles"')) {
          return [
            { module_id: 'good', language_code: 'en', entries: { title: 'New title' } },
            { module_id: 'broken', language_code: 'en', entries: { title: 'New title' } },
          ];
        }
        if (sql.startsWith('update')) {
          // `set "status" = ? where ("id", "revision") in ((?, ?), …)` — a compare-and-set per row.
          const [status, ...pairs] = params as Array<string | number>;
          const ids = pairs.filter((_value, index) => index % 2 === 0) as string[];
          updates.push({ status: status as string, ids });
          return ids.map((id) => ({ id }));
        }
        throw new Error(`unexpected SQL: ${sql}`);
      },
    } as unknown as EntityManager;
  }

  const row = (id: string, namespace: string) => ({
    id,
    namespace,
    key: 'title',
    language: 'pl',
    sales_channel_id: null,
    shape: 'message',
    forms: { other: 'Tytuł' },
    base_hash: sha('Old title'),
    status: 'current',
    revision: 1,
  });

  it('reports the override that failed by id, namespace, key, language and channel, and still writes the others', async () => {
    const updates: Array<{ status: string; ids: string[] }> = [];
    const failures: Array<{ override: Record<string, unknown>; error: unknown }> = [];
    const deriver = new OverrideStatusDeriver({
      em: () => fakeEm([row('ov-broken', 'broken'), row('ov-good', 'good')], updates),
      channelExists: async () => new Set(),
      overlay: (_language, namespace) => {
        if (namespace === 'broken') throw new Error('overlay file unreadable');
        return undefined;
      },
      onOverrideFailed: (override, error) => failures.push({ override: { ...override }, error }),
    });

    const result = await deriver.run();

    expect(failures).toHaveLength(1);
    expect(failures[0]!.override).toEqual({
      id: 'ov-broken',
      namespace: 'broken',
      key: 'title',
      language: 'pl',
      salesChannelId: null,
    });
    expect((failures[0]!.error as Error).message).toBe('overlay file unreadable');
    expect(updates).toEqual([{ status: 'base_changed', ids: ['ov-good'] }]);
    expect(result.failed).toBe(1);
  });
});
