import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { MfaSubjectRef } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { MfaEnrolment } from '../entities/mfa-enrolment.entity.js';
import { MfaRecoveryCode } from '../entities/mfa-recovery-code.entity.js';
import {
  makeMfaActivateCommand,
  makeMfaDisableCommand,
  makeMfaRegenerateRecoveryCodesCommand,
  makeMfaResetBulkCommand,
  makeMfaResetCommand,
  makeMfaSetupCommand,
} from '../commands/mfa-enrolment.commands.js';
import type { SecretCipher } from './secret-cipher.js';
import {
  generateRecoveryCodes,
  hashRecoveryCode,
} from './recovery-codes.js';
import { generateSecret, verifyTotpStep } from './totp.js';
import { isUuidShape } from '@endora-commerce/contracts';

/**
 * TOTP enrolment lifecycle (feature 042): setup → activate (issue recovery
 * codes) → disable / regenerate, plus the second-factor verification used by
 * the login flow. The TOTP secret is encrypted at rest via `SecretCipher`;
 * recovery codes are stored only as SHA-256 hashes.
 *
 * Issue #2474 — every enrolment write runs as a Command
 * (`commands/mfa-enrolment.commands.ts`), which records the one audit entry
 * about the account. The secret is generated and sealed, and the recovery codes
 * generated and hashed, before the Command's transaction opens; the plaintext
 * goes back to the caller and never into the Command.
 */
