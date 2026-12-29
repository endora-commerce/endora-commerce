import { z } from 'zod';
import { isoDateTimeSchema } from './common.js';

/**
 * Languages + currencies configuration contracts (T238 / FR-105).
 *
 * Codes are stored verbatim — language as IETF BCP 47 (e.g. `en-US`,
 * `pl-PL`) and currency as ISO 4217 (e.g. `PLN`, `EUR`). The platform
 * never invents codes; admins pick from anything that fits the regex.
 */

const LANGUAGE_CODE = z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/, 'BCP-47 language tag');
const CURRENCY_CODE = z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 currency code');

export const languageSchema = z.object({
  code: LANGUAGE_CODE,
  label: z.string().min(1).max(64),
  isDefault: z.boolean(),
  isActive: z.boolean(),
  sortOrder: z.number().int(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type Language = z.infer<typeof languageSchema>;

/**
 * `GET /api/v1/admin/languages` — every language row, active or not, the
 * available catalogue included (issue #599).
 */
export const languageListResponseSchema = z.object({
  data: z.array(languageSchema),
});
export type LanguageListResponse = z.infer<typeof languageListResponseSchema>;

export const upsertLanguageRequestSchema = z.object({
  label: z.string().min(1).max(64),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

/** `PUT /api/v1/admin/languages/:code` — the language the write names. */
export const languageCodeParamsSchema = z.object({ code: LANGUAGE_CODE });

export const setDefaultLanguageRequestSchema = z.object({
  code: LANGUAGE_CODE,
});

export const currencySchema = z.object({
  code: CURRENCY_CODE,
  label: z.string().min(1).max(64),
  symbol: z.string().min(1).max(8),
  isDefault: z.boolean(),
  isActive: z.boolean(),
  sortOrder: z.number().int(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type Currency = z.infer<typeof currencySchema>;

/**
 * `GET /api/v1/admin/currencies` — every currency, active or not (issue #599).
 * The rows are `currencySchema`: the catalogue's `symbolPosition` and
 * `decimalPlaces` are `dictionaries`' admin screen to answer, not this one.
 */
export const currencyListResponseSchema = z.object({
  data: z.array(currencySchema),
});
export type CurrencyListResponse = z.infer<typeof currencyListResponseSchema>;

export const upsertCurrencyRequestSchema = z.object({
  label: z.string().min(1).max(64),
  symbol: z.string().min(1).max(8),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

/** `PUT /api/v1/admin/currencies/:code` — the currency the write names. */
export const currencyCodeParamsSchema = z.object({ code: CURRENCY_CODE });

export const setDefaultCurrencyRequestSchema = z.object({
  code: CURRENCY_CODE,
});

/**
 * Storefront-facing read path. Returns only active rows + the defaults so a
 * client can render its language switcher / currency selector with a single
 * request.
 */
export const i18nConfigResponseSchema = z.object({
  languages: z.array(languageSchema),
  currencies: z.array(currencySchema),
  defaultLanguageCode: LANGUAGE_CODE.nullable(),
  defaultCurrencyCode: CURRENCY_CODE.nullable(),
});
export type I18nConfigResponse = z.infer<typeof i18nConfigResponseSchema>;
