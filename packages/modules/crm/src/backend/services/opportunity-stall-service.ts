import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminUserReadPort, AdminUserRecord, PermissionReadPort } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { effectiveOpportunityValueSql } from '../domain/effective-value.js';
import {
  STALL_LATE_LIMIT_MS,
  currentStayLateralSql,
  stallCrossingSql,
  stallOriginSql,
  stalledPredicateSql,
  type StallSqlInput,
} from '../domain/opportunity-stall.js';
import type { AdminReach } from './admin-reach.js';
import { crmNotificationText, type CrmNotifier } from './crm-notifier.js';
import { isActiveAdministrator } from './opportunity-assignment-service.js';
import { anyRowExists, type WorkRows } from './scheduled-work-probe.js';

/** How often the stall job runs (owner ruling on OQ-5). A constant: nobody has asked to tune it. */
export const STALL_CHECK_EVERY_MS = 15 * 60 * 1000;

/** A claim whose delivery was not settled within this long was interrupted, and is never tried again. */
export const STALL_CLAIM_STALE_MS = 10 * 60 * 1000;

/** The most facts one pass claims. The next tick takes the rest. */
export const STALL_CLAIM_BATCH = 100;

/** More bell entries than this for one recipient in one pass become one summary (FR-026, OQ-5). */
export const STALL_DIGEST_ABOVE = 5;

/** What somebody must hold to be told: an entry is a call to come and look at the Opportunity. */
export const STALL_RECIPIENT_PERMISSION = 'crm:read';

/** What a settled claim came to (`crm_opportunity_stalls.alert_state`). */
export type StallAlertOutcome = 'bell' | 'digest' | 'no_recipient' | 'not_present' | 'ended';

export interface OpportunityStallServiceDeps {
  emFactory: () => EntityManager;
  commandBus: CommandBus;
  /** `admin_users`' port — whether a candidate is an active administrator. Lazy, never captured. */
  adminUsers: Pick<AdminUserReadPort, 'findByIds'>;
  /** `admin_roles`' port — whether a candidate holds `crm:read`. Lazy, never captured. */
  permissions: Pick<PermissionReadPort, 'listPermissions'>;
  /** Whether a candidate reaches the Opportunity's Organization — asked of the **recipient**. */
  canReach: AdminReach;
  /**
   * The representative the default-assignee rule chooses for an Organization today
   * (`OpportunityAssignmentService.resolveDefault(organizationId, null)`), or `null`.
   */
  defaultRepresentative: (organizationId: string) => Promise<string | null>;
  notifier: CrmNotifier;
  /** Whether quote-led mode is on: the definition's exclusion applies only then. */
  quoteLedOn: () => Promise<boolean>;
  /** Where a delivery that had to be given back is reported. */
  log: (message: string, context: Record<string, unknown>) => void;
}

/** A fact this pass has claimed, with what its delivery needs — read in the claiming statement. */
export interface StallClaim {
  id: string;
  opportunityId: string;
  number: string;
  organizationId: string;
  assignedAdminUserId: string | null;
  /** The status's default name, or its code when the status is gone. */
  statusName: string;
  thresholdDays: number;
}

export interface OpportunityStallSweepSummary {
  /** Facts recorded by this pass's detection, whatever their origin. */
  recorded: number;
  /** Claims found unsettled after ten minutes, and marked `interrupted`. */
  interrupted: number;
  /** Alerts still waiting more than 24 hours after their crossing, settled as `late` and never sent. */
  lapsed: number;
  claimed: number;
  /** Claims given back for the next tick: it is known nothing was written for them. */
  released: number;
  /** Claims no longer this pass's when their turn came. */
  withdrawn: number;
  outcomes: Record<StallAlertOutcome, number>;
}

interface ClaimedRow {
  id: string;
  opportunity_id: string;
  number: string;
  organization_id: string;
  assigned_admin_user_id: string | null;
  status_name: string | null;
  status_code: string;
  threshold_days: number;
}

/** Who is told about a claim, and how they came to be the one. */
interface Recipient {
  admin: AdminUserRecord;
  via: 'assignee' | 'default';
}

/**
 * The detect predicate's row source: stalled now, and no fact for the stay yet. `extra` is one
 * more join the detection's insert reads beside it (the origin), with its parameters.
 */
