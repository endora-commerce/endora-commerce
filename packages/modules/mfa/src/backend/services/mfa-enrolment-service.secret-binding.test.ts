import { randomBytes } from 'crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { Secret, TOTP } from 'otpauth';
import { MfaEnrolment } from '../entities/mfa-enrolment.entity.js';
import { MfaEnrolmentService } from './mfa-enrolment-service.js';
import { SecretCipher } from './secret-cipher.js';

/**
 * The second-factor secret an enrolment stores is bound to that enrolment: it
 * opens with the row's own id and with no other.
 */

const KEY = randomBytes(32).toString('base64');
const SUBJECT = { subjectType: 'admin', subjectId: '3c2b1a09-8f7e-4d6c-9b5a-4f3e2d1c0b9a' } as const;

function fakeEm() {
  const rows: MfaEnrolment[] = [];
  const em = {
    findOne: async (entity: unknown, where: Record<string, unknown>) =>
      entity === MfaEnrolment
        ? (rows.find((r) => r.status === where['status'] && r.subjectId === where['subjectId']) ??
          null)
        : null,
    find: async () => [],
    remove: () => undefined,
    create: (entity: new () => object, data: Record<string, unknown>) =>
      Object.assign(new entity(), data),
    persist: (row: object) => {
      if (row instanceof MfaEnrolment) rows.push(row);
      return em;
    },
    flush: async () => undefined,
  };
  return { em: em as unknown as EntityManager, rows };
}

/** Runs a Command's write on `em`; what it records is `mfa-enrolment-commands.test.ts`'s subject. */
function busOver(em: EntityManager): CommandBus {
  return {
    run: async <T>(command: Command<T>) =>
      (await command.run({ em, actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' } }))
        .result,
  } as unknown as CommandBus;
}

function codeFor(secret: string): string {
  return new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(secret) })
    .generate();
}

describe('MfaEnrolmentService — the stored secret is bound to its enrolment', () => {
  it('setup stores a secret that opens with the row id only, and activation reads it', async () => {
    const { em, rows } = fakeEm();
    const cipher = new SecretCipher(KEY);
    const service = new MfaEnrolmentService(() => em, cipher, busOver(em));

    const { secret } = await service.setup(SUBJECT, 'admin@example.com');
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    const stored = { ciphertext: row.secretCiphertext, iv: row.secretIv, authTag: row.secretAuthTag };
    expect(cipher.decrypt(stored, { enrolmentId: row.id })).toBe(secret);
    expect(() =>
      cipher.decrypt(stored, { enrolmentId: '00000000-0000-4000-8000-000000000000' }),
    ).toThrow();

    const { recoveryCodes } = await service.activate(SUBJECT, codeFor(secret));
    expect(recoveryCodes.length).toBeGreaterThan(0);
    expect(row.status).toBe('active');
  });
});
