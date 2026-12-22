# UI contract (block C)

One source for phases 9 to 11. Field names and refusal codes are those of `admin-api.md` and
`customer-api.md`. Where a message comes from the API envelope, the UI shows `error.message` and adds no
key of its own; the English and Polish of those messages are written in `packages/contracts/src/errors.ts`
(text in § 6, so there is one copy). Existing components only: `PageHeader`, `DetailHeaderActions` /
`RowActionMenuItem`, `Alert`, `Badge`, `Card`, `StickyFormActions`, `confirm()`, `FormField`; storefront
`LocalizedLink`, `industria-status`, semantic tokens. No new colour, no new primitive; the radio group is a
native `fieldset` with `input type="radio"` (the repo has none in admin-kit; do not add one).

## 1. Decisions per screen

**Quote screen (admin), `RfqDetail.tsx`**
- *New quote based on this one* is the first item of the header's More menu, in every status, for an
  unshared draft too. It is not the primary action (the next step of the status keeps the one filled
  button; Von Restorff, Hick). Order in More: this item, separator, PDF items, separator, Cancel (only
  when not terminal). The item renders whether or not `document_templates` is present, so More is never
  empty and never starts with a separator.
- It is not disabled by an open Modify draft: the existing leave-guard asks Save / Discard / Stay.
- It navigates to `/quote-requests/new?baseQuoteId=<id>`; no write happens on click.
- `Superseded` joins `TERMINAL`, `STATUS_VARIANT` (`secondary`, as Expired) and `rfqStatusLabels`; no
  transition is offered (no Approve, Share, Cancel, Modify tab).
- `BaseQuotePanel` (Card in Overview, under the parties card): row **Based on** (`baseQuote`: number link +
  status Badge) or, when `baseQuoteOutOfReach`, one sentence with no number. List **Derived quotes**
  (`derivedQuotes`, newest first, number link + status Badge); when `derivedQuotesOutOfReach`, one sentence
  after the list, never a count. The panel is absent when there is nothing to show. Rows wrap, links are
  real `<a>`, targets `min-h-11` on small screens (Fitts).
- The choice on an unshared draft is `BaseQuoteChoice` in the same panel (§ 2). It saves on change with
  `PUT .../base-quote-choice` and `If-Match`; a `role="status"` line announces the result. On an unshared
  draft whose `baseQuote` is closed — at creation or since — there is no choice, whatever
  `baseQuoteOnShare` holds: one sentence says the base is already closed, with its status from
  `baseQuote.status`. After the share, `baseQuoteOnShare` is what the share did, stated in the past
  tense: `close` it closed the base, `keep_open` it left the base open, `null` with a closed base: the
  base was already closed (fix round 3). When
  `baseQuoteOutOfReach`, there is no choice and the share confirmation states no outcome for the base.

**Create screen, `RfqCreatePage.tsx`** (opened with `?baseQuoteId=`; data from `derivation-draft`)
- Title becomes *New quote based on {id}*. Under `PageHeader` an info `Alert` names the base as a link and
  says what is not copied. Nothing is stored until save.
- Left-out lines: warning `Alert` (`live="polite"`), `leftOutLines` named. Lines with no `agreedUnitPrice`
  use the existing "every line needs a price" gate. A currency change that clears prices shows one
  `role="status"` line. Null `customerAccountId`, `payerOrganizationId`, `salesChannelId` use the existing
  pickers with their existing notices. The branch picker is locked with the reason from
  `RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH`'s text, shown beside it.
- `BaseQuoteChoice` is a Card above `StickyFormActions`, only when `baseQuoteOnShareDefault` is not
  `null`; the default is preselected from that field (the screen never decides it). Otherwise one sentence.
- *Create and share* confirmation: the existing `confirm()` gets one more sentence from `shareConfirmMessage`,
  naming the base and the outcome. *Save without sharing* has no dialog; the choice label says "when this
  quote is shared", which is the only place that tells the operator closing happens at the share.
- The share after create sends `confirmedBaseQuoteStatus` = `baseQuote.status` as the draft returned it.

**Detail share confirmation**: same sentence, `confirmedBaseQuoteStatus` = `baseQuote.status` of the
loaded detail.

**History, `RfqHistory.tsx`**: the 8-character `relatedRequest` text is replaced by `entry.relatedQuote`
(`businessId` as a link to `/quote-requests/<id>`; `status` not shown). `relatedQuote: null` renders the
sentence without number or link. Kinds `derived_quote_created` and `superseded` get their own titles.

**List, `RfqList.tsx`**: only the status in badge, filter and saved views.

