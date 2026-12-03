# Contract: newsletter consents — Zod shapes in `@endora-commerce/contracts`

**Normative.** Shapes land in `packages/contracts/src/newsletter.ts` (new section **(11) Consents**)
unless another file is named. All of them ship in **MR A** with the contracts changeset (`minor`), so
B and C compile against a published shape. Request schemas are plain `z.object` (not `.strict()`)
where noted: unknown keys are **stripped**, which is how client-sent consent text, labels or `given`
flags are ignored (FR-009).

## 1. Vocabulary

```ts
import { FORM_CONSENT_KINDS } from './forms.js';
import { inlineRichTextDocSchema } from './page-builder-props.js';

/** The same set as the forms module's consent kinds (FR-001). */
export const NEWSLETTER_CONSENT_TYPES = FORM_CONSENT_KINDS; // ['privacy', 'marketing', 'terms']
export const newsletterConsentTypeSchema = z.enum(NEWSLETTER_CONSENT_TYPES);
export type NewsletterConsentType = z.infer<typeof newsletterConsentTypeSchema>;

/** Tag-code rules (FR-001). */
export const NEWSLETTER_CONSENT_CODE_RE = /^[a-z][a-z0-9_]*$/;
export const newsletterConsentCodeSchema = z.string().min(1).max(64).regex(NEWSLETTER_CONSENT_CODE_RE);

/** Where a consent was given (FR-010). */
export const NEWSLETTER_CONSENT_SOURCES = ['cms-block', 'storefront', 'registration', 'account', 'admin', 'api'] as const;
export const newsletterConsentSourceSchema = z.enum(NEWSLETTER_CONSENT_SOURCES);

/** A language code as the `languages` table keys it (`en-US`, `pl-PL`). */
export const newsletterConsentLanguageSchema = z.string().min(2).max(16);

/** One consent's text in one language: one paragraph, links allowed (normalised by the server, research R-1). */
export const newsletterConsentTextSchema = inlineRichTextDocSchema;
export const newsletterConsentTextsSchema = z
  .record(newsletterConsentLanguageSchema, newsletterConsentTextSchema)
  .refine((texts) => Object.keys(texts).length > 0, 'at least one language');

/**
 * Ticked codes as a client sends them. Lenient on purpose: a malformed or unknown code is ignored by
 * the server (FR-009), never a 400; at most 32 are read.
 */
export const newsletterConsentCodesInputSchema = z.array(z.string().max(64)).max(32);

/** The defaults the migration seeds (FR-006). */
export const NEWSLETTER_DEFAULT_CONSENT_CODE = 'newsletter_marketing';
```

## 2. Public read — `GET /api/v1/newsletter/consents`

Channel: the request's resolved channel (`x-sales-channel`, else system default). Gated by
`ctx.routes` (503 `MODULE_DISABLED` while `newsletter` is off).

```ts
export const publicNewsletterConsentsQuerySchema = z.object({
  language: newsletterConsentLanguageSchema.optional(),
});

/** FR-004 — exactly these members and nothing else. */
export const publicNewsletterConsentSchema = z
  .object({
    code: newsletterConsentCodeSchema,
    type: newsletterConsentTypeSchema,
    required: z.boolean(),
    position: z.number().int().nonnegative(),
    text: newsletterConsentTextSchema,
    /** The language `text` is in: the requested one, else the platform default (edge case "Language switch"). */
    language: newsletterConsentLanguageSchema,
  })
  .strict();
export type PublicNewsletterConsent = z.infer<typeof publicNewsletterConsentSchema>;

export const publicNewsletterConsentsResponseSchema = z.object({
  items: z.array(publicNewsletterConsentSchema), // ordered by position, then code
});
// Envelope: `{ data: PublicNewsletterConsentsResponse }`.
```

Storefront cache tag, in `packages/contracts/src/storefront-cache-tags.ts`:

```ts
/** Feature 196 — the public consent-definitions read; dropped after every definition write. */
export const NEWSLETTER_STOREFRONT_CACHE_TAGS = { consents: 'newsletter:consents' } as const;
```

## 3. Subscribe requests (FR-007)

