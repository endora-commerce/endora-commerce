import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { AuditPort } from '../ports/audit.js';
import { SALES_CHANNEL_AUDIT_ACTIONS } from '@endora-commerce/contracts';
import { SalesChannel } from './sales-channel.entity.js';

/**
 * DefaultChannelReconciler — feature 005 / T013.
 *
 * Boot-time idempotent guarantee that the platform has exactly one
 * `system_default = true` Sales Channel (FR-002, research R-4). The
 * partial unique index on `system_default` (migration 025) prevents two
 * winners; this service handles the "zero winners" case across all
 * possible startup states.
 *
 * Decision tree (run on every backend boot):
 *
 *   1. Zero rows in `sales_channels`
 *      → INSERT a fresh `Default` row with `system_default = true`,
 *        sourced from env var `DEFAULT_SALES_CHANNEL_CODE` (default
 *        `default`). Audit `lifecycle.changed{op:'system-default-promoted'}`.
 *      The insert is idempotent (issue #2130): the API and the worker both
 *      run this at boot, and the process that loses the race decides again
 *      over the row the other inserted, landing in branch 3.
 *
 *   2. ≥1 rows AND none has `system_default = true`
 *      → Promote the lexically-first row by `code` (with a tie-break
 *        toward `code = 'default'`). This handles the upgrade-from-002
 *        case where the seed inserted a channel before this feature
 *        existed. Audit the promotion.
 *
 *   3. Exactly one row has `system_default = true`
 *      → No-op. Idempotent re-runs land here.
 *
 * The reconciler NEVER DEMOTES an already-promoted row, never deletes,
 * and never edits identity. A platform that finds itself with multiple
 * system-default rows (only possible if the partial unique index is
 * missing, e.g. on a partially-migrated DB) leaves the rows alone and
 * emits a critical warning so the operator can intervene — see
 * {@link DefaultChannelReconciliationResult.warning}.
 */

export interface DefaultChannelReconciliationResult {
  /** Action taken in this run. */
  action: 'inserted' | 'promoted' | 'no_change' | 'warning';
  /** The system-default channel after reconciliation, when known. */
  systemDefault?: SalesChannel;
  /** Operator-actionable warning text when the partial unique index is missing or multiple defaults are observed. */
  warning?: string;
}

const DEFAULT_CODE_FALLBACK = 'default';
/**
 * A code the languages dictionary holds on every instance: the `languages`
 * module's init migration seeds `en-US` (as the default language) and `pl-PL`,
 * and every channel write validates each listed code against that table. The
 * fallback was the bare `en` until 2026-10-03, which no dictionary row matched,
 * so a fresh shop's default channel was born unwritable — every PATCH of its
 * languages answered `409 DICTIONARY_ENTRY_NOT_FOUND`, because the unchanged
 * `en` is re-validated with the rest of the list. The `languages` module's
 * `…RepairDefaultChannelLanguage` migration rewrites the rows created before.
 */
const DEFAULT_LANGUAGE_FALLBACK = 'en-US';
const DEFAULT_CURRENCY_FALLBACK = 'EUR';

export interface DefaultChannelReconcilerOptions {
  /**
   * Used by tests whose `languages` / `currencies` seed differs from the
   * `en-US` / `EUR` fallbacks. Production always uses the env-driven
   * fallbacks (research R-4); these overrides are not exposed in
   * `composition.ts`.
   */
  bootstrapDefaults?: {
    code?: string;
    language?: string;
    currency?: string;
  };
}

