import {
  normaliseUrlKey,
  productSlugSchema,
  type ProductUrlKeysResponse,
  type UrlKeyRedirectTakeoverRequiredDetails,
  type UrlKeyTakenDetails,
} from '@endora-commerce/contracts';
import { ApiError, apiClient, mapDeclaredFormError } from '@endora-commerce/admin-kit/lib';

/**
 * Feature 163 (US7; `contracts/url-keys-and-redirects.md` §1–§3) — the product's redirects
 * (`…/url-keys`, `…/url-redirects/:id`) and the URL-key refusals in the operator's words.
 * Feature 174: the key itself is written by the editor's one Save (`PUT …/scoped-values`).
 */

export type ProductUrlKeys = ProductUrlKeysResponse['data'];

const productPath = (productId: string): string =>
  `/api/v1/admin/catalog/products/${encodeURIComponent(productId)}`;

export async function getProductUrlKeys(productId: string): Promise<ProductUrlKeys> {
  const res = await apiClient.get<ProductUrlKeysResponse>(`${productPath(productId)}/url-keys`);
  return res.data;
}

export async function deleteProductUrlRedirect(productId: string, redirectId: string): Promise<void> {
  await apiClient.delete(`${productPath(productId)}/url-redirects/${encodeURIComponent(redirectId)}`);
}

type Translate = (key: string, params?: Record<string, string>) => string;

function errorOf(err: unknown): { code: string; details?: Record<string, unknown> } | null {
  if (!(err instanceof ApiError)) return null;
  return err.envelope.error as { code: string; details?: Record<string, unknown> };
}

/** `URL_KEY_REDIRECT_TAKEOVER_REQUIRED` details, or `null` for any other answer. */
export function takeoverDetails(err: unknown): UrlKeyRedirectTakeoverRequiredDetails | null {
  const error = errorOf(err);
  if (error?.code !== 'URL_KEY_REDIRECT_TAKEOVER_REQUIRED' || !error.details) return null;
  const takeovers = error.details['takeovers'];
  return Array.isArray(takeovers) ? { takeovers: takeovers as UrlKeyRedirectTakeoverRequiredDetails['takeovers'] } : null;
}

/** `URL_KEY_TAKEN` details, or `null` for any other answer. */
export function takenDetails(err: unknown): UrlKeyTakenDetails | null {
  const error = errorOf(err);
  if (error?.code !== 'URL_KEY_TAKEN' || !error.details) return null;
  const conflicts = error.details['conflicts'];
  return Array.isArray(conflicts) ? { conflicts: conflicts as UrlKeyTakenDetails['conflicts'] } : null;
}

/** `drill (EN)` — a key and the language it is held in; a language-less one is every language. */
export function describeKeyInLanguage(key: string, languageCode: string | null, t: Translate): string {
  return languageCode === null
    ? t('productEditor.urlKeys.keyEveryLanguage', { key })
    : t('productEditor.urlKeys.keyInLanguage', { key, language: languageCode });
}

/**
 * A refused URL-key write as one sentence naming who holds the key, or `null` when the
 * refusal is not about URL keys (the caller then says what it says for other errors).
 */
export function urlKeyErrorMessage(err: unknown, t: Translate): string | null {
  const taken = takenDetails(err);
  if (taken) {
    return t('productEditor.urlKeys.error.taken', {
      conflicts: taken.conflicts
        .map((c) =>
          // Spec 202 (FR-082) — a holder hidden from the operator comes without a name.
          c.heldByProductName === undefined
            ? t('productEditor.urlKeys.error.takenByAnother', { key: describeKeyInLanguage(c.key, c.languageCode, t) })
            : t('productEditor.urlKeys.error.takenBy', {
                key: describeKeyInLanguage(c.key, c.languageCode, t),
                product: c.heldByProductName,
              }),
        )
        .join('; '),
    });
  }
  const error = errorOf(err);
  if (error?.code === 'URL_REDIRECT_NOT_FOUND') return t('productEditor.urlKeys.error.redirectGone');
  if (error?.code === 'VALIDATION_FAILED' && error.details?.['field'] === 'languageKeys') {
    return t('productEditor.urlKeys.error.languageNotOffered');
  }
  return null;
}

/**
 * Whether a typed URL key fits the key grammar, decided as the server decides it: normalised (NFC,
 * lower case), then the contract's own `productSlugSchema` — lower-case Latin letters, digits and
 * single hyphens. The editor refuses a key that does not on its field, before the request.
 */
export function isValidUrlKey(raw: string): boolean {
  return productSlugSchema.safeParse(normaliseUrlKey(raw)).success;
}

/**
 * The request validation's refusal of the scoped write's URL key (`400 VALIDATION_FAILED` with an
 * issue at `changes.urlKey`), mapped with the kit's declared-form mapping so the key's field can say
 * it in the operator's words; `unmapped` counts the issues of the same answer at other paths. `null`
 * for any other answer.
 */
export function urlKeyGrammarRefusal(err: unknown): { readonly unmapped: number } | null {
  const mapped = mapDeclaredFormError(err, ['changes.urlKey']);
  if (mapped === null || mapped.code !== 'VALIDATION_FAILED' || mapped.fields['changes.urlKey'] === undefined) return null;
  return { unmapped: mapped.unmapped.length };
}