```ts
// public — POST /api/v1/newsletter/subscribe
export const newsletterSubscribeRequestSchema = z.object({
  email: emailSchema,
  channelCode: z.string().min(1).max(32),
  tags: z.array(z.string().min(1)).optional(),
  customFields: z.record(z.string(), customFieldValueSchema).optional(),
  source: z.string().max(64).optional(),
  /** Feature 196 — the codes the person ticked. Text is never read (FR-009). */
  consents: newsletterConsentCodesInputSchema.optional(),
  /** Feature 196 — the language of the page the consents were shown in. */
  language: newsletterConsentLanguageSchema.optional(),
});

// self — POST /api/v1/me/newsletter/subscribe
export const selfSubscribeRequestSchema = z.object({
  tags: z.array(z.string().min(1)).optional(),
  customFields: z.record(z.string(), customFieldValueSchema).optional(),
  consents: newsletterConsentCodesInputSchema.optional(),
  language: newsletterConsentLanguageSchema.optional(),
});

// admin — POST /api/v1/admin/newsletter/subscribers (FR-023: recorded, never enforced)
export const createSubscriberRequestSchema = z.object({
  email: emailSchema,
  tags: z.array(z.string().min(1)).optional(),
  customFields: z.record(z.string(), customFieldValueSchema).optional(),
  source: z.string().max(64).optional(),
  salesChannelId: z.string().uuid().optional(),
  consents: newsletterConsentCodesInputSchema.optional(),
});
```

All three additions are optional members: compatible in the `write` direction (old payloads remain
valid). **Behaviour** changes in MR C: the public and self paths refuse a payload that omits a required
code (§4).

## 4. Refusal — `422 NEWSLETTER_CONSENT_REQUIRED` (FR-008)

`ERROR_CODES` in `packages/contracts/src/errors.ts` gains:
`NEWSLETTER_CONSENT_REQUIRED`, `NEWSLETTER_CONSENT_CODE_TAKEN`, `NEWSLETTER_CONSENT_GRANTED`,
`NEWSLETTER_CONSENT_TEXT_MISSING`.

```ts
/** `error.details` of `422 NEWSLETTER_CONSENT_REQUIRED`. Every missing code, in definition order. */
export const newsletterConsentRequiredDetailsSchema = z
  .object({ missingConsentCodes: z.array(newsletterConsentCodeSchema).min(1) })
  .strict();
export type NewsletterConsentRequiredDetails = z.infer<typeof newsletterConsentRequiredDetailsSchema>;
```

Wire example:

```json
{ "error": { "code": "NEWSLETTER_CONSENT_REQUIRED", "message": "…localised…",
             "details": { "missingConsentCodes": ["marketing_email", "privacy_policy"] },
             "requestId": "…" } }
```

Other details: `NEWSLETTER_CONSENT_CODE_TAKEN` / `NEWSLETTER_CONSENT_GRANTED` →
`{ consentCode: string }`; `NEWSLETTER_CONSENT_TEXT_MISSING` → `{ language: string }`. No details
object uses the key `code` (the envelope reads `details.code` as a refusal token).

## 5. Admin — consent definitions CRUD (`newsletter:read` / `newsletter:write`)

| Method | Path | Permission | Body / answer |
| --- | --- | --- | --- |
| GET | `/api/v1/admin/newsletter/consents` | read | → `newsletterConsentDefinitionListResponseSchema` |
| GET | `/api/v1/admin/newsletter/consents/:id` | read | → `newsletterConsentDefinitionSchema` |
| POST | `/api/v1/admin/newsletter/consents` | write | `createNewsletterConsentDefinitionRequestSchema` → 201 definition |
| PATCH | `/api/v1/admin/newsletter/consents/:id` | write | `updateNewsletterConsentDefinitionRequestSchema` → definition |
| POST | `/api/v1/admin/newsletter/consents/:id/move` | write | `moveNewsletterConsentDefinitionRequestSchema` → list response |
| DELETE | `/api/v1/admin/newsletter/consents/:id` | write | 204; `409 NEWSLETTER_CONSENT_GRANTED` when granted |

```ts
export const newsletterConsentDefinitionSchema = z.object({
  id: z.string().uuid(),
  code: newsletterConsentCodeSchema,
  type: newsletterConsentTypeSchema,
  texts: newsletterConsentTextsSchema,
  required: z.boolean(),
  active: z.boolean(),
  position: z.number().int().nonnegative(),
  /** Empty = every channel (D1a). */
  salesChannelIds: z.array(z.string().uuid()),
  /** False while the seeded default text has not been saved by an operator (FR-006). */
  reviewed: z.boolean(),
  /** True once granted at least once: not deletable, code never reused (FR-002). */
  granted: z.boolean(),
  /** Active storefront languages with no text (US2-3). */
  untranslatedLanguages: z.array(newsletterConsentLanguageSchema),
  version: z.number().int(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const newsletterConsentDefinitionListResponseSchema = z.object({
  items: z.array(newsletterConsentDefinitionSchema), // by position
  /** The platform default language, whose text is required. */
  defaultLanguage: newsletterConsentLanguageSchema,
  /** Active storefront languages, in sort order — the editor's tabs. */
  languages: z.array(newsletterConsentLanguageSchema),
});

export const createNewsletterConsentDefinitionRequestSchema = z
  .object({
    code: newsletterConsentCodeSchema,
    type: newsletterConsentTypeSchema,
    texts: newsletterConsentTextsSchema,
    required: z.boolean().default(false),
    active: z.boolean().default(true),
    salesChannelIds: z.array(z.string().uuid()).max(100).default([]),
  })
  .strict();

/** `code` is absent: immutable (FR-001). `.strict()` refuses an attempt to send it. */
export const updateNewsletterConsentDefinitionRequestSchema = z
  .object({
    type: newsletterConsentTypeSchema.optional(),
    texts: newsletterConsentTextsSchema.optional(),
    required: z.boolean().optional(),
    active: z.boolean().optional(),
    salesChannelIds: z.array(z.string().uuid()).max(100).optional(),
    expectedVersion: z.number().int(),
  })
  .strict();

export const moveNewsletterConsentDefinitionRequestSchema = z
  .object({ position: z.number().int().nonnegative(), expectedVersion: z.number().int() })
  .strict();
```