**Storefront quote page**: `Superseded` badge (`industria-status--draft`). New server-rendered
`components/rfq/RfqRelatedQuotes.tsx` under the meta line: *Based on quote* (`baseQuote`) and *Newer quote*
(`derivedQuotes`; several are a plain list, newest first), each a `LocalizedLink` with number and status
text. Nothing when the reply has none. For every `Superseded` quote the page shows one notice
(`role="note"`, as the existing outside-Organization note) with the text of the `RFQ_SUPERSEDED` error,
link or no link (DR-9); the only action left is *Submit again*. `Superseded` is added to the `tone` map and
to `outsideOrgActionStatus` in `RfqDetailActions`. History entries use `relatedQuote` as links; a
`superseded` entry with `relatedQuote: null` says it was replaced, no link. The customer reply has no
out-of-reach flag, so the storefront never says a related quote exists.

## 2. States (each has a test)

| State | Screen | Behaviour |
| --- | --- | --- |
| Loading | Create | Skeleton for the lines, the info Alert not shown yet, Save disabled, `role="status"` "Loading" text (existing `parties.candidates.loading` pattern) |
| Load failure (not 404) | Create | destructive Alert with existing `rfq.detail.error.load` and a Retry button (`rfq.detail.history.retry`); Save disabled |
| 404 on derivation-draft | Create | one Alert "base not found or not available"; no form |
| Version conflict (`VERSION_CONFLICT`) | Detail choice save, share | detail is re-read, the radio shows the stored value, the envelope message is shown in the page Alert, focus moves to it |
| Acceptance in the meantime (`RFQ_BASE_QUOTE_ACCEPTED`, `details.status`) | Share and Create and share | nothing changed; detail re-read; the confirm is asked again with the new status; the radio stays editable. On Create the quote exists as a draft and the operator lands on it with the refusal, as for any refused share |
| Base closed meanwhile (`RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE`, `RFQ_ALREADY_SHARED`, `RFQ_NOT_QUOTED`) | Choice save | re-read; closed sentence or read-only text |
| Out of reach | Detail, history, share confirmation | sentence only, no number, no count; no choice and no outcome in the confirmation |
| Empty More menu | Detail | impossible by § 1 order; test with `document_templates` off, terminal status |
| `RFQ_SUPERSEDED` on any action | Admin, storefront | envelope message, no retry button |
| Choice saving | Detail | radios `aria-busy`, disabled until the call ends; one click at a time |
| Org change refused | Create, parties dialog | envelope message of `RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH` / `_FIXED` beside the field |

## 3. Accessibility floor and the tests that prove it

- Radio group: `fieldset` + `legend`; each hint linked by `aria-describedby`; arrow keys move; visible
  focus. Test: keyboard walk, and an axe run on the create screen with the choice, the detail panel and the
  storefront section (`axe-core` is already an admin devDependency, 147; storefront test uses the same helper
  if present, else a role/name assertion set).
