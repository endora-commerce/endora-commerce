import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES, PRODUCT_REVIEWS_SETTING_CODES, type SettingWriteValidationInput } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import {
  VERIFICATION_STATEMENT_MAX_LENGTH,
  assertVerificationStatement,
  createVerificationStatementValidator,
  readVerificationStatement,
  verificationStatementFor,
} from './verification-statement.js';

/**
 * `specs/215-product-reviews/` T066a — the operator's verification statement (FR-090, research R-27):
 * `{ "<language code>": "<plain text ≤ 1 000 characters>" }` per channel, checked when written and read
 * defensively.
 */

function refusalOf(value: unknown): HttpError {
  try {
    assertVerificationStatement(value);
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    return error as HttpError;
  }
  throw new Error(`expected ${JSON.stringify(value)} to be refused`);
}

describe('assertVerificationStatement', () => {
  it('accepts a text per language, and no text at all', () => {
    expect(() => assertVerificationStatement({ 'pl-PL': 'Sprawdzamy, czy opinie pochodzą od klientów.' })).not.toThrow();
    expect(() => assertVerificationStatement({ en: 'We check.', 'en-US': 'We check.', pl: 'Sprawdzamy.' })).not.toThrow();
    expect(() => assertVerificationStatement({})).not.toThrow();
    expect(() => assertVerificationStatement({ 'pl-PL': 'x'.repeat(VERIFICATION_STATEMENT_MAX_LENGTH) })).not.toThrow();
  });

  it('refuses a value that is not an object of texts', () => {
    for (const value of [null, 'We check.', 42, ['We check.'], true]) {
      const error = refusalOf(value);
      expect([error.statusCode, error.code], JSON.stringify(value)).toEqual([400, ERROR_CODES.VALIDATION_FAILED]);
    }
  });

  it('refuses a value that is not a text', () => {
    for (const text of [42, null, { nested: 'x' }, ['x'], true]) {
      expect(refusalOf({ 'pl-PL': text }).code, JSON.stringify(text)).toBe(ERROR_CODES.VALIDATION_FAILED);
    }
  });

  it('refuses a text over 1 000 characters, and an empty one', () => {
    expect(VERIFICATION_STATEMENT_MAX_LENGTH).toBe(1000);
    expect(refusalOf({ 'pl-PL': 'x'.repeat(1001) }).code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(refusalOf({ 'pl-PL': '   ' }).code).toBe(ERROR_CODES.VALIDATION_FAILED);
  });

  it('refuses a key that is not shaped like a language code', () => {
    for (const key of ['', 'polish', 'p', 'pl_PL', 'pl-', '-PL', 'pl PL', '<b>', 'pl-PL-x-very-long-private-use-tag']) {
      expect(refusalOf({ [key]: 'We check.' }).code, key).toBe(ERROR_CODES.VALIDATION_FAILED);
    }
  });

  it('names the refused language and never echoes the text', () => {
    const error = refusalOf({ 'pl-PL': `S215-STATEMENT ${'x'.repeat(1001)}` });
    expect(JSON.stringify({ message: error.message, details: error.details })).not.toContain('S215-STATEMENT');
    expect(JSON.stringify(error.details)).toContain('pl-PL');
  });
});

describe('readVerificationStatement', () => {
  it('reads a valid value as stored', () => {
    expect(readVerificationStatement({ 'pl-PL': 'Sprawdzamy.' })).toEqual({ 'pl-PL': 'Sprawdzamy.' });
  });

  it('reads a stored invalid value as no statement, and says so without the text', () => {
    const warn = vi.fn();
    for (const value of ['S215-STATEMENT', { 'pl-PL': 7 }, { polish: 'S215-STATEMENT' }, null, undefined]) {
      expect(readVerificationStatement(value, { warn, channelId: 'c1' }), JSON.stringify(value)).toEqual({});
    }
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('S215-STATEMENT');
  });
});

describe('verificationStatementFor', () => {
  const statement = { 'pl-PL': 'Polski.', en: 'English.' };

  it('answers the text of the page language, by primary language', () => {
    expect(verificationStatementFor(statement, 'pl-PL')).toBe('Polski.');
    expect(verificationStatementFor(statement, 'pl')).toBe('Polski.');
    expect(verificationStatementFor(statement, 'en-GB')).toBe('English.');
    expect(verificationStatementFor(statement, 'EN-us')).toBe('English.');
  });

  it('prefers the exact language over another of the same primary language', () => {
    expect(verificationStatementFor({ 'en-GB': 'British.', 'en-US': 'American.' }, 'en-US')).toBe('American.');
    expect(verificationStatementFor({ en: 'Any English.', 'en-US': 'American.' }, 'en-us')).toBe('American.');
  });

  it('answers null for a language without a text', () => {
    expect(verificationStatementFor(statement, 'de-DE')).toBeNull();
    expect(verificationStatementFor({}, 'pl-PL')).toBeNull();
  });
});

describe('the write validator', () => {
  const validation = (proposedValue: unknown): SettingWriteValidationInput =>
    ({
      code: PRODUCT_REVIEWS_SETTING_CODES.VERIFICATION_STATEMENT,
      proposedValue,
      projection: [],
      targetedChannelIds: [],
    }) as unknown as SettingWriteValidationInput;

  it('answers for the statement setting only, as product_reviews', () => {
    const validator = createVerificationStatementValidator();
    expect(validator.contributorModuleId).toBe('product_reviews');
    expect(validator.codes).toEqual([PRODUCT_REVIEWS_SETTING_CODES.VERIFICATION_STATEMENT]);
  });

  it('accepts a valid proposed value and refuses an invalid one', async () => {
    const validator = createVerificationStatementValidator();
    await expect(validator.validate(validation({ 'pl-PL': 'Sprawdzamy.' }))).resolves.toBeUndefined();
    await expect(validator.validate(validation({ 'pl-PL': 1 }))).rejects.toMatchObject({ statusCode: 400, code: ERROR_CODES.VALIDATION_FAILED });
  });
});
