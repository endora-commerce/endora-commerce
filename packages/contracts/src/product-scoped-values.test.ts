import { describe, expect, it } from 'vitest';
import {
  copyScopedValueResponseSchema,
  httpUrlSchema,
  SCOPED_SAVE_CELLS_MAX,
  countChangedCells,
  saveScopedValuesRequestSchema,
  scopedValueChangesSchema,
  scopedValuesDataSchema,
} from './product-scoped-values.js';
import { fieldPathSchema, productScopedWriteInputSchema } from './product-scopes.js';
import { scopedWrite, toScopedWriteOp, validateScopedWrite } from './scoped-write-encoding.js';
import { fieldScopeSpec } from './product-scope-model.js';
import { z } from 'zod';

/**
 * Feature 174 (R21; C1 review) — the bounds of the save body are refused **while parsing**, not
 * only by a refine after it: a record with more keys than the cell cap, a reserved record key
 * (`__proto__`, `constructor`, `prototype` — an own key once `JSON.parse` has run), an over-long
 * URL key before it is normalised, a malformed inherit marker, and a field path whose subject is
 * not a uuid.
 */

const UUID = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const save = (changes: unknown) => ({ scope: {}, version: '0', changes });

describe('174 — scopedValueChangesSchema bounds', () => {
  it.each(['attributes', 'attachments', 'packagingUnits'] as const)('refuses more %s keys than the cell cap', (family) => {
    const entries = Array.from({ length: SCOPED_SAVE_CELLS_MAX + 1 }, (_, i) =>
      family === 'attributes' ? [`attr_${i}`, 'x'] : [UUID(i), { name: 'x' }],
    );
    const result = scopedValueChangesSchema.safeParse({ [family]: Object.fromEntries(entries) });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toMatch(/at most/i);
  });

  it('refuses more gallery items than the cell cap', () => {
    const items = Object.fromEntries(Array.from({ length: SCOPED_SAVE_CELLS_MAX + 1 }, (_, i) => [UUID(i), { hidden: true }]));
    expect(scopedValueChangesSchema.safeParse({ gallery: { items } }).success).toBe(false);
  });

  it('accepts a record at the cap', () => {
    const attributes = Object.fromEntries(Array.from({ length: SCOPED_SAVE_CELLS_MAX }, (_, i) => [`attr_${i}`, 'x']));
    expect(scopedValueChangesSchema.safeParse({ attributes }).success).toBe(true);
  });

  it.each(['__proto__', 'constructor', 'prototype'])('refuses the reserved record key %s (never drops it)', (key) => {
    const body = JSON.parse(`{"attributes":{"${key}":"x","colour":"red"}}`) as unknown;
    const result = scopedValueChangesSchema.safeParse(body);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toMatch(/reserved/i);
  });

  it('refuses an over-long URL key before normalising it', () => {
    expect(scopedValueChangesSchema.safeParse({ urlKey: 'a'.repeat(161) }).success).toBe(false);
    expect(scopedValueChangesSchema.safeParse({ urlKey: 'A'.repeat(160) }).success).toBe(true);
    expect(scopedValueChangesSchema.safeParse({ urlKey: 'A'.repeat(100_000) }).success).toBe(false);
  });

  it('the whole save body still refuses more than the cell cap across families', () => {
    const attributes = Object.fromEntries(Array.from({ length: SCOPED_SAVE_CELLS_MAX }, (_, i) => [`attr_${i}`, 'x']));
    expect(saveScopedValuesRequestSchema.safeParse(save({ attributes, name: 'One more' })).success).toBe(false);
  });
});

describe('174 — scopedWrite inherit marker', () => {
  it('refuses a marker carrying anything else, even under a permissive value schema', () => {
    const permissive = z.object({ value: scopedWrite(z.unknown().refine((v) => v !== undefined)) });
    expect(permissive.safeParse({ value: { inherit: true, extra: 1 } }).success).toBe(false);
    expect(permissive.safeParse({ value: { inherit: false } }).success).toBe(false);
    expect(permissive.safeParse({ value: { inherit: true } }).success).toBe(true);
    expect(permissive.safeParse({ value: { other: 1 } }).success).toBe(true);
  });

  it('the connector port input refuses a malformed marker', () => {
    const result = productScopedWriteInputSchema.safeParse({
      cells: [{ scope: {}, field: 'name', value: { inherit: true, extra: 1 } }],
    });
    expect(result.success).toBe(false);
  });
});

