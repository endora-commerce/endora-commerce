import type { EntityManager } from '@mikro-orm/postgresql';
import { QuoteRequestNotification } from '../entities/quote-request-notification.entity.js';
import type { QuoteRequestEvent } from '../entities/quote-request-event.entity.js';
import type { QuoteRequest } from '../entities/quote-request.entity.js';
import {
  NOTIFICATION_MATRIX,
  RECORDED_CHANNELS,
  channelSide,
  type NotificationRecipientKind,
  type QuoteRequestNotificationChange,
  type QuoteRequestNotificationChannel,
} from './notifications/notification-matrix.js';

/** The request fields the recording step reads. */
export type NotifiedQuoteRequest = Pick<
  QuoteRequest,
  'id' | 'organizationId' | 'customerAccountId' | 'assignedAdminUserId'
>;

/** What decides who is told: no id, so it may be asked for a request that is not written yet. */
export type NotifiedParties = Omit<NotifiedQuoteRequest, 'id'> & Partial<Pick<QuoteRequest, 'createdByAdminUserId'>>;

/**
 * Who stands on each side of a request, resolved when the change commits
 * (`contracts/notification-matrix.md` rule 1). Each answers ids; duplicates are
 * removed by the caller.
 */
export interface NotificationRecipientResolver {
  /** `customer_accounts` ids: the requester and the members who may open the request. */
  customerSide(rfq: NotifiedParties): Promise<readonly string[]>;
  /** `admin_users` ids: the operators told about a customer-side change. */
  operatorSide(rfq: NotifiedParties): Promise<readonly string[]>;
}

export interface RecordNotificationsInput {
  change: QuoteRequestNotificationChange;
  /** The history entry this change wrote; the records name it (rule 5). */
  sourceEvent: Pick<QuoteRequestEvent, 'id' | 'eventType' | 'payload' | 'createdAt'>;
  rfq: NotifiedQuoteRequest;
  /** The customer account whose action caused the change, or `null` for an operator or the system. */
  actor: { customerAccountId: string } | null;
  /**
   * `specs/199-quote-request-parties/` (contracts/admin-api.md §3) — tell the request's contact
   * alone, while the customer-side rule still names them: a contact change announces `prepared`
   * to the new contact, not again to the Organization's other viewers. Required for a source
   * entry of the row's `contactSourceEventTypes`, refused for any other.
   */
  contactOnly?: boolean;
  /**
   * {@link RfqNotificationService.sidesOf} the change, read before the caller's
   * transaction opened. Absent, they are read here, on another connection.
   */
  sides?: NotificationSides;
}

/** Who stands on each side of a change; empty for a side its matrix row does not tell. */
export interface NotificationSides {
  readonly customer: readonly string[];
  readonly operator: readonly string[];
}

export interface PlannedNotification {
  recipientKind: NotificationRecipientKind;
  recipientId: string;
  channel: QuoteRequestNotificationChannel;
}

/**
 * The matrix row of `change` applied to resolved sides: one cell per
 * (recipient, channel), de-duplicated per channel, the actor removed where the
 * cell says `customer_except_actor`. Pure; `channels` limits the result.
 */
export function plannedNotifications(
  change: QuoteRequestNotificationChange,
  sides: { customer: readonly string[]; operator: readonly string[] },
  actorCustomerAccountId: string | null,
  channels: readonly QuoteRequestNotificationChannel[] = RECORDED_CHANNELS,
): PlannedNotification[] {
  const row = NOTIFICATION_MATRIX[change];
  const planned: PlannedNotification[] = [];
  for (const channel of channels) {
    const audience = row.channels[channel];
    if (audience === null) continue;
    const ids = audience === 'operator' ? sides.operator : sides.customer;
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      if (audience === 'customer_except_actor' && id === actorCustomerAccountId) continue;
      planned.push({ recipientKind: channelSide(channel), recipientId: id, channel });
    }
  }
  return planned;
}

/**
 * Records who is to be told about a quote request change —
 * `specs/179-rfq-and-customer-notifications/` FR-001 – FR-007. One
 * `quote_request_notifications` row per matrix cell, `pending`, for the
 * delivery worker to close.
 *
 * There is **no path of its own**: the rows are persisted into the caller's
 * EntityManager and commit or roll back with the change they announce. A
 * unique violation is not absorbed — a caller names a history entry it has
 * just written, which no earlier attempt can have used.
 */
export class RfqNotificationService {
  constructor(private readonly recipients: NotificationRecipientResolver) {}

  /**
   * The sides `change` tells. The reads go through other modules' ports, each on
   * a connection of its own, so a write that many buyers may make at once asks
   * before it opens its transaction and hands the answer to {@link record}.
   */
  async sidesOf(change: QuoteRequestNotificationChange, rfq: NotifiedParties): Promise<NotificationSides> {
    const row = NOTIFICATION_MATRIX[change];
    const audiences = new Set(RECORDED_CHANNELS.map((channel) => row.channels[channel]));
    return {
      customer:
        audiences.has('customer') || audiences.has('customer_except_actor')
          ? await this.recipients.customerSide(rfq)
          : [],
      operator: audiences.has('operator') ? await this.recipients.operatorSide(rfq) : [],
    };
  }

