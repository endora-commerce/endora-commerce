import { STAFF_ANNOUNCEMENT_ERROR_CODES } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';

type Translate = (key: string, params?: Record<string, string | number>) => string;

const OWN_CODES: ReadonlySet<string> = new Set(STAFF_ANNOUNCEMENT_ERROR_CODES);

/** The refusal's code, or `null` for a failure that is not the API's (a network error). */
export function errorCodeOf(error: unknown): string | null {
  return error instanceof ApiError ? error.envelope.error.code : null;
}

/** The refusal's HTTP status, or `null`. */
export function errorStatusOf(error: unknown): number | null {
  return error instanceof ApiError ? error.status : null;
}

/**
 * A failure in the operator's language. **Never** the server's own message, a
 * code or a stack: the module's codes map to their `errors.<CODE>` sentence
 * (the same keys `check:error-translations` holds), 403 and 404 to a sentence of
 * their own, and everything else to the screen's `fallbackKey`.
 */
export function errorMessage(error: unknown, t: Translate, fallbackKey: string): string {
  const code = errorCodeOf(error);
  if (code !== null && OWN_CODES.has(code)) return t(`errors.${code}`);
  const status = errorStatusOf(error);
  if (status === 403) return t('failure.forbidden');
  if (status === 404) return t('failure.notFound');
  return t(fallbackKey);
}

/** `STAFF_ANNOUNCEMENT_INCOMPLETE`'s `details.fields`, as reason tokens per field. */
export function incompleteFieldsOf(error: unknown): Partial<Record<'title' | 'body' | 'audience', string>> | null {
  if (errorCodeOf(error) !== 'STAFF_ANNOUNCEMENT_INCOMPLETE') return null;
  const details = (error as ApiError).envelope.error.details as { fields?: unknown } | undefined;
  const fields = details?.fields;
  if (fields === null || typeof fields !== 'object') return {};
  const out: Partial<Record<'title' | 'body' | 'audience', string>> = {};
  for (const name of ['title', 'body', 'audience'] as const) {
    const reason = (fields as Record<string, unknown>)[name];
    if (typeof reason === 'string') out[name] = reason;
  }
  return out;
}