export class DefaultChannelReconciler {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly auditLogService?: AuditPort,
    private readonly options: DefaultChannelReconcilerOptions = {},
  ) {}

  async run(): Promise<DefaultChannelReconciliationResult> {
    return this.reconcile(true);
  }

  private async reconcile(mayInsert: boolean): Promise<DefaultChannelReconciliationResult> {
    const em = this.emFactory();
    const all = await em.find(SalesChannel, {});

    // Branch 1 — empty table. Insert Default.
    if (all.length === 0 && mayInsert) {
      const inserted = await this.insertDefault(em);
      if (inserted) return { action: 'inserted', systemDefault: inserted };
      // Issue #2130 — another process booting beside this one (the API and
      // the worker both run this reconciler) inserted a channel between the
      // read above and the insert. The table is no longer empty: decide again
      // over what is there now, exactly as a later boot would. Once, so a
      // table emptied again in between cannot loop.
      return this.reconcile(false);
    }
    if (all.length === 0) {
      return {
        action: 'warning',
        warning:
          '[sales_channels] the default channel another process inserted during this boot ' +
          'is gone again; the table is empty. The next boot inserts it.',
      };
    }

    const defaults = all.filter((c) => c.systemDefault);

    // Branch 3 — exactly one already promoted: no-op.
    if (defaults.length === 1) {
      return { action: 'no_change', systemDefault: defaults[0]! };
    }

    // Branch warning — multiple defaults observed (only possible if the
    // partial unique index is missing). Leave them alone, emit a warning.
    if (defaults.length > 1) {
      return {
        action: 'warning',
        warning:
          `[sales_channels] expected at most one row with system_default = true, ` +
          `observed ${defaults.length}. The partial unique index ` +
          `"sales_channels_one_system_default" is likely missing or migration 025 ` +
          `has not been applied. Manual intervention is required.`,
      };
    }

    // Branch 2 — no defaults. Promote the lexically-first row, tie-breaking
    // toward `code = 'default'`.
    const candidates = [...all].sort((a, b) => {
      const aIsDefault = a.code === DEFAULT_CODE_FALLBACK ? 0 : 1;
      const bIsDefault = b.code === DEFAULT_CODE_FALLBACK ? 0 : 1;
      if (aIsDefault !== bIsDefault) return aIsDefault - bIsDefault;
      return a.code.localeCompare(b.code);
    });
    const winner = candidates[0]!;
    winner.systemDefault = true;
    winner.version += 1;
    await em.persist(winner).flush();

    await this.audit(
      winner.id,
      'system-default-promoted',
      `boot-time reconciler promoted "${winner.code}" to system default`,
    );

    return { action: 'promoted', systemDefault: winner };
  }

  /**
   * Insert the default channel, and return it — or `null` when another process
   * inserted a channel first.
   *
   * `on conflict do nothing` is what makes two backends booting side by side
   * safe (issue #2130): both read an empty table, both insert, and without it
   * the slower one dies on `sales_channels_code_unique` and aborts its boot. It
   * names no conflict target on purpose: the row meets two unique indexes, the
   * code and `sales_channels_one_system_default`, and a target naming only one
   * of them would still let the other raise while the two inserts race. Same
   * shape as the `languages` seed (`LanguageSeedService.ensureSeeded`) and the
   * transactional e-mail reconciler (#2066).
   */
  private async insertDefault(em: EntityManager): Promise<SalesChannel | null> {
    const code =
      this.options.bootstrapDefaults?.code ??
      process.env['DEFAULT_SALES_CHANNEL_CODE'] ??
      DEFAULT_CODE_FALLBACK;
    const language =
      this.options.bootstrapDefaults?.language ?? DEFAULT_LANGUAGE_FALLBACK;
    const currency =
      this.options.bootstrapDefaults?.currency ?? DEFAULT_CURRENCY_FALLBACK;

    // Every column is stated rather than left to its default, so the intent is
    // in the code: open to anonymous visitors (feature 154, FR-003), the default
    // language prefixed like every channel created after feature 167 (OR-1),
    // and the legacy `status` column preserved for one release (research R-12).
    // The name is keyed by the channel's own language, like every name the
    // admin writes.
    const inserted = (await em.execute(
      `insert into "sales_channels"
         ("id","code","name","languages","default_language","currencies","default_currency",
          "active","anonymous_access","prefix_default_language","system_default","version",
          "status","created_at","updated_at")
       values (?, ?, ?::jsonb, ?::jsonb, ?, ?::jsonb, ?, true, true, true, true, 1,
               'active', now(), now())
       on conflict do nothing
       returning "id"`,
      [
        randomUUID(),
        code,
        JSON.stringify({ [language]: 'Default' }),
        JSON.stringify([language]),
        language,
        JSON.stringify([currency]),
        currency,
      ],
    )) as Array<{ id: string }>;
    if (inserted.length === 0) return null;
    const channel = await em.findOneOrFail(SalesChannel, { id: inserted[0]!.id });

    await this.audit(
      channel.id,
      'system-default-promoted',
      `boot-time reconciler inserted fresh "${code}" as system default`,
    );

    return channel;
  }

  private async audit(channelId: string, op: string, reason: string): Promise<void> {
    if (!this.auditLogService) return;
    await this.auditLogService.record({
      actorAdminUserId: null,
      action: SALES_CHANNEL_AUDIT_ACTIONS.LIFECYCLE_CHANGED,
      objectType: 'sales_channel',
      objectId: channelId,
      stateAfter: { op, reason },
    });
  }
}