function undetectedStays(input: StallSqlInput, extra: { join: string; params: readonly unknown[] } = { join: '', params: [] }): WorkRows {
  const stalled = stalledPredicateSql({ o: 'o', s: 's', cur: 'cur' }, input);
  return {
    from: `from "crm_opportunities" o
      join "crm_opportunity_statuses" s on s."code" = o."status_code"
      cross join ${currentStayLateralSql('o', 'cur')}${extra.join}
     where ${stalled.sql}
       and not exists (select 1 from "crm_opportunity_stalls" f where f."status_history_id" = cur."id")`,
    params: [...extra.params, ...stalled.params],
  };
}

/** Facts waiting to be delivered. */
const pendingFacts: WorkRows = { from: `from "crm_opportunity_stalls" f where f."alert_state" = 'pending'`, params: [] };

/** Claims nobody settled within ten minutes: a pass died between claim and settle. */
function staleClaims(now: Date): WorkRows {
  return {
    from: `from "crm_opportunity_stalls" f where f."alert_state" = 'sending' and f."alert_handled_at" < ?::timestamptz`,
    params: [new Date(now.getTime() - STALL_CLAIM_STALE_MS)],
  };
}

/**
 * The stall job (`specs/224-crm-stalled-opportunities/` FR-020 – FR-028,
 * `contracts/stall-detection.md` §2 – §4): records one fact per stay that became stalled and tells
 * one person about it once.
 *
 * **One pass, four steps** — the event reminder's shape with a fact in place of an Event:
 *
 * 1. **detect** — one Command inserting the fact of every stay stalled now that has none, `on
 *    conflict do nothing` on the stay's unique key, with its origin decided by the definition's
 *    `stallOrigin` in SQL: `baseline` (crossed before the threshold took its value) and `late`
 *    (found more than 24 hours after crossing) are recorded `silent` and told to nobody;
 * 2. **claim** — one Command marking `interrupted` the claims unsettled for ten minutes, one
 *    settling as `late` (silent) every alert still pending more than 24 hours after its crossing
 *    — the limit a fact is recorded `late` by, so nothing that old is sent and no pass finds it
 *    again — then taking up to {@link STALL_CLAIM_BATCH} pending facts `for update skip locked`
 *    and committing;
 * 3. **deliver** — outside any transaction: a claim whose stay is over or no longer stalled is
 *    `ended`; otherwise the recipient (assignee, else the default representative) is told, one
 *    entry each, or one summary above {@link STALL_DIGEST_ABOVE};
 * 4. **settle** — Commands guarded by this pass's claim stamp, recording what happened, or giving
 *    a claim back when it is known nothing was written.
 *
 * **At most once.** A fact is claimed and committed before anything reaches the bell; a pass that
 * dies between the two leaves `sending`, which a later pass marks `interrupted` and never retries.
 * The three Commands are bookkeeping about derived facts and write no audit entry, as the
 * reminder's are.
 */
export class OpportunityStallService {
  constructor(private readonly deps: OpportunityStallServiceDeps) {}

  /**
   * Whether a {@link sweep} at `now` would do anything — **yes or no, and nothing else** (issue
   * #120). Asked before the worker opens its system scope, so a tick with nothing to do enters
   * none; one bit through `anyRowExists`, over the pass's own three row sources.
   */
  async hasStallWork(now: Date = new Date()): Promise<boolean> {
    const quoteLedOn = await this.deps.quoteLedOn();
    return anyRowExists(this.deps.emFactory(), [undetectedStays({ now, quoteLedOn }), pendingFacts, staleClaims(now)]);
  }

