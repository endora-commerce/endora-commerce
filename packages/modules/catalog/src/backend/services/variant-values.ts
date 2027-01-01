import { ERROR_CODES, type AdminProductVariantProblems, type CatalogAttributeView } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import { HttpError } from '@endora-commerce/platform/http';
import { AttributeSetAttribute } from '../entities/attribute-set-attribute.entity.js';
import type { CatalogAttributeReadService } from './catalog-attribute-read.service.js';
import { SELECT_STYLE_VALUE_TYPES } from './attribute-option-validator.js';

/**
 * The values of a variant (issue #3579): one per variant axis, an attribute of the product's
 * attribute set that is flagged as one. A value that is sent must be right, a missing one may follow
 * later, and two complete variants with the same values cannot be told apart by a buyer.
 *
 * Only a write is checked. What is stored stays, and {@link variantProblems} says what is wrong with
 * it each time it is read, so a mark goes away with its cause.
 */
export type VariantAxis = Pick<CatalogAttributeView, 'key' | 'valueType' | 'options'>;
type Values = Readonly<Record<string, unknown>>;

/** What to do with two complete variants that have the same values. */
export type SameVariantValues =
  /** A person or a REST client: one of the two is a mistake. */
  | 'refuse'
  /** A connector: while two variants exchange their values, the first write is a duplicate for a moment. */
  | 'accept';

/**
 * The variant axes of each attribute set, in the set's order. A Page Builder document tells no
 * variants apart. A product without a set has no axes.
 */
export async function variantAxesBySet(
  em: EntityManager,
  attributes: Pick<CatalogAttributeReadService, 'listByFlag'>,
  setIds: ReadonlyArray<string | null | undefined>,
): Promise<Map<string, CatalogAttributeView[]>> {
  const ids = [...new Set(setIds.filter((id): id is string => id != null))];
  if (ids.length === 0) return new Map();
  const views = new Map(
    (await attributes.listByFlag('isVariantAxis'))
      .filter((view) => view.valueType !== 'page_builder')
      .map((view) => [view.customFieldDefinitionId, view]),
  );
  const rows = await em.find(AttributeSetAttribute, { attributeSetId: { $in: ids } }, { orderBy: { position: 'asc' } });
  return new Map(
    ids.map((id) => [id, rows.flatMap((row) => (row.attributeSetId === id ? (views.get(row.customFieldDefinitionId) ?? []) : []))]),
  );
}

/** No value: also what a cleared field and an empty choice of several leave behind. */
export const isMissing = (value: unknown): boolean =>
  value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

function isAllowed(axis: VariantAxis, value: unknown): boolean {
  if ((SELECT_STYLE_VALUE_TYPES as readonly string[]).includes(axis.valueType)) {
    const exists = (entry: unknown): boolean => axis.options.some((option) => option.value === entry);
    return axis.valueType === 'multiselect' && Array.isArray(value) ? value.every(exists) : exists(value);
  }
  if (axis.valueType === 'boolean') return typeof value === 'boolean';
  if (axis.valueType === 'number' || axis.valueType === 'price') return Number.isFinite(value);
  return typeof value === 'string';
}

/**
 * A number an import sends as text, or the other way round, in the form the axis stores: `"42"` on a
 * number axis is 42, and 42 on a text axis is `"42"`. Only a text that is exactly one plain number
 * counts, and only while no digit of it is lost.
 */
function inFormOf(axis: VariantAxis | undefined, value: unknown): unknown {
  if ((axis?.valueType === 'number' || axis?.valueType === 'price') && typeof value === 'string') {
    const plain = /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value) && value.replace(/\D/g, '').length <= 15;
    return plain ? Number(value) : value;
  }
  return axis?.valueType === 'string' && typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
}

/** A value as one text: what the shop's address and form name it by. */
export const textOf = (value: unknown): string =>
  Array.isArray(value) ? value.map(String).sort().join(', ') : typeof value === 'object' ? JSON.stringify(value) : String(value);

/** The values as one text, equal for two variants a buyer cannot tell apart; `null` for an incomplete variant. */
function identityOf(axes: readonly VariantAxis[], values: Values): string | null {
  if (axes.length === 0 || axes.some((axis) => isMissing(values[axis.key]))) return null;
  return JSON.stringify(axes.map((axis) => textOf(values[axis.key])));
}

/**
 * The values as they are to be stored ({@link inFormOf}). Refuses a value whose key is no axis, or
 * that the axis does not have. One already stored may be sent again, and stays as it is.
 */
