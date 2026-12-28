import { describe, expect, it } from 'vitest';
import { newVerificationToken, recipientProofOf, verificationTokenHash } from './verification-token.js';

/** Issue #3174 — a verification token is bound to the address its link was sent to. */
describe('newVerificationToken', () => {
  it('proves the address it was made for, in any letter case, and no other', () => {
    const token = newVerificationToken('Ola@Example.test');
    expect(token.tokenHash).toBe(verificationTokenHash(token.rawToken));
    expect(token.recipientProof).toBe(recipientProofOf(token.rawToken, 'ola@example.test'));
    expect(token.recipientProof).not.toBe(recipientProofOf(token.rawToken, 'other@example.test'));
  });

  it('stores nothing that two tokens of one address share', () => {
    const [first, second] = [newVerificationToken('ola@example.test'), newVerificationToken('ola@example.test')];
    expect(first.recipientProof).not.toBe(second.recipientProof);
    expect(first.tokenHash).not.toBe(second.tokenHash);
    expect(first.recipientProof).not.toBe(first.tokenHash);
  });
});