  /** One pass. `now` is the clock, handed in so that a test needs no sleep. */
  async sweep(now: Date = new Date()): Promise<OpportunityStallSweepSummary> {
    const summary: OpportunityStallSweepSummary = {
      recorded: 0,
      interrupted: 0,
      lapsed: 0,
      claimed: 0,
      released: 0,
      withdrawn: 0,
      outcomes: { bell: 0, digest: 0, no_recipient: 0, not_present: 0, ended: 0 },
    };
    const quoteLedOn = await this.deps.quoteLedOn();
    summary.recorded = await this.detect(now, quoteLedOn);
    summary.interrupted = await this.interruptStale(now);
    summary.lapsed = await this.lapseOverdue(now);
    const claims = await this.claimDue(now);
    summary.claimed = claims.length;
    if (claims.length === 0) return summary;

    // Every claim this pass still holds and has not settled; whatever is left here when the pass
    // stops — normally or not — is given back: nothing was written for it.
    const unsettled = new Map(claims.map((claim) => [claim.id, claim]));
    const settle = async (ids: string[], outcome: StallAlertOutcome | null, recipient: string | null) => {
      if (ids.length === 0) return;
      for (const id of ids) unsettled.delete(id);
      await this.settle(ids, outcome, recipient, now);
      if (outcome === null) summary.released += ids.length;
      else summary.outcomes[outcome] += ids.length;
    };

    try {
      const held = await this.held(claims, now, quoteLedOn);
      for (const claim of claims) {
        if (!held.has(claim.id)) {
          unsettled.delete(claim.id);
          summary.withdrawn += 1;
        }
      }
      await settle(
        claims.filter((claim) => held.get(claim.id) === false).map((claim) => claim.id),
        'ended',
        null,
      );

      // Who is told, per claim; a lookup that fails gives that claim back and costs nobody else.
      const byRecipient = new Map<string, { admin: AdminUserRecord; claims: Array<StallClaim & { via: Recipient['via'] }> }>();
      for (const claim of claims.filter((candidate) => held.get(candidate.id) === true)) {
        let recipient: Recipient | null;
        try {
          recipient = await this.recipientOf(claim);
        } catch (error) {
          rethrowIfModuleDisabled(error);
          this.deps.log('crm: the recipient of a stalled-opportunity alert could not be resolved', {
            stallId: claim.id,
            opportunityId: claim.opportunityId,
            error: error instanceof Error ? error.message : String(error),
          });
          await settle([claim.id], null, null);
          continue;
        }
        if (recipient === null) {
          await settle([claim.id], 'no_recipient', null);
          continue;
        }
        const group = byRecipient.get(recipient.admin.id) ?? { admin: recipient.admin, claims: [] };
        group.claims.push({ ...claim, via: recipient.via });
        byRecipient.set(recipient.admin.id, group);
      }

      for (const { admin, claims: told } of byRecipient.values()) {
        if (told.length > STALL_DIGEST_ABOVE) {
          await this.#tell(
            told.map((claim) => claim.id),
            admin.id,
            'digest',
            () =>
              this.deps.notifier.notify({
                kind: 'crm.opportunity.stalled_digest',
                targetAdminUserId: admin.id,
                ...crmNotificationText.stalledDigest({
                  count: told.length,
                  unassigned: told.filter((claim) => claim.via === 'default').length,
                }),
              }),
            settle,
          );
          continue;
        }
        for (const claim of told) {
          const text = { number: claim.number, status: claim.statusName, days: claim.thresholdDays };
          await this.#tell([claim.id], admin.id, 'bell', () =>
            this.deps.notifier.notify({
              kind: claim.via === 'assignee' ? 'crm.opportunity.stalled' : 'crm.opportunity.stalled_unassigned',
              targetAdminUserId: admin.id,
              opportunityId: claim.opportunityId,
              ...(claim.via === 'assignee' ? crmNotificationText.stalled(text) : crmNotificationText.stalledUnassigned(text)),
            }),
            settle,
          );
        }
      }
    } finally {
      // A pass that stops early gives back what it claimed and never reached.
      const unreached = [...unsettled.keys()];
      if (unreached.length > 0) {
        unsettled.clear();
        await this.settle(unreached, null, null, now);
        summary.released += unreached.length;
      }
    }
    return summary;
  }

  /** One bell write and its settlement: recorded, the bell off, or — when it threw — given back. */
  async #tell(
    ids: string[],
    recipientId: string,
    delivered: 'bell' | 'digest',
    write: () => Promise<'recorded' | 'not-present'>,
    settle: (ids: string[], outcome: StallAlertOutcome | null, recipient: string | null) => Promise<void>,
  ): Promise<void> {
    let answer: 'recorded' | 'not-present';
    try {
      answer = await write();
    } catch (error) {
      rethrowIfModuleDisabled(error);
      this.deps.log('crm: a stalled-opportunity alert could not be written; it is given back', {
        stallIds: ids,
        recipientId,
        error: error instanceof Error ? error.message : String(error),
      });
      await settle(ids, null, null);
      return;
    }
    await settle(ids, answer === 'recorded' ? delivered : 'not_present', recipientId);
  }

  /**
   * Who is told (FR-022): the assignee, else the representative the default-assignee rule picks
   * for the Organization today — the first who is an active administrator, holds `crm:read` (or
   * `*`) and reaches the Organization now. `null`: nobody qualifies.
   */
  async recipientOf(claim: StallClaim): Promise<Recipient | null> {
    const qualifies = async (id: string | null): Promise<AdminUserRecord | null> => {
      if (id === null) return null;
      const [admin] = await this.deps.adminUsers.findByIds([id]);
      if (!isActiveAdministrator(admin)) return null;
      const held = await this.deps.permissions.listPermissions(admin.id);
      if (!held.includes('*') && !held.includes(STALL_RECIPIENT_PERMISSION)) return null;
      return (await this.deps.canReach(admin.id, claim.organizationId)) ? admin : null;
    };
    const assignee = await qualifies(claim.assignedAdminUserId);
    if (assignee) return { admin: assignee, via: 'assignee' };
    const fallbackId = await this.deps.defaultRepresentative(claim.organizationId);
    if (fallbackId === null || fallbackId === claim.assignedAdminUserId) return null;
    const fallback = await qualifies(fallbackId);
    return fallback ? { admin: fallback, via: 'default' } : null;
  }

  /**
   * Step 1: record the fact of every stay stalled now that has none. The only insert into the
   * table; the unique key on the stay makes a second fact impossible whatever runs beside it.
   */
  async detect(now: Date, quoteLedOn: boolean): Promise<number> {
    return this.deps.commandBus.run({
      action: 'crm.opportunity_stall.detect',
      objectType: 'crm_opportunity_stall',
      objectId: 'sweep',
      run: async ({ em }) => {
        const crossing = stallCrossingSql({ s: 's', cur: 'cur' });
        const origin = stallOriginSql(crossing, 's', now);
        const rows = undetectedStays(
          { now, quoteLedOn },
          { join: ` cross join lateral (select ${origin.sql} as "origin") x`, params: origin.params },
        );
        const inserted = (await em.execute(
          `insert into "crm_opportunity_stalls"
             ("id", "opportunity_id", "status_history_id", "status_code", "entered_at", "threshold_days", "crossed_at",
              "recorded_at", "origin", "assigned_admin_user_id", "currency", "value", "win_probability", "alert_state")
           select gen_random_uuid(), o."id", cur."id", o."status_code", cur."changed_at", s."stall_threshold_days",
                  ${crossing}, ?::timestamptz, x."origin", o."assigned_admin_user_id", o."currency",
                  ${effectiveOpportunityValueSql('o')}, s."win_probability",
                  case when x."origin" = 'crossed' then 'pending' else 'silent' end
             ${rows.from}
           on conflict ("status_history_id") do nothing
           returning "id"`,
          [now, ...rows.params],
        )) as unknown[];
        return { result: inserted.length, skipAudit: true };
      },
    });
  }

  /** Step 2a: claims nobody settled within ten minutes are `interrupted`, never retried. */
  async interruptStale(now: Date): Promise<number> {
    return this.deps.commandBus.run({
      action: 'crm.opportunity_stall.claim',
      objectType: 'crm_opportunity_stall',
      objectId: 'sweep',
      run: async ({ em }) => {
        const stale = staleClaims(now);
        const rows = (await em.execute(
          `update "crm_opportunity_stalls" f set "alert_state" = 'interrupted' where f."id" in (select f."id" ${stale.from}) returning f."id"`,
          [...stale.params],
        )) as unknown[];
        return { result: rows.length, skipAudit: true };
      },
    });
  }

  /**
   * Step 2b: an alert still pending more than 24 hours after its crossing — the bell kept failing,
   * or the job was away — is settled as `late` and silent, as a crossing first found that late is
   * recorded (FR-024): nothing that old is sent, and no later pass finds it again.
   */
  async lapseOverdue(now: Date): Promise<number> {
    return this.deps.commandBus.run({
      action: 'crm.opportunity_stall.claim',
      objectType: 'crm_opportunity_stall',
      objectId: 'sweep',
      run: async ({ em }) => {
        const rows = (await em.execute(
          `update "crm_opportunity_stalls" set "origin" = 'late', "alert_state" = 'silent'
            where "alert_state" = 'pending' and "crossed_at" < ?::timestamptz
            returning "id"`,
          [new Date(now.getTime() - STALL_LATE_LIMIT_MS)],
        )) as unknown[];
        return { result: rows.length, skipAudit: true };
      },
    });
  }

  /**
   * Step 2c: claim what is pending, and commit before anything is delivered. The lock is on the
   * fact rows alone, and `skip locked` makes two passes split the rows instead of waiting.
   */
  async claimDue(now: Date): Promise<StallClaim[]> {
    return this.deps.commandBus.run({
      action: 'crm.opportunity_stall.claim',
      objectType: 'crm_opportunity_stall',
      objectId: 'sweep',
      run: async ({ em }) => {
        const rows = (await em.execute(
          `select f."id", f."opportunity_id", f."status_code", f."threshold_days", o."number", o."organization_id",
                  o."assigned_admin_user_id", s."default_name" as status_name
             from "crm_opportunity_stalls" f
             join "crm_opportunities" o on o."id" = f."opportunity_id"
             left join "crm_opportunity_statuses" s on s."code" = f."status_code"
            where f."alert_state" = 'pending'
            order by f."crossed_at", f."id"
            limit ?
              for update of f skip locked`,
          [STALL_CLAIM_BATCH],
        )) as ClaimedRow[];
        if (rows.length > 0) {
          await em.execute(
            `update "crm_opportunity_stalls" set "alert_state" = 'sending', "alert_handled_at" = ?
              where "id" in (${rows.map(() => '?').join(', ')})`,
            [now, ...rows.map((row) => row.id)],
          );
        }
        const result = rows.map(
          (row): StallClaim => ({
            id: row.id,
            opportunityId: row.opportunity_id,
            number: row.number,
            organizationId: row.organization_id,
            assignedAdminUserId: row.assigned_admin_user_id,
            statusName: row.status_name ?? row.status_code,
            thresholdDays: Number(row.threshold_days),
          }),
        );
        return { result, skipAudit: true };
      },
    });
  }

  /**
   * Step 3's check: of `claims`, the ones this pass still holds (its stamp, `sending` or
   * `interrupted`), each with whether its stay is still the Opportunity's current one and still
   * stalled **now** under the definition. A claim absent from the answer is not this pass's.
   */
  async held(claims: StallClaim[], now: Date, quoteLedOn: boolean): Promise<Map<string, boolean>> {
    const stalled = stalledPredicateSql({ o: 'o', s: 's', cur: 'cur' }, { now, quoteLedOn });
    const rows = (await this.deps.emFactory().execute(
      `select f."id", coalesce(cur."id" = f."status_history_id" and ${stalled.sql}, false) as current
         from "crm_opportunity_stalls" f
         join "crm_opportunities" o on o."id" = f."opportunity_id"
         left join "crm_opportunity_statuses" s on s."code" = o."status_code"
         left join ${currentStayLateralSql('o', 'cur')} on true
        where f."id" in (${claims.map(() => '?').join(', ')})
          and f."alert_handled_at" = ? and f."alert_state" in ('sending', 'interrupted')`,
      [...stalled.params, ...claims.map((claim) => claim.id), now],
    )) as Array<{ id: string; current: boolean }>;
    return new Map(rows.map((row) => [row.id, row.current === true]));
  }

  /**
   * Step 4: what the claims came to — or, for `null`, the claims given back. Only a claim this
   * pass still holds is touched: its own stamp, and `sending` or the `interrupted` a later tick
   * presumed.
   */
  async settle(ids: string[], outcome: StallAlertOutcome | null, recipient: string | null, claimedAt: Date): Promise<void> {
    if (ids.length === 0) return;
    await this.deps.commandBus.run({
      action: 'crm.opportunity_stall.record',
      objectType: 'crm_opportunity_stall',
      objectId: 'sweep',
      run: async ({ em }) => {
        const list = ids.map(() => '?').join(', ');
        if (outcome === null) {
          await em.execute(
            `update "crm_opportunity_stalls" set "alert_state" = 'pending', "alert_handled_at" = null
              where "id" in (${list}) and "alert_handled_at" = ? and "alert_state" in ('sending', 'interrupted')`,
            [...ids, claimedAt],
          );
        } else {
          await em.execute(
            `update "crm_opportunity_stalls" set "alert_state" = ?, "alert_admin_user_id" = ?
              where "id" in (${list}) and "alert_handled_at" = ? and "alert_state" in ('sending', 'interrupted')`,
            [outcome, recipient, ...ids, claimedAt],
          );
        }
        return { result: undefined, skipAudit: true };
      },
    });
  }
}
