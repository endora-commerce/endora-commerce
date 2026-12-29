import type { EntityManager } from '@mikro-orm/postgresql';
import { anyRowExists, type WorkRows } from './scheduled-work-probe.js';

/**
 * The anonymized accounts whose audit history was last erased by redaction
 * rules older than `version` (issue #3585), as a row source — **the one
 * statement of that rule**. `history_redaction_version` is `null` for an
 * account never redacted under a version, which covers every account
 * anonymized before the column existed.
 *
 * `CustomerAccountReadService.listDueForHistoryRedaction` lists through it, in
 * id order and bounded, and {@link HistoryRedactionWorkProbe} asks through it,
 * so the sweep's question cannot drift from its work list. The version filter
 * is the cursor: a written version takes an account off the source, so the
 * next batch starts where the previous one stopped.
 */
export function dueForHistoryRedaction(version: number): WorkRows {
  return {
    from:
      'from "customer_accounts" where "anonymized_at" is not null' +
      ' and ("history_redaction_version" is null or "history_redaction_version" < ?)',
    params: [version],
  };
}

/**
 * The sweep tick's question for this work, asked outside any tenant scope
 * (issue #857; `docs/docs/architecture/tenant-scoping.md` § *A scheduled tick
 * with nothing to do enters no scope*). It learns one bit, through
 * `anyRowExists`, over the work list's own row source.
 */
export class HistoryRedactionWorkProbe {
  constructor(private readonly emFactory: () => EntityManager) {}

  async hasDueForHistoryRedaction(version: number): Promise<boolean> {
    return anyRowExists(this.emFactory(), [dueForHistoryRedaction(version)]);
  }
}