export class MfaEnrolmentService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly cipher: SecretCipher,
    private readonly commandBus: CommandBus,
  ) {}

  /** Begin (or restart) enrolment — creates a `pending` enrolment (`mfa.setup`). */
  async setup(
    subject: MfaSubjectRef,
    accountLabel: string,
  ): Promise<{ secret: string; otpauthUri: string; qrSvg: string }> {
    const { secret, otpauthUri, qrSvg } = generateSecret(accountLabel);
    // The secret is bound to the row it is stored in, so the row's id is
    // chosen before the secret is sealed.
    const enrolmentId = randomUUID();
    const sealed = this.cipher.encrypt(secret, { enrolmentId });
    await this.commandBus.run(makeMfaSetupCommand(subject, { enrolmentId, ...sealed }));
    return { secret, otpauthUri, qrSvg };
  }

  /** Confirm the pending enrolment with a live code; issue recovery codes (`mfa.enabled`). */
  async activate(
    subject: MfaSubjectRef,
    code: string,
  ): Promise<{ recoveryCodes: string[] }> {
    const codes = generateRecoveryCodes();
    await this.commandBus.run(
      makeMfaActivateCommand(subject, {
        acceptedStep: (pending) => verifyTotpStep(this.decryptSecret(pending), code),
        recoveryCodeHashes: codes.map((c) => hashRecoveryCode(c)),
      }),
    );
    return { recoveryCodes: codes };
  }

  /**
   * Admin reset — clear ALL enrolments (active + pending) for a subject
   * (`mfa.reset`). Recovery codes cascade. Returns whether anything was
   * removed. FR-025.
   */
  async reset(subject: MfaSubjectRef): Promise<boolean> {
    if (!isUuidShape(subject.subjectId)) return false;
    return this.commandBus.run(makeMfaResetCommand(subject, { recordWhenNothingRemoved: true }));
  }

  /**
   * Admin bulk reset (FR-026/028) — one `mfa.reset_bulk` Command resetting each
   * of `customerIds` (already checked to be in the administrator's reach) as an
   * `mfa.reset` child. Answers the ids of the accounts that had something to
   * reset.
   */
  async resetCustomers(
    customerIds: readonly string[],
    summary: { readonly requested: number; readonly objectId: string },
  ): Promise<string[]> {
    return this.commandBus.run(
      makeMfaResetBulkCommand({
        customerIds: customerIds.filter((id) => isUuidShape(id)),
        requested: summary.requested,
        objectId: summary.objectId,
      }),
    );
  }

  /**
   * Disable 2FA for the subject (idempotent, `mfa.disabled`). Removes secret +
   * recovery codes. Returns whether a factor was actually removed.
   */
  async disable(subject: MfaSubjectRef): Promise<boolean> {
    return this.commandBus.run(makeMfaDisableCommand(subject));
  }

  /** Invalidate the old recovery-code set and issue a fresh one (`mfa.recovery_codes_regenerated`). */
  async regenerateRecoveryCodes(
    subject: MfaSubjectRef,
  ): Promise<{ recoveryCodes: string[] }> {
    const codes = generateRecoveryCodes();
    await this.commandBus.run(
      makeMfaRegenerateRecoveryCodesCommand(subject, codes.map((c) => hashRecoveryCode(c))),
    );
    return { recoveryCodes: codes };
  }

  /**
   * How many active second factors the subject holds (issue #935). TOTP is the
   * only kind, and a partial unique index keeps it to one per subject, so this
   * answers 0 or 1 today; recovery codes belong to the enrolment and are not a
   * factor of their own.
   */
  async countActiveFactors(subject: MfaSubjectRef): Promise<number> {
    const em = this.emFactory();
    return em.count(MfaEnrolment, {
      subjectType: subject.subjectType,
      subjectId: subject.subjectId,
      status: 'active',
    });
  }

  async status(
    subject: MfaSubjectRef,
  ): Promise<{ totpActive: boolean; recoveryCodesRemaining: number }> {
    const em = this.emFactory();
    const active = await em.findOne(MfaEnrolment, {
      subjectType: subject.subjectType,
      subjectId: subject.subjectId,
      status: 'active',
    });
    if (!active) return { totpActive: false, recoveryCodesRemaining: 0 };
    const recoveryCodesRemaining = await em.count(MfaRecoveryCode, {
      enrolmentId: active.id,
      usedAt: null,
    });
    return { totpActive: true, recoveryCodesRemaining };
  }

  /**
   * Verify a second factor (TOTP or recovery code) for an active enrolment.
   * A 6-digit input is treated as a TOTP code (with replay guard); anything
   * else is matched against unused recovery codes (single-use). Reports which
   * factor matched so callers can audit recovery-code use.
   */
  async verifySecondFactor(
    subject: MfaSubjectRef,
    code: string,
  ): Promise<{ ok: boolean; factor?: 'totp' | 'recovery' }> {
    // command-coverage-ignore: per-login 2FA verification — advances the TOTP
    // replay-guard step and consumes a one-time recovery code; auth-flow
    // bookkeeping (the enrolment lifecycle setup/activate/disable is audited).
    const em = this.emFactory();
    const active = await em.findOne(MfaEnrolment, {
      subjectType: subject.subjectType,
      subjectId: subject.subjectId,
      status: 'active',
    });
    if (!active) return { ok: false };

    const normalised = code.replace(/\s+/g, '');
    if (/^\d{6}$/.test(normalised)) {
      const secret = this.decryptSecret(active);
      const step = verifyTotpStep(secret, normalised);
      if (step === null) return { ok: false };
      // Replay guard — a step at or before the last accepted one is refused.
      // The comparison and the advance are one statement (166 FR-004): read,
      // compare and write back let two requests carrying the same code at the
      // same moment both read the old step, and both through.
      const accepted = await em.nativeUpdate(
        MfaEnrolment,
        {
          id: active.id,
          status: 'active',
          $or: [{ lastAcceptedStep: null }, { lastAcceptedStep: { $lt: String(step) } }],
        },
        { lastAcceptedStep: String(step) },
      );
      return accepted > 0 ? { ok: true, factor: 'totp' } : { ok: false };
    }

    // Spent by one statement that only succeeds while the code is unused
    // (166 FR-005), for the reason above.
    const spent = await em.nativeUpdate(
      MfaRecoveryCode,
      { enrolmentId: active.id, codeHash: hashRecoveryCode(normalised), usedAt: null },
      { usedAt: new Date() },
    );
    return spent > 0 ? { ok: true, factor: 'recovery' } : { ok: false };
  }

  private decryptSecret(enrolment: MfaEnrolment): string {
    return this.cipher.decrypt(
      {
        ciphertext: enrolment.secretCiphertext,
        iv: enrolment.secretIv,
        authTag: enrolment.secretAuthTag,
      },
      { enrolmentId: enrolment.id },
    );
  }
}
