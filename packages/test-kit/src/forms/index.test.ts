import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineFieldSet } from '@endora-commerce/contracts';
import { expectFieldSetMatchesSchemas } from './index.js';

/**
 * `specs/193-admin-form-extensions/` T017 (FR-003, `contracts/field-rules.md`
 * §2): a field set's value types, required-ness and core bounds agree with the
 * host's create and update body schemas, and the helper says which field
 * disagrees and how.
 */

const SET = defineFieldSet({
  id: 'widget',
  ownerModuleId: 'widgets',
  fields: [
    { key: 'name', type: 'string', required: true, bounds: { minLength: 1, maxLength: 255 }, accepts: ['label'] },
    { key: 'size', type: 'integer', required: false, bounds: { min: 0, max: 99 }, accepts: [] },
    { key: 'price', type: 'decimal', required: false, accepts: [] },
    { key: 'active', type: 'boolean', required: false, accepts: [] },
    { key: 'since', type: 'date', required: false, accepts: [] },
    { key: 'kind', type: 'enum', options: ['a', 'b'], required: false, accepts: [] },
    { key: 'emails', type: 'string[]', required: false, bounds: { maxLength: 320 }, accepts: [] },
    { key: 'channels', type: 'enum[]', options: ['web', 'b2b'], required: false, accepts: [] },
    { key: 'parentId', type: 'reference', references: 'widget', required: false, accepts: [] },
    { key: 'address', type: 'composite', required: true, accepts: [] },
    { key: 'attributeValues.*', type: 'string', required: false, accepts: [] },
  ],
});

const fields = {
  name: z.string().min(1).max(255),
  size: z.number().int().min(0).max(99).optional(),
  price: z.number().optional(),
  active: z.boolean().optional(),
  since: z.iso.date().optional(),
  kind: z.enum(['b', 'a']).nullable().optional(),
  emails: z.array(z.email().max(320)).optional(),
  channels: z.array(z.enum(['web', 'b2b'])).optional(),
  parentId: z.uuid().nullable().optional(),
  address: z.object({ street: z.string() }),
  attributeValues: z.record(z.string(), z.string()).optional(),
  unrelated: z.string().optional(),
};
const create = z.object(fields);
const update = create.partial();

function failure(run: () => void): string {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected expectFieldSetMatchesSchemas to fail');
}

