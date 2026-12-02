import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { OrgScoped } from '@endora-commerce/platform/tenancy';
import type {
  ModerationInputDigest,
  OrganizationModerationReason,
  OrganizationModerationTrigger,
  PolicyFailureKind,
} from '@endora-commerce/contracts';
import { randomUUID } from 'crypto';

/**
 * One applied evaluation of the `organizations.moderation` policy point
 * (`specs/188-policy-points/` `data-model.md` §5, research R-15).
 *
 * A row is written only by `organization.moderation.record_evaluation`, and
 * only when that Command found the Organization still `pending_verification`
 * at the version the evaluation noted (FR-039). It is the module's own record
 * of why an Organization was approved or held: the audit entry carries the
 * same codes, and the admin queue and the Organization page read them back
 * from here (`audit-state.md` §3). Codes and ids only — `inputDigest` says
 * what the rules saw, never a tax ID, a name or an e-mail.
 *
 * `@OrgScoped`, after `organization_tax_id_validations`: the Organization is
 * the tenant anchor. Kept for the Organization's lifetime; the foreign key
 * cascades a hard delete.
 */
@OrgScoped()
@Entity({ tableName: 'organization_moderation_evaluations' })
@Index({ name: 'organization_moderation_evaluations_latest_idx', properties: ['organizationId', 'createdAt'] })
export class OrganizationModerationEvaluation {
  [OptionalProps]?: 'id' | 'createdAt' | 'failed' | 'skipped';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  organizationId!: string;

  @Property({ type: 'string', length: 32 })
  trigger!: OrganizationModerationTrigger;

  @Property({ type: 'string', length: 16 })
  verdict!: 'approve' | 'hold';

  /** Sorted by (moduleId, participantId); `codeOwner` is the module whose bundle labels the code. */
  @Property({ type: 'json' })
  reasons!: OrganizationModerationReason[];

  @Property({ type: 'json' })
  failed: Array<{ moduleId: string; participantId: string; kind: PolicyFailureKind }> = [];

  /** The participants of modules that were switched off at the evaluation. */
  @Property({ type: 'json' })
  skipped: Array<{ moduleId: string; participantId: string }> = [];

  @Property({ type: 'json' })
  inputDigest!: ModerationInputDigest;

  /** The Organization's `version` the evaluation was applied at. */
  @Property({ type: 'integer' })
  organizationVersion!: number;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();
}
