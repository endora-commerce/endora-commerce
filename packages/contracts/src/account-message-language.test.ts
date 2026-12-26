import { describe, expect, it } from 'vitest';
import { accountMessageLanguage, requestLanguageNamed } from './product-scopes.js';

/** Issue #3346 — the one rule for the language of a message to a customer account. */
const channel = { id: 'c1', languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL' };

describe('accountMessageLanguage', () => {
  it('is the account’s language when the channel offers it, as the channel spells it', () => {
    expect(accountMessageLanguage(channel, 'en-US')).toBe('en-US');
    expect(accountMessageLanguage(channel, 'en')).toBe('en-US');
  });

  it('is the channel’s default for a language it does not offer, or no longer does', () => {
    expect(accountMessageLanguage(channel, 'de-DE')).toBe('pl-PL');
    expect(accountMessageLanguage({ ...channel, languages: ['pl-PL'] }, 'en-US')).toBe('pl-PL');
  });

  it('is the channel’s default for an account that records none', () => {
    expect(accountMessageLanguage(channel, null)).toBe('pl-PL');
  });

  it('is the account’s own with no channel, else en-US', () => {
    expect(accountMessageLanguage(null, 'pl-PL')).toBe('pl-PL');
    expect(accountMessageLanguage(null, null)).toBe('en-US');
  });
});

describe('requestLanguageNamed', () => {
  it('names the best language the channel serves', () => {
    expect(requestLanguageNamed(channel, 'de;q=1, en;q=0.8, pl;q=0.5')).toBe('en-US');
  });

  it('names none for no header, a wildcard and languages the channel does not serve', () => {
    expect(requestLanguageNamed(channel, undefined)).toBeUndefined();
    expect(requestLanguageNamed(channel, '*')).toBeUndefined();
    expect(requestLanguageNamed(channel, 'de-DE')).toBeUndefined();
  });
});
