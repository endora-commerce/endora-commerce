import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/** What the outcome column holds. A row with nothing to compare is a `pass` with no `expectedUrl` (`services/test-run-store.ts`). */
export type StoredTestOutcome = 'pass' | 'fail' | 'loop' | 'too_many_hops' | 'left_allowed_hosts' | 'restricted_not_checked' | 'error';

/**
 * One row of a live tester run (`specs/213-url-redirects/data-model.md` §5), deleted with its
 * run. `finalUrl` and every hop URL are remote values: the results CSV writes them through
 * `csvCell`.
 */
@GlobalEntity()
@Entity({ tableName: 'url_redirect_test_results' })
export class UrlRedirectTestResult {
  [OptionalProps]?: 'expectedUrl' | 'firstStatus' | 'hops' | 'finalUrl' | 'finalStatus' | 'errorCode' | 'chain';

  @PrimaryKey({ type: 'uuid' })
  runId!: string;

  @PrimaryKey({ type: 'integer' })
  rowNumber!: number;

  @Property({ type: 'string', length: 2048 })
  inputUrl!: string;

  @Property({ type: 'string', length: 2048, nullable: true })
  expectedUrl: string | null = null;

  @Property({ type: 'smallint', nullable: true })
  firstStatus: number | null = null;

  @Property({ type: 'smallint' })
  hops: number = 0;

  @Property({ type: 'string', length: 2048, nullable: true })
  finalUrl: string | null = null;

  @Property({ type: 'smallint', nullable: true })
  finalStatus: number | null = null;

  @Property({ type: 'string', length: 24 })
  outcome!: StoredTestOutcome;

  @Property({ type: 'string', length: 64, nullable: true })
  errorCode: string | null = null;

  /** Each hop: `{ url, status }`. */
  @Property({ type: 'json', columnType: 'jsonb' })
  chain: Array<{ url: string; status: number }> = [];
}