  /** Returns the number of records written. */
  async record(within: EntityManager, input: RecordNotificationsInput): Promise<number> {
    // Notification delivery bookkeeping — per-recipient delivery records written
    // in the transaction of the audited transition they announce, not an audited
    // domain-state mutation of their own (research R-19); `persistPlanned` writes them.
    assertSourceEvent(input.change, input.sourceEvent, input.contactOnly);
    const { customer: side, operator } = input.sides ?? (await this.sidesOf(input.change, input.rfq));
    const customer = input.contactOnly === true ? side.filter((id) => id === input.rfq.customerAccountId) : side;
    const planned = plannedNotifications(
      input.change,
      { customer, operator },
      input.actor?.customerAccountId ?? null,
    );
    return persistPlanned(within, input, planned);
  }

  /**
   * Issue #1906 — record the **operator side** of a change again, after the
   * request's assignee changed inside the write that recorded it: a command
   * hook on the buyer's `quote_request.create` set it through its data's
   * `assign`. The operator side is resolved from the assignee (research R-5), so
   * the records {@link record} wrote before the hook ran name the wrong people.
   *
   * Only a change's own write may call this: the records it replaces are the
   * ones that write just made — `pending`, uncommitted, never delivered (the
   * delivery kick runs after the commit). The customer side is left as it is.
   * Returns the number of records written.
   */
  async rerecordOperatorSide(within: EntityManager, input: RecordNotificationsInput): Promise<number> {
    // command-coverage-ignore: notification delivery bookkeeping, as `record` —
    // the records of the audited write they announce, replaced inside it.
    assertSourceEvent(input.change, input.sourceEvent);
    const stale = await within.find(QuoteRequestNotification, {
      sourceEventId: input.sourceEvent.id,
      recipientKind: 'admin',
    });
    if (stale.length > 0) {
      within.remove(stale);
      // Before the new rows: one administrator may be in both, and the unique
      // key (source entry, recipient, channel) would refuse the insert.
      await within.flush();
    }
    const row = NOTIFICATION_MATRIX[input.change];
    const channels = RECORDED_CHANNELS.filter((channel) => row.channels[channel] === 'operator');
    if (channels.length === 0) return 0;
    const operator = await this.recipients.operatorSide(input.rfq);
    return persistPlanned(within, input, plannedNotifications(input.change, { customer: [], operator }, null, channels));
  }
}

/** One `pending` record per planned cell, on `within`; returns how many. */
async function persistPlanned(
  within: EntityManager,
  input: RecordNotificationsInput,
  planned: readonly PlannedNotification[],
): Promise<number> {
  // command-coverage-ignore: notification delivery bookkeeping — the records
  // `record` and `rerecordOperatorSide` plan, written in the transaction of the
  // audited transition they announce (research R-19).
  if (planned.length === 0) return 0;
  for (const cell of planned) {
    within.persist(
      within.create(QuoteRequestNotification, {
        organizationId: input.rfq.organizationId,
        quoteRequestId: input.rfq.id,
        sourceEventId: input.sourceEvent.id,
        change: input.change,
        recipientKind: cell.recipientKind,
        recipientId: cell.recipientId,
        channel: cell.channel,
        status: 'pending',
        attempts: 0,
        lastError: null,
        closedAt: null,
        sourceOccurredAt: input.sourceEvent.createdAt,
      }),
    );
  }
  await within.flush();
  return planned.length;
}

/** A caller naming the wrong history entry is a programming error, refused before anything is written. */
function assertSourceEvent(
  change: QuoteRequestNotificationChange,
  sourceEvent: RecordNotificationsInput['sourceEvent'],
  contactOnly?: boolean,
): void {
  const row = NOTIFICATION_MATRIX[change];
  if (row.contactSourceEventTypes?.includes(sourceEvent.eventType as never)) {
    if (contactOnly !== true) {
      throw new Error(`quote request notification '${change}' announced by '${sourceEvent.eventType}' tells the contact only`);
    }
    return;
  }
  if (contactOnly === true) {
    throw new Error(`quote request notification '${change}' tells the contact only for ${row.contactSourceEventTypes?.join(', ') || 'no entry'}`);
  }
  if (sourceEvent.eventType !== row.sourceEventType) {
    throw new Error(
      `quote request notification '${change}' announces a '${row.sourceEventType}' history entry, not '${sourceEvent.eventType}'`,
    );
  }
  for (const [field, value] of Object.entries(row.sourceDiscriminator ?? {})) {
    if (sourceEvent.payload[field] !== value) {
      throw new Error(
        `quote request notification '${change}' announces a '${row.sourceEventType}' entry with ${field} '${value}', not '${String(sourceEvent.payload[field])}'`,
      );
    }
  }
}
