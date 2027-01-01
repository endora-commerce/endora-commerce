import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type {
  OrganizationJoinRequestDecidedByKind,
  OrganizationJoinRequestOperatorReason,
  OrganizationJoinRequestOrigin,
  OrganizationJoinRequestRouting,
  OrganizationJoinRequestState,
} from '@endora-commerce/contracts';
import { OrgScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * A registrant's request to join an Organization that already holds the tax ID
 * they registered with (`specs/191-membership-join-requests/`, data-model §1).
 *
 * The request is the **target's** record (research R-13): `@OrgScoped` on
 * `organizationId`, read by its company administrators under their ambient
 * filter and by operators through reach. The registrant reads their own
 * through one system-scope hatch constrained by their account id. The
 * placement an approval chose (the target or one of its branches) is recorded
 * in `placementOrganizationId`, which is **not** a tenant anchor.
 *
 * Constraints the migration holds: one open request per account (partial
 * unique index, `409 ORGANIZATION_JOIN_REQUEST_OPEN`); `routing` set once
 * submitted (`pending`, `approved`, `rejected`); `decidedAt` set iff final; the placement and
 * the granted role set iff `approved` (research R-31).
 */
@OrgScoped()
@Entity({ tableName: 'organization_join_requests' })
@Index({ name: 'organization_join_requests_target_state_created_idx', properties: ['organizationId', 'state', 'createdAt'] })
@Index({ name: 'organization_join_requests_state_expires_idx', properties: ['state', 'expiresAt'] })
export class OrganizationJoinRequest {
  [OptionalProps]?:
    | 'id'
    | 'state'
    | 'routing'
    | 'operatorReason'
    | 'requestedName'
    | 'note'
    | 'salesChannelId'
    | 'decidedAt'
    | 'decidedByKind'
    | 'decidedById'
    | 'rejectionReason'
    | 'placementOrganizationId'
    | 'grantedOrganizationRoleId'
    | 'submittedAt'
    | 'version'
    | 'createdAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /** The target — the Organization asked to be joined. */
  @Property({ type: 'uuid' })
  organizationId!: string;

  /** The registrant. */
  @Property({ type: 'uuid' })
  @Index({ name: 'organization_join_requests_customer_account_idx' })
  customerAccountId!: string;

  @Property({ type: 'string', length: 32 })
  state: OrganizationJoinRequestState = 'awaiting_email_confirmation';

  @Property({ type: 'string', length: 32 })
  origin!: OrganizationJoinRequestOrigin;

  /** Set at `submit`, never re-read (research R-12). */
  @Property({ type: 'string', length: 32, nullable: true })
  routing?: OrganizationJoinRequestRouting | null = null;

  @Property({ type: 'string', length: 32, nullable: true })
  operatorReason?: OrganizationJoinRequestOperatorReason | null = null;

  /** The tax ID the registrant entered, normalised; shown back to them. */
  @Property({ type: 'string', length: 32 })
  requestedTaxId!: string;

  /** Free text the registrant typed; erased on anonymisation. */
  @Property({ type: 'string', length: 255, nullable: true })
  requestedName?: string | null = null;

  /** Free text to the deciders; erased on anonymisation. */
  @Property({ type: 'string', length: 500, nullable: true })
  note?: string | null = null;

  @Property({ type: 'uuid', nullable: true })
  salesChannelId?: string | null = null;

  /** The registrant's language at creation — the notices' fallback. */
  @Property({ type: 'string', length: 8 })
  language!: string;

  @Property({ type: 'datetime', nullable: true })
  decidedAt?: Date | null = null;

  // merge-participation: no-host-reference — names an admin user or a customer account (OrganizationJoinRequestDecidedByKind; organization_administrator is a person), never an Organization
  @Property({ type: 'string', length: 32, nullable: true })
  decidedByKind?: OrganizationJoinRequestDecidedByKind | null = null;

  /** The deciding customer account or admin user; `null` for `system`. */
  @Property({ type: 'uuid', nullable: true })
  decidedById?: string | null = null;

  /** Free text; erased on anonymisation. */
  @Property({ type: 'string', length: 500, nullable: true })
  rejectionReason?: string | null = null;

  /** Approved only: the target or one of its branches (research R-27 – R-31). */
  @Property({ type: 'uuid', nullable: true })
  @Index({ name: 'organization_join_requests_placement_idx' })
  placementOrganizationId?: string | null = null;

  /** Approved only: a role of the placement; no foreign key, so a later deleted role leaves history readable. */
  @Property({ type: 'uuid', nullable: true })
  grantedOrganizationRoleId?: string | null = null;

  @Property({ type: 'datetime', nullable: true })
  submittedAt?: Date | null = null;

  /** `createdAt + expiry_days`, captured at creation. */
  @Property({ type: 'datetime' })
  expiresAt!: Date;

  /** Starts at 1; bumped by every transition (research R-14). */
  @Property({ type: 'integer' })
  version: number = 1;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
