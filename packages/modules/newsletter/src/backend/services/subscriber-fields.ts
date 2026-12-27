import type { NewsletterCustomField } from '../entities/newsletter-custom-field.entity.js';

// The pure pieces of a subscriber write, shared by `NewsletterSubscriberService`
// and the subscribe Command it runs on the Command Bus (issue #1381): who owns
// the row, and which custom-field values it keeps.

/**
 * The owner identity a `newsletter_subscribers` row can be written from —
 * feature 087 Group B, D-187.
 *
 * The customer arm carries the organisation because
 * `newsletter_subscribers_organization_attribution_chk` requires it, so "an
 * owned subscriber with no organisation" is an unrepresentable argument to
 * {@link ownerColumns} rather than a line somebody has to remember.
 *
 * A subscriber belongs to the account that **has verified the address**, and to
 * no other: not to the account that signed it up, and not to one that merely
 * has the address. `customer_accounts` answers which one that is
 * (`findVerifiedByEmails`), at the moment of the write or later, when the
 * account verifies (`NewsletterAccountLinkService`).
 */
export type ResolvedSubscriberOwner =
  | { kind: 'customer'; customerAccountId: string; organizationId: string }
  | { kind: 'anonymous' };

/**
 * The two attribution columns, written together from one resolved owner.
 *
 * Every write site goes through it — the `em.create` on a first subscribe, the
 * adoption of a row whose address an account has verified, and the link Command. It needs no de-association arm, unlike
 * `pwa`'s: nothing in `newsletter` ever clears `customer_account_id`, so the
 * ownerless arm below is only ever the *initial* state of a row and never a
 * transition into one.
 */
export function ownerColumns(owner: ResolvedSubscriberOwner): {
  customerAccountId: string | null;
  organizationId: string | null;
} {
  return owner.kind === 'customer'
    ? { customerAccountId: owner.customerAccountId, organizationId: owner.organizationId }
    : {
        customerAccountId: null,
        // FR-011 — an address no account has verified belongs to no organisation,
        // and the constraint says nothing about it.
        organizationId: null,
      };
}

export type CustomFieldValue = string | number | boolean | null;

/** The longest text a `text` custom field keeps (feature 169, research R-11). */
export const NEWSLETTER_CUSTOM_FIELD_TEXT_MAX = 500;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A calendar date written `YYYY-MM-DD` that exists (no 13th month, no 30 February). */
function isIsoDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Whether `value` is one a field of `type` holds; `null` (clearing it) fits every type. */
function fitsCustomFieldType(type: NewsletterCustomField['type'], value: CustomFieldValue): boolean {
  if (value === null) return true;
  switch (type) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'date':
      return typeof value === 'string' && isIsoDate(value);
    case 'text':
      return typeof value === 'string' && value.length <= NEWSLETTER_CUSTOM_FIELD_TEXT_MAX;
    default:
      return false;
  }
}

/**
 * `specs/169-page-builder-contact-form/` FR-026, research R-11 — the custom
 * fields a subscriber ends up with: `current`, plus each `incoming` value whose
 * key is a defined field **and** whose value matches that field's type
 * (`boolean`, a finite `number`, a `YYYY-MM-DD` date that exists, a text of at
 * most 500 characters; `null` clears). Anything else is dropped rather than
 * refused, so none of the callers sharing this merge — the public subscribe,
 * the admin create and the self subscribe — gets a new 400. Before 169 only the
 * key was checked.
 */
export function mergeTypedCustomFields(
  defined: ReadonlyArray<Pick<NewsletterCustomField, 'key' | 'type'>>,
  current: Readonly<Record<string, CustomFieldValue>>,
  incoming: Readonly<Record<string, CustomFieldValue>>,
): Record<string, CustomFieldValue> {
  const types = new Map(defined.map((field) => [field.key, field.type]));
  const merged = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    const type = types.get(key);
    if (type && fitsCustomFieldType(type, value)) merged[key] = value;
  }
  return merged;
}
