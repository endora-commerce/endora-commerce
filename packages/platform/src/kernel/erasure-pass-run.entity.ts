import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '../tenancy/org-scoped.decorator.js';

/**
 * How one erasure pass of a module last ended (issue #3966), written by the run itself
 * (`erasure-pass-runs.ts`). The last run failed when `failedAt` is set: the next complete one empties it.
 */
@GlobalEntity()
@Entity({ tableName: 'erasure_pass_runs' })
export class ErasurePassRunRecord {
  @PrimaryKey({ type: 'string', length: 80 })
  moduleId!: string;

  @PrimaryKey({ type: 'string', length: 80 })
  passId!: string;

  /** The end of the last run that left no account behind. */
  @Property({ type: 'Date', nullable: true })
  completedAt?: Date | null = null;

  /** The end of the last run, if it failed or left an account behind. */
  @Property({ type: 'Date', nullable: true })
  failedAt?: Date | null = null;
}