`texts` on update **replaces** the whole map (the editor always sends every language it shows); a
language removed from the map becomes untranslated. The default-language text is required on create
and on any update that sends `texts`.

## 6. Admin — subscriber evidence (FR-022, FR-024)

```ts
export const subscriberConsentRecordSchema = z.object({
  id: z.string().uuid(),
  code: newsletterConsentCodeSchema,
  type: newsletterConsentTypeSchema,
  /** The text exactly as shown (FR-010). */
  text: newsletterConsentTextSchema,
  language: newsletterConsentLanguageSchema,
  grantedAt: z.string().datetime(),
  source: newsletterConsentSourceSchema,
  withdrawnAt: z.string().datetime().nullable(),
});
export type SubscriberConsentRecord = z.infer<typeof subscriberConsentRecordSchema>;

export const subscriberDetailSchema = subscriberSummarySchema.extend({
  // …existing members unchanged…
  /** Feature 196 — newest first (US4-1). */
  consents: z.array(subscriberConsentRecordSchema),
  /**
   * True when `consentAt` is set and no record exists — consent recorded before itemised consents
   * (US4-2). The screen says so and invents nothing.
   */
  consentWithoutRecords: z.boolean(),
});

export const subscriberListQuerySchema = z.object({
  // …existing members unchanged…
  /** FR-024 — subscribers with no non-withdrawn record of this code. */
  missingConsent: newsletterConsentCodeSchema.optional(),
});
```

`subscriberDetailSchema` gains members (compatible in the `read` direction).

## 7. CSV export — `GET /api/v1/admin/newsletter/subscribers/export`

```ts
/** The export's columns, in order. The first eight are unchanged in name and order (FR-022). */
export const NEWSLETTER_SUBSCRIBER_CSV_COLUMNS = [
  'email', 'status', 'tags', 'source', 'consentAt', 'unsubscribedAt', 'unsubscribeReason', 'customFields',
  'consents',
] as const;

/** One element of the `consents` cell, which is a JSON array of these, newest first. No text (FR-022). */
export const subscriberConsentCsvEntrySchema = z
  .object({
    code: newsletterConsentCodeSchema,
    type: newsletterConsentTypeSchema,
    language: newsletterConsentLanguageSchema,
    grantedAt: z.string().datetime(),
    withdrawnAt: z.string().datetime().nullable(),
  })
  .strict();
```

The cell is `JSON.stringify(entries)` escaped by the existing `csvCell` — the same encoding as the
`customFields` column. A subscriber with no records has `[]`. The `missingConsent` filter applies to
the export as to the list.

## 8. Sales-channel vocabulary — `packages/contracts/src/sales-channels.ts`

`ChannelMemberEntityTypeSchema` gains `'newsletter-consent-definition'` (append). If
`packages/contracts/src/sales-channels.test.ts` pins the member list, update it in the same change.

## 9. Block data (cms-components, not contracts)

In `packages/cms-components/src/utils/block-data.ts`: `BlockDataRequest` gains
`{ readonly kind: 'newsletter-consents' }`; `BlockDataValue` gains `NewsletterConsentBlockData`
(`{ items: PublicNewsletterConsent[] }`, type imported from contracts); `blockDataOwnerOf` returns
`'newsletter'` for it; `BlockDataSource` gains optional `fetchNewsletterConsents?: () => Promise<PublicNewsletterConsent[]>`
(absent → the request is skipped). Ships in MR B with the `cms-components` changeset.

## 10. Hook data, events, webhooks

Unchanged (spec "Hook data is unchanged"). `NewsletterSubscriberHookData` stays ids and codes;
`newsletter.subscribed.v1` / `newsletter.unsubscribed.v1` payloads are not extended.