- Status is text in a Badge, never colour alone. Test: label present for `Superseded` in list, detail, storefront.
- Links are real anchors with the quote number as name; no "click here". Test: `getByRole('link', {name})`.
- Alerts: info and warning use `role="status"`; refusals use the existing assertive Alert. Test: role per state.
- Focus: after the confirm closes it returns to the trigger; after a conflict it goes to the page Alert.
- Reduced motion: no new animation; Loader2 keeps `motion-safe:`.
- Zoom 200 % and 320 px: stacked rows, no horizontal scroll (manual check in the phase's verification).
- Contrast: admin `secondary` badge is `220 7% 11%` on `220 7% 95%` (about 15:1, passes AA text); its
  1.1:1 edge against the page is not relied on, since the text carries the meaning. Storefront
  `industria-status--draft` (`bg-surface-alt text-muted`) is already used for Canceled and Expired; verify
  once in light and dark in `ST/theme`.

## 4. Existing strings reused (no new key)

`rfq.detail.error.load`, `rfq.detail.history.retry`, `parties.candidates.loading`, `share.error`,
`share.confirm.*` (title, message, validity), `create.confirm.title`, `create.share`, `parties.section`,
`rfq.detail.history.relatedRequest` (resubmit entry; `{id}` now the number),
`account.quoteRequest.error.VERSION_CONFLICT`, `account.quoteRequest.backToList`.

## 5. Grammar

Admin PL statuses (`rfq.status.*`) and storefront PL statuses (`account.quoteRequestStatus.*`) are neuter
and stand alone (Anulowane, Wygasłe, Zatwierdzone): the new one is **Zastąpione** in both. Sentences use
"oferta" (feminine), as the existing share and "Przygotowano dla Ciebie ofertę" strings do; the storefront
page heading stays "Zapytanie #" (unchanged). Spelling in storefront EN follows its neighbours.

## 6. Text (EN | PL) and keys

Bundles: `core` = `packages/modules/_i18n/i18n/{en,pl}.json`; `qr` = `packages/modules/quote_requests/i18n/{en,pl}.json`;
`sf` = `storefront/lib/i18n/messages/account.ts`; `err` = contracts `errors.ts` (shown from the envelope).

| Key | EN | PL |
| --- | --- | --- |
| core `rfq.status.superseded` | Superseded | Zastąpione |
| core `rfq.detail.history.derivedQuoteCreated` | Quote {id} created based on this quote | Na bazie tej oferty utworzono ofertę {id} |
| core `rfq.detail.history.superseded` | Superseded by quote {id} | Zastąpiona ofertą {id} |
| core `rfq.detail.history.supersededNoLink` | Superseded by a newer quote | Zastąpiona nowszą ofertą |
| core `rfq.detail.history.createdBasedOn` | Created based on quote {id} | Utworzona na bazie oferty {id} |
| core `rfq.detail.history.relatedOutOfReach` | A related quote exists outside your access. | Powiązana oferta jest poza Twoim dostępem. |
| qr `base.action` | New quote based on this one | Nowa oferta na bazie tej |
| qr `base.create.title` | New quote based on {id} | Nowa oferta na bazie {id} |
| qr `base.create.banner` | Based on {id}. Nothing is stored until you save. Not copied: the customer's proposed prices, validity date, revision history. | Na bazie oferty {id}. Nic nie zostanie zapisane, dopóki nie zapiszesz. Nie kopiujemy: cen proponowanych przez klienta, terminu ważności ani historii zmian. |
| qr `base.create.leftOut` | Left out (product unavailable): {names} | Pominięto (produkt niedostępny): {names} |
| qr `base.create.pricesCleared` | Currency changed: copied prices were cleared. Enter prices again. | Zmieniono walutę: skopiowane ceny wyczyszczono. Wpisz ceny ponownie. |
| qr `base.create.notFound` | The base quote was not found or is not available to you. | Nie znaleziono oferty bazowej lub brak do niej dostępu. |
| qr `base.create.projectNotLinked` | The project link was not copied: you may not link this project. | Nie skopiowano powiązania z projektem: brak uprawnień. |
| qr `base.choice.legend` | Base quote {id} | Oferta bazowa {id} |
| qr `base.choice.close` | Close {id} when this quote is shared | Zamknij {id}, gdy ta oferta zostanie udostępniona |
| qr `base.choice.closeHint` | It becomes Superseded and the customer can no longer accept or order it. Until then it stays valid. | Zmieni status na Zastąpione, a klient nie zaakceptuje jej ani nie zamówi. Do tego czasu pozostaje ważna. |
| qr `base.choice.keep` | Keep {id} open | Zostaw {id} otwartą |
| qr `base.choice.keepHint` | The customer can accept and order both. | Klient może przyjąć i zamówić obie oferty. |
| qr `base.choice.closed` | {id} is already closed ({status}); its status will not change. | {id} jest już zamknięta ({status}); jej status się nie zmieni. |
| qr `base.choice.saved` | Choice saved. | Zapisano wybór. |
| qr `base.share.closes` | {id} will become Superseded; the customer can no longer accept or order it. | {id} otrzyma status Zastąpione; klient nie będzie mógł jej zaakceptować ani zamówić. |
| qr `base.share.keeps` | {id} stays open. | {id} pozostaje otwarta. |
| qr `base.panel.basedOn` | Based on | Na bazie |
| qr `base.panel.derived` | Derived quotes | Oferty pochodne |
| qr `base.panel.outOfReach` | A related quote exists outside your access. | Powiązana oferta jest poza Twoim dostępem. |
| sf `account.quoteRequest.basedOn` | Based on quote | Na bazie oferty |
| sf `account.quoteRequest.newerQuote` | Newer quote | Nowsza oferta |
| sf `account.quoteRequestStatus.superseded` | Superseded | Zastąpione |
| sf `account.quoteRequest.event.derivedQuoteCreated` | A newer quote was made from this one | Na bazie tej oferty powstała nowsza |
| sf `account.quoteRequest.event.superseded` | Replaced by a newer quote | Zastąpiona nowszą ofertą |
| sf `account.quoteRequest.event.createdBasedOn` | Based on an earlier quote | Na bazie wcześniejszej oferty |
| sf `account.quoteRequest.error.RFQ_SUPERSEDED` (also the page notice) | This quote was replaced by a newer one. | Ta oferta została zastąpiona nowszą. |
| err `RFQ_SUPERSEDED` (admin) | This quote was replaced by a newer one. | Ta oferta została zastąpiona nowszą. |
| err `RFQ_BASE_QUOTE_ACCEPTED` | The customer accepted the base quote in the meantime. Confirm again to close it, or keep it open. | Klient w międzyczasie zaakceptował ofertę bazową. Potwierdź ponownie, aby ją zamknąć, albo zostaw otwartą. |
| err `RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE` | The base quote is already closed; there is nothing to choose. | Oferta bazowa jest już zamknięta; nie ma czego wybierać. |
| err `RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH` / `_FIXED` | The buyer of a quote based on another one cannot be changed. Start a new quote instead. | Nabywcy oferty utworzonej na bazie innej nie można zmienić. Utwórz nową ofertę. |
| err `VERSION_CONFLICT` (existing) | unchanged; the screen re-reads | unchanged |

Per-screen use of a key follows § 1; `{status}` is the label from `rfqStatusLabels`, `{id}` the quote number
(`businessId`), never the id prefix.