describe('174 — fieldPathSchema subjects are strict uuids', () => {
  it.each([
    `gallery:${UUID(1)}:altText`,
    `attachment:${UUID(2)}:hidden`,
    `packagingUnit:${UUID(3)}:name`,
  ])('accepts %s', (path) => {
    expect(fieldPathSchema.safeParse(path).success).toBe(true);
  });

  it.each([
    `gallery:${'-'.repeat(36)}:altText`,
    'gallery:0000000000000000000000000000000000ab:altText',
    `attachment:${'a'.repeat(36)}:name`,
    'packagingUnit:00000000-0000-4000-8000-00000000000:name',
  ])('refuses %s', (path) => {
    expect(fieldPathSchema.safeParse(path).success).toBe(false);
  });
});

describe('174 — copy response currentValue', () => {
  it('is an own value or the empty marker, and nothing undefined', () => {
    const ok = (currentValue: unknown) =>
      copyScopedValueResponseSchema.safeParse({
        data: { overwrites: [{ channelId: UUID(1), currentValue }], applied: 0, version: '1' },
      }).success;
    expect(ok('Wiertarka')).toBe(true);
    expect(ok({ empty: true })).toBe(true);
    expect(ok(undefined)).toBe(false);
  });
});

/** Feature 174, C2/C3 security review — userinfo in an image URL, and a version beyond bigint. */
describe('httpUrlSchema and the version token (C2/C3 review)', () => {
  it.each(['https://user:pass@evil.example/a.png', 'https://user@cdn.example.com/a.png', 'http://a@b/c'])(
    'refuses userinfo in %s',
    (value) => {
      expect(httpUrlSchema.safeParse(value).success).toBe(false);
    },
  );

  it('still accepts a plain http(s) URL, an @ in the path included', () => {
    expect(httpUrlSchema.safeParse('https://cdn.example.com/a@2x.png').success).toBe(true);
  });

  it('bounds the version to the bigint range', () => {
    const body = (version: string) => ({ scope: {}, version, changes: {} });
    expect(saveScopedValuesRequestSchema.safeParse(body('9223372036854775807')).success).toBe(true);
    expect(saveScopedValuesRequestSchema.safeParse(body('9223372036854775808')).success).toBe(false);
    expect(saveScopedValuesRequestSchema.safeParse(body('9999999999999999999')).success).toBe(false);
  });
});

/**
 * Issue #781 — the uuid in a gallery, attachment or packaging-unit key and in a field path is
 * spelled with the shared `UUID_SHAPE_PATTERN`, and still accepts lowercase only, as it did.
 */
describe('781 — the uuid keys and field-path subjects keep their case rule', () => {
  const lower = '0e8f3c1e-6c5c-4b39-9f55-6f7f1c2d9a10';
  const upper = lower.toUpperCase();

  it.each(['attachments', 'packagingUnits'] as const)('accepts a lowercase %s key and refuses an uppercase one', (family) => {
    expect(scopedValueChangesSchema.safeParse({ [family]: { [lower]: { name: 'x' } } }).success).toBe(true);
    expect(scopedValueChangesSchema.safeParse({ [family]: { [upper]: { name: 'x' } } }).success).toBe(false);
  });

  it('accepts a lowercase gallery item key and refuses an uppercase one', () => {
    expect(scopedValueChangesSchema.safeParse({ gallery: { items: { [lower]: { hidden: true } } } }).success).toBe(true);
    expect(scopedValueChangesSchema.safeParse({ gallery: { items: { [upper]: { hidden: true } } } }).success).toBe(false);
  });

  it.each([`gallery:${lower}:altText`, `attachment:${lower}:name`, `packagingUnit:${lower}:name`])(
    'accepts the field path %s',
    (path) => expect(fieldPathSchema.safeParse(path).success).toBe(true),
  );

  it.each([`gallery:${upper}:altText`, `attachment:${upper}:name`, `packagingUnit:${upper}:name`, 'gallery:1c0785cf:hidden'])(
    'refuses the field path %s',
    (path) => expect(fieldPathSchema.safeParse(path).success).toBe(false),
  );
});

