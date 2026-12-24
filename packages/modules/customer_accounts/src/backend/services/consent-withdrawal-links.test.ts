import { createCipheriv, createDecipheriv, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CONSENT_WITHDRAWAL_PURPOSE, createConsentWithdrawalLinks, type ConsentLinkSeal } from './consent-withdrawal-links.js';

/**
 * `specs/215-product-reviews/contracts/communication-consents.md` §4 (T116a): the token of a withdrawal
 * link is the consent's id under the platform's seal. The seal here is a stand-in with that one's contract
 * (AES-256-GCM, the purpose as additional data, one payload always one token), because a module may not name
 * the platform's composition subpath; the contract tests drive the real one.
 */
function sealOf(secret: string): ConsentLinkSeal {
  const key = createHmac('sha256', secret).update('enc').digest();
  const ivKey = createHmac('sha256', secret).update('iv').digest();
  return {
    seal(purpose, payload) {
      const iv = createHmac('sha256', ivKey).update(`${purpose}\u0000${payload}`).digest().subarray(0, 12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(purpose));
      const ct = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64url');
    },
    open(purpose, token) {
      const bytes = Buffer.from(token, 'base64url');
      if (bytes.length < 29 || bytes.toString('base64url') !== token) return null;
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
        decipher.setAAD(Buffer.from(purpose));
        decipher.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
      } catch {
        return null;
      }
    },
  };
}

const KEY = 'a-session-key-of-at-least-thirty-two-characters';
const CONSENT_ID = '6a1f2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b';

describe('the withdrawal link', () => {
  it('is the same token on every call, and in every process with the same session key', () => {
    const start = createConsentWithdrawalLinks(sealOf(KEY));
    const worker = createConsentWithdrawalLinks(sealOf(KEY));
    const token = start.token(CONSENT_ID);
    expect(start.token(CONSENT_ID)).toBe(token);
    expect(worker.token(CONSENT_ID)).toBe(token);
    expect(worker.open(token)).toBe(CONSENT_ID);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(token).not.toContain(CONSENT_ID);
  });

  it('does not open under another session key', () => {
    const token = createConsentWithdrawalLinks(sealOf(KEY)).token(CONSENT_ID);
    expect(createConsentWithdrawalLinks(sealOf(`${KEY}-rotated`)).open(token)).toBeNull();
  });

  it('does not open a token of another purpose, nor is it one', () => {
    const seal = sealOf(KEY);
    const links = createConsentWithdrawalLinks(seal);
    expect(links.open(seal.seal('returns.guest-tracking.v1', CONSENT_ID))).toBeNull();
    expect(seal.open('returns.guest-tracking.v1', links.token(CONSENT_ID))).toBeNull();
    expect(CONSENT_WITHDRAWAL_PURPOSE).toBe('customer_accounts.consent-withdrawal.v1');
  });

  it('opens nothing altered, and no payload that is not a consent id', () => {
    const seal = sealOf(KEY);
    const links = createConsentWithdrawalLinks(seal);
    const token = links.token(CONSENT_ID);
    const flipped = `${token.slice(0, -2)}${token.endsWith('AA') ? 'BB' : 'AA'}`;
    for (const bad of ['', 'x', token.slice(0, -4), flipped, 'a'.repeat(513)]) expect(links.open(bad), bad).toBeNull();
    expect(links.open(seal.seal(CONSENT_WITHDRAWAL_PURPOSE, 'not-an-id'))).toBeNull();
  });
});
