/**
 * The shared half of every `<module> reencrypt-secrets` command: walk a table
 * in id order, one batch at a time, re-encrypt what is not under the current
 * key, and report three counts.
 *
 * The owning module supplies the three things only it knows — how to load a
 * batch, how one row's stored value is judged and re-encrypted, and how a batch
 * is committed — so no module reaches another's table, and every command
 * prints the same report.
 *
 * Idempotent by construction: a value already under the current key is
 * counted and left alone, so a second run re-encrypts nothing. A value no
 * configured key opens is counted as unreadable and left exactly as stored.
 */

/** What happened to one stored value. `skipped` is "nothing stored" and is not counted. */
export type ReencryptionVerdict = 'reencrypted' | 'already-current' | 'unreadable' | 'skipped';

export interface ReencryptionCounts {
  readonly reencrypted: number;
  readonly alreadyCurrent: number;
  readonly unreadable: number;
}

export const DEFAULT_REENCRYPTION_BATCH_SIZE = 500;

export interface ReencryptInBatchesOptions<Row extends { readonly id: string }> {
  readonly batchSize?: number | undefined;
  /** Count only: `reencrypt` is called with `apply = false` and nothing is committed. */
  readonly dryRun: boolean;
  /** The next `limit` rows whose id sorts after `afterId` (`null` = from the start), in id order. */
  loadBatch(afterId: string | null, limit: number): Promise<readonly Row[]>;
  /**
   * Judge one row and, when `apply` is true, write the re-encrypted value onto
   * it. A row holding several values may report several verdicts.
   */
  reencrypt(row: Row, apply: boolean): ReencryptionVerdict | readonly ReencryptionVerdict[];
  /** Persist the batch just processed. Called only when not a dry run. */
  commitBatch(rows: readonly Row[]): Promise<void>;
}

export async function reencryptInBatches<Row extends { readonly id: string }>(
  options: ReencryptInBatchesOptions<Row>,
): Promise<ReencryptionCounts> {
  const limit = options.batchSize ?? DEFAULT_REENCRYPTION_BATCH_SIZE;
  let reencrypted = 0;
  let alreadyCurrent = 0;
  let unreadable = 0;
  let afterId: string | null = null;
  for (;;) {
    const batch = await options.loadBatch(afterId, limit);
    if (batch.length === 0) break;
    for (const row of batch) {
      const verdicts = options.reencrypt(row, !options.dryRun);
      for (const verdict of typeof verdicts === 'string' ? [verdicts] : verdicts) {
        if (verdict === 'reencrypted') reencrypted += 1;
        else if (verdict === 'already-current') alreadyCurrent += 1;
        else if (verdict === 'unreadable') unreadable += 1;
      }
    }
    if (!options.dryRun) await options.commitBatch(batch);
    afterId = batch[batch.length - 1]!.id;
    if (batch.length < limit) break;
  }
  return { reencrypted, alreadyCurrent, unreadable };
}

export interface ReencryptionArgs {
  readonly dryRun: boolean;
  readonly batchSize: number;
}

/** `--dry-run` and `--batch-size=<n>`; anything else is refused. */
export function parseReencryptionArgs(argv: readonly string[]): ReencryptionArgs | { error: string } {
  let dryRun = false;
  let batchSize = DEFAULT_REENCRYPTION_BATCH_SIZE;
  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg.startsWith('--batch-size=')) {
      const raw = arg.slice('--batch-size='.length);
      const parsed = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(parsed) || parsed < 1) {
        return { error: `--batch-size must be a positive integer (got "${raw}").` };
      }
      batchSize = parsed;
    } else {
      return { error: `Unknown argument: ${arg}. Accepted: --dry-run, --batch-size=<n>.` };
    }
  }
  return { dryRun, batchSize };
}

/** The usage block every `reencrypt-secrets` command prints for `--help`. */
export function reencryptionHelp(command: string, subject: string, variable: string): string {
  return `usage: ${command} [--dry-run] [--batch-size=<n>]

Re-encrypts every stored ${subject} under the current ${variable}, reading
values written under a key listed in ${variable}_PREVIOUS. Idempotent: a value
already under the current key is left alone.

  --dry-run         count what would be re-encrypted and write nothing
  --batch-size=<n>  rows per batch (default ${DEFAULT_REENCRYPTION_BATCH_SIZE})

Exits 1 when any stored value is unreadable with the configured keys: add the
key it names to ${variable}_PREVIOUS before removing anything.`;
}

export interface ReencryptionReport {
  readonly subject: string;
  readonly keyId: string;
  readonly dryRun: boolean;
  readonly counts: ReencryptionCounts;
  /** One line per unreadable value, naming where it is stored and why. */
  readonly unreadable: readonly string[];
}

/** The lines a `reencrypt-secrets` command prints. */
export function formatReencryptionReport(report: ReencryptionReport): string[] {
  const lines = [
    ...(report.dryRun ? ['Dry run: the counts below are what a run would do; nothing was written.'] : []),
    `Stored ${report.subject}, current key id ${report.keyId}:`,
    `  re-encrypted:    ${report.counts.reencrypted}`,
    `  already current: ${report.counts.alreadyCurrent}`,
    `  unreadable:      ${report.counts.unreadable}`,
  ];
  for (const line of report.unreadable) lines.push(`    ${line}`);
  return lines;
}
