# Contract: storefront surfaces and the `newsletter.Signup` block

**Normative for MR B** (and the handler's refusal mapping, which is exercised once MR C enforces).

## 1. `newsletter.Signup` — rendering (FR-014 – FR-018)

Inputs: the block's props (`consents: {code}[]`, `footnote`, `messages`), the `newsletter-consents`
block data (`items`, already narrowed to the page's channel and rendered in the page language), and
`useCmsRenderLocation().query`.

**Order (FR-015)**: `selected` = for each `consents[i].code` in the editor's order, the item with that
code if present in `items` (an inactive/unbound/unknown code is skipped — edge case "Definition
deactivated"); then every item with `required === true` not in `selected`, in `items` order. A block
with no selection renders the required set.

**Markup** per rendered consent `c` (index `i`):

```html
<div class="cmsc-pb-signup__check cmsc-pb-signup__consent">
  <input type="checkbox" id="{baseId}-consent-{i}" name="consents" value="{c.code}"
         {required ? 'required aria-required="true"' : ''}
         {invalid ? 'aria-invalid="true" aria-describedby="{baseId}-consent-{i}-error"' : ''} />
  <label for="{baseId}-consent-{i}"><InlineRich value={c.text} /></label>
  {invalid ? <p id="{baseId}-consent-{i}-error" class="cmsc-pb-signup__error">{messages.consent}</p> : null}
</div>
```

then `<RichBody value={footnote} class="cmsc-pb-signup__footnote cmsc-pb-rich" />` when set, then the
general error `<p role="alert">{messages.consentReload}</p>` when a missing code is not rendered
(FR-018). Hidden inputs: `returnTo`, `anchor` (as today), **`blockId`** (the block's DOM id base,
`BLOCK_ID_RE` of `storefront/app/forms/submit/route.ts`).

**JavaScript path (FR-016)**: on submit, after the e-mail check, every rendered `required` consent that
is unticked is marked invalid; if any, the form is not sent, focus moves to the first, the e-mail and
other values are kept. On a `422` answer the codes in `missingConsents` are marked the same way.

**No-JS path (FR-017)**: the browser posts; the handler redirects (§3); the server-rendered page reads
`newsletter=error`, `reason=consent`, `missing`, `nlBlock` and marks the checkboxes — only in the block
whose `blockId` equals `nlBlock` (other signup blocks on the page show no outcome).

**Editor**: the canvas renders the same list from the admin preview's block data (the `form` kind's
editor-preview path), or a neutral placeholder line per selected code when no preview data is
available. The legacy `consentLabel` is never rendered.

## 2. Block fields (cms-components package, plain fallbacks)

| Field | Kind | Notes |
| --- | --- | --- |
| `consents` | `array` of `{ code: text }`, max 20 | admin overrides `code` with the consent picker |
| `footnote` | `createRichTextDocField` | translatable `tiptap` |
| `messages.consent` | text | label "Required consent missing" |
| `messages.consentReload` | text | new; default EN *"The consents have changed. Please reload the page and try again."* |
| `legacyConsentLabel` | read-only custom field | only via `resolveFields`, only when stored `consentLabel` is non-empty (FR-021) |

`consentLabel` is removed from `SIGNUP_FIELDS` and `defaultProps`. Option parity
(`packages/cms-components/src/components/option-parity.test.ts`, FR-020): a `newsletter.Signup`
section records `consents` and `footnote` as new fields and `consentLabel` as **moved out of the
block** (meaning now in the definitions).

## 3. Storefront handler — `POST /newsletter/subscribe` (`storefront/app/newsletter/subscribe/route.ts`)

Reads, in addition to today's fields: `consents` (all values; kept when they match
`^[a-z][a-z0-9_]{0,63}$`, de-duplicated, at most 32) and `blockId` (`^[A-Za-z0-9_-]{1,64}$`).
**Removes** the `consent === 'on'` check. Calls `subscribeNewsletter({ …, consents, language: ctx.locale })`
(`getServerContext()`).

| Backend answer | JSON (`Accept: application/json`) | No JS (`303 Location`) |
| --- | --- | --- |
| `200 {status}` | `200 { status }` | `?newsletter=<status>#anchor` (unchanged) |
| `422 NEWSLETTER_CONSENT_REQUIRED` | **`422 { error: 'consent', missingConsents: string[] }`** | `?newsletter=error&reason=consent&missing=<c1>,<c2>&nlBlock=<blockId>#anchor` |
| any other failure | `400 { error: 'unavailable' }` (unchanged) | `?newsletter=error&reason=unavailable#anchor` |

`missing` holds at most 32 codes. `redirectTo` deletes stale `missing` and `nlBlock` keys as it does
`newsletter` and `reason`. `storefront/lib/api/newsletter.ts` `subscribeNewsletter` turns a `422` with
code `NEWSLETTER_CONSENT_REQUIRED` into a typed `NewsletterConsentRequiredError { missingConsentCodes }`
(other errors propagate as today).

## 4. Public definitions read in the storefront

`storefront/lib/api/newsletter.ts`:

```ts
export async function getNewsletterConsents(ctx: RequestContext): Promise<PublicNewsletterConsent[] | null>;
// GET /api/v1/newsletter/consents?language=<ctx.locale>, anonymous (channel header + Accept-Language),
// { revalidate: 60, tags: [NEWSLETTER_STOREFRONT_CACHE_TAGS.consents] }; repeated with the buyer's
// session on a channel closed to anonymous visitors. null when the read fails: the surface then says
// that signing up is not possible, and shows no form without its consents (issue #3178).
```

## 5. Other first-party surfaces (FR-019)

| Surface | File | Renders | Sends | On `422` |
| --- | --- | --- | --- | --- |
| Registration | `storefront/app/(auth)/register-customer/page.tsx`, `storefront/components/newsletter/NewsletterConsent.tsx` | one checkbox per applicable definition, `name="newsletterConsents"`; a client helper marks unticked required ones only when at least one newsletter box is ticked | ticked codes + `language`, `source: 'registration'` — **only when ≥ 1 newsletter box is ticked** | registration still succeeds; redirect `/account?newsletter=not-subscribed`, which shows a notice |
| Account page | `storefront/app/(account)/newsletter/page.tsx` | applicable definitions; required ones carry `required` | `selfSubscribeNewsletter(session, { consents, language }, ctx)` | redirect `/newsletter?error=consent&missing=…`, error at each |
| Reusable form | `storefront/components/newsletter/NewsletterSignup.tsx` | applicable definitions; required ones carry `required` and a visible `*` | codes + `language`, `source: 'storefront'` | redirect back to the form's page (`returnTo` prop) as `?newsletter=error&reason=consent&missing=…#newsletter-signup`; the page passes those parameters back as `outcome`, error at each |
| Contact form opt-in (OQ-1, recommended option) | `packages/cms-components/src/components/ContactForm.tsx`, `storefront/app/forms/contact/route.ts` | applicable definitions instead of its own marketing label while `newsletter` is present | codes + `language`, subscriber `source: 'cms-contact-form'` (consent records `cms-block`) | contact message still sent; subscription skipped, logged, and the visitor told: `?contact=sent&newsletter=consent` without JavaScript, `{ status: 'sent', newsletter: 'consent' }` with it |

All surfaces render nothing newsletter-related while `newsletter` is absent (as today).
`NewsletterConsent.tsx` stops reading the `newsletter_consent` CMS block.

## 6. Storefront strings (en + pl), `storefront/lib/i18n/messages/`

`content.newsletter.consent.requiredMissing`, `content.newsletter.consent.reload`,
`account.newsletter.consentMissing`, `account.newsletter.notSubscribedAfterRegistration`,
`auth.register.newsletterPartial` (browser-side message) — keys final in implementation, both languages
in the same change.
