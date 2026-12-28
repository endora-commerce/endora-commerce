import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ShortenedHistoryValue } from '@endora-commerce/contracts';
import type { Organization } from '../entities/organization.entity.js';
import type { OrganizationValueState } from '../entities/organization-value-change.entity.js';

/**
 * The Organization's value store (issue #1031): the values an
 * `organization.*` Command changed, which its audit entry only names. Every
 * Command that writes one of {@link ORGANIZATION_VALUE_FIELDS} or a custom
 * field takes {@link organizationValues} under the row's lock before it writes
 * and hands both sides to {@link recordOrganizationValueChange} after.
 *
 * Creating an Organization writes no row: nothing was changed, and the record
 * itself holds the values.
 */

/**
 * The columns whose values the store keeps. The legal name, the registered
 * address and the order-confirmation recipients are not among them, and the
 * history says only that they changed. The first two the Organization's page
 * does not edit; the recipients are addresses of a customer's employees, which
 * nobody could erase from here after the person has left.
 */
export const ORGANIZATION_VALUE_FIELDS = [
  'name',
  'taxId',
  'vatStatus',
  'fulfilmentStrategy',
  'fulfilmentStrategyWarehouseOrder',
] as const satisfies ReadonlyArray<keyof Organization & keyof OrganizationValueState>;

/** The longest text a row keeps of one value, in characters. */
export const HISTORY_TEXT_MAX = 500;
/** The most entries a row keeps of one list. */
export const HISTORY_LIST_MAX = 50;

/** An Organization's stored values at one moment. */
export interface OrganizationValues {
  readonly fields: Readonly<Record<(typeof ORGANIZATION_VALUE_FIELDS)[number], unknown>>;
  readonly customFieldValues: Readonly<Record<string, unknown>>;
}

/** A copy of what the store keeps values of, unaffected by what the Command writes next. */
export function organizationValues(org: Organization): OrganizationValues {
  return {
    fields: {
      name: org.name,
      taxId: org.taxId ?? null,
      vatStatus: org.vatStatus,
      fulfilmentStrategy: org.fulfilmentStrategy ?? null,
      fulfilmentStrategyWarehouseOrder: org.fulfilmentStrategyWarehouseOrder
        ? [...org.fulfilmentStrategyWarehouseOrder]
        : null,
    },
    customFieldValues: structuredClone(org.customFieldValues ?? {}),
  };
}

function shortenedText(value: string): string | ShortenedHistoryValue {
  if (value.length <= HISTORY_TEXT_MAX) return value;
  // Never between the halves of a surrogate pair: PostgreSQL refuses a lone one in `jsonb`.
  const cut = value.slice(0, HISTORY_TEXT_MAX).replace(/[\uD800-\uDBFF]$/, '');
  return { shortened: true, value: cut };
}

function isScalar(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/**
 * A value as a row keeps it: a text past {@link HISTORY_TEXT_MAX} and a list
 * past {@link HISTORY_LIST_MAX} shortened and marked so; `undefined` for a
 * value the store does not keep — anything that is neither a scalar nor a list
 * of scalars, which is a Page Builder document. The entry goes on naming that
 * field, so the history says it changed and shows no content.
 */
function storable(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return shortenedText(value);
  if (isScalar(value)) return value;
  if (!Array.isArray(value) || !value.every(isScalar)) return undefined;
  const items = value.slice(0, HISTORY_LIST_MAX).map((item) => {
    const kept = typeof item === 'string' ? shortenedText(item) : item;
    return typeof kept === 'object' ? { cut: true, item: kept.value } : { cut: false, item: kept };
  });
  const list = items.map(({ item }) => item) as Array<string | number | boolean>;
  const shortened = value.length > HISTORY_LIST_MAX || items.some(({ cut }) => cut);
  return shortened ? ({ shortened: true, value: list } satisfies ShortenedHistoryValue) : list;
}

/** Both sides of what differs, as the row keeps them; a key neither side can tell apart is left out. */
function changedValues(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const out: { before: Record<string, unknown>; after: Record<string, unknown> } = { before: {}, after: {} };
  for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const was = before[key] ?? null;
    const is = after[key] ?? null;
    if (isDeepStrictEqual(was, is)) continue;
    const kept = { was: storable(was), is: storable(is) };
    // Not kept at all, or the difference is past the cut: the name says it changed.
    if (kept.was === undefined || kept.is === undefined || isDeepStrictEqual(kept.was, kept.is)) continue;
    out.before[key] = kept.was;
    out.after[key] = kept.is;
  }
  return out;
}

/**
 * Writes the row of one Command's change on the Command's own transaction and
 * answers what its audit entry carries: the row's id, or nothing when there is
 * no value to keep. The row and the entry commit together or not at all.
 *
 * Inserted in SQL, not through the entity: the Command has already decided that
 * this Organization is written, and `Organization` itself is no tenant's row.
 * The write guard would judge the history row at the flush by the ambient
 * scope, and refuse a write of the port's caller — a buyer's request that
 * updates the parent Organization, say — for its history alone.
 */
export async function recordOrganizationValueChange(
  em: EntityManager,
  organizationId: string,
  before: OrganizationValues,
  after: OrganizationValues,
): Promise<{ valueChangeId?: string }> {
  const fields = changedValues(before.fields, after.fields);
  const custom = changedValues(before.customFieldValues, after.customFieldValues);
  const hasCustom = Object.keys(custom.after).length > 0;
  if (Object.keys(fields.after).length === 0 && !hasCustom) return {};
  // command-coverage-ignore: runs only inside an `organization.*` Command's `run`, on the `em`
  // the bus handed it — the row commits with that Command's one audit entry, which points at it.
  const id = randomUUID();
  const side = (values: Record<string, unknown>, customFieldValues: Record<string, unknown>): string =>
    JSON.stringify({ ...values, ...(hasCustom ? { customFieldValues } : {}) } satisfies OrganizationValueState);
  await em.execute(
    `insert into "organization_value_changes" ("id", "organization_id", "before", "after", "at") values (?, ?, ?::jsonb, ?::jsonb, now())`,
    [id, organizationId, side(fields.before, custom.before), side(fields.after, custom.after)],
  );
  return { valueChangeId: id };
}

/**
 * Deletes every row of an Organization: with its personal data at
 * anonymisation, and at its conversion to a company. In SQL, so no reader's
 * organization filter can leave a row behind.
 */
export async function deleteOrganizationValueChanges(em: EntityManager, organizationId: string): Promise<void> {
  // command-coverage-ignore: runs only inside `organization.anonymized` and
  // `organization.convert_to_company`, on the bus's `em`; their entries say what was erased.
  await em.execute(`delete from "organization_value_changes" where "organization_id" = ?`, [organizationId]);
}
