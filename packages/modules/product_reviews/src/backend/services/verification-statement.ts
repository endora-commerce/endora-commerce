import {
  ERROR_CODES,
  PRODUCT_REVIEWS_SETTING_CODES,
  type SettingWriteValidationInput,
  type SettingWriteValidator,
} from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';
import { primaryLanguage } from './rating-summary.service.js';

/**
 * The operator's verification statement (`specs/215-product-reviews/` FR-090, research R-27): per
 * channel, `{ "<language code>": "<plain text>" }`. A language without a text shows the storefront's
 * built-in statement. Checked when written, and read defensively: a stored value that is not this
 * shape reads as no statement at all, so the built-in one shows.
 */

/** The longest text one language may hold. */
export const VERIFICATION_STATEMENT_MAX_LENGTH = 1000;

/** A BCP-47-like tag: a primary language and up to two subtags (`pl`, `pl-PL`, `zh-Hant-TW`). */
const LANGUAGE_CODE = /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,2}$/i;

export type VerificationStatement = Readonly<Record<string, string>>;

interface StatementProblem {
  readonly path: string;
  readonly issue: string;
  readonly key: string;
  readonly params?: Record<string, string | number>;
}

const refuse = ({ path, issue, key, params }: StatementProblem): HttpError =>
  localizableError(new HttpError(400, ERROR_CODES.VALIDATION_FAILED, issue, [{ path, issue }]), {
    moduleId: 'product_reviews',
    key,
    ...(params ? { params } : {}),
  });

/** The first problem of `value`, or null. Never quotes a text. */
function problemOf(value: unknown): StatementProblem | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {
      path: 'value',
      issue: 'The verification statement must be an object of language code → text.',
      key: 'settingRefusals.statement.shape',
    };
  }
  for (const [language, text] of Object.entries(value)) {
    const path = `value.${language}`;
    if (!LANGUAGE_CODE.test(language)) {
      const code = language.slice(0, 40);
      return { path, issue: `"${code}" is not a language code.`, key: 'settingRefusals.statement.languageCode', params: { code } };
    }
    if (typeof text !== 'string') {
      return { path, issue: `The statement for ${language} must be a text.`, key: 'settingRefusals.statement.text', params: { language } };
    }
    if (text.trim() === '') {
      return { path, issue: `The statement for ${language} is empty.`, key: 'settingRefusals.statement.empty', params: { language } };
    }
    if (Array.from(text).length > VERIFICATION_STATEMENT_MAX_LENGTH) {
      return {
        path,
        issue: `The statement for ${language} is longer than ${VERIFICATION_STATEMENT_MAX_LENGTH} characters.`,
        key: 'settingRefusals.statement.tooLong',
        params: { language, max: VERIFICATION_STATEMENT_MAX_LENGTH },
      };
    }
  }
  return null;
}

/** Refuses a value that is not texts by language code, each 1 – 1 000 characters. */
export function assertVerificationStatement(value: unknown): asserts value is VerificationStatement {
  const problem = problemOf(value);
  if (problem) throw refuse(problem);
}

/** The stored value, or no statement when it is not one; a warning names the channel only. */
export function readVerificationStatement(
  value: unknown,
  log?: { readonly warn: (context: Record<string, unknown>, message: string) => void; readonly channelId: string },
): VerificationStatement {
  if (problemOf(value) === null) return value as VerificationStatement;
  log?.warn(
    { settingCode: PRODUCT_REVIEWS_SETTING_CODES.VERIFICATION_STATEMENT, salesChannelId: log.channelId },
    'product_reviews: the stored verification statement is not texts by language code; the built-in statement is shown',
  );
  return {};
}

/** The text for the page language: the exact language first, else one of the same primary language. */
export function verificationStatementFor(statement: VerificationStatement, pageLanguage: string): string | null {
  const entries = Object.entries(statement);
  const exact = entries.find(([language]) => language.toLowerCase() === pageLanguage.toLowerCase());
  if (exact) return exact[1];
  const primary = primaryLanguage(pageLanguage);
  return entries.find(([language]) => primaryLanguage(language) === primary)?.[1] ?? null;
}

/** The write rule, contributed to `settings`' validator registry. */
export function createVerificationStatementValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'product_reviews',
    codes: [PRODUCT_REVIEWS_SETTING_CODES.VERIFICATION_STATEMENT],
    validate: async (input: SettingWriteValidationInput): Promise<void> => {
      assertVerificationStatement(input.proposedValue);
    },
  };
}
