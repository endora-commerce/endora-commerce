import type { EntityManager } from '@mikro-orm/postgresql';
import type { MfaSubjectRef } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { MfaEnrolment } from '../entities/mfa-enrolment.entity.js';
import { MfaRecoveryCode } from '../entities/mfa-recovery-code.entity.js';
import { mfaAccountObjectType } from '../services/mfa-enrolment-audit-state.js';

/**
 * The two-step verification enrolment writes as Commands (issue #2474). Each
 * records one audit entry about the **account** the enrolment belongs to —
 * `customer_account` or `admin_user`, by id — written by the Command Bus on the
 * write's own transaction, with the actor and the network columns the bus
 * derives (`specs/conventions/audit-state.md` §7).
 *
 * Whatever is secret is prepared by the caller before the transaction opens and
 * reaches a Command only in a form the entry never records: the sealed secret,
 * the recovery codes' hashes. The entries carry no state beyond the counts and
 * booleans in `MFA_ENROLMENT_AUDIT_KEYS`.
 */

/** A TOTP secret sealed to the enrolment row it is stored in. */
export interface SealedMfaSecret {
  /** The enrolment row's id, chosen before the secret was sealed to it. */
  readonly enrolmentId: string;
  readonly ciphertext: Buffer;
  readonly iv: Buffer;
  readonly authTag: Buffer;
}

function onAccount(subject: MfaSubjectRef): { objectType: string; objectId: string } {
  return { objectType: mfaAccountObjectType(subject.subjectType), objectId: subject.subjectId };
}

async function activeEnrolment(
  em: EntityManager,
  subject: MfaSubjectRef,
): Promise<MfaEnrolment | null> {
  return em.findOne(MfaEnrolment, {
    subjectType: subject.subjectType,
    subjectId: subject.subjectId,
    status: 'active',
  });
}

/**
 * `mfa.setup` — begin (or restart) enrolment: replaces any half-finished
 * `pending` enrolment with a new one holding `secret`. Refused with
 * `409 MFA_ALREADY_ENROLLED` while an active enrolment exists.
 */
export function makeMfaSetupCommand(subject: MfaSubjectRef, secret: SealedMfaSecret): Command<void> {
  return {
    action: 'mfa.setup',
    ...onAccount(subject),
    run: async ({ em }) => {
      if (await activeEnrolment(em, subject)) {
        throw new HttpError(409, 'MFA_ALREADY_ENROLLED', 'Two-step verification is already enabled for this account.');
      }
      const pendings = await em.find(MfaEnrolment, {
        subjectType: subject.subjectType,
        subjectId: subject.subjectId,
        status: 'pending',
      });
      for (const pending of pendings) em.remove(pending);
      em.persist(
        em.create(MfaEnrolment, {
          id: secret.enrolmentId,
          subjectType: subject.subjectType,
          subjectId: subject.subjectId,
          status: 'pending',
          secretCiphertext: secret.ciphertext,
          secretIv: secret.iv,
          secretAuthTag: secret.authTag,
        }),
      );
      await em.flush();
      return { result: undefined, before: null, after: null };
    },
  };
}

export interface MfaActivateInput {
  /**
   * The time-step the holder's code matches for the pending enrolment, or
   * `null` when it matches none. Asked on the Command's transaction, of the
   * row it read there.
   */
  readonly acceptedStep: (pending: MfaEnrolment) => number | null;
  /** The hashes of the recovery codes to issue; the codes themselves stay with the caller. */
  readonly recoveryCodeHashes: readonly string[];
}

/**
 * `mfa.enabled` — confirm the pending enrolment with a live code and issue the
 * recovery codes. `400 MFA_NO_PENDING_ENROLMENT` without one,
 * `401 MFA_INVALID_CODE` for a code that does not match; either refusal
 * records nothing.
 */
export function makeMfaActivateCommand(subject: MfaSubjectRef, input: MfaActivateInput): Command<void> {
  return {
    action: 'mfa.enabled',
    ...onAccount(subject),
    run: async ({ em }) => {
      const pending = await em.findOne(MfaEnrolment, {
        subjectType: subject.subjectType,
        subjectId: subject.subjectId,
        status: 'pending',
      });
      if (!pending) {
        throw new HttpError(400, 'MFA_NO_PENDING_ENROLMENT', 'No pending 2FA setup to confirm.');
      }
      const step = input.acceptedStep(pending);
      if (step === null) {
        throw new HttpError(401, 'MFA_INVALID_CODE', 'The code is invalid or expired.');
      }
      pending.status = 'active';
      pending.confirmedAt = new Date();
      pending.lastAcceptedStep = String(step);
      for (const codeHash of input.recoveryCodeHashes) {
        em.persist(em.create(MfaRecoveryCode, { enrolmentId: pending.id, codeHash }));
      }
      await em.flush();
      return { result: undefined, before: null, after: null };
    },
  };
}

