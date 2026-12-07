import { describe, expect, it } from 'vitest';
import { MIN_SECRET_BYTES, weakSecretReason } from './secret-strength.js';

describe('weakSecretReason', () => {
  it('reads an empty or missing value as unset', () => {
    expect(weakSecretReason(undefined)).toBe('unset');
    expect(weakSecretReason('')).toBe('unset');
    expect(weakSecretReason('   ')).toBe('unset');
  });

  it('reads every change-me line an example carried as a placeholder, however long', () => {
    for (const value of ['change-me', 'change-me-hex-32', 'Change-Me-base64-32', ' change-me-strong-password-long-enough-to-pass ']) {
      expect(weakSecretReason(value), value).toBe('placeholder');
    }
  });

  it('reads a value under 32 bytes as too short', () => {
    expect(MIN_SECRET_BYTES).toBe(32);
    expect(weakSecretReason('a'.repeat(31))).toBe('too-short');
    expect(weakSecretReason('dev-secret-change-me')).toBe('too-short');
  });

  it('accepts what `openssl rand -hex 32` and `openssl rand -base64 32` print', () => {
    expect(weakSecretReason('b4f1c0d2e3a49587b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3')).toBeNull();
    expect(weakSecretReason('q3L1m8bH0x2V9sYp4cR7nT6wE5uK1jF8gD3aZ0iO2lM=')).toBeNull();
    expect(weakSecretReason('a'.repeat(32))).toBeNull();
  });
});
