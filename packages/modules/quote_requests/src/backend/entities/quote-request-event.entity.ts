import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * QuoteRequestEvent — append-only change log driving the storefront
 * and admin history block (FR-035 / FR-037).
 *
 * `payload` is a discriminated union shaped per data-model.md §4.1.
 * The DB schema does NOT enforce the union shape (jsonb); the service
 * layer must validate it at write time via Zod. The service-side
 * helper is in rfq-event-service.ts.
 */
export type QuoteRequestEventType =
  | 'created'
  | 'submitted'
  | 'modified'
  | 'approved'
  | 'canceled'
  | 'expired'
  | 'completed'
  | 'customer-accepted-revision'
  | 'customer-rejected-revision'
  | 're-submitted'
  | 'note-added'
  // Feature 153 (owner answer Q4) — the quote PDF was e-mailed. Admin-only:
  // the customer reply leaves it out.
  | 'pdf-sent'
  // Feature 162 — custom-field values a Sales Opportunity could not carry into
  // the request. Admin-only: it names keys of possibly internal fields.
  | 'custom-field-carry-skipped'
  // `specs/192-quote-request-draft-share/` — an operator shared an unshared
  // quote with its customer; the customer's history starts at it (FR-012).
  | 'shared'
  // `specs/199-quote-request-parties/` (data-model §2) — the contact, branch or
  // a set payer changed; or an empty payer was filled, and nothing else.
  | 'parties-changed'
  | 'parties-filled'
  // `specs/219-quote-base-document/` (data-model §3) — the share of a quote derived
  // from this one closed it; payload `{ type: 'superseded', supersededByRfqId }`.
  | 'superseded'
  // Issue #3558 — an operator set the variant of a line stored without one; payload
  // `{ type: 'variant-completed', productName }`.
  | 'variant-completed';

/**
 * Classified `@TransitivelyScoped('QuoteRequest', 'quoteRequestId')` (issue
 * #2501): an event has no tenant column and belongs to exactly one
 * `@OrgScoped` quote request. The classification attaches no query filter, so
 * every read goes through the parent's visibility first
 * (`findVisibleForAdmin` / `findVisibleForCustomer`) and reads events by the
 * quote id it already holds.
 */
@TransitivelyScoped('QuoteRequest', 'quoteRequestId')
@Entity({ tableName: 'quote_request_events' })
export class QuoteRequestEvent {
  [OptionalProps]?:
    | 'id'
    | 'createdAt'
    | 'actorAdminUserId'
    | 'actorCustomerAccountId'
    | 'actorRoleLabel'
    | 'revisionId';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  quoteRequestId!: string;

  @Property({ type: 'string', length: 64 })
  eventType!: QuoteRequestEventType;

  @Property({ type: 'uuid', nullable: true })
  actorAdminUserId?: string | null;

  @Property({ type: 'uuid', nullable: true })
  actorCustomerAccountId?: string | null;

  @Property({ type: 'string', length: 64, nullable: true })
  actorRoleLabel?: string | null;

  @Property({ type: 'json' })
  payload!: Record<string, unknown>;

  @Property({ type: 'uuid', nullable: true })
  revisionId?: string | null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();
}