export function checkedVariantValues(axes: readonly VariantAxis[], sent: Values, stored: Values = {}): Record<string, unknown> {
  const byKey = new Map(axes.map((axis) => [axis.key, axis]));
  const isStored = (key: string, value: unknown): boolean => key in stored && JSON.stringify(stored[key]) === JSON.stringify(value);
  const values = Object.fromEntries(
    Object.entries(sent).map(([key, value]) => [key, isStored(key, value) ? value : inFormOf(byKey.get(key), value)]),
  );
  const changed = Object.entries(values).filter(([key, value]) => !isStored(key, value));
  const unknown = changed.map(([key]) => key).filter((key) => !byKey.has(key));
  if (unknown.length > 0) {
    const attributeKeys = unknown.join(', ');
    throw new HttpError(400, ERROR_CODES.ATTRIBUTE_VALUE_REJECTED, `Not a variant axis of this product: ${attributeKeys}.`, {
      code: 'not_variant_axis',
      attributeKeys,
    });
  }
  const wrong = changed.find(([key, value]) => !isMissing(value) && !isAllowed(byKey.get(key)!, value));
  if (wrong) {
    const [attributeKey, value] = [wrong[0], textOf(wrong[1]).slice(0, 200)];
    throw new HttpError(400, ERROR_CODES.ATTRIBUTE_VALUE_REJECTED, `The variant axis ${attributeKey} has no value "${value}".`, {
      code: 'variant_value_not_allowed',
      attributeKey,
      value,
    });
  }
  return values;
}

/** Whether {@link checkedVariantValues} refused a key or an option, which a definition changed a moment ago may have by now. */
export function namesUnknownKeyOrOption(axes: readonly VariantAxis[], refusal: unknown): boolean {
  if (!(refusal instanceof HttpError)) return false;
  const { code, attributeKey } = refusal.details as { code: string; attributeKey?: string };
  if (code === 'not_variant_axis') return true;
  const axis = axes.find(({ key }) => key === attributeKey);
  return axis !== undefined && (SELECT_STYLE_VALUE_TYPES as readonly string[]).includes(axis.valueType);
}

/** Refuses values that another complete variant of the product has. */
export function assertVariantValuesFree(axes: readonly VariantAxis[], values: Values, others: ReadonlyArray<{ variantAttributeValues: Values }>): void {
  const identity = identityOf(axes, values);
  if (identity === null || !others.some((other) => identityOf(axes, other.variantAttributeValues) === identity)) return;
  // Which variant it is stays unsaid: an administrator may not be allowed to see it (spec 202).
  throw new HttpError(409, ERROR_CODES.VARIANT_COMBINATION_EXISTS, 'Another variant of this product has the same values.');
}

/** What is wrong with each of the variants, compared with one another. */
export function variantProblems(
  axes: readonly VariantAxis[],
  variants: ReadonlyArray<{ id: string; variantAttributeValues: Values }>,
): Map<string, AdminProductVariantProblems> {
  const keys = new Set(axes.map((axis) => axis.key));
  const same = new Map<string, string[]>();
  for (const variant of variants) {
    const identity = identityOf(axes, variant.variantAttributeValues);
    if (identity !== null) same.set(identity, [...(same.get(identity) ?? []), variant.id]);
  }
  return new Map(
    variants.map(({ id, variantAttributeValues: values }) => [
      id,
      {
        missingAxes: axes.filter((axis) => isMissing(values[axis.key])).map((axis) => axis.key),
        wrongValues: axes.filter((axis) => !isMissing(values[axis.key]) && !isAllowed(axis, values[axis.key])).map((axis) => axis.key),
        unknownKeys: Object.keys(values).filter((key) => !keys.has(key)).sort(),
        sameValuesAs: (same.get(identityOf(axes, values) ?? '') ?? []).filter((other) => other !== id),
      },
    ]),
  );
}

/**
 * The ids of the variants a buyer can choose between: complete, and with values no other one has. A
 * product where that leaves none offers all of them, so that it can still be bought.
 */
export function variantsToOffer(
  axes: readonly VariantAxis[],
  variants: ReadonlyArray<{ id: string; variantAttributeValues: Values }>,
): Set<string> {
  const problems = variantProblems(axes, variants);
  const clear = variants.filter(({ id }) => {
    const { missingAxes, sameValuesAs } = problems.get(id)!;
    return missingAxes.length === 0 && sameValuesAs.length === 0;
  });
  return new Set((clear.length > 0 ? clear : variants).map(({ id }) => id));
}
