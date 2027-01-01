import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '../../tenancy/org-scoped.decorator.js';
import { randomUUID } from 'crypto';

/**
 * Row in the audit log of sensitive operations (FR-084, R-12).
 * Never soft-deleted — accounting + audit retention ≥ 5 years per spec assumptions.
 */
@GlobalEntity()
@Entity({ tableName: 'audit_log_entries' })
export class AuditLogEntry {
  [OptionalProps]?: 'id' | 'actedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /** The Admin User who performed the action. Null for system-initiated entries. */
  @Property({ type: 'uuid', nullable: true })
  @Index()
  actorAdminUserId?: string | null;

  /**
   * The Customer Account being acted upon by the Admin User during Impersonation (R-12).
   * Non-null entries describe operations performed on behalf of the Customer.
   */
  @Property({ type: 'uuid', nullable: true })
  @Index()
  impersonatedCustomerAccountId?: string | null;

  /**
   * The Customer Account that performed the action **for itself** — a storefront
   * member acting in their own Organization (`specs/170-organization-roles/`,
   * research R-21, SC-006). Null for operator, system and API-key entries, and
   * under impersonation, which the two columns above record.
   */
  @Property({ type: 'uuid', nullable: true })
  actorCustomerAccountId?: string | null;

  /**
   * The code of the integration that asked for the write through an aggregate
   * port (`specs/186-aggregate-ports/` R-4; issue #2672) — what tells
   * integrations apart when the actor is the system. A code, never free text;
   * set only from `Command.callerSource` by the Command Bus or from
   * `RecordAuditInput`. Null when no caller named one, and on every entry
   * recorded before the column, whose after-state may still carry the code as
   * `source`.
   */
  @Property({ type: 'string', length: 64, nullable: true })
  callerSource?: string | null;

  @Property({ type: 'datetime' })
  @Index()
  actedAt: Date = new Date();

  /**
   * Screaming-snake-case action identifier, e.g. `price.update`, `permission.change`,
   * `credit_limit.adjust`, `impersonation.start`, `impersonation.end`.
   */
  @Property({ type: 'string', length: 120 })
  @Index()
  action!: string;

  /** Polymorphic pointer to the affected entity. */
  @Property({ type: 'string', length: 120 })
  objectType!: string;

  @Property({ type: 'string', length: 120 })
  @Index()
  objectId!: string;

  /** Diff-friendly snapshot of the affected fields before the mutation. */
  @Property({ type: 'json', nullable: true })
  stateBefore?: Record<string, unknown> | null;

  @Property({ type: 'json', nullable: true })
  stateAfter?: Record<string, unknown> | null;

  @Property({ type: 'string', length: 45, nullable: true })
  ipAddress?: string | null;

  @Property({ type: 'string', length: 255, nullable: true })
  userAgent?: string | null;

  /** Correlation id from the inbound request (X-Request-Id). */
  @Property({ type: 'string', length: 64, nullable: true })
  requestId?: string | null;
}