describe('expectFieldSetMatchesSchemas (193 T017, FR-003)', () => {
  it('passes when every field agrees with both schemas', () => {
    expect(() => expectFieldSetMatchesSchemas(SET, { create, update })).not.toThrow();
    expect(() => expectFieldSetMatchesSchemas(SET, { update })).not.toThrow();
  });

  it('accepts a field written by only one of the two schemas', () => {
    expect(() =>
      expectFieldSetMatchesSchemas(SET, { create, update: update.omit({ name: true }) }),
    ).not.toThrow();
  });

  it('reads a key with a default as not required on create — Zod 4.6 marks it `defaulted`, not `optional`', () => {
    const withDefault = create.extend({ active: z.boolean().default(true), kind: z.enum(['a', 'b']).prefault('a') });
    expect(() => expectFieldSetMatchesSchemas(SET, { create: withDefault, update })).not.toThrow();
  });

  it('reads bounds folded from the checks, whichever order they are chained in', () => {
    const reordered = create.extend({ name: z.string().max(255).min(1), size: z.int().max(99).min(0).optional() });
    expect(() => expectFieldSetMatchesSchemas(SET, { create: reordered, update })).not.toThrow();
  });

  it('refuses a call with no schema at all', () => {
    expect(failure(() => expectFieldSetMatchesSchemas(SET, {}))).toMatch(/create.*update/);
  });

  it('names a field no write schema carries', () => {
    const message = failure(() =>
      expectFieldSetMatchesSchemas(SET, { create: create.omit({ price: true }), update: update.omit({ price: true }) }),
    );
    expect(message).toMatch(/widget/);
    expect(message).toMatch(/'price'.*no write schema/);
  });

  it.each([
    ['a string declared over a number', { name: z.number() }, /'name'.*string/],
    ['an integer declared over a non-integer number', { size: z.number().optional() }, /'size'.*integer/],
    ['a boolean declared over a string', { active: z.string().optional() }, /'active'.*boolean/],
    ['an enum declared over a plain string', { kind: z.string().optional() }, /'kind'.*enum/],
    ['a string[] declared over a string', { emails: z.string().optional() }, /'emails'.*string\[\]/],
    ['a composite declared over a string', { address: z.string() }, /'address'.*composite/],
    ['a family declared over a non-record', { attributeValues: z.string().optional() }, /'attributeValues\.\*'/],
  ])('names a type mismatch: %s', (_name, replace, pattern) => {
    expect(failure(() => expectFieldSetMatchesSchemas(SET, { create: create.extend(replace) }))).toMatch(pattern);
  });

  it('names a field required on create that the create schema makes optional, and the reverse', () => {
    expect(failure(() => expectFieldSetMatchesSchemas(SET, { create: create.extend({ name: fields.name.optional() }) }))).toMatch(
      /'name'.*required/,
    );
    expect(failure(() => expectFieldSetMatchesSchemas(SET, { create: create.extend({ size: z.number().int().min(0).max(99) }) }))).toMatch(
      /'size'.*required/,
    );
  });

  it('reads a key the schema refuses (`z.never()`) as not carried, so a field it refuses is held to the other schema', () => {
    // An update that refuses a field the create writes, as a status the PATCH refuses.
    const refusing = update.extend({ kind: z.never().optional() });
    expect(() => expectFieldSetMatchesSchemas(SET, { create, update: refusing })).not.toThrow();
    expect(failure(() => expectFieldSetMatchesSchemas(SET, { update: update.omit({ kind: true }).extend({ kind: z.never().optional() }) }))).toMatch(
      /'kind'.*no write schema/,
    );
  });

  it('does not hold the update schema to required-ness', () => {
    expect(() => expectFieldSetMatchesSchemas(SET, { update: create })).not.toThrow();
  });

  it('names a bound that differs, is missing, or is extra', () => {
    expect(failure(() => expectFieldSetMatchesSchemas(SET, { create: create.extend({ name: z.string().min(1).max(100) }) }))).toMatch(
      /'name'.*maxLength.*255.*100/,
    );
    expect(failure(() => expectFieldSetMatchesSchemas(SET, { create: create.extend({ name: z.string().max(255) }) }))).toMatch(
      /'name'.*minLength/,
    );
    expect(failure(() => expectFieldSetMatchesSchemas(SET, { update: update.extend({ price: z.number().max(10).optional() }) }))).toMatch(
      /'price'.*max/,
    );
    expect(
      failure(() => expectFieldSetMatchesSchemas(SET, { update: update.extend({ emails: z.array(z.email()).optional() }) })),
    ).toMatch(/'emails'.*maxLength/);
  });

  it('names enum options that differ', () => {
    expect(failure(() => expectFieldSetMatchesSchemas(SET, { update: update.extend({ kind: z.enum(['a', 'c']).optional() }) }))).toMatch(
      /'kind'.*options/,
    );
    expect(
      failure(() => expectFieldSetMatchesSchemas(SET, { update: update.extend({ channels: z.array(z.enum(['web'])).optional() }) })),
    ).toMatch(/'channels'.*options/);
  });

  it('reports every disagreement at once', () => {
    const message = failure(() =>
      expectFieldSetMatchesSchemas(SET, { create: create.extend({ name: z.number(), active: z.string().optional() }) }),
    );
    expect(message).toMatch(/'name'/);
    expect(message).toMatch(/'active'/);
  });
});

/**
 * `specs/193-admin-form-extensions/` WP-P1 (T053, FR-082, FR-120): a host whose
 * field keys are not its wire names — the product, whose keys are the editor's
 * `fieldPath` strings — and whose write bodies wrap each value (a scoped write
 * is `null | { inherit: true } | value`, parsed after a `z.preprocess`).
 */