/**
 * `mfa.disabled` — remove the active enrolment and its recovery codes. Answers
 * whether a factor was removed; the entry is recorded either way, as the
 * account-settings route always recorded it.
 */
export function makeMfaDisableCommand(subject: MfaSubjectRef): Command<boolean> {
  return {
    action: 'mfa.disabled',
    ...onAccount(subject),
    run: async ({ em }) => {
      const active = await activeEnrolment(em, subject);
      if (!active) return { result: false, before: null, after: null };
      await em.nativeDelete(MfaRecoveryCode, { enrolmentId: active.id });
      em.remove(active);
      await em.flush();
      return { result: true, before: null, after: null };
    },
  };
}

/**
 * `mfa.recovery_codes_regenerated` — retire the active enrolment's recovery
 * codes and issue the ones hashed in `recoveryCodeHashes`.
 * `400 MFA_NO_ACTIVE_ENROLMENT` without an active enrolment.
 */
export function makeMfaRegenerateRecoveryCodesCommand(
  subject: MfaSubjectRef,
  recoveryCodeHashes: readonly string[],
): Command<void> {
  return {
    action: 'mfa.recovery_codes_regenerated',
    ...onAccount(subject),
    run: async ({ em }) => {
      const active = await activeEnrolment(em, subject);
      if (!active) {
        throw new HttpError(400, 'MFA_NO_ACTIVE_ENROLMENT', 'Two-step verification is not enabled for this account.');
      }
      await em.nativeDelete(MfaRecoveryCode, { enrolmentId: active.id });
      for (const codeHash of recoveryCodeHashes) {
        em.persist(em.create(MfaRecoveryCode, { enrolmentId: active.id, codeHash }));
      }
      await em.flush();
      return { result: undefined, before: null, after: null };
    },
  };
}

/**
 * `mfa.reset` — an administrator clears every enrolment (active and pending)
 * of an account; the recovery codes cascade. Answers whether anything was
 * removed, which the entry records as `affected`. With `recordWhenNothingRemoved`
 * off — a bulk reset's child — a reset that removed nothing records no entry.
 */
export function makeMfaResetCommand(
  subject: MfaSubjectRef,
  options: { readonly recordWhenNothingRemoved: boolean },
): Command<boolean> {
  return {
    action: 'mfa.reset',
    ...onAccount(subject),
    run: async ({ em }) => {
      const affected =
        (await em.nativeDelete(MfaEnrolment, {
          subjectType: subject.subjectType,
          subjectId: subject.subjectId,
        })) > 0;
      return {
        result: affected,
        before: null,
        after: { affected },
        ...(affected || options.recordWhenNothingRemoved ? {} : { skipAudit: true }),
      };
    },
  };
}

export interface MfaResetBulkInput {
  /** The customer accounts to reset, already checked to be in the administrator's reach. */
  readonly customerIds: readonly string[];
  /** How many accounts the request named, those out of reach included. */
  readonly requested: number;
  /** The entry's object id: the organization reset, or `selection` for a list of accounts. */
  readonly objectId: string;
}

/**
 * `mfa.reset_bulk` — one administrator request resetting many customer
 * accounts. Runs an `mfa.reset` child per account, which records its own entry
 * when it removed something, and records the summary itself. Parent and
 * children commit together. Answers the ids of the accounts reset.
 */
export function makeMfaResetBulkCommand(input: MfaResetBulkInput): Command<string[]> {
  return {
    action: 'mfa.reset_bulk',
    objectType: 'customer_account',
    objectId: input.objectId,
    run: async (ctx) => {
      if (!ctx.run) throw new Error('mfa.reset_bulk runs its resets as child Commands and needs the Command Bus');
      const reset: string[] = [];
      for (const customerId of input.customerIds) {
        const affected = await ctx.run(
          makeMfaResetCommand({ subjectType: 'customer', subjectId: customerId }, { recordWhenNothingRemoved: false }),
        );
        if (affected) reset.push(customerId);
      }
      return {
        result: reset,
        before: null,
        after: { requested: input.requested, affected: reset.length, skipped: input.requested - reset.length },
      };
    },
  };
}