/**
 * Spec 216, ruling OQ-4 (T007) — the product editor's `seo.ogImageUrl` takes the shared
 * `ogImageUrlSchema`: an `http(s)` address without credentials, or a path starting with a single
 * `/`. The products file, the editor and the SEO screen accept one rule.
 */
describe('216 — scopedValueChangesSchema.seo.ogImageUrl is ogImageUrlSchema (OQ-4)', () => {
  const parse = (value: string) => scopedValueChangesSchema.safeParse({ seo: { ogImageUrl: value } }).success;

  it('accepts a site-relative path and an http(s) URL', () => {
    expect(parse('/media/x.jpg')).toBe(true);
    expect(parse('https://cdn.example.com/x.jpg')).toBe(true);
  });

  it('refuses a protocol-relative URL, a backslash path, another scheme and credentials', () => {
    for (const value of ['//evil.example/x', '/\\evil', 'javascript:alert(1)', 'https://user:pw@host/x']) {
      expect(parse(value), value).toBe(false);
    }
  });
});

describe('220 — the product save carries the page directives (directives-api.md §3)', () => {
  const parse = (seo: unknown) => scopedValueChangesSchema.safeParse({ seo });

  it.each(['INDEX, FOLLOW', 'NOINDEX, FOLLOW', 'INDEX, NOFOLLOW', 'NOINDEX, NOFOLLOW'])('accepts the robots token %s', (token) => {
    expect(parse({ robots: token }).success).toBe(true);
  });

  it('refuses a robots value outside the four tokens', () => {
    for (const value of ['noindex', 'NOINDEX,FOLLOW', 'NOINDEX', '']) expect(parse({ robots: value }).success).toBe(value === '');
  });

  it('accepts a canonical cell as written; its §1 problems are the write port’s to name', () => {
    for (const cell of ['self', 'product:00000000-0000-4000-8000-000000000001', '/en/c/drills', '/en?x=1', 'nonsense']) {
      expect(parse({ canonical: cell }).success).toBe(true);
    }
    expect(parse({ canonical: 7 }).success).toBe(false);
    expect(parse({ canonical: 'x'.repeat(100_000) }).success).toBe(false);
  });

  it('keeps `null` and the inherit marker in the write encoding; the scope set refuses them', () => {
    const result = parse({ robots: null, canonical: { inherit: true } });
    expect(result.success).toBe(true);
    const seo = result.data!.seo!;
    expect(validateScopedWrite(fieldScopeSpec('seo:robots')!, toScopedWriteOp(seo.robots)!, 'C')).toBe('not_emptyable');
    expect(validateScopedWrite(fieldScopeSpec('seo:canonical')!, toScopedWriteOp(seo.canonical)!, 'G')).toBe('inherit_at_global');
  });

  it('counts the directives as changed cells', () => {
    expect(countChangedCells({ seo: { robots: 'NOINDEX, FOLLOW', canonical: 'self', title: 'T' } })).toBe(3);
  });
});

describe('#1336 — a scoped-values attribute entry carries its admin access (175 FR-036)', () => {
  const entry = scopedValuesDataSchema.shape.attributes.element;
  const base = {
    key: 'erp_code',
    label: { 'en-US': 'ERP code' },
    valueType: 'string',
    isRequired: false,
    view: { value: null, source: 'absent', levels: ['G'], supportedHere: true, required: false },
  };

  it.each(['edit', 'read', 'hidden'] as const)('accepts %s and keeps it', (adminAccess) => {
    const parsed = entry.parse({ ...base, adminAccess });
    expect(parsed.adminAccess).toBe(adminAccess);
  });

  it('accepts an entry without it (an older read), and refuses an unknown level', () => {
    expect(entry.safeParse(base).success).toBe(true);
    expect(entry.safeParse({ ...base, adminAccess: 'secret' }).success).toBe(false);
  });
});