describe('expectFieldSetMatchesSchemas over a host whose keys are not its wire names (193 T053)', () => {
  const PRODUCT = defineFieldSet({
    id: 'gadget',
    ownerModuleId: 'gadgets',
    fields: [
      { key: 'name', type: 'string', required: true, bounds: { minLength: 1, maxLength: 20 }, accepts: [] },
      { key: 'description', type: 'string', required: false, bounds: { maxLength: 100 }, accepts: [] },
      { key: 'status', type: 'enum', options: ['on', 'off'], required: false, accepts: [] },
      { key: 'categories', type: 'reference[]', references: 'category', required: false, accepts: [] },
      { key: 'audience', type: 'composite', required: false, accepts: [] },
      { key: 'attachments', type: 'composite', required: false, accepts: [] },
      { key: 'attributeValues.*', type: 'string', required: false, bounds: { maxLength: 50 }, accepts: [] },
    ],
  });
  const inherit = z.object({ inherit: z.literal(true) }).strict();
  const scoped = <S extends z.ZodType>(value: S) =>
    z.preprocess((raw) => (raw === '' ? undefined : raw), z.union([z.null(), inherit, value]).optional());
  const createBody = z.object({
    name: z.string().min(1).max(20),
    // Required on the wire, and `null` is "none": not required.
    description: z.string().max(100).nullable(),
    status: z.enum(['on', 'off']).optional(),
    // Required on the wire, and `[]` is "none": not required.
    categoryIds: z.array(z.uuid()),
    // The members are typed by data (an attribute definition), not by the schema.
    attributeValues: z.record(z.string(), z.unknown()),
  });
  const scopedBody = z.object({
    product: z.object({ categoryIds: z.array(z.uuid()).max(500) }).partial().optional(),
    name: scoped(z.string().min(1).max(20)),
    description: scoped(z.string().max(100)),
    status: scoped(z.enum(['on', 'off'])),
    audience: scoped(z.object({ visibility: z.string() }).strict()),
    attachments: z.unknown().pipe(z.record(z.string(), z.object({ name: z.string() }))).optional(),
    attributes: z
      .unknown()
      .pipe(z.record(z.string(), scoped(z.union([z.string().max(50), z.number(), z.boolean()]))))
      .optional(),
  });
  const paths = {
    create: { categories: 'categoryIds' },
    update: { categories: 'product.categoryIds', 'attributeValues.*': 'attributes.*' },
  };

  it('passes when every key agrees with the schema member its path names', () => {
    expect(() => expectFieldSetMatchesSchemas(PRODUCT, { create: createBody, update: scopedBody }, { paths })).not.toThrow();
  });

  it('without the paths, a renamed key is carried by no schema', () => {
    expect(failure(() => expectFieldSetMatchesSchemas(PRODUCT, { create: createBody, update: scopedBody }))).toMatch(
      /'categories': no write schema carries it/,
    );
  });

  it('refuses a path for a key the field set does not declare', () => {
    expect(
      failure(() =>
        expectFieldSetMatchesSchemas(PRODUCT, { create: createBody, update: scopedBody }, { paths: { ...paths, create: { categoryId: 'categoryIds' } } }),
      ),
    ).toMatch(/paths.*'categoryId'.*not a key/);
  });

  it('reads a scoped write through its preprocess and its null / inherit members, and compares the value member', () => {
    const narrower = scopedBody.extend({ name: scoped(z.string().min(1).max(10)) });
    expect(failure(() => expectFieldSetMatchesSchemas(PRODUCT, { update: narrower }, { paths }))).toMatch(
      /'name' \(update\): maxLength is 20 in the declaration and 10 in the schema/,
    );
    const wrongOptions = scopedBody.extend({ status: scoped(z.enum(['on', 'paused'])) });
    expect(failure(() => expectFieldSetMatchesSchemas(PRODUCT, { update: wrongOptions }, { paths }))).toMatch(/'status' \(update\): options/);
    const noString = scopedBody.extend({ description: scoped(z.number()) });
    expect(failure(() => expectFieldSetMatchesSchemas(PRODUCT, { update: noString }, { paths }))).toMatch(/'description' \(update\): declared string/);
  });

  it('reads a record behind an untyped pre-check pipe', () => {
    const notARecord = scopedBody.extend({ attachments: z.unknown().pipe(z.string()).optional() });
    expect(failure(() => expectFieldSetMatchesSchemas(PRODUCT, { update: notARecord }, { paths }))).toMatch(/'attachments' \(update\): declared composite/);
  });

  it('holds a family member to the union member of its type, and a member the schema leaves untyped to nothing', () => {
    const shorter = scopedBody.extend({
      attributes: z.unknown().pipe(z.record(z.string(), scoped(z.union([z.string().max(40), z.number()])))).optional(),
    });
    expect(failure(() => expectFieldSetMatchesSchemas(PRODUCT, { update: shorter }, { paths }))).toMatch(
      /'attributeValues\.\*' \(update\): maxLength is 50 in the declaration and 40 in the schema/,
    );
    // The create body carries the family as `z.record(z.string(), z.unknown())`: held to nothing.
    expect(failure(() => expectFieldSetMatchesSchemas(PRODUCT, { create: createBody }, { paths }))).not.toMatch(/attributeValues/);
  });

  it('a nullable key, an array with no minimum and a family member are not required on create; the declaration saying so is refused', () => {
    const requiredSet = defineFieldSet({
      ...PRODUCT,
      fields: PRODUCT.fields.map((field) =>
        ['description', 'categories', 'attributeValues.*'].includes(field.key) ? { ...field, required: true } : field,
      ),
    });
    const message = failure(() => expectFieldSetMatchesSchemas(requiredSet, { create: createBody }, { paths }));
    expect(message).toMatch(/'description' \(create\): declared required on create/);
    expect(message).toMatch(/'categories' \(create\): declared required on create/);
    expect(message).toMatch(/'attributeValues\.\*' \(create\): declared required on create/);
    // An array with a minimum is required.
    const atLeastOne = createBody.extend({ categoryIds: z.array(z.uuid()).min(1) });
    expect(failure(() => expectFieldSetMatchesSchemas(PRODUCT, { create: atLeastOne }, { paths }))).toMatch(
      /'categories' \(create\): declared optional, the create schema makes it required/,
    );
  });
});
