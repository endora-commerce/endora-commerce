import type {
  MintedErrorCodes,
  PlatformOwnedErrorCodes,
  RehomedErrorCodes,
} from '../../helpers/error-code-routing.js';

/**
 * **What the frozen chain capture cannot say.**
 *
 * `chain-answers.ts` records what the deleted prefix chain answered, and it is
 * never edited — *a reference a migration may rewrite is a reference that agrees
 * with whatever the migration did*
 * (`specs/090-module-owned-error-codes/core-block-home.md` §4(d)). Its subject is
 * therefore fixed for good: the codes that existed while the chain existed. This
 * file is where a code that is **outside that subject** is declared, so that the
 * boundary is stated rather than discovered as a red build.
 *
 * Two ledgers, answering different questions about the same reference:
 * {@link MINTED_ERROR_CODES} says *this code did not exist yet*, and
 * {@link REHOMED_ERROR_CODES} says *this code deliberately moved*
 * (D-129's remaining sweep, `d129-sweep.md` §3.3). A code is in one or the other
 * and never both — `findLedgerFaults` reports `double-entry` for one that is.
 *
 * A third artefact lives here for a different reason.
 * {@link PLATFORM_OWNED_ERROR_CODES} says nothing about the capture: it answers
 * *why this code stayed*, which is the one thing the capture cannot say, because
 * what the capture recorded there was a `return 'core'` fall-through and not a
 * decision. It is the sweep's closing gate (D-186 §4) and it is the reason the
 * pair above becomes, at the end, one artefact saying **where every code was,
 * where each one moved, and why the rest did not**.
 *
 * **Neither has any authority over the running platform.** Routing is the
 * manifests' and nothing else's (`contracts/error-code-declaration.md` §4,
 * *"Derivation count: one — the report and the routing come out of the same call,
 * so they cannot disagree"*). These are a reference for a test; giving one
 * authority over composition would be `ERROR_TRANSLATION_KEYS` rebuilt under a
 * new name.
 */

/**
 * **A code that did not exist when the chain was deleted.**
 *
 * The chain is gone and `ERROR_CODES` is not: a module minting a code adds a
 * member to the enumeration, and the capture — which records what the chain
 * *answered* — can never hold it. `PAYMENT_NOT_DUE` has no chain answer to
 * preserve, because there was no chain when it was created.
 *
 * That is **not an exception to FR-041; it is outside FR-041's subject**, and the
 * difference is the whole design here. The equality harness's claim is that the
 * migration preserved every answer *the chain gave*, over the whole of
 * `ERROR_CODES` with no exception list — so the comparison keeps running over the
 * capture's own key set, and the population is stated in two directions instead
 * of being waived:
 *
 * - every member of `ERROR_CODES` is in the capture **or** in this ledger, with
 *   nothing in neither, which is what keeps *"no exception list"* true in
 *   substance — nothing goes unaccounted;
 * - every entry here is **absent from the capture** (`captured-code`), which is
 *   what stops somebody later clearing a red by backfilling an answer the chain
 *   never gave. That direction matters more than the first.
 *
 * Before this ledger existed, a minted code was a permanent red in three places
 * at once — measured on `master` over !1159's three `payments` codes: the
 * enumeration-coverage assertion (`expected […289] to have a length of 292`),
 * three `unexpected` differences *"chain said nothing, declarations say
 * payments"* under a message reading **do not edit the frozen capture**, and the
 * progress harness's roster equality, for which adding the module was not a
 * repair either — `findMigrationGaps` threw `EmptyMigrationScopeError`, the
 * capture routing nothing there. All three are one question, and this is the
 * answer to it.
 *
 * **The shape carries no `from`.** A re-home is a move between two owners; a mint
 * has one owner and no history, and a `from` written here would record an answer
 * nobody gave.
 *
 * **Writing an entry.** Keyed by the code, with:
 *
 * - `to` — the module whose manifest declares it. Checked against the resolved
 *   manifest set, in both directions: an entry the manifests do not agree with is
 *   a fault, and a minted code with no entry is `unexpected` in the equality
 *   harness.
 * - `reason` — why the code exists and why it belongs to that module, naming the
 *   merge request that minted it. A reader three years from now has the capture
 *   for everything the chain answered, and this sentence for everything else.
 *
 * **What this ledger deliberately does not assert** is that its codes are members
 * of `ERROR_CODES`. That claim has an owner already — `check:error-translations`
 * reports a code a module declares and the enumeration does not hold, as
 * `undeclaredInEnum`, which is FR-043's own two-way reconciliation — and a second
 * author of one claim is two answers waiting to disagree.
 */
export const MINTED_ERROR_CODES: MintedErrorCodes = {
  BULK_OPERATION_RUNNING: {
    to: 'catalog',
    reason:
      'Minted by issue #501 (architect ruling A, 2026-11-13) for an undo of a catalog bulk ' +
      'operation that is still pending or running. It used to answer `VERSION_CONFLICT`, which ' +
      'says nothing about why. The noun is the catalog bulk operation, which `catalog` owns and ' +
      'whose undo route raises it.',
  },
  BULK_OPERATION_ALREADY_REVERTED: {
    to: 'catalog',
    reason:
      'Minted by issue #501 (architect ruling A, 2026-11-13) for an undo of a catalog bulk ' +
      'operation that has already been undone, formerly a `VERSION_CONFLICT`. The noun is the ' +
      'catalog bulk operation; `catalog` raises it.',
  },
  BULK_OPERATION_NOT_REVERSIBLE: {
    to: 'catalog',
    reason:
      'Minted by issue #501 (architect ruling A, 2026-11-13) for an undo of a completed catalog ' +
      'bulk operation with nothing it can restore (a non-reversible edit), formerly a ' +
      '`VERSION_CONFLICT`. The noun is the catalog bulk operation; `catalog` raises it.',
  },
  ADMIN_USER_AVATAR_NOT_FOUND: {
    to: 'admin_users',
    reason:
      'Minted by feature 171 (`specs/171-blog-i18n-authors/`, FR-050) for an administrator\'s ' +
      'author avatar that names no live library asset. The noun is the administrator profile, ' +
      'which `admin_users` owns and validates; the library only answers whether the asset exists.',
  },
  BLOG_AUTHOR_NOT_FOUND: {
    to: 'blog',
    reason:
      'Minted by feature 171 (`specs/171-blog-i18n-authors/`, FR-060) for naming as a post\'s ' +
      'author anyone but an active administrator. The noun is the post\'s author, which `blog` ' +
      'owns; the administrator is read through `adminUserReadPort`.',
  },
  BLOG_URL_PREFIX_CONFLICT: {
    to: 'blog',
    reason:
      'Minted by feature 171 (`specs/171-blog-i18n-authors/`, FR-041) for a blog URL prefix ' +
      'that is a language prefix of a sales channel or the first slug segment of a CMS page in ' +
      'the channel — an address another part of the storefront already serves. Not ' +
      '`BLOG_URL_PREFIX_RESERVED`: that names a segment the storefront reserves by itself, and ' +
      'the operator fixes the two differently. The noun is the blog prefix; `blog` raises it.',
  },
  BLOG_LANGUAGE_INCOMPLETE: {
    to: 'blog',
    reason:
      'Minted by feature 171 (`specs/171-blog-i18n-authors/`, FR-022, OR-7) for publishing a ' +
      'post, or saving a category, that is not written in every language assigned to it: a ' +
      'post exists on the storefront in each of its languages, so each needs its name and — ' +
      'once the post has content — its content. Not `VALIDATION_FAILED`: the details name the ' +
      'missing field per language, and the editor shows them on its language tabs.',
  },
  BLOG_URL_KEY_TAKEN: {
    to: 'blog',
    reason:
      'Minted by feature 171 (`specs/171-blog-i18n-authors/`, FR-031) for a URL key another post ' +
      'or category already serves in the same sales channel and language — posts and categories ' +
      'share one URL space. The noun is the blog URL key; `blog` raises it.',
  },
  BLOG_URL_KEY_REDIRECT_TAKEOVER_REQUIRED: {
    to: 'blog',
    reason:
      'Minted by feature 171 (`specs/171-blog-i18n-authors/`, FR-033) for a URL key another blog ' +
      'entry still answers as a redirect: the write succeeds only when the retry confirms the ' +
      'takeover, the protocol `URL_KEY_REDIRECT_TAKEOVER_REQUIRED` gives product keys. A code of ' +
      'its own because the editor answers it with a confirmation, not a correction.',
  },
  BLOG_URL_REDIRECT_NOT_FOUND: {
    to: 'blog',
    reason:
      'Minted by feature 171 (`specs/171-blog-i18n-authors/`, FR-033) for removing a redirect a ' +
      'blog entry does not have. The noun is the blog URL redirect, which `blog` owns.',
  },
  BLOG_URL_PREFIX_NOT_FOUND: {
    to: 'blog',
    reason:
      'Minted by feature 171 (`specs/171-blog-i18n-authors/`, FR-042) for forgetting a former ' +
      'blog URL prefix that does not exist or is the current one. The noun is the blog prefix ' +
      'history, which `blog` owns and raises it for.',
  },
  INVOICE_ORDER_REFUNDED: {
    to: 'invoices',
    reason:
      'Minted by issue #417 (owner ruling of 2026-10-24) for the refusal an operator meets when ' +
      'they issue a VAT invoice for an order whose payments were refunded in full before it was ' +
      'invoiced: there is no sale left to document. The noun is the invoice, which `invoices` ' +
      'owns, and `invoices` raises it; the automatic issuance skips the order and logs the code.',
  },
  PROFORMA_ALREADY_ISSUED: {
    to: 'invoices',
    reason:
      'Minted by issue #3448 for a proforma asked for an order that has one. The sentence names the ' +
      'issued number. Before it, the request answered VERSION_CONFLICT, as a second VAT invoice does.',
  },
  PROFORMA_ORDER_CANCELLED: {
    to: 'invoices',
    reason:
      'Minted by issue #3448 for a proforma asked for a cancelled order: there is nothing to pay. ' +
      'Before it, such a request was answered with a document.',
  },
  INVOICE_RETURN_UNFINISHED: {
    to: 'invoices',
    reason:
      'Minted by issue #2903 for the first VAT invoice of an order one of whose returns has a ' +
      'settlement that was started and not finished: what it refunded is not known yet. The noun is ' +
      'the invoice, which `invoices` owns and raises it for; automatic issuing defers on it.',
  },
  INVOICE_SELLER_DATA_MISSING: {
    to: 'invoices',
    reason:
      'Minted by issue #633 (#86) for invoice issuance before the seller\'s VAT number and ' +
      'company data are configured. It was `VALIDATION_FAILED` with an English sentence the ' +
      'envelope never replaces. The one raise site is `invoices`\' `SellerSettingsResolver`',
  },
  INVOICE_CORRECTION_CURRENCY_MISMATCH: {
    to: 'invoices',
    reason:
      'Minted by issue #633 (#86) for a correction asked for in another currency than the ' +
      'invoice it corrects, formerly `VALIDATION_FAILED` with `details.code = ' +
      '\'correction_currency_mismatch\'`. The noun is the corrective invoice; `invoices` raises it',
  },
  INVOICE_CORRECTION_TOTAL_EXCEEDS_LINES: {
    to: 'invoices',
    reason:
      'Minted by issue #633 (#86) for a correction total its lines and charges do not add up ' +
      'to, formerly `400 VALIDATION_FAILED` with `details.code = ' +
      '\'correction_total_exceeds_lines\'`; the token `below_charges` marks the total below the ' +
      'charges alone. The noun is the corrective invoice; `invoices` raises it',
  },
  INVOICE_CORRECTION_EXCEEDS_RATE_REMAINING: {
    to: 'invoices',
    reason:
      'Minted by issue #633 (#86) for a correction crediting more goods at one VAT rate than ' +
      'the invoice still charges there (#885), formerly `VALIDATION_FAILED` with `details.code ' +
      '= \'correction_exceeds_rate_remaining\'`. The noun is the corrective invoice',
  },
  INVOICE_CORRECTION_EXCEEDS_CHARGE_REMAINING: {
    to: 'invoices',
    reason:
      'Minted by issue #633 (#86) for a correction crediting more of the delivery or the ' +
      'payment surcharge than the invoice still charges for it (#876), formerly ' +
      '`VALIDATION_FAILED` with `details.code = \'correction_exceeds_charge_remaining\'`; the ' +
      'token is now the charge. The noun is the corrective invoice',
  },
  INVOICE_CORRECTION_EMPTY: {
    to: 'invoices',
    reason:
      'Minted by issue #2787 for a correction with no line and no charge, which would credit ' +
      'nothing: the invoices boundary refuses it, whoever asks, so no empty corrective invoice ' +
      'is issued. Before it, such a correction was issued empty. New with the code; no earlier answer.',
  },
  DEBIT_NOTE_EMPTY: {
    to: 'invoices',
    reason:
      'Minted by issue #2787 (PR 3) for a debit note with no line or no amount: damages withheld ' +
      'on a return are documented by a note, and one that documents nothing is refused before ' +
      'any money moves. New with the debit notes; no earlier answer.',
  },
  DEBIT_NOTE_AMOUNT_CHANGED: {
    to: 'invoices',
    reason:
      'Minted by issue #2903 for a debit note asked again for a return case with other amounts than ' +
      'the note already issued for it states: a settlement retried after a failed commit with other ' +
      'damages is refused before any document is issued or money moves, and the sentence names the ' +
      'issued note. Before it, the issued note was answered and disagreed with the stored damages.',
  },
  AMOUNT_PRECISION_EXCEEDED: {
    to: '_i18n',
    reason:
      'Minted by issue #417 (owner ruling of 2026-10-24) for a typed money amount with more than ' +
      'two decimal places, which is refused rather than rounded on every money field. One code ' +
      'for every module, so it sits in the platform block; its raiser is the error envelope, from ' +
      'the Zod issue `money-input.ts` tags. `VALIDATION_FAILED` is not reused: the envelope never ' +
      'translates that code, and the sentence has to tell the reader what to change.',
  },
  UNIT_PRICE_PRECISION_EXCEEDED: {
    to: '_i18n',
    reason:
      'Minted by the owner ruling of 2026-10-25 for a typed unit price with more than four decimal ' +
      'places: a unit price is carried at four places from the price book to the invoice line, so ' +
      'the two-place sentence of `AMOUNT_PRECISION_EXCEEDED` would be false for it. One code for ' +
      'every module, raised by the error envelope from the Zod issue `money-input.ts` tags.',
  },
  IMPERSONATION_NOT_PERMITTED: {
    to: '_i18n',
    reason:
      'Minted for a change only the account holder may make — the password, two-step ' +
      'verification, linked sign-in identities, an organization\'s two-step requirement — asked ' +
      'from a session an administrator opened on the customer\'s behalf. Three modules raise it, ' +
      '`organizations` and `customers` for the password and `mfa` for the rest, so it sits in the ' +
      'platform block. ' +
      '`FORBIDDEN` is not reused: its sentence is about permissions, and the reader has to be told ' +
      'that the account holder can make the change.',
  },
  LINE_QUANTITY_EXCEEDED: {
    to: '_i18n',
    reason:
      'Minted by issue #351 (architect ruling R1 on PR #1009) for a line quantity past ' +
      '`LINE_QUANTITY_MAX`, which used to pass validation and answer 500 at the database. One code ' +
      'for every module carrying a line, so it sits in the platform block; its raisers are the error ' +
      'envelope, from the Zod issue `line-bounds.ts` tags, and `carts`, for a line a merge or a ' +
      'packaging unit would take past the bound. `VALIDATION_FAILED` is not reused: the envelope ' +
      'never translates that code.',
  },
  TRANSACTION_CONFLICT: {
    to: '_i18n',
    reason:
      'Minted by issue #2225 for a Postgres deadlock (`40P01`) or serialization failure (`40001`) ' +
      'that used to answer unclassified `500 INTERNAL`. One retryable 409 for every module, so it ' +
      'sits in the platform block; its raiser is the HTTP error envelope. The Command Bus does not ' +
      'retry — hooks, the outbox and audit are not built to re-run. Lock order stays the primary fix.',
  },
  DATABASE_BUSY: {
    to: '_i18n',
    reason:
      'Minted for a request that got no database connection in time (503 with `Retry-After`). ' +
      'One code for every module, so it sits in the platform block; its raiser is the HTTP error envelope.',
  },
  REQUEST_ORIGIN_NOT_ALLOWED: {
    to: '_i18n',
    reason:
      'Minted for a state-changing request that carries cookies and comes from a page outside the ' +
      'deployment\'s configured origins (403). One code for every route, so it sits in the platform ' +
      'block; its raiser is the platform HTTP layer\'s `onRequest` check (`request-origin.ts`), ' +
      'before any module sees the request. `FORBIDDEN` is not reused: its sentence speaks of ' +
      'permissions, and this answer is about where the request came from.',
  },
  // `specs/176-command-hooks-outbox/` P2 — the Command Bus's three answers to a
  // misused command-hook seam. No module owns a Command's hook chain.
  COMMAND_EXTENSION_UNCLAIMED: {
    to: '_i18n',
    reason:
      'Minted by spec 176 P2 (FR-019) for a Command whose `extensions` carry a key no present ' +
      'hook module on that action claims — refused 422 before any write so a misspelt or ' +
      'switched-off module never loses its input silently. The raiser is the Command Bus.',
  },
  COMMAND_HOOK_CYCLE: {
    to: '_i18n',
    reason:
      'Minted by spec 176 P2 (FR-022) for an action reappearing in its own hook chain, or ' +
      'hook-induced nesting past eight Commands. A 500: the deployment composed hooks that recurse. ' +
      'The raiser is the Command Bus.',
  },
  COMMAND_HOOK_DATA_MISSING: {
    to: '_i18n',
    reason:
      'Minted by spec 176 P2 (FR-023) for a Command declared hookable that supplies no hook data ' +
      'while a hook would run. A 500: the owner broke its own published contract. The raiser is ' +
      'the Command Bus.',
  },
  COMMAND_FIELD_INPUT_MISSING: {
    to: '_i18n',
    reason:
      'Minted by spec 193 issue #2080 (D-300.73) for a slot projection that reached a Command ' +
      'implementing no fieldInput. A 500: the owner registered no derivedInput seam for a writer a ' +
      'projection derives into. The raiser is the Command Bus.',
  },
  RECORD_MERGE_SAME_RECORD: {
    to: '_i18n',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a merge naming one record as both survivor and loser (422). The raiser is the ' +
      'platform record-merge mechanism, shared by every host type.',
  },
  RECORD_MERGE_RECORD_UNAVAILABLE: {
    to: '_i18n',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a merge of a record that is deleted, already merged or, as the survivor, rejected (409). The raiser is the ' +
      'platform record-merge mechanism, shared by every host type.',
  },
  RECORD_MERGE_ALREADY_RUNNING: {
    to: '_i18n',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a start over a record another running merge holds a lock on (409). The raiser is the ' +
      'platform record-merge mechanism, shared by every host type.',
  },
  RECORD_MERGE_PARTICIPATION_INCOMPLETE: {
    to: '_i18n',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a start while an effectively present module holds an undeclared reference to the host (409, the runtime twin of `check:merge-participation`). The raiser is the ' +
      'platform record-merge mechanism, shared by every host type.',
  },
  RECORD_MERGE_PARTICIPANT_CONFLICT: {
    to: '_i18n',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a start a participant reports an unresolvable conflict for (409). The raiser is the ' +
      'platform record-merge mechanism, shared by every host type.',
  },
  RECORD_MERGE_BUSY: {
    to: '_i18n',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a start while a participant has business in flight for the loser (409, retryable; the `orders` participant today). The raiser is the ' +
      'platform record-merge mechanism, shared by every host type.',
  },
  RECORD_MERGE_IN_PROGRESS: {
    to: '_i18n',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a write naming the frozen loser of a running merge (409). The raiser is the ' +
      'platform record-merge mechanism, shared by every host type.',
  },
  RECORD_MERGE_NOT_CANCELLABLE: {
    to: '_i18n',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a cancel after a step started (409). The raiser is the ' +
      'platform record-merge mechanism, shared by every host type.',
  },
  RECORD_MERGE_NOT_RESUMABLE: {
    to: '_i18n',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a resume of a merge that does not need attention (409). The raiser is the ' +
      'platform record-merge mechanism, shared by every host type.',
  },
  RECORD_MERGE_ACKNOWLEDGEMENT_REQUIRED: {
    to: '_i18n',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a start without the irreversible acknowledgement (422). The raiser is the ' +
      'platform record-merge mechanism, shared by every host type.',
  },
  RECORD_MERGE_RESIDUE: {
    to: '_i18n',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a merge stopped because finalize still found rows naming the loser (recorded on the merge). The raiser is the ' +
      'platform record-merge mechanism, shared by every host type.',
  },
  ORGANIZATION_MERGE_PERSONAL: {
    to: 'organizations',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a merge involving a personal (B2C) Organization (409, D-299 OQ-1). The noun is the ' +
      'Organization, and the raise sites are the merge rules and the reach guard of `organizations`.',
  },
  ORGANIZATION_MERGE_TREE_INVALID: {
    to: 'organizations',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a merge of a tree pair that may not merge, the loser above the survivor or non-roots of two trees (409, D-299 OQ-3). The noun is the ' +
      'Organization, and the raise sites are the merge rules and the reach guard of `organizations`.',
  },
  ORGANIZATION_MERGED: {
    to: 'organizations',
    reason:
      'Minted by `specs/192-organization-merge/` (data-model §6) for a write naming an archived (merged) Organization, carrying the id of the one it was merged into (409). The noun is the ' +
      'Organization, and the raise sites are the merge rules and the reach guard of `organizations`.',
  },
  // `specs/189-command-middleware/` P1 — the Command Bus's answers when an
  // admission rule cannot decide, or a middleware runs a Command.
  COMMAND_ADMISSION_TIMEOUT: {
    to: '_i18n',
    reason:
      'Minted by spec 189 P1 (FR-013) for an `admit` command middleware that did not settle within ' +
      'its budget: the Command is refused before it writes anything, failing closed. A 503. The ' +
      'raiser is the Command Bus.',
  },
  COMMAND_ADMISSION_FAILED: {
    to: '_i18n',
    reason:
      'Minted by spec 189 P1 (FR-013) for an `admit` command middleware that threw something other ' +
      'than a refusal: the Command is refused before it writes anything, failing closed. A 503. The ' +
      'raiser is the Command Bus.',
  },
  COMMAND_MIDDLEWARE_REENTRY: {
    to: '_i18n',
    reason:
      'Minted by spec 189 P1 (FR-015) for a command middleware that called `CommandBus.run`: an ' +
      'admission rule would loop and an observer would write outside its contract. A 500. The raiser ' +
      'is the Command Bus.',
  },
  // `specs/189-command-middleware/` D-296.12 — the Command Bus's answer to an
  // erasure it cannot bind to its grant.
  COMMAND_ERASURE_UNBOUND: {
    to: '_i18n',
    reason:
      'Minted by spec 189 D-296.12 (FR-064) for a declared erasure run without the grant the composition ' +
      'minted for it, or a grant carried by any other Command: the Command is refused before admission and ' +
      'writes nothing. A 500. The raiser is the Command Bus.',
  },
  // `specs/189-command-middleware/` D-296.14 — the Command Bus's answer to a
  // buyer-self-service claim it cannot bind to its grant.
  COMMAND_BUYER_SELF_SERVICE_UNBOUND: {
    to: '_i18n',
    reason:
      'Minted by spec 189 D-296.14 (FR-065) for a Command claiming buyer self-service with anything but the ' +
      'grant the composition minted for its own action — a bare true, a copy, another module\'s grant: the ' +
      'Command is refused before admission and writes nothing. A 500. The raiser is the Command Bus.',
  },
  // `specs/189-command-middleware/` D-296.15 — an owner port's answer to a
  // buyer-self-service option it cannot bind to a caller grant.
  COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND: {
    to: '_i18n',
    reason:
      'Minted by spec 189 D-296.15 (FR-067) for an owner port asked for a buyer\'s own write with a ' +
      'buyerSelfService option that is not the caller grant the composition minted for the port\'s action — a ' +
      'bare true, a copy, the owner\'s own grant, another action\'s: refused before the Command is built, ' +
      'writing nothing. A 500. The raiser is the platform\'s call check, asked by the owner port.',
  },
  // `specs/187-side-table-extensions/` B1 — a host read port's answer to an
  // `include` no composed loader claims.
  ENTITY_EXTENSION_UNCLAIMED: {
    to: '_i18n',
    reason:
      'Minted by spec 187 B1 (FR-054) for a read whose `include` names `extensions.<moduleId>` that no ' +
      'loader of the composition serves for the host — refused 422 before any loader runs, so a ' +
      'misspelt module never reads as "no values". The raiser is the platform\'s `entityExtensionReads`.',
  },
  COMMAND_OUTBOX_NOT_DEAD: {
    to: '_i18n',
    reason:
      'Minted by spec 176 P4 (FR-040) for an operator retry of a command outbox row that is not ' +
      'dead: only a failed delivery can be retried. A 409. The raiser is the platform\'s ' +
      '`command_outbox.retry` Command.',
  },
  OUTBOUND_DESTINATION_NOT_ALLOWED: {
    to: '_i18n',
    reason:
      'Minted for an operator-configured destination that is not a public address and that the ' +
      'deployment\'s OUTBOUND_ALLOWED_CIDRS does not list: a webhook target, a feed delivery host, a ' +
      'relay or tag-container URL, a credential\'s endpoint. A 422, nothing saved. The raiser is the ' +
      'platform\'s outbound-destination guard in `@endora-commerce/platform/http`.',
  },
  POLICY_EVALUATION_FAILED: {
    to: '_i18n',
    reason:
      'Minted by spec 188 WP-A (FR-022) for a policy point whose evaluation the mechanism refused: a ' +
      'participant failed on a fail-closed point, or the decision failed its schema or the owner\'s ' +
      'invariants. A 500, nothing applied. The raiser is the platform\'s policy evaluator.',
  },
  ORDER_STALE: {
    to: '_i18n',
    reason:
      'Minted by issue #1560 (architect ruling on the batch reorder) for a reorder of a ' +
      'configuration list whose body is not the current list: a row left out or named twice. A ' +
      '409; the client reloads. Raised by `crm` (`PUT /crm/statuses/order`) and `tasks` ' +
      '(`PUT /tasks/statuses/order`, `PUT /tasks/priorities/order`), so it sits in the platform block.',
  },
  PAGE_BUILDER_BLOCK_CSS_INVALID: {
    to: '_i18n',
    reason:
      'Minted by `specs/195-page-builder-styling-gaps/` (research R-05) for a block\'s custom CSS ' +
      'refused on save: it does not parse, leaves the block\'s rule, loads a resource or exceeds ' +
      'the cap. A 422 naming the block type, the reason and the position. Raised by `cms` (pages, ' +
      'templates, blocks), `blog` (posts, categories) and `catalog` (product and category content), ' +
      'so it sits in the platform block.',
  },
  // `specs/193-admin-form-extensions/` WP-B — the platform's field-rule check
  // and `fieldSlotHook`, declared by `_lifecycle` beside the sentences each
  // `details[]` entry is worded from (`fieldRules.*`).
  FIELD_RULE_VIOLATION: {
    to: '_lifecycle',
    reason:
      'Minted by spec 193 WP-B (FR-042) for a write that breaks a declared field rule — a tightened ' +
      'validation, a requiredWhen or a control format — refused 422 by the platform\'s field-rule check ' +
      'before any module hook, so nothing is written. Raised by the platform for every module\'s writers.',
  },
  FIELD_WRITE_FORBIDDEN: {
    to: '_lifecycle',
    reason:
      'Minted by spec 193 WP-B (FR-043) for a write that changed a field whose writePermission the actor ' +
      'lacks, or that a bound API key changed (research R-12) — refused 403 by the field-rule check or by ' +
      'fieldSlotHook, so nothing is written.',
  },
  FIELD_PROJECTION_INVALID: {
    to: '_lifecycle',
    reason:
      'Minted by spec 193 issue #2080 (D-300.73) for a value a slot projection derived and the ' +
      'owner\'s fieldInput.derive refused — 500 from the platform\'s projection step, a slot module ' +
      'defect, before anything is written.',
  },
  FIELD_SLOT_INPUT_INVALID: {
    to: '_lifecycle',
    reason:
      'Minted by spec 193 WP-B (FR-014) for a slot field\'s value under extensions.<moduleId> that the ' +
      'contributing module\'s schema refuses — 422 from the platform\'s fieldSlotHook, with each path under ' +
      'extensions.<moduleId>.',
  },
  ADMIN_AUTHENTICATION_THROTTLED: {
    to: 'admin_users',
    reason:
      'Minted for the refusal an attempt earns while an administrator account is throttled ' +
      'after repeated wrong passwords or second-factor codes. The throttle is `admin_users`\' ' +
      'own service, its only raise site, and `mfa` reaches it through the port that module ' +
      'publishes. `MFA_TOO_MANY_ATTEMPTS` is not reused: it tells the reader to sign in again, ' +
      'which is the one thing that does not help here.',
  },
  ADMIN_AUTHENTICATION_UNAVAILABLE: {
    to: 'admin_users',
    reason:
      'Minted for the refusal an attempt earns when the store the administrator authentication ' +
      'throttle counts in does not answer. The attempt is refused unchecked rather than left ' +
      'waiting or let through uncounted, and the one raise site is `admin_users`\' throttle.',
  },
  ADMIN_ROLE_REQUIRED: {
    to: 'admin_roles',
    reason:
      'Minted for the refusal an administrator acting without a role earns. The permission ' +
      'check and the tenant reach of an admin are both read off the role, so an account with ' +
      'none is refused by name rather than treated as holding nothing or as reaching every ' +
      'organization. The noun is an admin role and the one place the refusal is built is ' +
      '`admin_roles`\' permission service, which `organizations` asks for it.',
  },
  MFA_REQUIRED_FOR_ROLE_TWO_FACTOR: {
    to: 'admin_users',
    reason:
      'Minted by issue #349 for the refusal a role write earns by turning `requiresTwoFactor` ' +
      'on where no second factor can be enrolled: `mfa` is off, or has no encryption key. The ' +
      'noun is the role editor\'s write, whose one raise site is `admin_users`\' ' +
      '`PUT /admin-roles/:code`; it is raised while `mfa` may be absent, so `mfa`\'s bundle ' +
      'could not be the one that translates it.',
  },
  ORGANIZATION_TAX_ID_SCOPE_DUPLICATES: {
    to: 'organizations',
    reason:
      'Minted by `specs/177-tax-id-scope/` (D-290) for the refusal a switch of the tax-ID scope ' +
      'to `global` earns while a tax ID is on more than one organization. The noun is the ' +
      'installation\'s tax-ID scope, the policy row `organizations` owns, and the one raise ' +
      'site is its `organization.tax_id_scope.set` Command.',
  },
  ORGANIZATION_WRITE_CONTENDED: {
    to: 'organizations',
    reason:
      'Minted by `specs/177-tax-id-scope/` (review fix 2) for a write of organizations that ' +
      'loses a lock to a concurrent one: the tax-ID scope swap or a racing writer (`40P01`, ' +
      '`55P03`), answered 409 so that a retry succeeds. The noun is the organization row, and ' +
      'every raise site is `organizations`\' own write wrapper.',
  },
  ORGANIZATION_CONVERSION_REFUSED: {
    to: 'organizations',
    reason:
      'Minted by `specs/177-tax-id-scope/` (WP-5) for the refusal a personal-to-company ' +
      'conversion earns: the organization is not personal, is deleted, or its member is not ' +
      'its Administrator. The noun is the organization, and the one raise site is ' +
      '`organizations`\' `organization.convert_to_company` Command.',
  },
  ORGANIZATION_TAX_ID_CHANGE_REFUSED: {
    to: 'organizations',
    reason:
      'Minted by issue #1040 (follow-up to `specs/177-tax-id-scope/`) for the refusal an ' +
      'operator\'s tax-ID correction earns: the organization is personal or deleted. The noun is ' +
      'the organization, and the one raise site is `organizations`\' `organization.tax_id.change` ' +
      'Command.',
  },
  ADMIN_USER_ROLE_REQUIRED: {
    to: 'admin_users',
    reason:
      'Minted for the refusal a write earns when it would leave an administrator account ' +
      'without a role: creating one with none, or clearing the role of one that has it. The ' +
      'noun is the admin account, `admin_users`\' own row, and both raise sites are in its ' +
      'service.',
  },
  CREDENTIAL_SECRET_REENTRY_REQUIRED: {
    to: 'credentials',
    reason:
      'Minted for the refusal an update earns by changing a field that says where a credential ' +
      'record\'s secrets are sent — an API Base URL, a mail host — without re-entering them. ' +
      'The noun is the credential configuration, `credentials`\' own row, and the one raise ' +
      'site is its update command.',
  },
  MFA_ENFORCEMENT_UNAVAILABLE: {
    to: 'mfa',
    reason:
      'Minted by issue #930 for the refusal an operator earns by turning ' +
      '`mfa.admin.totp_enforced` on where no second factor can be enrolled, because `mfa` has no ' +
      'encryption key. The noun is the second factor, this module\'s whole subject; the one ' +
      'raise site is `mfa`\'s own setting validator, which `settings` consults only while `mfa` ' +
      'is present.',
  },
  MFA_LAST_FACTOR_REQUIRED: {
    to: 'mfa',
    reason:
      'Minted by issue #935 for the refusal an account earns by switching off its last second ' +
      'factor while a requirement is in force for it: a setting, an administrator\'s role or a ' +
      'customer\'s organization. The noun is the second factor, this module\'s whole subject; ' +
      'the one raise site is `mfa`\'s self-service `POST …/mfa/disable`.',
  },
  MFA_FEDERATED_HANDOFF_INVALID: {
    to: 'mfa',
    reason:
      'Minted by issue #1279 for the refusal of a federated customer sign-in hand-off the ' +
      'storefront tries to redeem: unknown, expired, already used, bound to another browser, ' +
      'asked on another sales channel or withdrawn. The noun is the federated sign-in, which ' +
      'this module owns; the one raise site is `mfa`\'s `POST /api/v1/auth/customer/oauth/exchange`.',
  },
  IMPERSONATION_HANDOFF_INVALID: {
    to: 'admin_users',
    reason:
      'Minted by issue #3912 for the refusal of a support-session hand-off the storefront tries ' +
      'to redeem: unknown, expired, already used, asked on another sales channel, issued by an ' +
      'administrator who may no longer impersonate, or for a session already ended. The noun is ' +
      'the impersonation, which this module owns; the one raise site is `admin_users`\' ' +
      '`POST /api/v1/auth/impersonation/exchange`.',
  },
  MFA_SOCIAL_PROVIDER_ALREADY_LINKED: {
    to: 'mfa',
    reason:
      'Minted for the refusal of a link ticket for a sign-in provider the customer account ' +
      'already has an identity of: one link per provider per account. The noun is the linked ' +
      'sign-in identity, which this module owns; the one raise site is `mfa`\'s ' +
      '`POST /api/v1/account/mfa/social-links/:provider/link`.',
  },
  MFA_DEACTIVATION_BLOCKED: {
    to: 'mfa',
    reason:
      'Minted for the refusal an operator earns by switching `mfa` off while administrators are ' +
      'required to sign in with a second factor. The noun is the second factor, which is this ' +
      'module\'s whole subject; the raise site is the platform\'s activation write, which asks ' +
      '`mfa` through `mfaDeactivationGuardPort` and only ever raises while `mfa` is present.',
  },
  ADMIN_USER_OUTRANKS_ACTOR: {
    to: 'admin_users',
    reason:
      'Minted for the refusal an administrator earns by changing, setting the password of, ' +
      'deactivating or deleting an account whose role holds permissions their own role lacks. ' +
      'The noun is the admin account, `admin_users`\' own row, and every raise site is its ' +
      'service.',
  },
  ADMIN_ROLE_GRANT_EXCEEDED: {
    to: 'admin_roles',
    reason:
      'Minted for the refusal a role write or a role assignment earns when it would hand out ' +
      'permissions the acting administrator\'s own role lacks. The noun is the admin role and ' +
      'its permission set, which `admin_roles` owns; `admin_users` raises the same refusal ' +
      'when it assigns a role to an account.',
  },
  API_KEY_SCOPE_NOT_HELD: {
    to: 'api_keys',
    reason:
      'Minted for the refusal an administrator earns by issuing an API key with a scope their ' +
      'own role does not hold. The noun is the API key and its scopes, columns on the row ' +
      '`api_keys` owns, and the one raise site is its service.',
  },
  API_KEY_SERVICE_ACCOUNT_INACTIVE: {
    to: 'api_keys',
    reason:
      'Minted by issue #644 (#86) for a bound key whose service account belongs to the bound ' +
      'organization but is blocked, deleted or anonymized. It was one branch of the aggregate ' +
      '`422 VALIDATION_FAILED`; the account\'s stored state refuses a well-formed request. The ' +
      'noun is the API key binding, `api_keys`\' own row, and the one raise site is its service.',
  },
  NEW_PASSWORD_UNCHANGED: {
    to: 'admin_users',
    reason:
      'Minted for the refusal an administrator earns by changing their own password to the ' +
      'one they already have: the request would report a change, and sign the other sessions ' +
      'out, without changing the credential. The noun is the admin account, `admin_users`\' own ' +
      'row, and the one raise site is its service.',
  },
  CUSTOMER_AUTHENTICATION_THROTTLED: {
    to: 'customer_accounts',
    reason:
      'Minted for the refusal an attempt earns while a customer account is throttled after ' +
      'repeated wrong passwords or second-factor codes, or after repeated password-reset ' +
      'requests for one address. The throttle is `customer_accounts`\' own service over its own ' +
      'rows, and `mfa` reaches it through the port that module publishes. ' +
      '`ADMIN_AUTHENTICATION_THROTTLED` is not reused: its sentence and its audit rows are about ' +
      'an administrator account, and the storefront reads this one.',
  },
  CUSTOMER_AUTHENTICATION_UNAVAILABLE: {
    to: 'customer_accounts',
    reason:
      'Minted for the refusal an attempt earns when the store the customer authentication ' +
      'throttle counts in does not answer. The attempt is refused unchecked rather than left ' +
      'waiting or let through uncounted, and the one raise site is `customer_accounts`\' throttle.',
  },
  COMMUNICATION_CONSENT_TEXT_CHANGED: {
    to: 'customer_accounts',
    reason:
      'Minted with the communication-consent register (`specs/215-product-reviews/`), which is ' +
      '`customer_accounts`\' own: the refusal of a grant whose text is no longer the one the customer ' +
      'was shown. The one raise site is the register\'s port, called by the module that asks for the consent.',
  },
  COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE: {
    to: 'customer_accounts',
    reason:
      'Minted with the communication-consent register (`specs/215-product-reviews/`): no present module ' +
      'declares the purpose, so its text cannot be read and nobody can agree to it. Raised by the ' +
      'register\'s port.',
  },
  COMMUNICATION_CONSENT_ON_BEHALF_REFUSED: {
    to: 'customer_accounts',
    reason:
      'Minted with the communication-consent register (`specs/215-product-reviews/`): an administrator ' +
      'signed in as the customer cannot agree for them. Raised by the register\'s port, called by the ' +
      'module that asks for the consent.',
  },
  COMMUNICATION_CONSENT_LINK_INVALID: {
    to: 'customer_accounts',
    reason:
      'Minted with the communication-consent register (`specs/215-product-reviews/`): the one answer ' +
      'for a withdrawal link that cannot be used, whatever is wrong with it. Raised by the register\'s ' +
      'two anonymous routes.',
  },
  COMMUNICATION_CONSENT_PROOF_ADDRESS_SEARCH_UNAVAILABLE: {
    to: 'customer_accounts',
    reason:
      'Minted with the archive of consent proofs (issue #3020), which is `customer_accounts`\' own: no ' +
      'encryption key is configured, so no address is kept to search by. Raised by its search.',
  },
  COMMUNICATION_CONSENT_PROOF_ORDER_SEARCH_UNAVAILABLE: {
    to: 'customer_accounts',
    reason:
      'Minted with the archive of consent proofs (issue #3020): `orders` is not present, so an order ' +
      'number names nothing. Raised by the search of `customer_accounts`, never by `orders`.',
  },
  COMMUNICATION_CONSENT_PROOF_SCOPE_REFUSED: {
    to: 'customer_accounts',
    reason:
      'Minted with the archive of consent proofs (issue #3020): a proof belongs to no Organization, so an ' +
      'administrator limited to some of them cannot search. Raised by both of its admin routes.',
  },
  COMMUNICATION_CONSENT_PROOF_SEARCH_BUSY: {
    to: 'customer_accounts',
    reason:
      'Minted with the archive of consent proofs (issue #3020): a search by address decrypts the whole ' +
      'archive, so a process runs one at a time. Raised by the search of `customer_accounts`.',
  },
  CRM_OPPORTUNITY_NOT_FOUND: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 1), which ' +
      'did not exist when the prefix chain was deleted: the one answer for an Opportunity the ' +
      'caller cannot have — missing, or belonging to an Organization outside their scope — ' +
      'raised by every route about an Opportunity or anything hanging on it.',
  },
  CRM_INVALID_TRANSITION: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 1), which ' +
      'did not exist when the prefix chain was deleted: the refusal of a status change the ' +
      'configured Opportunity workflow has no transition for.',
  },
  CRM_TRANSITION_VETOED: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 1), which ' +
      'did not exist when the prefix chain was deleted: the refusal a registered transition ' +
      'guard makes; the message is the guard\'s own sentence, carried in `details.reason`.',
  },
  CRM_TRANSITION_CONFLICT: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 1), which ' +
      'did not exist when the prefix chain was deleted: the refusal of a status change whose ' +
      'Opportunity kept moving while it was being applied, after the one re-evaluation the ' +
      'transition service allows.',
  },
  CRM_DOCUMENT_NOT_FOUND: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 1), which ' +
      'did not exist when the prefix chain was deleted: the refusal to link a document that ' +
      'does not exist or is outside the caller\'s scope.',
  },
  CRM_DOCUMENT_ALREADY_LINKED: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 1), which ' +
      'did not exist when the prefix chain was deleted: the refusal to link a document that ' +
      'already belongs to an Opportunity — one document, one Opportunity.',
  },
  CRM_LINK_ORGANIZATION_MISMATCH: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 1), which ' +
      'did not exist when the prefix chain was deleted: the refusal to link a document of ' +
      'another Organization than the Opportunity\'s, which is what keeps a link from becoming a ' +
      'cross-tenant window.',
  },
  CRM_STATUS_CODE_TAKEN: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 1), which ' +
      'did not exist when the prefix chain was deleted: the refusal to create an Opportunity ' +
      'status under a code another status holds.',
  },
  CRM_STATUS_IN_USE: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 1), which ' +
      'did not exist when the prefix chain was deleted: the refusal to delete, or change the ' +
      'meaning of, an Opportunity status that Opportunities are in.',
  },
  CRM_STATUS_INITIAL_REQUIRED: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 1), which ' +
      'did not exist when the prefix chain was deleted: the refusal to delete the workflow\'s ' +
      'start status, or to clear its flag without moving it.',
  },
  CRM_WORKFLOW_INVALID: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 1), which ' +
      'did not exist when the prefix chain was deleted: the refusal of a configuration change ' +
      'that would break a structural rule of the Opportunity workflow; `details.rule` names the ' +
      'rule and each rule has its own sentence.',
  },
  CRM_ASSIGNEE_INVALID: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 3), which ' +
      'did not exist when the prefix chain was deleted: the refusal to assign an Opportunity to ' +
      'somebody who is not an active administrator — unknown, deactivated or deleted.',
  },
  CRM_ATTACHMENT_TOO_LARGE: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, the attachment ' +
      'upload), which did not exist when the prefix chain was deleted: the refusal of a file ' +
      'larger than the route that uploads an Opportunity attachment will read into memory. ' +
      'The noun is the attachment and the one raise site is that route; the media library\'s ' +
      'own size limit keeps its own code.',
  },
  CRM_ATTACHMENT_NOT_PRIVATE: {
    to: 'crm',
    reason:
      'Minted by issue #639 (#86) for a library file attached to an Opportunity while it is not ' +
      'private. It was `VALIDATION_FAILED`: the request is well formed, and the file\'s ' +
      'visibility refuses it. Named in parallel with `projects`\' twin, ' +
      '`PROJECT_ATTACHMENT_NOT_PRIVATE` (issue #634), as the two `*_ATTACHMENT_TOO_LARGE` codes are.',
  },
  PRICE_BOOK_CHANNEL_CURRENCY: {
    to: 'price_lists',
    reason:
      'Minted with price books (`specs/160-pricing-model-v2/`), which did not exist when the ' +
      'prefix chain was deleted: the refusal of a channel set naming a sales channel that does not offer the book\'s currency (FR-003). ' +
      'The noun is a price book, the module\'s own entity (D-121 T1).',
  },
  PRICE_BOOK_AUDIENCE_KIND: {
    to: 'price_lists',
    reason:
      'Minted with price books (`specs/160-pricing-model-v2/`), which did not exist when the ' +
      'prefix chain was deleted: the refusal of an audience set that mixes organizations and customer groups or names a member that does not exist or is out of scope (FR-002, A4). ' +
      'The noun is a price book, the module\'s own entity (D-121 T1).',
  },
  PRICE_BOOK_IMMUTABLE_FIELD: {
    to: 'price_lists',
    reason:
      'Minted with price books (`specs/160-pricing-model-v2/`), which did not exist when the ' +
      'prefix chain was deleted: the refusal to change a book\'s currency or type, its audience kind once it has been active, or a base book\'s header (FR-004). ' +
      'The noun is a price book, the module\'s own entity (D-121 T1).',
  },
  PRICE_BOOK_NOT_APPLICABLE: {
    to: 'price_lists',
    reason:
      'Minted with price books (`specs/160-pricing-model-v2/`), which did not exist when the ' +
      'prefix chain was deleted: the refusal to activate a book that would apply nowhere (no channel offering its currency) or to no one (no member). ' +
      'The noun is a price book, the module\'s own entity (D-121 T1).',
  },
  PRICE_BOOK_ROW_OVERLAP: {
    to: 'price_lists',
    reason:
      'Minted with price books (`specs/160-pricing-model-v2/`), which did not exist when the ' +
      'prefix chain was deleted: the refusal of rows of one selection whose quantity windows overlap (FR-006); details name each row. ' +
      'The noun is a price book, the module\'s own entity (D-121 T1).',
  },
  PRICE_BOOK_ROW_SHAPE: {
    to: 'price_lists',
    reason:
      'Minted with price books (`specs/160-pricing-model-v2/`), which did not exist when the ' +
      'prefix chain was deleted: the refusal of a row batch with rows that break a shape rule (FR-005 to FR-009); details name every failing row. ' +
      'The noun is a price book, the module\'s own entity (D-121 T1).',
  },
  PRICE_BOOK_ROW_TARGET: {
    to: 'price_lists',
    reason:
      'Minted with price books (`specs/160-pricing-model-v2/`), which did not exist when the ' +
      'prefix chain was deleted: a row naming a product, variant, category, SKU, path or attribute value that does not exist or cannot select prices. ' +
      'The noun is a price book, the module\'s own entity (D-121 T1).',
  },
  PRICE_BOOK_ROW_LIMIT: {
    to: 'price_lists',
    reason:
      'Minted with price books (`specs/160-pricing-model-v2/`), which did not exist when the ' +
      'prefix chain was deleted: the refusal of a batch that would leave a book over its row limit. ' +
      'The noun is a price book, the module\'s own entity (D-121 T1).',
  },
  PRICE_BOOK_STALE: {
    to: 'price_lists',
    reason:
      'Minted with price books (`specs/160-pricing-model-v2/`), which did not exist when the ' +
      'prefix chain was deleted: the refusal of a write made against an older version of the book (G5 of `specs/161-price-book-editor/`). ' +
      'The noun is a price book, the module\'s own entity (D-121 T1).',
  },
  PRICE_BOOK_BASE_BOOK: {
    to: 'price_lists',
    reason:
      'Minted with `priceBookRowWritePort` (issue #1028), long after the prefix chain was deleted: ' +
      'the refusal of a module row write naming a base book, whose rows are base prices written through `priceBookWritePort`. ' +
      'The noun is a price book, the module\'s own entity (D-121 T1).',
  },
  PRICE_BOOK_EXPIRED: {
    to: 'price_lists',
    reason:
      'Minted with `priceBookRowWritePort` (issue #1028), long after the prefix chain was deleted: ' +
      'the refusal of a module row write naming an expired book. ' +
      'The noun is a price book, the module\'s own entity (D-121 T1).',
  },
  PRICE_BOOK_BASE_PRICE_REQUIRED: {
    to: 'price_lists',
    reason:
      'Minted by issue #636 (#86) for a base-price write that would leave a variant\'s percentage ' +
      'or amount adjustment without the product\'s own base price in that currency. It was ' +
      '`400 VALIDATION_FAILED` reading "The base prices were refused. …"; the product and the ' +
      'currency now travel as scalar `details` beside the `issues` array.',
  },
  PRICE_BOOK_BASE_HAS_NO_CHANNELS: {
    to: 'price_lists',
    reason:
      'Minted by issue #636 (#86) for a channel set written to a base book, which applies in ' +
      'every channel. It was `400 VALIDATION_FAILED` reading "The channel set was refused. A base ' +
      'book is channel-independent and has no channel set."',
  },
  PRICE_BOOK_SAVED_VIEW_NAME_TAKEN: {
    to: 'price_lists',
    reason:
      'Minted with saved views on the price-book list (issue #408): a saved view of the list named as one ' +
      'its owner already has, case-insensitively. One raise site, `PriceBookListViewService`.',
  },
  PRECEDENCE_CHANGE_UNAVAILABLE: {
    to: 'price_lists',
    reason:
      'Minted with price books (`specs/160-pricing-model-v2/`), which did not exist when the ' +
      'prefix chain was deleted: the refusal of every precedence write until the change flow ships (FR-023). ' +
      'The noun is a price book, the module\'s own entity (D-121 T1).',
  },
  CRM_TAG_NAME_TAKEN: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 6), which ' +
      'did not exist when the prefix chain was deleted: the refusal to create or rename a CRM ' +
      'tag onto a name another tag already has, compared without regard to case.',
  },
  CRM_MESSAGE_IMMUTABLE: {
    to: 'crm',
    reason:
      'Minted with the `crm` module (`specs/143-crm-sales-opportunities/`, User Story 4), which ' +
      'did not exist when the prefix chain was deleted: the refusal to edit or delete an ' +
      'internal message on an Opportunity, which is immutable once sent, whoever asks.',
  },
  TASK_NOT_FOUND: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module (`specs/163-projects-and-tasks/`, Phase 2A), which did not ' +
      'exist when the prefix chain was deleted: a Task that does not exist, or one whose context ' +
      'the caller may not see — the two answer identically (FR-031).',
  },
  TASK_CONTEXT_INVALID: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module (`specs/163-projects-and-tasks/`, Phase 2A): a Task created ' +
      'into a context whose type no present module has registered, or whose id the caller may ' +
      'not see.',
  },
  TASK_ASSIGNEE_INVALID: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module (`specs/163-projects-and-tasks/`, Phase 2A): a Task assigned ' +
      'to somebody who is not an active administrator.',
  },
  TASK_STATUS_UNKNOWN: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 2): a status change to a code the operator’s workflow does not hold.',
  },
  TASK_TRANSITION_FORBIDDEN: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 2): a status change the operator’s workflow does not permit from the Task’s current ' +
      'status.',
  },
  TASK_TRANSITION_CONFLICT: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 2): a status change from a status the Task has since left.',
  },
  TASK_WORKFLOW_INVALID: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 4): a workflow configuration write that breaks a rule — one initial open status, a done ' +
      'and a cancelled status, moves between known statuses, a free code, a category changed under ' +
      'Tasks, a removal in use without a replacement. From Phase 11 also the priority list’s two ' +
      'refusals of that shape (`priority_code_taken`, `priority_replacement_required`).',
  },
  TASK_STATUS_IN_USE_TOO_MANY: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 4): removing a status that more Tasks are in than one Command moves to its replacement; ' +
      'from Phase 11 also a priority, `details.code: priority` keying its sentence.',
  },
  TASK_PRIVATE_READ_ONLY: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 2): a change to another administrator’s private Task by a holder of ' +
      '`tasks:see_private`, who may only read and delete it.',
  },
  TASK_PRIORITY_UNKNOWN: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 3): a Task given a priority code the operator’s priority list does not hold.',
  },
  TASK_TAG_UNKNOWN: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 3): a Task given a tag id that does not exist.',
  },
  TASK_TAG_NAME_TAKEN: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 3): a Task tag created with a name already taken, case-insensitively.',
  },
  TASK_ATTACHMENT_REFUSED: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 3): a file refused as a Task attachment — over the size limit, or a document a browser would run. ' +
      'Issue #642 (#86) added the refusal token `not_private` for a library file that is not private, ' +
      'which was `422 VALIDATION_FAILED` with an English literal; the code itself is unchanged.',
  },
  CRM_SAVED_VIEW_NAME_TAKEN: {
    to: 'crm',
    reason:
      'Minted with saved views on the CRM Opportunities page (issue #1734): a saved view of the page ' +
      'named as one its owner already has, case-insensitively. One raise site, `OpportunityListViewService`.',
  },
  CRM_QUOTE_LED_MANAGED: {
    to: 'crm',
    reason:
      'Minted with quote-led CRM (`specs/209-quote-led-crm/`, research R-10): an operator write on a ' +
      "quote's Opportunity (or a create or link) refused while quote-led mode is on, the act named in " +
      '`details.code`. Raised by `QuoteLedGuard` from the Opportunity, link, assignment and transition services.',
  },
  CRM_QUOTE_LED_OFF: {
    to: 'crm',
    reason:
      'Minted with quote-led CRM (`specs/209-quote-led-crm/`, admin-api.md §2): the quote trigger mapping ' +
      'read or written while quote-led mode is off or Quote Requests is absent. One raise site, ' +
      '`routes.quote-led.ts`.',
  },
  CRM_STATUS_IN_TRIGGER_MAPPING: {
    to: 'crm',
    reason:
      'Minted with quote-led CRM (`specs/209-quote-led-crm/`, admin-api.md §4): deleting a stage a quote ' +
      'trigger maps to. One raise site, `WorkflowConfigService.deleteStatus`.',
  },
  PROJECT_SAVED_VIEW_NAME_TAKEN: {
    to: 'projects',
    reason:
      'Minted with saved views on the Projects list (issue #1734): a saved view of the list named as one ' +
      'its owner already has, case-insensitively. One raise site, `ProjectListViewService`.',
  },
  PROJECT_MERGED: {
    to: 'projects',
    reason:
      'Minted by `specs/192-organization-merge/` US6 (data-model §6) for a write naming an archived (merged) Project, ' +
      'carrying the id of the one it was merged into (409, OQ-6). The noun is the Project; the raise sites are ' +
      '`lockProject` of `projects` and the platform merge freeze, whose host code it is.',
  },
  PROJECT_MERGE_ORGANIZATION_ACCESS_UNCONFIRMED: {
    to: 'projects',
    reason:
      'Minted by `specs/192-organization-merge/` FR-090 (owner decision C) for a Project merge start that does not ' +
      'confirm every Organization the survivor gains from the duplicate (422). The noun is the Project merge; the one ' +
      'raise site is `ProjectMergeService.start` of `projects`.',
  },
  PROJECT_ORGANIZATION_ROLE_INVALID: {
    to: 'projects',
    reason:
      'Minted by `specs/223-project-value-and-parties/` FR-028 (contracts/admin-api.md §2) for an Organization role ' +
      'that is unknown, or archived and not already held by that Organization on that Project (422). The noun is the ' +
      'Project; the raise site is `ProjectService` of `projects`.',
  },
  TASK_VIEW_NAME_TAKEN: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 5): a saved view of the Tasks list named as one its owner already has, case-insensitively.',
  },
  TASK_PARENT_CYCLE: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 7): a Task made a sub-task of itself or of one of its own descendants.',
  },
  TASK_HIERARCHY_TOO_DEEP: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 7): a parent change or a new sub-task that would nest sub-tasks deeper than five levels.',
  },
  TASK_LINK_INVALID: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 8): a record link to an Opportunity, an Order or a Quote Request whose owner is off, which ' +
      'the caller may not read, or which does not exist — the three answer identically.',
  },
  TASK_REMINDER_INVALID: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 9): a reminder naming a recipient who is neither the caller nor an assignee, an eleventh ' +
      'reminder on one Task, or a reminder relative to the due moment of a Task that has none.',
  },
  TASK_PRIVATE_ASSIGNEE: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 10): a private Task given an assignee other than its Creator, on create or on edit.',
  },
  TASK_ALREADY_PUBLISHED: {
    to: 'tasks',
    reason:
      'Minted with the `tasks` module growing into Task management (`specs/165-task-management/`, ' +
      'Phase 10): publishing a Task that is no longer a draft — publishing is one-way.',
  },
  MEGAMENU_KIND_NOT_ALLOWED_AS_TAB: {
    to: 'megamenu',
    reason:
      'Minted by the navigation bar (`specs/168-megamenu-navigation-bar/`, issue #522): a top-level ' +
      'item — a tab of the bar — of kind `asset`, `cms-block-embed` or `category-tree`, which open ' +
      'under a tab and never as one.',
  },
  MEGAMENU_LINK_TAB_INVALID: {
    to: 'megamenu',
    reason:
      'Minted by the navigation bar (`specs/168-megamenu-navigation-bar/`, issue #522): a tab shown ' +
      'as a plain link that has children no visitor could reach, or that is a `group` with no link.',
  },
  MEGAMENU_LABEL_REQUIRED: {
    to: 'megamenu',
    reason:
      'Minted by the navigation bar (`specs/168-megamenu-navigation-bar/`, issue #522): an ' +
      '`external-link`, `button` or `group` with no label in any language — the kinds with no ' +
      'target name to inherit one from.',
  },
  PROJECT_NOT_FOUND: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, Phase 2B), which did not ' +
      'exist when the prefix chain was deleted: a Project that does not exist, or one out of the ' +
      'caller’s Organization reach or visibility — the three answer identically (FR-004, FR-020).',
  },
  PROJECT_HAS_LINKS: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 1): ' +
      'a Project deleted while records are linked to it (FR-021).',
  },
  PROJECT_ORGANIZATION_OUT_OF_SCOPE: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 1): ' +
      'an Organization named on a Project that is outside the caller’s reach or does not exist — the two answer alike (FR-004).',
  },
  PROJECT_STAGE_CURRENT: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 1): ' +
      'the deletion of the Stage a Project is in (spec edge case).',
  },
  PROJECT_STAGE_LAST: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 1): ' +
      'the deletion of a Project’s only Stage — an open Project is always in one (spec edge case).',
  },
  PROJECT_MOVE_NOT_PERMITTED: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 1): ' +
      'a Stage move the Project’s workflow does not permit, or a move, close or reopen its state does not allow (FR-011, FR-012).',
  },
  PROJECT_CHANGED: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 1): ' +
      'a write naming a stale version of a Project — somebody changed it first (spec edge case "two users move at once").',
  },
  PROJECT_GUARD_REFUSED: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 1): ' +
      'a Stage move, close or reopen refused by a guard another module or a deployment registered (FR-014).',
  },
  PROJECT_COMPLETION_NOT_PERMITTED: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 1): ' +
      'a Project closed as completed from a Stage that does not permit completion (FR-010).',
  },
  PROJECT_LOSS_REASON_INVALID: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 1): ' +
      'a Project closed as lost with a loss reason that does not exist or is archived (FR-005).',
  },
  PROJECT_MEMBER_INVALID: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 1): ' +
      'a Member or listed person who is not an active administrator, or a Project Role that does not exist or is archived (FR-008).',
  },
  PROJECT_STAGE_HAS_TASKS: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 2): ' +
      'deleting a Stage that holds Tasks (`data-model.md` §2.2).',
  },
  PROJECT_STAGE_GATE_OPEN_TASKS: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 2): ' +
      'leaving or completing from a Stage whose completion gate is closed by open Tasks (FR-012).',
  },
  PROJECT_STAGE_TASKS_NOT_RETRYABLE: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 2): ' +
      'creating a Stage\'s Tasks again where its last entry did not fail to create them (research R-8).',
  },
  PROJECT_TEMPLATE_NOT_FOUND: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 3): ' +
      'a Template that does not exist, or an archived one named to create a Project from (research R-7).',
  },
  PROJECT_DICTIONARY_ENTRY_NOT_FOUND: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 4): ' +
      'a Project Role or loss reason id that names no row, on a rename, archive, restore or delete.',
  },
  PROJECT_DICTIONARY_ENTRY_SYSTEM: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 4): ' +
      'the deletion of a seeded Project Role or loss reason, which are renamable and archivable only (FR-007, `data-model.md` §2.1).',
  },
  PROJECT_DICTIONARY_ENTRY_IN_USE: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 4): ' +
      'the deletion of a Project Role or loss reason a Project or a Template uses — archiving is how it stops being offered (US4 scenario 2).',
  },
  PROJECT_DICTIONARY_NAME_TAKEN: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 4): ' +
      'a Project Role or loss reason given the default name another row of the same dictionary has, whatever its case.',
  },
  PROJECT_ORGANIZATION_IN_USE: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 6): ' +
      'an Organization removed from a Project while a record of it is linked there (spec edge case).',
  },
  PROJECT_RECORD_NOT_FOUND: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 6): ' +
      'a record to link that does not exist or is out of the caller’s reach — the two answer alike (FR-021).',
  },
  PROJECT_RECORD_ALREADY_LINKED: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 6): ' +
      'a record linked to a Project while it already belongs to one, naming that one only to a caller who may see it (FR-021, US6 scenario 2).',
  },
  PROJECT_LINK_ORGANIZATION_MISMATCH: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 6): ' +
      'a record linked to a Project that does not have the record’s Organization (FR-021).',
  },
  PROJECT_NOTE_NOT_AUTHOR: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 7): ' +
      'a note of a Project edited or deleted by somebody other than its author, whatever they hold (FR-025).',
  },
  PROJECT_MESSAGE_IMMUTABLE: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 7): ' +
      'a message of a Project edited or deleted — the thread is append-only, whoever asks (FR-025).',
  },
  PROJECT_ATTACHMENT_TOO_LARGE: {
    to: 'projects',
    reason:
      'Minted with the `projects` module (`specs/163-projects-and-tasks/`, User Story 7): ' +
      'an upload larger than the bound the attachment route reads into memory (FR-027), CRM’s rule.',
  },
  PROJECT_STAGE_LIMIT: {
    to: 'projects',
    reason:
      'Minted by issue #634 (#86) for a Stage added to a Project that already has ' +
      '`PROJECT_STAGES_MAX` of them. It was `422 VALIDATION_FAILED` with the maximum baked into ' +
      'an English literal the envelope never replaces; it now travels as `details.maximum`. The ' +
      'one raise site is `stage-service.ts`.',
  },
  PROJECT_ATTACHMENT_NOT_PRIVATE: {
    to: 'projects',
    reason:
      'Minted by issue #634 (#86) for a library file attached while it is not private. It was ' +
      '`VALIDATION_FAILED`: the request is well formed, and the file\'s visibility refuses it. ' +
      'Named in parallel with `crm`\'s twin, `CRM_ATTACHMENT_NOT_PRIVATE` (issue #639), as the ' +
      'two `*_ATTACHMENT_TOO_LARGE` codes are.',
  },
  PROJECT_TEMPLATE_ROLE_ARCHIVED: {
    to: 'projects',
    reason:
      'Minted by issue #634 (#86) for an archived Role added to a Template that does not hold it ' +
      'already. It was `VALIDATION_FAILED` through `template-service.ts`\' `invalid()`; a Role ' +
      'that is not a project Role at all stays validation.',
  },
  SEO_CRAWLER_TEXT_TOO_LARGE: {
    to: 'seo',
    reason:
      'Minted for the refusal a settings write earns when the custom `robots.txt` instructions ' +
      'being saved are over the size limit (`specs/144-seo-search-engine-robots/`, FR-006). The ' +
      'limit is `seo`\'s rule and its one raise site is the write validator that module ' +
      'contributes to the settings store; `SETTING_VALUE_SHAPE_MISMATCH` is not reused, because ' +
      'the value has the right type and the sentence has to name the limit.',
  },
  SEO_META_IMPORT_NOT_REVERTIBLE: {
    to: 'seo',
    reason:
      'Minted for the undo of an SEO metadata sheet import ' +
      '(`specs/216-seo-metadata-import-export/`, FR-032), which did not exist when the prefix chain ' +
      'was deleted: the import was already undone, or is no longer among the 20 most recent.',
  },
  RFQ_PRICE_PROPOSAL_NOT_ALLOWED: {
    to: 'quote_requests',
    reason:
      'Minted by feature 146 (`specs/146-quote-request-pricing-history/`, FR-022) for the ' +
      'refusal a customer create or draft edit earns when it carries a proposed unit price and ' +
      'the request owner\'s effective price-negotiation value is "not allowed". It is 422 and ' +
      'not 403: the session may create quote requests, only the content is refused (research ' +
      'R11). The lock and both raise sites are `quote_requests`\' own, and its `RFQ_` prefix ' +
      'names the module.',
  },
  ORDER_SAVED_VIEW_NAME_TAKEN: {
    to: 'orders',
    reason:
      'Minted for the refusal a saved view on the order list earns when its owner already holds ' +
      'a view there whose name differs only by case or surrounding spaces ' +
      '(`specs/147-saved-views/`, FR-022). The noun is an order-list saved view, `orders`\' own ' +
      'row, and the one raise site is `order-list-view-service.ts`. `VALIDATION_FAILED` is not ' +
      'reused: the request is well formed, and the sentence has to tell the admin to pick ' +
      'another name.',
  },
  PRODUCT_SAVED_VIEW_NAME_TAKEN: {
    to: 'catalog',
    reason:
      'Minted for the refusal a saved view on the product list earns when its owner already holds ' +
      'a view there whose name differs only by case or surrounding spaces ' +
      '(`specs/147-saved-views/`, FR-022). The noun is a product-list saved view, `catalog`\' own ' +
      'row, and the one raise site is `product-list-view-service.ts`. `VALIDATION_FAILED` is not ' +
      'reused: the request is well formed, and the sentence has to tell the admin to pick ' +
      'another name.',
  },
  PRODUCT_FEED_LANGUAGE_INACTIVE: {
    to: 'product_feeds',
    reason:
      'Minted by issue #631 (#86) for a feed saved in a language the installation has but has ' +
      'switched off. It was `400 VALIDATION_FAILED` with an English literal the envelope never ' +
      'replaces. The noun is the feed, and the one raise site is `product-feed.service.ts`. The ' +
      'older `PRODUCT_FEED_*` codes are `catalog`\'s by the frozen capture; these are minted to ' +
      'the module whose bundle holds their sentences.',
  },
  QUICK_ORDER_IMPORT_TOO_LARGE: {
    to: 'quick_order',
    reason:
      'Minted for a quick-order import file refused before it is read: over the upload byte ' +
      'limit, an `.xlsx` workbook that unpacks past its limit, or a sheet past the row ceiling ' +
      '(`details.code` `file_bytes`, `expanded_bytes`, `rows`). It answers `413`, so ' +
      '`VALIDATION_FAILED` is not reused, and the sentence has to name the limit. The noun is the ' +
      'quick-order import, and the raise sites are in `quick_order`\'s `import-limits.ts`.',
  },
  PRODUCT_FEED_CURRENCY_NOT_OFFERED: {
    to: 'product_feeds',
    reason:
      'Minted by issue #631 (#86) for a feed whose currency its sales channel does not offer. It ' +
      'was `VALIDATION_FAILED`, with the allowed currencies baked into the English text; they ' +
      'now travel as `details.allowed`.',
  },
  PRODUCT_FEED_SLUG_TAKEN: {
    to: 'product_feeds',
    reason:
      'Minted by issue #631 (#86) for a feed slug another feed holds, on create, update and ' +
      'duplicate. It was `VALIDATION_FAILED`: the request is well formed, and the sentence has ' +
      'to tell the operator to choose another slug.',
  },
  PRODUCT_FEED_TAXONOMY_SCHEDULE_INVALID: {
    to: 'product_feeds',
    reason:
      'Minted for a value of `product_feeds.taxonomy_fetch_cron` that is not a five-field cron ' +
      'expression. `VALIDATION_FAILED` is not reused, because the sentence has to say what a ' +
      'valid value looks like.',
  },
  PRODUCT_FEED_SCHEDULE_INVALID: {
    to: 'product_feeds',
    reason:
      'Minted by issue #3271 for a feed schedule that can never run: a field out of range, a ' +
      'step below 1, a reversed range, a value named twice in one field (issue #2950), a day no ' +
      'chosen month has, or not five numeric fields (`details.code`). It was `VALIDATION_FAILED` with an English literal the envelope never ' +
      'replaces; the sentence has to name the field that is wrong, in the reader\'s language. ' +
      'The raise sites are the module\'s admin routes and `product-feed.service.ts`.',
  },
  PRODUCT_FEED_RULE_VALUES_INVALID: {
    to: 'product_feeds',
    reason:
      'Minted by issue #3808 for a selection condition whose values do not fit its operator: more ' +
      'than the one a feed reads, other than two for *between*, or a price that is no number ' +
      '(`details.code`). Raised by `product-feed.service.ts`.',
  },
  RETURN_SAVED_VIEW_NAME_TAKEN: {
    to: 'returns',
    reason:
      'Minted for the refusal a saved view on the return list earns when its owner already holds ' +
      'a view there whose name differs only by case or surrounding spaces (#312, the rules of ' +
      '`specs/147-saved-views/` FR-022). The noun is a return-list saved view, `returns`\' own ' +
      'row, and the one raise site is `return-list-view-service.ts`. `VALIDATION_FAILED` is not ' +
      'reused: the request is well formed, and the sentence has to tell the admin to pick ' +
      'another name.',
  },
  RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED: {
    to: 'returns',
    reason:
      'Minted for the refusal a consumer withdrawal earns when it is settled as a credit, a ' +
      'replacement or a repair while the consumer\'s consent to that resolution is not on record ' +
      '(#905, design D1; Directive 2011/83 art. 13(1)). The noun is a return case\'s settlement, ' +
      '`returns`\' own row, and the one raise site is `return-settlement-service.ts`. ' +
      '`VALIDATION_FAILED` is not reused: the request is well formed, and the sentence has to tell ' +
      'the operator to record the consumer\'s consent first.',
  },
  RETURN_REFUND_METHOD_CONSENT_REQUIRED: {
    to: 'returns',
    reason:
      'Minted for the refusal a consumer withdrawal earns when it is refunded by another payment ' +
      'method than the order was paid with and the customer\'s consent to that is not on record ' +
      '(#905; Directive 2011/83 art. 13(1)). The noun is a return case\'s settlement, `returns`\' ' +
      'own row, and the one raise site is `refund-method-consent.ts`. ' +
      '`RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED` is another consent, recorded elsewhere on ' +
      'the case, and the sentence has to say which one is missing.',
  },
  RETURN_REFUND_METHOD_UNKNOWN: {
    to: 'returns',
    reason:
      'Minted for a settlement that names a payment method that does not exist (#905). The request ' +
      'is well formed, so it is not `VALIDATION_FAILED`, and `NOT_FOUND` would name the case. The ' +
      'one raise site is `refund-method-consent.ts` of `returns`.',
  },
  RETURN_REFUND_METHOD_CREDIT_LIMIT_UNAVAILABLE: {
    to: 'returns',
    reason:
      'Minted for a consumer withdrawal refunded to a credit-limit payment method while the order ' +
      'was not paid by one (#905). It is refused whatever consent is on record, so ' +
      '`RETURN_REFUND_METHOD_CONSENT_REQUIRED` would tell the operator to record a consent that ' +
      'changes nothing. The one raise site is `refund-method-consent.ts` of `returns`.',
  },
  RETURN_ORDER_NOT_ELIGIBLE: {
    to: 'returns',
    reason:
      'Minted by issue #625 (#86) for a return requested on an order not completed yet. It was ' +
      '`422 VALIDATION_FAILED` with `details.code` `order_not_completing`, gone with it: one ' +
      'code, one reason. The returnability read keeps its own `order_not_completing`.',
  },
  RETURN_QUANTITY_EXCEEDS_RETURNABLE: {
    to: 'returns',
    reason:
      'Minted by issue #625 (#86) for a return asking for more than a line can still return. It ' +
      'was `422 VALIDATION_FAILED` with `details.code` `qty_exceeds_returnable`; `details` now ' +
      'carries the line, the requested and the remaining quantity the sentences name.',
  },
  RETURN_REASON_INACTIVE: {
    to: 'returns',
    reason:
      'Minted by issue #625 (#86), the site the issue was unsure about: a reason that exists but ' +
      'the operator switched off. An unknown reason id stays `VALIDATION_FAILED` ' +
      '(`unknown_reason`); a switched-off one is configuration, so a refusal.',
  },
  RETURN_COMMENTS_CLOSED: {
    to: 'returns',
    reason:
      'Minted by issue #625 (#86) for a comment on a case in a terminal status, the twin of ' +
      '`ORDER_COMMENTS_CLOSED`. It was `409 VALIDATION_FAILED` with `details.code` `case_terminal`.',
  },
  RETURN_CASE_CLOSED: {
    to: 'returns',
    reason:
      'Minted by issue #625 (#86) for choosing a return delivery method on a case in a terminal ' +
      'status. It was `409 VALIDATION_FAILED` with `details.code` `case_terminal`.',
  },
  RETURN_DELIVERY_METHOD_UNAVAILABLE: {
    to: 'returns',
    reason:
      'Minted by issue #625 (#86) for a return delivery method not offered, the twin of ' +
      '`ORDER_DELIVERY_METHOD_UNAVAILABLE`. It was `422 VALIDATION_FAILED` with `details.code` ' +
      '`method_not_allowed`, at both raise sites of `ReturnDeliveryMethodService.select`.',
  },
  RETURN_SETTLEMENT_IN_PROGRESS: {
    to: 'returns',
    reason:
      'Minted by issue #625 (#86) for a settlement refused because another settlement of the same ' +
      'order holds its lock; retryable. It was `409 VALIDATION_FAILED` with `details.code` ' +
      '`settlement_in_progress`.',
  },
  RETURN_SETTLEMENT_DECIDED: {
    to: 'returns',
    reason:
      'Minted by issue #2903 for a retry of a settlement whose money may have moved, asked for ' +
      'with other choices than the first attempt (tokens `refund`, `credit`, `correction`). New ' +
      'with the code: such a retry was carried out, and could pay a second time.',
  },
  RETURN_SETTLEMENT_UNFINISHED: {
    to: 'returns',
    reason:
      'Minted by issue #2903 for whatever a settlement started and not finished blocks: another ' +
      'case of the order, a status change, the consent, the refused-parcel mark, the workflow edge ' +
      'it needs. New with the code; no earlier answer.',
  },
  RETURN_SETTLEMENT_DECISION_UNREADABLE: {
    to: 'returns',
    reason:
      'Minted by issue #2903 for a stored settlement decision of an unknown version or shape, ' +
      'refused rather than recomputed. New with the code; no earlier answer.',
  },
  RETURN_EARLIER_ATTEMPT_UNKNOWN: {
    to: 'returns',
    reason:
      'Minted by issue #2903 for settling a case filed before decisions were stored while a module ' +
      'that would know of an earlier attempt is switched off (tokens name it). New with the code: ' +
      'such a case was settled as if nothing had been paid or issued.',
  },
  RETURN_PAYOUT_MISMATCH: {
    to: 'returns',
    reason:
      'Minted by issue #3395 for a refund that expects to pay out another amount than the customer has ' +
      'paid of a return, while the rest lowers a debt on a credit limit. New with the code: the field is new.',
  },
  RETURN_PAYMENT_NOT_RECORDED: {
    to: 'returns',
    reason:
      'Minted by issue #3757 for a refund or a credit of an order with no recorded payment (tokens name ' +
      'which). New with the code: such a return was paid out as if the order had been paid.',
  },
  RETURN_PAYMENT_STATED_RECEIVED: {
    to: 'returns',
    reason:
      'Minted by issue #3765 for a settlement that pays nothing out, of an order another return of which was settled ' +
      'on the statement that the money did arrive. New with the code.',
  },
  RETURN_PAYMENT_RECORDED: {
    to: 'returns',
    reason: 'Minted by issue #3757 for a settlement that pays nothing out, of an order paid since. New with the code.',
  },
  RETURN_DAMAGES_WITHOUT_PAYOUT: {
    to: 'returns',
    reason: 'Minted by issue #3757 for damages withheld from a refund that pays nothing out. New with the code.',
  },
  RETURN_CORRECTION_WAIVER_REFUSED: {
    to: 'returns',
    reason:
      'Minted by issue #3412 for a return that cannot go without its corrective invoice: finished ' +
      'without it, or given a document that replaces it (tokens say why not). New with the code: ' +
      'neither existed before.',
  },
  RETURN_REFUND_STATEMENT_REFUSED: {
    to: 'returns',
    reason:
      'Minted by issue #2903 for an operator statement about an unconfirmed gateway refund that what ' +
      'the platform knows contradicts, or that is about no such refund (tokens say which). New with ' +
      'the code: the statements are new.',
  },
  RETURN_CORRECTION_MANUAL_REQUIRED: {
    to: 'returns',
    reason:
      'Minted by issue #2787 for the corrective invoice of a complaint the platform cannot issue: ' +
      'the order was invoiced before 0.117.0 without the line a return took back, so the correction ' +
      'is issued manually. New with the code; no earlier answer.',
  },
  RETURN_CORRECTION_NO_LINES: {
    to: 'returns',
    reason:
      'Minted by issue #2787 for the corrective invoice of a money case with no goods line and no ' +
      'charge, which would credit nothing: no document is asked for and the refund stays failed. ' +
      'Before it, such a case was issued an empty correction. New with the code; no earlier answer.',
  },
  RETURN_REFUND_EXCEEDS_PAID: {
    to: 'returns',
    reason:
      'Minted by issue #625 (#86) for a settlement refunding more than may be refunded, for a line ' +
      'or for a charge (tokens `delivery`, `surcharge`). Both were `422 VALIDATION_FAILED` with ' +
      '`details.code` `refund_exceeds_paid`; the amounts now travel as two-decimal strings.',
  },
  RETURN_REFUND_GATEWAY_FAILED: {
    to: 'returns',
    reason:
      'Minted by issue #625 (#86) for a refund the payment gateway refused. It was `502 ' +
      'VALIDATION_FAILED` whose message was the gateway\'s own words; those travel as ' +
      '`details.failureReason` now, never in the sentence.',
  },
  RETURN_STATUS_CODE_TAKEN: {
    to: 'returns',
    reason:
      'Minted by issue #625 (#86) for a return status created with a code another status has, the ' +
      'twin of `ORDER_STATUS_CODE_TAKEN`. It was `409 VALIDATION_FAILED`.',
  },
  RETURN_STATUS_TERMINAL_HAS_TRANSITIONS: {
    to: 'returns',
    reason:
      'Minted by issue #625 (#86) for a terminal return status with outgoing transitions, the twin ' +
      'of `ORDER_STATUS_TERMINAL_HAS_TRANSITIONS` with the same tokens (`mark_terminal`, ' +
      '`add_transition`).',
  },
  RETURN_STATUS_NOT_DELETABLE: {
    to: 'returns',
    reason:
      'Minted by issue #625 (#86) for deleting the initial return status (token `initial`), the ' +
      'twin of `ORDER_STATUS_NOT_DELETABLE`. It was `409 VALIDATION_FAILED`.',
  },
  RETURN_STATUS_IN_USE: {
    to: 'returns',
    reason:
      'Minted by issue #625 (#86) for deleting a return status cases are in. It was `409 ' +
      'VALIDATION_FAILED`; the count now travels as `details.caseCount`.',
  },
  RETURN_OFF_PLATFORM_DISABLED: {
    to: 'returns',
    reason:
      'Minted by `specs/180-off-platform-complaints/` (contracts/settings-emails-events.md §4) for ' +
      'the refusal of a complaint without a platform order while the channel does not accept them ' +
      '(`returns.off_platform_complaints_enabled`). The noun is a return case, `returns`\' own row; ' +
      'the one raise site is `return-case-service.ts`.',
  },
  RETURN_PROOF_OF_PURCHASE_REQUIRED: {
    to: 'returns',
    reason:
      'Minted by `specs/180-off-platform-complaints/` (§4) for a complaint without a platform order ' +
      'filed with no proof-of-purchase file while `returns.proof_of_purchase_required` is on. Raised ' +
      'only in `return-case-service.ts`; `VALIDATION_FAILED` is not reused because the request is well ' +
      'formed and the sentence has to name the missing document.',
  },
  RETURN_CLAUSES_NOT_ACCEPTED: {
    to: 'returns',
    reason:
      'Minted by `specs/180-off-platform-complaints/` (§4) for a filing that does not accept every ' +
      'current `must_accept` clause of the returns form, or accepted a revision since replaced. The ' +
      'clauses are `returns`\' own table; the one raise site is `return-clause-service.ts`.',
  },
  RETURN_ATTACHMENT_REJECTED: {
    to: 'returns',
    reason:
      'Minted by `specs/180-off-platform-complaints/` (§4) for a file a return case refuses: too ' +
      'large, not an accepted type by content, unknown upload, too many files. The files are ' +
      '`returns`\' own rows; the raise site is `return-attachment-service.ts`, the reason in ' +
      '`details.reason`.',
  },
  RETURN_RESOLUTION_UNAVAILABLE_OFF_PLATFORM: {
    to: 'returns',
    reason:
      'Minted by `specs/180-off-platform-complaints/` (§4) for a refund, credit or corrective invoice ' +
      'asked of a case without a platform order, which has no payment or invoice behind it. The noun ' +
      'is a return case\'s settlement; the one raise site is `return-settlement-service.ts`.',
  },
  RETURN_GUEST_COMPLAINTS_DISABLED: {
    to: 'returns',
    reason:
      'Minted by `specs/181-guest-complaints/` (contracts/settings-emails-events.md §4) for a guest ' +
      'request — verification, session, form, upload, filing — while the channel does not accept ' +
      'complaints from guests (`returns.guest_complaints_enabled` with 180\'s no-order setting). The ' +
      'noun is `returns`\' guest complaint; raised only by its guest routes.',
  },
  RETURN_GUEST_SESSION_REQUIRED: {
    to: 'returns',
    reason:
      'Minted by `specs/181-guest-complaints/` (§4) for a guest route reached without a live guest ' +
      'session on the request\'s channel. `UNAUTHORIZED` is not reused: that is the account login\'s ' +
      'answer, and the sentence has to send the visitor back to e-mail verification.',
  },
  RETURN_GUEST_LINK_INVALID: {
    to: 'returns',
    reason:
      'Minted by `specs/181-guest-complaints/` (§4) for a verification link that cannot be redeemed — ' +
      'unknown, altered, expired, used, superseded or of another channel — with one answer for all ' +
      '(FR-022). The verification row is `returns`\' own table.',
  },
  RETURN_TRACKING_LINK_INVALID: {
    to: 'returns',
    reason:
      'Minted by `specs/181-guest-complaints/` (§4) for a tracking token that opens no case — unknown, ' +
      'altered, replaced, expired 90 days after closing, or of an erased case — with one answer for all ' +
      '(FR-043). `NOT_FOUND` is not reused: the sentence has to say the link may have been replaced. The ' +
      'case is `returns`\' own row; raised only by its tracking routes.',
  },
  RETURN_GUEST_LIMIT_REACHED: {
    to: 'returns',
    reason:
      'Minted by `specs/181-guest-complaints/` (§4, research R-8) for a guest over a per-identity limit — ' +
      'cases per session, cases per verified address, comments per case — named in `details.limit`. ' +
      '`RATE_LIMITED` is not reused: that is the per-client-address throttle, which names no identity.',
  },
  RETURN_GUEST_DATA_ERASED: {
    to: 'returns',
    reason:
      'Minted by `specs/181-guest-complaints/` (§4) for an operator action that needs a guest\'s personal ' +
      'data — sending a new tracking link — on a guest case whose data has been erased. The case is ' +
      '`returns`\' own row; the raise site is `guest-tracking-link.ts`.',
  },
  RELATED_PAYER_LINK_EXISTS: {
    to: 'related_payers',
    reason:
      'Minted by `specs/182-related-payers/` (FR-010) for a link the pair already has: at most one ' +
      'non-revoked link per ordered pair. The link is `related_payers`\' own row; raised by the ' +
      '`related_payers.link.create` Command behind the operator routes and `relatedPayerWritePort`. ' +
      '`VERSION_CONFLICT` is not reused: nothing was stale, the pair is taken.',
  },
  RELATED_PAYER_INVALID_PAIR: {
    to: 'related_payers',
    reason:
      'Minted by `specs/182-related-payers/` (FR-010) for a pair that can never be linked — one ' +
      'Organization twice, or a personal Organization on either side. Raised by the link Commands ' +
      'behind the operator routes and `relatedPayerWritePort`. `VALIDATION_FAILED` is not reused: ' +
      'the request is well formed, and the sentence has to say why the pair is refused.',
  },
  RELATED_PAYER_NOT_USABLE: {
    to: 'related_payers',
    reason:
      'Minted by `specs/182-related-payers/` (contracts/ports.md §5) for a payer the buyer names at ' +
      'checkout or placement whose link is not usable now — inactive, revoked, outside its window, a ' +
      'blocked payer, no allowed billing address, the capability off on the channel or the person ' +
      'without the permission (FR-012, FR-068). Raised by `relatedPayerPolicyPort.assertUsable`. ' +
      '`VALIDATION_FAILED` is not reused: the request is well formed, and the sentence has to say the ' +
      'payer cannot be used.',
  },
  RELATED_PAYER_REQUEST_LIMIT: {
    to: 'related_payers',
    reason:
      'Minted by `specs/182-related-payers/` (FR-046) for a sender whose Organization reached its daily ' +
      'number of payer requests and invitations. Raised by the request Commands before the tax ID is ' +
      'looked up, so the refusal reveals nothing about it. `RATE_LIMITED` is not reused: this is a ' +
      'business limit the store sets per channel, and the sentence has to say so.',
  },
  RELATED_PAYER_REQUEST_DECIDED: {
    to: 'related_payers',
    reason:
      'Minted by `specs/182-related-payers/` (FR-045) for a decision on a request already decided — ' +
      'accepted, rejected, withdrawn or expired — including the loser of two concurrent decisions. ' +
      'The request is `related_payers`\' own row. `VERSION_CONFLICT` is not reused: re-reading does ' +
      'not help, the request is closed.',
  },
  RELATED_PAYER_OWN_TAX_ID: {
    to: 'related_payers',
    reason:
      'Minted for issue #3381: a payer request or an invitation that names the sender\'s own tax ID. ' +
      'Raised by the request service before the tax ID is looked up; the sender knows its own number, ' +
      'so the refusal reveals nothing about another company (FR-041). `VALIDATION_FAILED` is not ' +
      'reused: the number is well formed, and the sentence has to say whose it is.',
  },
  STAFF_ANNOUNCEMENT_INCOMPLETE: {
    to: 'staff_announcements',
    reason:
      'Minted by `specs/212-staff-announcements/` (contracts/admin-api.md) for publishing a draft that ' +
      'lacks a title, a body or an audience, or names a role that no longer exists; `details.fields` ' +
      'carries a reason token per field. Raised by `assertPublishable` in the module\'s domain guards. ' +
      '`VALIDATION_ERROR` is not reused: a draft may be incomplete, and only publishing refuses it.',
  },
  STAFF_ANNOUNCEMENT_NOT_DRAFT: {
    to: 'staff_announcements',
    reason:
      'Minted by `specs/212-staff-announcements/` (FR-016, FR-018) for an update, a delete or a publish ' +
      'of an announcement that is already published or withdrawn. The announcement is ' +
      '`staff_announcements`\' own row; raised by `assertDraft`.',
  },
  STAFF_ANNOUNCEMENT_NOT_PUBLISHED: {
    to: 'staff_announcements',
    reason:
      'Minted by `specs/212-staff-announcements/` (FR-017) for withdrawing a draft or an announcement ' +
      'already withdrawn. Raised by `assertPublished`.',
  },
  STAFF_ANNOUNCEMENT_VERSION_CONFLICT: {
    to: 'staff_announcements',
    reason:
      'Minted by `specs/212-staff-announcements/` (research R-14) for a write whose `expectedVersion` ' +
      'is stale. Raised by `assertVersion`. The platform `VERSION_CONFLICT` is not reused so the ' +
      'sentence can name the announcement and offer a reload.',
  },
  STAFF_ANNOUNCEMENT_WITHDRAWN: {
    to: 'staff_announcements',
    reason:
      'Minted by `specs/212-staff-announcements/` for a recipient acknowledging an announcement that ' +
      'was withdrawn after their screen loaded. Raised by `assertAcknowledgeable`.',
  },
  STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED: {
    to: 'staff_announcements',
    reason:
      'Minted by `specs/212-staff-announcements/` (FR-008) for acknowledging an announcement that does ' +
      'not ask for an acknowledgement. Raised by `assertAcknowledgeable`.',
  },
  VISIBILITY_CATEGORY_IN_USE: {
    to: 'product_visibility_rules',
    reason:
      'Minted by `specs/202-product-visibility-rules/` (FR-013) for deleting a visibility category a ' +
      'role is mapped to; `details[].issue` names each role. The category is `product_visibility_rules`\' ' +
      'own row; raised by the `product_visibility.category.delete` Command. `VALIDATION_FAILED` is not ' +
      'reused: the request is well formed, and the sentence has to say the roles must be moved first.',
  },
  ROLE_NOT_MAPPABLE: {
    to: 'product_visibility_rules',
    reason:
      'Minted by `specs/202-product-visibility-rules/` (FR-022, FR-026) for mapping `platform_admin` or a ' +
      'role holding a self-lifting permission, which always sees every product. Raised by the ' +
      'configuration service before the `product_visibility.role_mapping.set` Command. `FORBIDDEN` is not ' +
      'reused: the caller may map roles, this role cannot be mapped.',
  },
  DESIGNATION_INVALID: {
    to: 'product_visibility_rules',
    reason:
      'Minted by `specs/202-product-visibility-rules/` (FR-001, RQ-1 A) for a catalogue-price designation ' +
      'naming a book that is missing, not regular, not for everyone, of another currency or not on the ' +
      'channel; `details[].issue` is the reason. Raised by the configuration service before the ' +
      '`product_visibility.designation.set` Command. `VALIDATION_FAILED` is not reused: the body is well ' +
      'formed, and the sentence has to say what the book must be.',
  },
  PRODUCT_RULE_ATTACHED: {
    to: 'product_visibility_rules',
    reason:
      'Minted by `specs/202-product-visibility-rules/` (contracts/events-and-errors.md §2) for deleting a ' +
      'product rule that still governs a sales channel. The rule is `product_visibility_rules`\' own row; ' +
      'raised by the `product_visibility.product_rule.delete` Command. `CONFLICT` is not reused: the ' +
      'sentence has to say the rule must be detached first.',
  },
  WEBSITE_RULE_PREVIEW_REQUIRED: {
    to: 'product_visibility_rules',
    reason:
      'Minted by `specs/202-product-visibility-rules/` (FR-053) for a definition change of an attached ' +
      'product rule sent without a preview. Raised by the `product_visibility.product_rule.update` ' +
      'Command. `VALIDATION_FAILED` is not reused: the body is well formed, the change has to go through ' +
      'a preview.',
  },
  WEBSITE_RULE_PREVIEW_LIMIT: {
    to: 'product_visibility_rules',
    reason:
      'Minted by `specs/202-product-visibility-rules/` (threat model TM-11) for a preview refused by the ' +
      'per-administrator concurrent-preview cap or the snapshot-size cap. Raised by the website-rule ' +
      'service. `TOO_MANY_REQUESTS`-style rate limiting does not fit: the cap is on standing previews, ' +
      'not on request rate.',
  },
  WEBSITE_RULE_PREVIEW_STALE: {
    to: 'product_visibility_rules',
    reason:
      'Minted by `specs/202-product-visibility-rules/` (FR-053, SC-004) for confirming a preview that ' +
      'expired, is not ready, or whose rule moved since it was evaluated. Raised by the website-rule ' +
      'service before the attach / change Command. `VERSION_CONFLICT` is not reused: the remedy is a new ' +
      'preview, not a re-read.',
  },
  PRODUCT_REACTIVATION_GOVERNED: {
    to: 'catalog',
    reason:
      'Minted by `specs/202-product-visibility-rules/` (FR-059, owner decision 2026-11-30) for one product of a ' +
      'bulk edit that would switch it on (global status inactive \u2192 active, a Restore of an active product, ' +
      'or its channel status on a governed channel) while it is on a sales channel a website rule governs. ' +
      'The bulk writes (`product.bulk_update.item`, `.restore`, `.scoped_status`) are not hookable, so the ' +
      'rule cannot act on them; the product fails per item and the operator uses the product editor. ' +
      'Raised by `catalog`\'s bulk update; ' +
      '`CHANNEL_MEMBERSHIP_GOVERNED` (the kernel\'s) is not reused: that one refuses a membership write.',
  },
  PRODUCT_NOT_IN_VISIBILITY_CATEGORY: {
    to: 'product_visibility_rules',
    reason:
      'Minted by `specs/202-product-visibility-rules/` (FR-037, FR-039, FR-041; research R-23 decision 1) ' +
      'for an order or quote line naming a product or variant outside a restricted administrator\'s ' +
      'visibility category. One raise site, `adminProductVisibilityPort.assertLinesInCategory`, serves ' +
      '`orders` (admin create, preview, reorder, clone-to-quote), `quote_requests` (the operator ' +
      'create and modify Commands) and `quick_order` (the admin quick-order build, both targets, ' +
      'FR-104), so the code has one owner and one `details` shape (`[{ path }]`, ' +
      'TM-15). `VALIDATION_FAILED` is not reused: the body is well formed, the lines are refused for ' +
      'the caller\'s role.',
  },
  CHANNEL_ALREADY_GOVERNED: {
    to: 'product_visibility_rules',
    reason:
      'Minted by `specs/202-product-visibility-rules/` (FR-051) for a preview or confirm that would put a ' +
      'second product rule on a sales channel. The attachment is `product_visibility_rules`\' own row. ' +
      '`CHANNEL_MEMBERSHIP_GOVERNED` (the kernel\'s) is not reused: that one refuses a membership write, ' +
      'this one an attachment.',
  },
  RFQ_SAVED_VIEW_NAME_TAKEN: {
    to: 'quote_requests',
    reason:
      'Minted for the refusal a saved view on the quote request list earns when its owner already ' +
      'holds a view there whose name differs only by case or surrounding spaces ' +
      '(`specs/147-saved-views/`, FR-022). The noun is a quote-request-list saved view, ' +
      '`quote_requests`\' own row, and the one raise site is `quote-request-list-view-service.ts`. ' +
      '`VALIDATION_FAILED` is not reused: the request is well formed, and the sentence has to tell ' +
      'the admin to pick another name.',
  },
  CART_PRODUCT_QUOTE_ONLY: {
    to: 'carts',
    reason:
      'Minted for the refusal to put a product whose price is withheld from this buyer into a ' +
      'cart. It was raised as `VALIDATION_FAILED` with the identifier `product_quote_only` as ' +
      'its message, which the envelope leaves untouched for that code, so a client could not ' +
      'tell it from a malformed request and the buyer read an identifier. The noun is the cart ' +
      'line and the one raise site is `carts`\' `CartService.addItem`.',
  },
  CART_PRODUCT_COMPOSITE: {
    to: 'carts',
    reason:
      'Minted by issue #3376 for a cart line that names a bundle or a grouped set without the ' +
      'products it consists of. Such a line used to be stored at the price of the set, and the ' +
      'order did not say what to ship. The noun is the cart line and the one raise site is ' +
      '`carts`\' `CartService`.',
  },
  CART_QUANTITY_INVALID: {
    to: 'carts',
    reason:
      'Minted for the refusal of a cart line whose quantity is below the minimum a line may ' +
      'hold. It was raised as `VALIDATION_FAILED` with an English sentence no bundle held; ' +
      '`details.minimum` now carries the value both sentences name. The one raise site is ' +
      '`carts`\' `CartService.addItem`, which an in-process caller of the cart write port ' +
      'reaches — every request schema in front of it already refuses the same quantity as a ' +
      'malformed request.',
  },
  CART_APPROVAL_NOT_REQUIRED: {
    to: 'carts',
    reason:
      'Minted for the refusal to send a cart for approval when the Organization does not ' +
      'require approval (issue #86). It was raised as `VALIDATION_FAILED` with the token ' +
      '`approval_not_required` as its message, which the envelope never replaces, so the buyer ' +
      'read the token. The one raise site is `carts`\' `CartApprovalService.submitForApproval`.',
  },
  CART_APPROVAL_ALREADY_SUBMITTED: {
    to: 'carts',
    reason:
      'Minted for the refusal to send a cart for approval a second time (issue #86). It was ' +
      'raised as `VALIDATION_FAILED` with the token `approval_already_initiated` as its message. ' +
      'The one raise site is `carts`\' `CartApprovalService.submitForApproval`.',
  },
  CART_APPROVAL_SELF_APPROVE: {
    to: 'carts',
    reason:
      'Minted by feature 170 (`specs/170-organization-roles/` WP-04, research R-36) for the ' +
      'refusal of an approver approving or rejecting their own pending cart (422, ' +
      '`details: { cartId }`). It replaces `CART_APPROVAL_SELF_SUBMIT` (an administrator sending ' +
      'their own cart for approval), removed with its last raise site. The raise sites are `carts`\' `CartApprovalService.approve` and `reject`, after the ' +
      'not-pending check.',
  },
  CART_APPROVAL_NOT_PENDING: {
    to: 'carts',
    reason:
      'Minted for the refusal to approve or reject a cart that is not awaiting approval ' +
      '(issue #86). It was raised as `VALIDATION_FAILED` with the token `approval_not_pending` ' +
      'as its message. The raise sites are `carts`\' `CartApprovalService.approve` and `reject`.',
  },
  CART_ALREADY_TERMINAL: {
    to: 'carts',
    reason:
      'Minted for the refusal to reject, in the admin, a cart that is already completed or ' +
      'rejected (issue #86). It was raised as `VALIDATION_FAILED` with the token ' +
      '`already_terminal` as its message. The one raise site is `carts`\' `CartAdminService.reject`.',
  },
  CART_PRODUCT_UNPRICED: {
    to: 'carts',
    reason:
      'Minted for the refusal of a cart line no price list and no price of the Product\'s own ' +
      'applies to. Such a line used to be stored at zero, and a cart line is ordered at its ' +
      'stored price. The noun is the cart line and the raise sites are `carts`\' ' +
      '`CartService.addItem` and `updateItem`.',
  },
  CART_PRICE_CHANGED: {
    to: 'carts',
    reason:
      'Minted for the refusal of an order placement whose cart holds a line whose stored unit ' +
      'price is not the price it may be ordered at now. The noun is the cart line\'s price, so ' +
      'the owner is `carts`, as for `CART_EMPTY`; the one raise site is `orders`\' `placeOrder`, ' +
      'after `carts` has brought the cart up to date.',
  },
  CMS_CONTACT_FORM_UNAVAILABLE: {
    to: 'cms',
    reason:
      'Minted by feature 169 (`specs/169-page-builder-contact-form/`) for the 409 a contact-form ' +
      'submission meets on a sales channel with no recipients configured. The noun is the ' +
      'Page Builder contact form, which `cms` owns along with the rest of the `CMS_*` family.',
  },
  CMS_DUPLICATE_ANCHOR: {
    to: 'cms',
    reason:
      'Minted by feature 163 (`specs/163-page-builder-marketing-pages/`) for the refusal a ' +
      'content save meets when one anchor names two sections or headings of the same page ' +
      'tree, so an in-page link could only ever reach the first. The noun is the Page Builder ' +
      'canvas, which `cms` owns along with the rest of the `CMS_*` family.',
  },
  CMS_PAGE_PARENT_CYCLE: {
    to: 'cms',
    reason:
      'Minted by feature 163 (`specs/163-page-builder-marketing-pages/`) for the refusal a ' +
      'page update meets when its new parent would make the page its own ancestor, or nest ' +
      'the tree deeper than eight levels, which the breadcrumb trail cannot walk. The noun is ' +
      'a CMS page, which `cms` owns along with the rest of the `CMS_*` family.',
  },
  CMS_RESERVED_ANCHOR: {
    to: 'cms',
    reason:
      'Minted by feature 163 (`specs/163-page-builder-marketing-pages/`) for the refusal a ' +
      'content save meets when an anchor is one the storefront layout already renders as an ' +
      'id, such as `main-content`, so the link would jump somewhere else. The noun is the ' +
      'Page Builder canvas, which `cms` owns along with the rest of the `CMS_*` family.',
  },
  CMS_SLUG_RESERVED: {
    to: 'cms',
    reason:
      'Minted by feature 105 (`specs/105-cms-root-page-urls/`, FR-031) for the refusal an ' +
      'operator meets when a page slug\'s first path segment is one the deployment reserves ' +
      'for its storefront\'s own routes — without it the page saves, publishes and is never ' +
      'shown, because a root catch-all is Next\'s lowest-priority match. The noun is a CMS ' +
      'page slug, which `cms` owns along with the rest of the `CMS_*` family.',
  },
  CMS_TRANSLATION_DISABLED: {
    to: 'cms',
    reason:
      'Minted by feature 151 (`specs/151-page-builder-translate/`) for the Page Builder ' +
      'translation: the 409 a translate request meets while the function\'s own switch is off. The noun is the Page Builder canvas, which `cms` owns along with the ' +
      'rest of the `CMS_*` family.',
  },
  CMS_TRANSLATION_NOT_CONFIGURED: {
    to: 'cms',
    reason:
      'Minted by feature 151 (`specs/151-page-builder-translate/`) for the Page Builder ' +
      'translation: the 409 a translate request meets while no usable LLM credential is chosen. The noun is the Page Builder canvas, which `cms` owns along with the ' +
      'rest of the `CMS_*` family.',
  },
  CMS_TRANSLATION_UNAVAILABLE: {
    to: 'cms',
    reason:
      'Minted by feature 151 (`specs/151-page-builder-translate/`) for the Page Builder ' +
      'translation: the 409 a translate request meets while the credentials module is switched off. The noun is the Page Builder canvas, which `cms` owns along with the ' +
      'rest of the `CMS_*` family.',
  },
  CMS_TRANSLATION_TOO_LARGE: {
    to: 'cms',
    reason:
      'Minted by feature 151 (`specs/151-page-builder-translate/`) for the Page Builder ' +
      'translation: the 413 for content above the configured source-character limit, refused before anything is sent. The noun is the Page Builder canvas, which `cms` owns along with the ' +
      'rest of the `CMS_*` family.',
  },
  CMS_TRANSLATION_SELECTION_NOT_FOUND: {
    to: 'cms',
    reason:
      'Minted by feature 151 (`specs/151-page-builder-translate/`) for the Page Builder ' +
      'translation: the 422 for a selected component or text that is not in the submitted canvas. The noun is the Page Builder canvas, which `cms` owns along with the ' +
      'rest of the `CMS_*` family.',
  },
  CMS_TRANSLATION_PROVIDER_FAILED: {
    to: 'cms',
    reason:
      'Minted by feature 151 (`specs/151-page-builder-translate/`) for the Page Builder ' +
      'translation: the 502 for a model provider that failed or answered unusably, with a token per cause. The noun is the Page Builder canvas, which `cms` owns along with the ' +
      'rest of the `CMS_*` family.',
  },
  PAYMENT_NOT_DUE: {
    to: 'payments',
    reason:
      'Minted by !1159 so a buyer retrying a payment that is no longer due reads a sentence ' +
      'instead of a generic refusal. The noun is a payment, which `payments` owns (D-121 T1).',
  },
  PAYMENT_REFUND_REPORTED_AGAIN: {
    to: 'payments',
    reason:
      'Minted by issue #4036 for a refund to check that was reported again after the person saw ' +
      'it. The noun is a report kept on the payment, which `payments` owns.',
  },
  PAYMENT_AMOUNT_LOWERED: {
    to: 'payments',
    reason: 'Minted by issue #3757 for a new payment of an order whose amount to pay a return lowered. New with the code.',
  },
  PAYMENT_AMOUNT_CHANGED: {
    to: 'payments',
    reason: 'Minted by issue #3886 for an amount to pay that changed while its payment was being started. New with the code.',
  },
  PAYMENT_ORDER_CLOSED: {
    to: 'payments',
    reason:
      'Minted by !1159 for a retry against an order that has already closed. Same owner and ' +
      'the same tier as the rest of the `PAYMENT_*` family.',
  },
  PAYMENT_ADAPTER_UNAVAILABLE: {
    to: 'payments',
    reason:
      'Minted by !1159 for a retry whose gateway adapter is absent. The noun is the payment ' +
      'adapter, which `payments` owns along with the adapter registry (D-121 T1).',
  },
  PAYMENT_ALREADY_PAID: {
    to: 'payments',
    reason:
      'Minted by issue #630 (#86) for a paid payment refused a retry (token `retry`) or marked ' +
      'failed by the `receive_payment` ingress (token `mark_failed`). Both were `409 ' +
      'VALIDATION_FAILED` with an English literal; one state seen from two callers, so one code.',
  },
  PAYMENT_ATTEMPT_ENDED: {
    to: 'payments',
    reason: 'Minted by issue #3807 for an operator who closes an attempt that is paid or failed already.',
  },
  PAYMENT_ATTEMPT_NOT_AT_GATEWAY: {
    to: 'payments',
    reason: 'Minted by issue #3807 for an operator who closes an attempt of a method without a gateway, such as a transfer.',
  },
  PAYMENT_REFUNDED: {
    to: 'payments',
    reason:
      'Minted by issue #630 (#86) for a retry of a refunded or partially refunded payment. It was ' +
      '`409 VALIDATION_FAILED` reading `This payment has been refunded; it cannot be retried.`',
  },
  PAYMENT_SETTLED_OUT_OF_BAND: {
    to: 'payments',
    reason:
      'Minted by issue #630 (#86) for a retry of an order settled out of band (`deferred`). It ' +
      'was `409 VALIDATION_FAILED` reading `This order is settled out of band; there is nothing ' +
      'to retry.`',
  },
  PAYMENT_REFUND_EXCEEDS_REMAINING: {
    to: 'payments',
    reason:
      'Minted by issue #1630 for a gateway refund above what the paid payment can still refund, ' +
      'refused by the refund ledger before the gateway is called. There was no refusal before: ' +
      'the amount went to the gateway unchecked.',
  },
  PAYMENT_REFUND_AMOUNT_CHANGED: {
    to: 'payments',
    reason:
      'Minted by issue #1630 for a gateway refund whose idempotency key was already used for ' +
      'another amount, refused by the refund ledger before the gateway is called.',
  },
  PAYMENT_METHOD_IN_USE: {
    to: 'payment_methods',
    reason:
      'Minted by issue #635 (#86) for the FR-003 delete guard: a payment method that payments ' +
      'reference cannot be deleted. It was raised as `VALIDATION_FAILED` with an English ' +
      'sentence the envelope never replaces. The noun is the payment method, and the one raise ' +
      'site is `payment_methods`\' delete Command. Issue #632 mints the delivery twin.',
  },
  PAYMENT_METHOD_USAGE_UNKNOWN: {
    to: 'payment_methods',
    reason:
      'Minted by issue #635 (#86) for the same guard when `payments` is switched off and the ' +
      'payments that may reference the method cannot be counted. It was `VALIDATION_FAILED`. ' +
      'The code names the method, not the absent module.',
  },
  ORDER_STATUSES_UNAVAILABLE: {
    to: '_i18n',
    reason:
      'Minted by issue #3976 for the order-status list the payment and delivery method forms ' +
      'read, and for a method save that changes a status, while `orders` cannot answer which ' +
      'statuses the shop has. `payment_methods` and `delivery_methods` each raise it for their ' +
      'own list and save, and either may be installed without the other, so it sits in the ' +
      'platform block: its sentence has to reach an operator whichever of the two is there.',
  },

  // The shared PIM connector layer, minted together with the UnoPim connector by
  // !1282 (feature 089). Neither module existed when the prefix chain was
  // deleted, so the frozen capture holds none of their thirteen codes. The
  // UnoPim connector's twelve left this repository with the module (feature
  // 134); the module declares them itself.
  PIM_CONNECTOR_ALREADY_ACTIVE: {
    to: 'pim_connector',
    reason:
      'Minted with the shared PIM connector layer (feature 089, !1282) for the refusal an '
      + 'operator meets when they enable a second PIM connector while another one is already '
      + 'active, and two writing one catalogue overwrite each other (FR-003). The noun is the '
      + 'connector-exclusivity claim, which `pim_connector` owns for every PIM module.',
  },

  // The shared invoice-ledger layer and the Infakt adapter, minted together by
  // feature 119 (`specs/119-infakt-integration/`). Neither module existed when
  // the prefix chain was deleted, so the frozen capture holds none of their five
  // codes. The split between them is the same one `pim_connector` / `pim_unopim`
  // states above: the shared layer owns the codes whose noun is the ledger, the
  // adapter owns the codes whose noun is the vendor.
  INVOICE_LEDGER_VENDOR_ALREADY_ACTIVE: {
    to: 'invoice_ledger',
    reason:
      'Minted with the shared invoice-ledger layer (feature 119) for the refusal an operator '
      + 'meets when they switch on a second ledger adapter while another is already active, and '
      + 'two vendors numbering one invoice series would collide. The noun is the '
      + 'vendor-exclusivity claim, which `invoice_ledger` owns for every ledger adapter.',
  },
  INVOICE_LEDGER_CREDENTIALS_MISSING: {
    to: 'invoice_ledger',
    reason:
      'Minted with the shared invoice-ledger layer (feature 119) for the refusal a delivery '
      + 'meets when the adapter has no stored API key for the environment it would send to. It '
      + 'is raised by `infakt` and owned here, on `PIM_CONNECTOR_ALREADY_ACTIVE`\'s terms: the '
      + 'noun is the ledger delivery, which `invoice_ledger` owns for every adapter, and the '
      + 'sentence has to read the same whichever vendor is configured.',
  },
  INVOICE_LEDGER_DELIVERY_NOT_RETRYABLE: {
    to: 'invoice_ledger',
    reason:
      'Minted with the shared invoice-ledger layer (feature 119) for the refusal an operator '
      + 'meets when they retry a delivery that has already succeeded or is otherwise not in a '
      + 'retryable state. The noun is the ledger delivery, which `invoice_ledger` owns.',
  },
  INVOICE_LEDGER_NUMBERING_CHANGE_UNCONFIRMED: {
    to: 'invoice_ledger',
    reason:
      'Minted by issue #644 (#86) for a routing write that changes the numbering mode without '
      + '`confirm: true`. It was `400 VALIDATION_FAILED`, yet `confirm` is required only when the '
      + 'stored mode differs from the submitted one, so the refusal follows from state. The noun '
      + 'is the ledger routing, `invoice_ledger`\'s settings, and the one raise site is its '
      + 'routing write service.',
  },
  // `INFAKT_CONNECTION_FAILED` and `INFAKT_WEBHOOK_UNAUTHORIZED` were minted here with
  // the Infakt adapter (feature 119) and left the repository with it (feature 134,
  // T069); `ERROR_CODES` no longer holds them.
  // ---- Minted with the Comarch ERP XL connector (`specs/130-comarch-xl-sync/`). The
  // connector's own ten left with it for the paid repository (feature 134, T069); the
  // shared ERP layer's one stays.
  ERP_CONNECTOR_ALREADY_ACTIVE: {
    to: 'erp_connector',
    reason:
      'Minted with the shared ERP connector layer (`specs/130-comarch-xl-sync/`) for '
      + 'the refusal an operator meets when a second ERP connector is switched on while one '
      + 'already holds the exclusive claim. The noun is the ERP connector claim, which '
      + '`erp_connector` owns.',
  },
  WEBHOOK_EVENT_TYPE_NOT_DELIVERABLE: {
    to: 'webhooks',
    reason:
      'Minted after the prefix chain was deleted (issue #173): the refusal to save a webhook ' +
      'subscription naming an event type nothing delivers — one neither bridged by `webhooks` ' +
      'nor contributed by a module that is present. The noun is this module\'s `webhooks` row ' +
      'and the one raise site is its own `services/webhook-service.ts`.',
  },
  TRANSACTIONAL_EMAIL_SYSTEM_BLOCK: {
    to: 'transactional_emails',
    reason:
      'Minted by issue #638 (#86) for deleting a system email block. It was `409 ' +
      'VALIDATION_FAILED` with an English sentence the envelope never replaces. The noun is the ' +
      'block, this module\'s row, and the one raise site is `email-block.service.ts`. The ' +
      'newsletter twin is `NEWSLETTER_EMAIL_BLOCK_SYSTEM` (issue #626).',
  },
  TRANSACTIONAL_EMAIL_SYSTEM_TEMPLATE: {
    to: 'transactional_emails',
    reason:
      'Minted by issue #638 (#86) for deleting a system email template. It was `409 ' +
      'VALIDATION_FAILED`. A separate code from the block\'s rather than a token: the noun ' +
      'differs, and the one raise site is `email-template.service.ts`.',
  },
  DOCUMENT_TEMPLATE_NOT_FOUND: {
    to: 'document_templates',
    reason:
      'Minted with the `document_templates` module (`specs/152-compare-pdf-template/`), which ' +
      'did not exist when the prefix chain was deleted: the refusal of a template id that names no row, or a row whose document type is not available — the two are indistinguishable on purpose (FR-051). ' +
      'The noun is a document template, the module\'s own row.',
  },
  DOCUMENT_TYPE_NOT_AVAILABLE: {
    to: 'document_templates',
    reason:
      'Minted with the `document_templates` module (`specs/152-compare-pdf-template/`), which ' +
      'did not exist when the prefix chain was deleted: the refusal of a document type no present module registers. ' +
      'The noun is a document template, the module\'s own row.',
  },
  DOCUMENT_TEMPLATE_INVALID: {
    to: 'document_templates',
    reason:
      'Minted with the `document_templates` module (`specs/152-compare-pdf-template/`), which ' +
      'did not exist when the prefix chain was deleted: the refusal of a layout that breaks a limit, places a block its document type does not offer, or names a language, source template or sales channel the type cannot take. ' +
      'The noun is a document template, the module\'s own row.',
  },
  DOCUMENT_TEMPLATE_IS_DEFAULT: {
    to: 'document_templates',
    reason:
      'Minted with the `document_templates` module (`specs/152-compare-pdf-template/`), which ' +
      'did not exist when the prefix chain was deleted: the refusal to delete the default template of a scope without explicit confirmation (FR-007). ' +
      'The noun is a document template, the module\'s own row.',
  },
  DOCUMENT_TEMPLATE_NOT_SELECTABLE: {
    to: 'document_templates',
    reason:
      'Minted with the `document_templates` module (`specs/152-compare-pdf-template/`), which ' +
      'did not exist when the prefix chain was deleted: the render port\'s refusal of a template named for a document whose type, channel or selection rule forbids it (FR-038). ' +
      'The noun is a document template, the module\'s own row.',
  },
  DOCUMENT_RENDER_FAILED: {
    to: 'document_templates',
    reason:
      'Minted with the `document_templates` module (`specs/152-compare-pdf-template/`), which ' +
      'did not exist when the prefix chain was deleted: the failure to produce a document from a template. ' +
      'The noun is a document template, the module\'s own row.',
  },
  QUOTE_REQUEST_PDF_TOO_LARGE: {
    to: 'quote_requests',
    reason:
      'Minted by feature 153 (`specs/153-quote-request-pdf-template/`, owner answer Q4, FR-097) for ' +
      'the refusal of a Send PDF to customer whose rendered quote PDF exceeds the attachment limit. ' +
      'The noun is the quote request PDF, `quote_requests`\' own document, and the one raise site is ' +
      'its document service.',
  },
  QUOTE_REQUEST_PDF_EMAIL_UNAVAILABLE: {
    to: 'quote_requests',
    reason:
      'Minted by feature 153 (`specs/153-quote-request-pdf-template/`, owner answer Q4, FR-097) for ' +
      'a Send PDF to customer the platform cannot deliver at all — the quote request PDF e-mail ' +
      'switched off, no mail transport, or no definition, named by the `details.code` token. The ' +
      'e-mail is `quote_requests`\' own declaration and the one raise site is its send Command.',
  },
  QUOTE_REQUEST_PDF_SEND_FAILED: {
    to: 'quote_requests',
    reason:
      'Minted by feature 153 (`specs/153-quote-request-pdf-template/`, owner answer Q4, FR-097) for ' +
      'a Send PDF to customer every recipient of which the mail transport refused. The one raise ' +
      'site is `quote_requests`\' send Command.',
  },
  SALES_CHANNEL_SIGN_IN_REQUIRED: {
    to: 'sales_channels',
    reason:
      'Minted by feature 154 (`specs/154-sales-channel-access/`, FR-005) for the refusal an ' +
      'anonymous request earns on a sales channel closed to anonymous visitors. The thrower is the ' +
      'kernel\'s access step in the channel resolver; the noun is the sales channel, so it is ' +
      'declared by `sales_channels`, as `INACTIVE_SALES_CHANNEL` is for the same thrower (D-95.2).',
  },
  CHANNEL_MEMBERSHIP_GOVERNED: {
    to: 'sales_channels',
    reason:
      'Minted by `specs/202-product-visibility-rules/` (FR-054, research R-10) for a manual membership ' +
      'write — the channel-side routes, the catalog bulk update — on a sales channel whose membership a ' +
      'governor (the website rule) decides; `details` carries `channelId` and the rule label as `rule`. ' +
      'The thrower is the kernel\'s membership service; the noun is the sales channel, so it is declared ' +
      'by `sales_channels`, as `ENTITY_WOULD_HAVE_ZERO_CHANNELS` is (D-95.2). `VALIDATION_FAILED` is not ' +
      'reused: the request is well formed, and the sentence has to name the rule.',
  },
  SALES_CHANNEL_NOT_PERMITTED: {
    to: 'sales_channels',
    reason:
      'Minted by feature 154 (`specs/154-sales-channel-access/`, FR-005) for the refusal a ' +
      'customer request earns on a sales channel its Organization is not assigned to — by the ' +
      'kernel\'s access step, and by the customer sign-in paths. Owned by the domain noun, as ' +
      '`INACTIVE_SALES_CHANNEL` is (D-95.2).',
  },
  ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED: {
    to: 'orders',
    reason:
      'Minted by issue #1574 for a payment-status change the money axis\'s transition graph ' +
      '(`PAYMENT_STATUS_TRANSITIONS` in the contracts) refuses on `POST ' +
      '/api/v1/admin/orders/:id/payment-status`: anything out of `refunded` (token ' +
      '`payment_refunded`) or `refunded` from an unpaid status (token `payment_not_paid`). The ' +
      'route used to accept every move. Not `INVALID_TRANSITION`, which is the lifecycle axis\'s.',
  },
  ORDER_OVERPAYMENT_RETURN_REFUSED: {
    to: 'orders',
    reason:
      'Minted by issue #3765 for `POST /api/v1/admin/orders/:id/overpayment-returns`: nothing is owed ' +
      'to the customer (token `nothing_owed`), less is owed than was entered (`more_than_owed`), or the ' +
      'day has not come yet (`future_date`).',
  },
  ORDER_SALES_CHANNEL_MISMATCH: {
    to: 'orders',
    reason:
      'Minted by feature 154 (`specs/154-sales-channel-access/`, FR-033) for the refusal order ' +
      'placement earns when the basket it is handed belongs to another sales channel. The raise ' +
      'site is `orders`\' placement; the noun is the order.',
  },
  ORDER_SALES_CHANNEL_NOT_ALLOWED: {
    to: 'orders',
    reason:
      'Minted by issue #515 for an operator\'s order on a customer\'s behalf — `POST ' +
      '/api/v1/admin/orders` and its preview — whose sales channel is not one of the customer\'s ' +
      'Organization\'s active assigned channels: unassigned, inactive or nonexistent alike. The ' +
      'noun is the order\'s channel and the raise sites are `orders`\' admin create and preview. ' +
      '`RFQ_SALES_CHANNEL_NOT_ALLOWED` is not reused: its sentence speaks of a quote request, and ' +
      '`SALES_CHANNEL_NOT_PERMITTED` speaks to a signed-in buyer.',
  },
  ORDER_CART_APPROVAL_REQUIRED: {
    to: 'orders',
    reason:
      'Minted by issue #648 for the refusal order placement earns when the basket it is handed ' +
      'awaits its Organization\'s cart approval — the policy applies to its owner and it is not ' +
      'approved. The raise site is `orders`\' placement, which asks `carts` through ' +
      '`CartPlacementApplyPort.awaitsApproval`; the noun is the order being placed.',
  },
  ORDER_COUPON_REMOVED: {
    to: 'orders',
    reason:
      'Minted by issue #3638 for the refusal order placement earns when the coupon on the buyer\'s own ' +
      'basket no longer counts. The raise site is `orders`\' placement, which asks `carts` through ' +
      '`CartPlacementApplyPort.unusableCoupon` and answers the total without the coupon; ' +
      '`CART_COUPON_REJECTED` is not reused: it refuses a code a buyer enters, and leaves the basket as it was.',
  },
  ORDER_TOTAL_INCREASED: {
    to: 'orders',
    reason:
      'Minted by issue #3654 for the refusal order placement earns when the order costs more than the ' +
      'total its request says the buyer was shown. The noun is the order being placed. ' +
      '`CART_PRICE_CHANGED` is not reused: it names lines whose price moved, and here the lines may be unchanged.',
  },
  ORGANIZATION_PERSONAL: {
    to: 'organizations',
    reason:
      'Minted by issue #629 (#86) for the actions a personal (B2C) organization refuses because it ' +
      'is single-member: an operator adding a member (token `add_member`), a buyer inviting one ' +
      '(`invite`) and an operator assigning a sales representative (`sales_rep`). Each was `422 ' +
      'VALIDATION_FAILED` with an English sentence; the noun is the organization, which ' +
      '`organizations` owns and raises it for. `details.organizationId` always, and ' +
      '`organizationName` where an operator reads the sentence. Issue #1407 added `assign_member`: ' +
      'another customer moved into a personal organization (the operator\'s assign, the membership ' +
      'move), which `PersonalOrganizationPort.assertMembershipAllowed` refused as `409 ' +
      'VERSION_CONFLICT` with no caller.',
  },
  ORGANIZATION_STATUS_INVALID: {
    to: 'organizations',
    reason:
      'Minted by issue #629 (#86) for a moderation action (approve, reject, block, unblock) refused ' +
      'because the organization is in another status. It was `422 VALIDATION_FAILED` with an ' +
      'English sentence naming the raw statuses; `details` keeps `currentStatus` and ' +
      '`requiredStatus` and adds their labels in the reader\'s language, which fill the sentence.',
  },
  ORGANIZATION_PERMISSION_REQUIRED: {
    to: 'organizations',
    reason:
      'Minted by feature 170 (`specs/170-organization-roles/` WP-02a, ' +
      '`contracts/organization-permission-port.md` §3) for the refusal of a buyer action the member\'s organization role does not allow (403, `details: { permission, permissionLabel }`). Raised by `organizations`\' permission port on behalf of every module that gates an action on an organization permission: what a role allows is that module\'s rule, whichever module\'s action it refuses. ' +
      'The noun is the organization\'s role, which `organizations` owns.',
  },
  ORGANIZATION_ROLE_NAME_TAKEN: {
    to: 'organizations',
    reason:
      'Minted by feature 170 (`specs/170-organization-roles/` WP-02a, ' +
      '`contracts/organization-permission-port.md` §3) for a custom role named like another role of the organization, or like a predefined role\'s label in a shipped language (409, research R-29). ' +
      'The noun is the organization\'s role, which `organizations` owns.',
  },
  ORGANIZATION_ROLE_STALE: {
    to: 'organizations',
    reason:
      'Minted by feature 170 (`specs/170-organization-roles/` WP-02a, ' +
      '`contracts/organization-permission-port.md` §3) for a role write whose `expectedVersion` is no longer the stored one (409, R-29). ' +
      'The noun is the organization\'s role, which `organizations` owns.',
  },
  ORGANIZATION_ROLE_LIMIT_REACHED: {
    to: 'organizations',
    reason:
      'Minted by feature 170 (`specs/170-organization-roles/` WP-02a, ' +
      '`contracts/organization-permission-port.md` §3) for the 51st custom role of an organization (422, FR-004). ' +
      'The noun is the organization\'s role, which `organizations` owns.',
  },
  ORGANIZATION_ROLE_PROTECTED: {
    to: 'organizations',
    reason:
      'Minted by feature 170 (`specs/170-organization-roles/` WP-02a, ' +
      '`contracts/organization-permission-port.md` §3) for an edit, rename or delete a predefined role does not allow (409, US 6.3). ' +
      'The noun is the organization\'s role, which `organizations` owns.',
  },
  ORGANIZATION_ROLE_REPLACEMENT_REQUIRED: {
    to: 'organizations',
    reason:
      'Minted by feature 170 (`specs/170-organization-roles/` WP-02a, ' +
      '`contracts/organization-permission-port.md` §3) for deleting a role somebody holds without a different replacement role (422, FR-024). ' +
      'The noun is the organization\'s role, which `organizations` owns.',
  },
  ORGANIZATION_PERMISSION_UNKNOWN: {
    to: 'organizations',
    reason:
      'Minted by feature 170 (`specs/170-organization-roles/` WP-02a, ' +
      '`contracts/organization-permission-port.md` §3) for a submitted organization-permission code no module declares (422). ' +
      'The noun is the organization\'s role, which `organizations` owns.',
  },
  ORDER_DELIVERY_METHOD_UNAVAILABLE: {
    to: 'orders',
    reason:
      'Minted for the refusal of a delivery method that cannot be used for the order being ' +
      'previewed or placed — not active, refused by its adapter, outside the Organization\'s ' +
      'allow-list or not offered in the order\'s sales channel (issue #86). It was raised as ' +
      '`VALIDATION_FAILED` with an English sentence the envelope never replaces. The noun is the ' +
      'order\'s method choice and every raise site is `orders`\' (`OrderService`, both method ' +
      'gates); `DELIVERY_METHOD_*` is the family `delivery_methods` would reach for.',
  },
  ORDER_PAYMENT_METHOD_UNAVAILABLE: {
    to: 'orders',
    reason:
      'The payment twin of `ORDER_DELIVERY_METHOD_UNAVAILABLE` (issue #86), on the same ' +
      'reasoning; `PAYMENT_METHOD_*` is the family `payment_methods` would reach for.',
  },
  DELIVERY_METHOD_IN_USE: {
    to: 'delivery_methods',
    reason:
      'Minted by issue #632 (#86) for the FR-003 guard: a delivery method that shipments ' +
      'reference cannot be deleted (token `delete`) or rebound to another adapter (token ' +
      '`change_adapter`). It was raised as `VALIDATION_FAILED` with an English sentence the ' +
      'envelope never replaces. The noun is the delivery method, and both raise sites are in ' +
      '`delivery_methods`\' own Commands.',
  },
  DELIVERY_METHOD_USAGE_UNKNOWN: {
    to: 'delivery_methods',
    reason:
      'Minted by issue #632 (#86) for the same guard when `shipments` is switched off and the ' +
      'shipments that may reference the method cannot be counted, with the same two tokens. ' +
      'It was `VALIDATION_FAILED`. The one raise site is `delivery_methods`\' ' +
      '`shipment-usage-guard.ts`; the code names the method, not the absent module.',
  },
  ORDER_BELOW_MINIMUM_VALUE: {
    to: 'orders',
    reason:
      'Minted for the refusal of an order whose basket is below the sales channel\'s minimum ' +
      'order value (issue #86). It was raised as `VALIDATION_FAILED` with `details.code = ' +
      '\'order_below_minimum\'` and an English sentence; `details` now carries the minimum, the ' +
      'basket value and the currency the sentences name. The one raise site is ' +
      '`OrderService.placeOrder`, and the setting is `orders.min_order_value`.',
  },
  ORDER_COMMENTS_CLOSED: {
    to: 'orders',
    reason:
      'Minted for the refusal of a comment on an order in a terminal status (issue #86). It was ' +
      'raised as `VALIDATION_FAILED` with an English sentence. The one raise site is ' +
      '`OrderCommentService`, reached by the buyer and by an operator.',
  },
  ORDER_CLONE_NO_LINES: {
    to: 'orders',
    reason:
      'Minted for the refusal to copy an order with no lines into a quote request (issue #86). ' +
      'It was raised as `VALIDATION_FAILED` with an English sentence. The one raise site is ' +
      '`OrderCloneToQuoteService.clone`; the noun is the order.',
  },
  ORDER_CURRENCY_MISMATCH: {
    to: 'orders',
    reason:
      'Minted by `specs/199-quote-request-parties/` (FR-024) for a placement of a basket made from a ' +
      'quote whose line currency differs from the order currency, the delivery method\'s. The raise ' +
      'site is `orders`\' placement and the noun is the order\'s currency.',
  },
  ORDER_STATUS_CODE_TAKEN: {
    to: 'orders',
    reason:
      'Minted by issue #627 (#86) for an order status created with a code another status has. It ' +
      'was `409 VALIDATION_FAILED` with an English sentence; the code travels as ' +
      '`details.statusCode` because `details.code` is the token slot.',
  },
  ORDER_STATUS_TERMINAL_HAS_TRANSITIONS: {
    to: 'orders',
    reason:
      'Minted by issue #627 (#86) for a terminal order status with outgoing transitions, at its two ' +
      'raise sites in `OrderStatusGraphService`: marking a status terminal (token `mark_terminal`, ' +
      '409) and adding an edge from a terminal one (token `add_transition`, 422).',
  },
  ORDER_STATUS_NOT_DELETABLE: {
    to: 'orders',
    reason:
      'Minted by issue #627 (#86) for deleting the initial (token `initial`) or a system (token ' +
      '`system`) order status. Both were `409 VALIDATION_FAILED` with an English sentence.',
  },
  ORDER_STATUS_IN_USE: {
    to: 'orders',
    reason:
      'Minted by issue #627 (#86) for deleting an order status orders are in. It was `409 ' +
      'VALIDATION_FAILED`; the count now travels as `details.orderCount`.',
  },
  ORDER_INTAKE_LINES_REFUSED: {
    to: 'orders',
    reason:
      'Minted by issue #627 (#86) for the external API intake refusing one or more lines. It was ' +
      '`422 VALIDATION_FAILED`; `details` stays the per-line array the integration reads.',
  },
  ORDER_INTAKE_BUSY: {
    to: 'orders',
    reason:
      'Minted by issue #627 (#86) for an external API intake refused while another intake of the ' +
      'same key holds its lock. It was `409 VALIDATION_FAILED` with `details.code` `intake_busy`, ' +
      'which is gone: one code, one reason.',
  },
  STOCK_SETTLEMENT_CONSUME_ON_SENT_OFF: {
    to: 'orders',
    reason:
      'Minted by issue #3898 for the screen that settles the stock of orders sent before the ' +
      '0.118.0 upgrade: refused while the `orders.consume_on_sent` switch is off. New surface, no earlier code.',
  },
  STOCK_SETTLEMENT_OPEN: {
    to: 'orders',
    reason:
      'Minted by issue #3898 for the screen that settles the stock of orders sent before the ' +
      '0.118.0 upgrade: another settlement is still open. New surface, no earlier code.',
  },
  STOCK_SETTLEMENT_NOT_PREVIEWED: {
    to: 'orders',
    reason:
      'Minted by issue #3898 for the screen that settles the stock of orders sent before the ' +
      '0.118.0 upgrade: the settlement is not previewed, so it cannot be confirmed or applied. New surface, no earlier code.',
  },
  STOCK_SETTLEMENT_QUEUE_UNAVAILABLE: {
    to: 'orders',
    reason:
      'Minted by issue #3898 for the screen that settles the stock of orders sent before the ' +
      '0.118.0 upgrade: no queue runs in this deployment, so nothing would run a start. New surface, no earlier code.',
  },
  STOCK_SETTLEMENT_SCOPE_REFUSED: {
    to: 'orders',
    reason:
      'Minted by issue #3898 for the screen that settles the stock of orders sent before the ' +
      '0.118.0 upgrade: it covers every customer, so an administrator who sees only some is refused. New surface, no earlier code.',
  },
  SHIPMENT_ALREADY_GENERATED: {
    to: 'shipments',
    reason:
      'Minted by issue #637 (#86), the module\'s first code, for a write refused because a ' +
      'shipment was already generated successfully: generating again for its order (token ' +
      '`generate`) and the `receive_shipment` ingress marking it failed (token `mark_failed`). ' +
      'Both were `VALIDATION_FAILED` with an English literal. The noun is the shipment, and ' +
      'both raise sites are in `shipments`.',
  },
  ASSET_REPLACE_KIND_MISMATCH: {
    to: 'assets_library',
    reason:
      'Minted by feature 156 (`specs/156-asset-stable-url/`) for ' +
      'the refusal of a replacement file whose kind (image, video, PDF, other) differs from the kind the asset already holds, so every page embedding it keeps rendering. ' +
      'The noun is the asset, its file and its permalink — `assets_library`\' own row — and every raise site is in that module.',
  },
  ASSET_LEGACY_CANNOT_REPLACE: {
    to: 'assets_library',
    reason:
      'Minted by feature 156 (`specs/156-asset-stable-url/`) for ' +
      'the refusal to replace in place an asset whose file sits at an address the platform did not issue. ' +
      'The noun is the asset, its file and its permalink — `assets_library`\' own row — and every raise site is in that module.',
  },
  ASSET_REPLACE_CONFLICT: {
    to: 'assets_library',
    reason:
      'Minted by feature 156 (`specs/156-asset-stable-url/`) for ' +
      'the refusal of a replace or a restore whose expected file versions no longer match the asset, because another write changed its file first. ' +
      'The noun is the asset, its file and its permalink — `assets_library`\' own row — and every raise site is in that module.',
  },
  ASSET_NO_PREVIOUS_VERSION: {
    to: 'assets_library',
    reason:
      'Minted by feature 156 (`specs/156-asset-stable-url/`) for ' +
      'the refusal to restore a previous version of an asset that keeps none. ' +
      'The noun is the asset, its file and its permalink — `assets_library`\' own row — and every raise site is in that module.',
  },
  ASSET_PERMALINK_TAKEN: {
    to: 'assets_library',
    reason:
      'Minted by feature 156 (`specs/156-asset-stable-url/`) for ' +
      'the refusal of a permalink another asset already holds. ' +
      'The noun is the asset, its file and its permalink — `assets_library`\' own row — and every raise site is in that module.',
  },
  ASSET_PERMALINK_PREVIOUSLY_USED: {
    to: 'assets_library',
    reason:
      'Minted by feature 156 (`specs/156-asset-stable-url/`) for ' +
      'the refusal, until it is confirmed, of a permalink whose last holder was a different asset. ' +
      'The noun is the asset, its file and its permalink — `assets_library`\' own row — and every raise site is in that module.',
  },
  ASSET_PERMALINK_INVALID: {
    to: 'assets_library',
    reason:
      'Minted by feature 156 (`specs/156-asset-stable-url/`) for ' +
      'the refusal of a permalink that breaks the shared permalink rule, the broken rule named by the `details.code` token. ' +
      'The noun is the asset, its file and its permalink — `assets_library`\' own row — and every raise site is in that module.',
  },
  ASSET_UPLOAD_INCOMPLETE: {
    to: 'assets_library',
    reason:
      'Minted by issue #1423 (owner ruling, 2026-12-14) for the admin upload and replace routes\' ' +
      'refusal of a request body that breaks off inside the file part. It answered `500 INTERNAL`, ' +
      'or never answered once the break came after the MIME sniff head. The noun is the uploaded ' +
      'file, the asset\'s, and both raise sites are in `assets_library`\'s admin routes.',
  },
  ASSET_QR_CODE_NOT_FOUND: {
    to: 'assets_library',
    reason:
      'Minted by issue #1237 (`specs/225-asset-qr-codes/`) for an asset that has no QR code yet. The noun is the ' +
      'code of an asset, which `assets_library` stores and is the only module to raise it about.',
  },
  ASSET_QR_CODE_NOT_PUBLIC: {
    to: 'assets_library',
    reason:
      'Minted by issue #1237 (`specs/225-asset-qr-codes/`) for a QR code asked for on a private asset: nobody could ' +
      'open the file behind the print. The noun is the asset and its visibility, `assets_library`\' own.',
  },
  ASSET_QR_CODE_NO_SHOP_ADDRESS: {
    to: 'assets_library',
    reason:
      'Minted by issue #1237 (`specs/225-asset-qr-codes/`) for a code image asked for with a channel that has no ' +
      'shop address to print. The noun is the printed code; the channel only supplies the address.',
  },
  MEGAMENU_ASSET_URL_UNSUPPORTED: {
    to: 'megamenu',
    reason:
      'Minted by issue #640 (#86) for the megamenu save\'s refusal of a free-URL asset item: ' +
      'importing an asset from a URL is not supported yet, so the item is well-formed and the ' +
      'capability is missing. It was `400 VALIDATION_FAILED` with an English sentence the envelope ' +
      'never replaces. The one raise site is `megamenu`\'s `target-validator.ts`, and the noun is ' +
      'the menu item, so the code is `megamenu`\'s, not `assets_library`\'s.',
  },
  PRICE_SET_IN_PRICE_BOOKS: {
    to: 'catalog',
    reason:
      'Minted by feature 160 (`specs/160-pricing-model-v2/`, FR-043) for a product or variant ' +
      'write — the admin create and update routes and the products import — that names the old ' +
      '*default price* key or the variant price override. D-121 T1: the noun is the product\'s ' +
      'own field, `catalog`\'s, so `catalog` owns the sentence; `import_export` raises it too, ' +
      'from the products adapter.',
  },
  PRODUCT_BELOW_MINIMUM_QUANTITY: {
    to: 'catalog',
    reason:
      'Minted by feature 155 (`specs/155-catalog-order-constraints/`) for the refusal of an ' +
      'order line whose product falls short of its minimum order quantity in pieces. D-121 T1: ' +
      'the noun is the minimum, a column on `catalog`\'s product row, so `catalog` owns the ' +
      'sentence although it raises nothing — the raisers are `carts` (adding and editing a ' +
      'line), `orders` (placement, admin create, API intake) and `quote_requests` (create, ' +
      'draft edit, resubmit), each of them reading the rule through the catalogue port.',
  },
  PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY: {
    to: 'catalog',
    reason:
      'Minted by feature 155 beside `PRODUCT_BELOW_MINIMUM_QUANTITY`, for a line short of the ' +
      'minimum number of units of its packaging unit. D-121 T1 decides it the way it decided ' +
      '`PACKAGING_UNIT_NOT_FOUND`: a packaging unit is a row on `catalog`\'s product, and the ' +
      'raisers — `carts`, `orders` and `quote_requests` — are callers reading that row.',
  },
  PACKAGING_UNIT_MISMATCH: {
    to: 'catalog',
    reason:
      'Minted by feature 155 for a quote-request line whose packaging unit is not one of its ' +
      'product\'s units, by id or by name and base quantity. The noun is the packaging unit, ' +
      '`catalog`\'s row (D-121 T1); the raiser is `quote_requests` on create and draft edit.',
  },
  RFQ_SALES_CHANNEL_NOT_ALLOWED: {
    to: 'quote_requests',
    reason:
      'Minted by feature 163 (`specs/163-product-data-scopes/`, security review M1) for an ' +
      'operator\'s quote request on a customer\'s behalf whose sales channel — the one it names, or ' +
      'the one the admin request resolved when it names none (owner decision 2026-10-29 "A") — is not ' +
      'one of the Organization\'s active channels. The noun is the quote request\'s channel, ' +
      '`quote_requests`\' own column, and the one raise site is its admin create. ' +
      '`SALES_CHANNEL_NOT_PERMITTED` is not reused: its sentence speaks to a signed-in buyer.',
  },
  ORGANIZATION_JOIN_REQUEST_LIMIT: {
    to: 'organizations',
    reason:
      'Minted by `specs/191-membership-join-requests/` (FR-081, research R-15) for a join request ' +
      'refused because the Organization asked to be joined already received its daily number of ' +
      'requests. The request is `organizations`\' own record and the one raise site is its create Command.',
  },
  ORGANIZATION_JOIN_REQUEST_OPEN: {
    to: 'organizations',
    reason:
      'Minted by `specs/191-membership-join-requests/` (FR-080, research R-14) for a second open join ' +
      'request of one account, from the create Command\'s pre-check and from the table\'s partial unique ' +
      'index; the request is `organizations`\' own record.',
  },
  ORGANIZATION_JOIN_REQUEST_DECIDED: {
    to: 'organizations',
    reason:
      'Minted by `specs/191-membership-join-requests/` (research R-14) for a join-request transition ' +
      'that finds the request in another state or at another version — a lost race or a stale screen. ' +
      'Every raise site is one of `organizations`\' join-request Commands.',
  },
  ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE: {
    to: 'organizations',
    reason:
      'Minted by `specs/191-membership-join-requests/` (data-model §1 *Validation*, research R-28) for ' +
      'an approval refused because the target or the chosen placement is not active, or the account is ' +
      'unavailable or no longer in its own personal Organization — named by the `details[0].issue` token. ' +
      'The raise sites are `organizations`\' approve and create Commands.',
  },
  REGISTRATION_CONFLICT_CHANGED: {
    to: 'organizations',
    reason:
      'Minted by `specs/191-membership-join-requests/` (research R-10) for a storefront registration on the ' +
      'join path whose tax ID no longer names the company the pre-check found when the write runs — deleted, ' +
      're-parented or merged in between. Neither `ORGANIZATION_TAX_ID_EXISTS` nor a join-request code is true ' +
      'then; the one raise site is `organizations`\' registration-origin create Command.',
  },
  RFQ_ALREADY_SHARED: {
    to: 'quote_requests',
    reason:
      'Minted by `specs/192-quote-request-draft-share/` (FR-024, FR-025) for a share of an operator\'s ' +
      'quote request that is already visible to its customer — repeated, concurrent, or a quote that was ' +
      'never unshared. The noun is the quote request\'s sharing state, `quote_requests`\' own column, and ' +
      'the one raise site is its share Command.',
  },
  RFQ_SHARE_CUSTOMER_UNAVAILABLE: {
    to: 'quote_requests',
    reason:
      'Minted by `specs/192-quote-request-draft-share/` (FR-027) for a share refused because the quote ' +
      'request\'s customer account is gone or in another Organization, deleted or anonymised, or blocked — ' +
      'named by the `details.code` token. The refusal is about sharing `quote_requests`\' own quote, and ' +
      'the one raise site is its share Command; no `customer_accounts` code speaks to an operator about a quote.',
  },
  RFQ_NOT_SHARED: {
    to: 'quote_requests',
    reason:
      'Minted by `specs/192-quote-request-draft-share/` (FR-007) for a Send PDF to customer of a quote ' +
      'request its customer cannot see yet. The noun is the quote request\'s sharing state, ' +
      '`quote_requests`\' own column, and the one raise site is its send Command.',
  },
  RFQ_ASSIGNEE_NOT_ELIGIBLE: {
    to: 'quote_requests',
    reason:
      'Minted by issue #1906 for an assignee who is not an active administrator holding ' +
      '`rfqs:handle` and reaching the request\'s Organization. The noun is the quote request\'s ' +
      'assignee, `quote_requests`\' own column. It is raised where an assignee is named: ' +
      '`quote_request.assign` (the admin route `POST …/:id/assign` and `quoteRequestCommandPort.assign`), ' +
      'and the hook data\'s `assign` inside the buyer\'s `quote_request.create` and `.resubmit`, with ' +
      'the token `submission` — the sentence the buyer reads, since uncaught it refuses their submission.',
  },
  RFQ_PAYER_REQUIRED: {
    to: 'quote_requests',
    reason:
      'Minted by `specs/199-quote-request-parties/` (FR-001, FR-011, FR-012, FR-016) for a quote ' +
      'request that needs a payer and has none: an admin create with several payer links and none ' +
      'named, and the share or first response of a quote whose payer is still to be picked. The noun ' +
      'is the quote request\'s payer, `quote_requests`\' own column.',
  },
  RFQ_PAYER_NOT_CANDIDATE: {
    to: 'quote_requests',
    reason:
      'Minted by `specs/199-quote-request-parties/` (FR-001, FR-009, FR-012) for a payer that is not ' +
      'one of the branch\'s current payer candidates — named on a create or a party change, or found ' +
      'stale at the share or first response (`details.code` tokens). The candidates are ' +
      '`quote_requests`\' own rule; `related_payers`\' `RELATED_PAYER_NOT_USABLE` speaks to a buyer ' +
      'at checkout, not to an operator about a quote.',
  },
  RFQ_PARTY_CHANGE_NOT_ALLOWED: {
    to: 'quote_requests',
    reason:
      'Minted by `specs/199-quote-request-parties/` (FR-009, FR-009a, FR-009b) for a change of a ' +
      'quote request\'s contact, branch or payer that its state does not allow (`details.code` ' +
      'tokens), and for a head-office contact\'s conversion of a branch quote. The noun is the quote ' +
      'request\'s parties, `quote_requests`\' own columns.',
  },
  RFQ_CHANNEL_MISMATCH: {
    to: 'quote_requests',
    reason:
      'Minted by `specs/199-quote-request-parties/` (FR-024) for a customer\'s conversion of a quote ' +
      'whose sales channel has no storefront to check out on. The noun is the quote request\'s ' +
      'channel, and the one raise site is its conversion.',
  },
  RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH: {
    to: 'quote_requests',
    reason:
      'Minted by `specs/219-quote-base-document/` (FR-009) for a quote request created on a base quote ' +
      'of another Organization. The noun is the base-document link, `quote_requests`\' own column, and ' +
      'the one raise site is its create Command.',
  },
  RFQ_BASE_QUOTE_ORGANIZATION_FIXED: {
    to: 'quote_requests',
    reason:
      'Minted by `specs/219-quote-base-document/` (FR-009, Q-B) for a change of the buyer Organization ' +
      'of a quote request with a base quote or with derived quotes. The noun is the base-document link, ' +
      '`quote_requests`\' own column, and the one raise site is its change-parties Command.',
  },
  RFQ_SUPERSEDED: {
    to: 'quote_requests',
    reason:
      'Minted by `specs/219-quote-base-document/` (FR-054) for an action on a quote request that a newer ' +
      'quote replaced: accept, reject, edit, modify, share, approve, cancel, a party change, the PDF send ' +
      'and both baskets. The noun is the quote request\'s own `Superseded` status; every raise site is ' +
      '`quote_requests`\' one guard.',
  },
  RFQ_BASE_QUOTE_ACCEPTED: {
    to: 'quote_requests',
    reason:
      'Minted by `specs/219-quote-base-document/` (FR-055) for the share of a derived quote that would ' +
      'close a base quote the customer accepted after the share confirmation was shown. The noun is the ' +
      'base-document link, `quote_requests`\' own column, and the one raise site is its share Command.',
  },
  RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE: {
    to: 'quote_requests',
    reason:
      'Minted by `specs/219-quote-base-document/` (FR-053) for a change of a derived draft\'s choice for ' +
      'its base quote when there is nothing to choose: no base, or a closed one. The noun is the ' +
      'base-document link, `quote_requests`\' own column, and the one raise site is its choice Command.',
  },
  QUOTE_LINE_VARIANT_MISSING: {
    to: 'quote_requests',
    reason:
      'Minted by issue #3558 for an operator who shares, approves or prepares the order of a quote with ' +
      'a line that names no variant of a product sold in variants. The noun is the quote line, and the ' +
      'raise sites are this module\'s own.',
  },
  QUOTE_LINE_HAS_VARIANT: {
    to: 'quote_requests',
    reason:
      'Minted by issue #3558 for the Command that completes a quote line without a variant, asked about ' +
      'a line that has one. The noun is the quote line.',
  },
  QUOTE_AWAITING_SELLER: {
    to: 'quote_requests',
    reason:
      'Minted by issue #3558 for the buyer\'s side of `QUOTE_LINE_VARIANT_MISSING`: only the seller can ' +
      'complete the quote. `orders` raises it too, on a placement of a line the quote priced; the noun ' +
      'is the quote.',
  },
  QUOTE_REQUEST_TOO_LARGE: {
    to: 'quote_requests',
    reason:
      'Minted by issue #943 for a quote request write that carries lines past its body limit (4 MiB ' +
      'the customer\'s, 8 MiB the operator\'s). It answers `413`, so `VALIDATION_FAILED` is not ' +
      'reused, and the sentence has to say what to do: shorten the notes or split the quote. The noun ' +
      'is the quote request, and the raise site is this module\'s `request-body-limits.ts`.',
  },
  PRODUCT_VARIANT_REQUIRED: {
    to: 'catalog',
    reason:
      'Minted by issue #3558 for a line that orders a product sold in variants without naming one. The ' +
      'noun is the product; carts, orders, quotes, quick order and shopping lists raise it through the ' +
      'one rule in `line-variants.ts` of the contracts.',
  },
  PRODUCT_VARIANT_NOT_FOUND: {
    to: 'catalog',
    reason:
      'Minted by issue #3558 for a line that names a variant its product does not have, or one that was ' +
      'deleted. The noun is the variant; raised through the same rule as `PRODUCT_VARIANT_REQUIRED`.',
  },
  ONE_CLICK_UNAVAILABLE: {
    to: 'quick_order',
    reason:
      'Minted by issue #641 (#86) for one-click buy refused by the operator setting or the ' +
      'buyer\'s defaults (tokens `setting_disabled`, `missing_defaults`, the eligibility reasons). ' +
      'It was `422 VALIDATION_FAILED` with `details.code: "one_click_unavailable"` and an English ' +
      'sentence the envelope never replaces. The one raise site is `quick_order`\'s ' +
      '`one-click-service.ts`, and it is the module\'s first code.',
  },
  FIELD_NOT_AT_SCOPE: {
    to: 'catalog',
    reason:
      'Minted by feature 174 (`specs/174-product-editor-scope-switcher/`, FR-012) for a scoped write ' +
      'naming a field at a scope outside its scope set — a Channel × language value of the audience, ' +
      'the window, the minimum order quantity, returnable or a non-text attribute. The noun is a ' +
      'product field\'s scope set, `catalog`\'s rule; the raise sites are its save, copy, scopes PATCH ' +
      'and scope write port. `VALIDATION_FAILED` is not reused: the body is well formed, and the ' +
      'sentence has to name the levels the field accepts.',
  },
  SCOPED_VALUE_INVALID: {
    to: 'catalog',
    reason:
      'Minted by feature 174 (FR-062, FR-113) for a scoped write the one write encoding refuses for ' +
      'what it means: an empty value on a required field, a single select or a boolean, `inherit` at ' +
      'Global, a subject that is not the product\'s, a source with no own value to copy. The noun is a ' +
      'product\'s scoped value, a `catalog` row; every raise site is a `catalog` write.',
  },
  GLOBAL_ONLY_FIELD: {
    to: 'catalog',
    reason:
      'Minted by feature 174 (FR-081) for a save that writes a global-only product field (SKU, ' +
      'attribute set, categories, stock flags, download) at a Channel or Channel × language scope. ' +
      'The noun is the product row, `catalog`\'s; the raise site is its scoped-values save.',
  },
  IMPORT_PROFILE_REQUIRED: {
    to: 'import_export',
    reason:
      'Minted by feature 174 (FR-048) for a products import that names no import profile. The noun is ' +
      'an import profile, an `import_export` row; the raise site is its products import route.',
  },
  IMPORT_PROFILE_NOT_FOUND: {
    to: 'import_export',
    reason:
      'Minted by feature 174 (FR-048) for a profile id that names no import profile, on the profile ' +
      'routes and the products import. The noun is an `import_export` row.',
  },
  IMPORT_NOT_SUPPORTED: {
    to: 'import_export',
    reason:
      'Minted by issue #644 (#86) for an import of an entity whose adapter is export-only. It ' +
      'was `405 VALIDATION_FAILED`, yet the entity exists, the caller holds its permission and ' +
      'the body is not read: the adapter\'s capability refuses it. The noun is the import ' +
      'centre, `import_export`\'s, and the one raise site is its service.',
  },
  IMPORT_PROFILE_NAME_TAKEN: {
    to: 'import_export',
    reason:
      'Minted by feature 174 (R14) for a profile created or renamed to a name another profile holds, ' +
      'compared case-insensitively. The noun is an `import_export` row; `CONFLICT` is not reused because ' +
      'the sentence has to say the name is taken.',
  },
  SCOPE_INVALID: {
    to: 'catalog',
    reason:
      'Minted by feature 163 (`specs/163-product-data-scopes/`, FR-014) for a scoped write that ' +
      'names a sales channel the product is not a member of, or a language that channel does ' +
      'not offer. The noun is a product scope, a row `catalog` owns (D-121 T1), and every raise ' +
      'site is one of its admin writes — scoped values, URL keys, media. `VALIDATION_FAILED` is ' +
      'not reused: the body is well formed, and the sentence has to tell the operator to assign ' +
      'the product or pick one of the channel\'s languages.',
  },
  SCOPE_INCOMPLETE: {
    to: 'catalog',
    reason:
      'Minted by feature 163 (FR-060) for the completeness gate in `refuse` mode: a status write ' +
      'that would turn the product on at a (channel, language) still missing its name, a ' +
      'required language-scoped attribute or its URL key. The noun is the product scope, ' +
      '`catalog`\'s row, and the gate is `catalog`\'s own service.',
  },
  URL_KEY_TAKEN: {
    to: 'catalog',
    reason:
      'Minted by feature 163 (FR-070) for a URL-key write meeting another product\'s current key; ' +
      'since feature 174 a key text belongs to at most one product per channel, across all the ' +
      'channel\'s languages. The noun is a product URL key, a `catalog` row; the one raise site ' +
      'is its URL-key write. `VALIDATION_FAILED` is not reused: the key is well formed, and the ' +
      'operator has to choose another one.',
  },
  URL_KEY_REDIRECT_TAKEOVER_REQUIRED: {
    to: 'catalog',
    reason:
      'Minted by feature 163 (FR-072) for a URL-key write meeting another product\'s redirect: ' +
      'the operator must confirm that the other product loses it. The noun is a product URL ' +
      'redirect, a `catalog` row, raised only by `catalog`\'s URL-key write.',
  },
  URL_REDIRECT_NOT_FOUND: {
    to: 'catalog',
    reason:
      'Minted by feature 163 for deleting a URL redirect that is not the product\'s. The noun is ' +
      'a product URL redirect, a `catalog` row; `NOT_FOUND` is not reused because the admin ' +
      'needs to tell this apart from the product itself being gone.',
  },
  ATTRIBUTE_KEY_TAKEN: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for an attribute created with a key another attribute has. It was `409 VALIDATION_FAILED` reading `Attribute key \"<key>\" already exists.`; the key travels as `details.attributeKey`.",
  },
  ATTRIBUTE_VALUE_TYPE_LOCKED: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for an attribute whose value type is changed while products hold values for it (the custom-fields `value_type_locked` failure). It was `409 VALIDATION_FAILED` with the custom-fields message. Issue #1218 added the token `page_builder` for a type change to or from Page Builder content (feature 172, FR-005), which was `409 VALIDATION_FAILED` too.",
  },
  ATTRIBUTE_IN_USE: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for deleting an attribute an attribute set contains (token `attribute_sets`, `attributeSetCount`) or products hold values of (token `products`, `productCount`). It was `409 VALIDATION_FAILED` reading `Attribute is still referenced by N \u2026`.",
  },
  ATTRIBUTE_OPTION_VALUE_TAKEN: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for an option created with a value the attribute's stored options already have (`duplicate_value`). It was `409 VALIDATION_FAILED` with the validator's message.",
  },
  ATTRIBUTE_DEFAULT_OPTION_TAKEN: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for a second default option on a single-choice attribute, on create (`409`) and on making an option the default (`400` before, `409` now). It was `VALIDATION_FAILED` with the validator's message.",
  },
  ATTRIBUTE_OPTIONS_NOT_SUPPORTED: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for an option written to an attribute whose stored type takes none (`attribute_type_unsupported`). It was `400 VALIDATION_FAILED`; options in a create request stay validation.",
  },
  ATTRIBUTE_OPTION_IN_USE: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for deleting an option products carry (token `products` with `productCount` from catalog's own count; without a token from the custom-fields probe). It was `409 VALIDATION_FAILED` reading `option_in_use: N product(s) \u2026`.",
  },
  ATTRIBUTE_SLIDER_NOT_SUPPORTED: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for `displayAsSlider` turned on for an attribute whose **stored** type is not numeric. It was `400 VALIDATION_FAILED`; on create, where the request names the type, it stays validation.",
  },
  ATTRIBUTE_VALUES_REQUIRED: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for a product save that leaves the set's required attributes without a value, judged on the stored values merged with the patch. It was `400 VALIDATION_FAILED` reading `missing_required_attribute_values: <keys>`; the keys travel joined as `details.attributeKeys`.",
  },
  MIN_ORDER_QUANTITY_NOT_SUPPORTED_FOR_TYPE: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for a minimum order quantity on a product type that takes none, on the product and per channel. It was `422 VALIDATION_FAILED` with `details.field` `minOrderQuantity`, which it keeps; a value out of range stays validation.",
  },
  CATEGORY_SLUG_TAKEN: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for a category created or renamed onto a slug a sibling holds. It was `409 VALIDATION_FAILED` with an English literal at both raise sites of `category-admin.service.ts`.",
  },
  CATEGORY_HAS_CHILDREN: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for deleting a category that still has subcategories. It was `409 VALIDATION_FAILED` reading `Cannot delete: N child category(ies) \u2026`; `BLOG_CATEGORY_HAS_CHILDREN` is the `blog` module's own.",
  },
  CATEGORY_MOVE_CYCLE: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for moving a category beneath one of its own descendants. It was `409 VALIDATION_FAILED` with an English literal.",
  },
  GROUPED_ITEM_ALREADY_EXISTS: {
    to: 'catalog',
    reason:
      "Minted by issue #624 (#86) for adding a child a grouped product already contains. It was `409 VALIDATION_FAILED` naming the child's id; the sentence names its SKU.",
  },
  CONTENT_ATTRIBUTE_CAPABILITY_LOCKED: {
    to: 'catalog',
    reason:
      "Minted by issue #1218 (#86) for a stored Page Builder content attribute patched to switch on a capability it holds off (feature 172, FR-003). It was `400 VALIDATION_FAILED` with one `details[]` entry per flag; the flags travel joined as `details.capabilities`. On create, where the request names the type, it stays validation.",
  },
  DICTIONARY_ENTRY_CODE_TAKEN: {
    to: 'dictionaries',
    reason:
      'Minted by issue #643 (#86) for creating a country, currency or language whose code already ' +
      'exists (token: the dictionary). It was `409 VALIDATION_FAILED` with an English literal the ' +
      'envelope never replaces. `currencies` and `languages` raise it as well as `dictionaries`: ' +
      'the three reference dictionaries share the `DICTIONARY_*` family, which `dictionaries` owns.',
  },
  DICTIONARY_DEFAULT_ENTRY_INACTIVE: {
    to: 'dictionaries',
    reason:
      'Minted by issue #643 (#86) for making an inactive country, currency or language the default ' +
      '(token: the dictionary), `409 VALIDATION_FAILED` until then. Owned by `dictionaries` and ' +
      'raised by all three services, as its family is. `DICTIONARY_ENTRY_INACTIVE` is not reused: ' +
      'its sentence speaks of an entry that can no longer be selected.',
  },
  RETURN_LINE_NOT_RETURNABLE: {
    to: 'returns',
    reason:
      'Minted by feature 155 (`specs/155-catalog-order-constraints/`) for the refusal of a ' +
      '`return`-kind case that names an order line recorded as not returnable at purchase. ' +
      'The noun is the return case and the policy reading the stamp is `returns`\' own — ' +
      '`orders` only reports the stamp through `OrderReturnContextPort` — so `returns` owns ' +
      'the sentence, and its `createCase` is the one raise site.',
  },
  RETURN_WITHDRAWAL_UNAVAILABLE: {
    to: 'returns',
    reason:
      'Minted by issue #905 for the withdrawal function: the order is outside it, with the reason in ' +
      '`details.reason`. `returns` classifies a withdrawal and its `submitWithdrawal` is the one raise site.',
  },
  RETURN_WITHDRAWAL_CANCELLED: {
    to: 'returns',
    reason:
      'Minted by issue #905 for a submission key whose withdrawal was cancelled since. The noun is ' +
      'the return case, and `returns` alone reads its status and its key.',
  },
  RETURN_WITHDRAWAL_SUBMISSION_ID_USED: {
    to: 'returns',
    reason: 'Minted by issue #905 for a submission id used already for other content. The noun is the withdrawal, which `returns` owns, and `returns` raises it.',
  },
  RETURN_WITHDRAWAL_CUSTOMER_ONLY: {
    to: 'returns',
    reason: 'Minted by issue #905 for a statement sent or cancelled from a support session. The noun is the withdrawal, which `returns` owns, and `returns` raises it.',
  },
  RETURN_WITHDRAWAL_RATE_LIMITED: {
    to: 'returns',
    reason: 'Minted by issue #905 for the withdrawal route’s own limit per account. The noun is the withdrawal, which `returns` owns, and `returns` raises it.',
  },
  CUSTOM_FIELD_FILTER_UNAVAILABLE: {
    to: 'custom_fields',
    reason:
      'Minted by feature 157 (`specs/157-custom-fields-list-filters/`, FR-011) for the refusal ' +
      'an admin list earns when it is asked to filter on a custom field it does not offer. The ' +
      'noun is the definition and its list-filter attribute, and the deciding seam is ' +
      '`custom_fields`\' list-filter port (D-121 T1). `orders`, `quote_requests` and `crm` raise ' +
      'it from what that port answers, as the hosts raise `CUSTOM_FIELD_VALUE_INVALID`.',
  },
  CUSTOM_FIELD_OPTION_IN_USE: {
    to: 'custom_fields',
    reason:
      'Minted by feature 157 (`specs/157-custom-fields-list-filters/`) for the refusal removing a ' +
      'select option earns while records still hold it. It shared `CUSTOM_FIELD_DEFINITION_INVALID` ' +
      'and an English message naming the raw value; the noun is the option, `custom_fields`\' own ' +
      'row, and its admin routes are the raise site (D-121 T1).',
  },
  CUSTOM_FIELD_VALUE_TYPE_LOCKED: {
    to: 'custom_fields',
    reason:
      'Minted by feature 157 (`specs/157-custom-fields-list-filters/`) for the refusal changing a ' +
      'definition\'s value type earns while records hold values under its key. The noun is the ' +
      'definition, raised from `custom_fields`\' admin routes (D-121 T1).',
  },
  CUSTOM_FIELD_STORED_VALUES_EXIST: {
    to: 'custom_fields',
    reason:
      'Minted by feature 157 (`specs/157-custom-fields-list-filters/`) for the refusal a ' +
      'customer-visible definition earns over values a deleted field left under its key. The noun ' +
      'is the definition, raised from `custom_fields`\' admin routes (D-121 T1).',
  },
  ADMIN_FEEDBACK_NOT_CONFIGURED: {
    to: 'admin_feedback',
    reason:
      'Minted with the `admin_feedback` module (issue #379), which did not exist when the prefix ' +
      'chain was deleted: the refusal to send feedback while the relay address is empty or not an ' +
      'http(s) URL. The noun is the feedback, the module\'s one route.',
  },
  ADMIN_FEEDBACK_DELIVERY_FAILED: {
    to: 'admin_feedback',
    reason:
      'Minted with the `admin_feedback` module (issue #379): the relay could not be reached in time, ' +
      'refused the message or redirected. The noun is the feedback, the module\'s one route.',
  },
  CUSTOM_FIELD_KEY_RESERVED: {
    to: 'custom_fields',
    reason:
      'Minted by `specs/193-admin-form-extensions/` D-300.56 (T126, WP-E3) for creating a customer ' +
      'definition keyed `extensions`, the key the customer page sends its declared form\'s slot ' +
      'values under beside its flat custom-field bag; T137 (a) extends it to order definitions. ' +
      'The noun is the custom-field definition, and ' +
      'the refusal is `custom_fields`\' own create service.',
  },
  CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN: {
    to: 'customers',
    reason:
      'Minted by `specs/193-admin-form-extensions/` D-300.56 (T126, WP-E3) for slot values sent to ' +
      '`PATCH /api/v1/admin/customers/:id/custom-fields` while a stored customer definition is keyed ' +
      '`extensions`, which on that flat body still means that field. The raiser and the screen are ' +
      '`customers`\', which owns the route (D-95.2: the noun\'s owner need not be the thrower).',
  },
  CUSTOM_FIELD_CARRY_INCOMPATIBLE: {
    to: 'custom_fields',
    reason:
      'Minted by feature 162 (`specs/162-custom-fields-value-carry/`, FR-003, FR-011) for turning ' +
      'on a definition\'s carry option towards a target that cannot take its values, named by the ' +
      '`details.code` token. The noun is the custom-field definition and its carry option, and the ' +
      'judgement is `custom_fields`\' own definition Command (D-121 T1).',
  },
  // `specs/193-admin-form-extensions/` WP-L1 — the operator form layout,
  // declared by `custom_fields` beside its Commands.
  FORM_LAYOUT_OVERRIDE_INVALID: {
    to: 'custom_fields',
    reason:
      'Minted by spec 193 WP-L1 (FR-091, FR-092) for an operator form layout write that sets what the ' +
      'form does not admit — a kind the field does not accept, hidden or read-only on a required field, a ' +
      'missing language or an over-long text — refused 422 inside `custom_fields.form_layout.set`, so ' +
      'nothing is written. The noun is the operator layer, which `custom_fields` owns.',
  },
  FORM_LAYOUT_VERSION_CONFLICT: {
    to: 'custom_fields',
    reason:
      'Minted by spec 193 WP-L1 (FR-093) for an operator form layout write over a row that changed since ' +
      'the screen read it, or a concurrent first write of the same field — refused 409 by the layout ' +
      'Commands, so nothing is written.',
  },
  FORM_LAYOUT_OPERATION_ALREADY_REVERTED: {
    to: 'custom_fields',
    reason:
      'Minted by spec 193 WP-L1 (D-300.43) for an undo of an operator form layout operation already ' +
      'reverted — refused 409 by `custom_fields.form_layout.undo`, which records nothing, as the bulk ' +
      'edit\'s BULK_OPERATION_ALREADY_REVERTED does.',
  },
  FILTER_LANDING_PAGE_NOT_FOUND: {
    to: 'filter_landing_pages',
    reason:
      'Minted with the `filter_landing_pages` module (`specs/218-filter-landing-pages/`), which did ' +
      'not exist when the prefix chain was deleted: a read, update or delete of a landing page that does not exist.',
  },
  FILTER_LANDING_PAGE_DUPLICATE_FILTERS: {
    to: 'filter_landing_pages',
    reason:
      'Minted with the `filter_landing_pages` module (`specs/218-filter-landing-pages/`), which did ' +
      'not exist when the prefix chain was deleted: another landing page of the channel already has the same category and filter set.',
  },
  FILTER_LANDING_PAGE_SLUG_TAKEN: {
    to: 'filter_landing_pages',
    reason:
      'Minted with the `filter_landing_pages` module (`specs/218-filter-landing-pages/`), which did ' +
      'not exist when the prefix chain was deleted: another landing page of the category already uses the slug in that language.',
  },
  FILTER_LANDING_PAGE_CODE_TAKEN: {
    to: 'filter_landing_pages',
    reason:
      'Minted with the `filter_landing_pages` module (`specs/218-filter-landing-pages/`), which did ' +
      'not exist when the prefix chain was deleted: another landing page of the channel already has the code.',
  },
  FILTER_LANDING_PAGE_SLUG_INVALID: {
    to: 'filter_landing_pages',
    reason:
      'Minted with the `filter_landing_pages` module (`specs/218-filter-landing-pages/`), which did ' +
      'not exist when the prefix chain was deleted: a slug outside the grammar.',
  },
  FILTER_LANDING_PAGE_FILTER_INVALID: {
    to: 'filter_landing_pages',
    reason:
      'Minted with the `filter_landing_pages` module (`specs/218-filter-landing-pages/`), which did ' +
      'not exist when the prefix chain was deleted: a filter whose attribute or value cannot be used on a landing page.',
  },
  FILTER_LANDING_PAGE_LANGUAGE_NOT_OFFERED: {
    to: 'filter_landing_pages',
    reason:
      'Minted with the `filter_landing_pages` module (`specs/218-filter-landing-pages/`), which did ' +
      'not exist when the prefix chain was deleted: a version in a language the sales channel does not offer.',
  },
  FILTER_LANDING_PAGE_CATEGORY_UNKNOWN: {
    to: 'filter_landing_pages',
    reason:
      'Minted with the `filter_landing_pages` module (`specs/218-filter-landing-pages/`), which did ' +
      'not exist when the prefix chain was deleted: a landing page created for a category that does not exist.',
  },
  FILTER_LANDING_PAGE_LIMIT_REACHED: {
    to: 'filter_landing_pages',
    reason:
      'Minted with the `filter_landing_pages` module (`specs/218-filter-landing-pages/`), which did ' +
      'not exist when the prefix chain was deleted: a create over the per-channel count of landing pages.',
  },
  CHANNEL_LANGUAGE_URL_KEY_CONFLICTS: {
    to: 'catalog',
    reason:
      'Minted with issue #3268, after the prefix chain was deleted: a sales channel\'s new language would ' +
      'give a product a URL key another product has there. The key is a product\'s, so `catalog` owns it.',
  },
  FILTER_LANDING_PAGE_VERSION_CONFLICT: {
    to: 'filter_landing_pages',
    reason:
      'Minted with the `filter_landing_pages` module (`specs/218-filter-landing-pages/`), which did ' +
      'not exist when the prefix chain was deleted: an update whose `expectedVersion` is no longer the stored one.',
  },
  FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED: {
    to: 'filter_landing_pages',
    reason:
      'Minted with the `filter_landing_pages` module (`specs/218-filter-landing-pages/` T072), which did ' +
      'not exist when the prefix chain was deleted: a landing page save at an address where a URL redirects rule starts, not accepted in `acceptedRedirectWarnings`.',
  },
  URL_REDIRECT_RULE_NOT_FOUND: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: no ' +
      'redirect rule with this id (a malformed id answers the same).',
  },
  URL_REDIRECT_SOURCE_INVALID: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: the ' +
      'source is empty, `/`, not a path, too long, holds `.`/`..` segments or invalid encoding.',
  },
  URL_REDIRECT_SOURCE_PROTECTED: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: the ' +
      'source is a technical address or a reserved storefront area (`details.segment`).',
  },
  URL_REDIRECT_SOURCE_TAKEN: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: ' +
      'another rule has the same channel, language, match type and normalised source ' +
      '(`details.ruleId`).',
  },
  URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: the ' +
      'source looks like a regular expression (`details.token`); patterns use `*` and `**` ' +
      '(ruling OQ-2).',
  },
  URL_REDIRECT_PATTERN_INVALID: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: a ' +
      'wildcard in the wrong place, more than eight wildcards, or no literal segment before the ' +
      'first one.',
  },
  URL_REDIRECT_TARGET_INVALID: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: a ' +
      'malformed target path or address, `$n` beyond the captures, or no target for a non-410 ' +
      'rule.',
  },
  URL_REDIRECT_TARGET_OFFSITE: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: a ' +
      'protocol-relative, backslash or non-https target, or a host that is not allowed ' +
      '(`details.host`).',
  },
  URL_REDIRECT_TARGET_ENTITY_NOT_FOUND: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: the ' +
      'entity type is not registered, or the entity does not exist.',
  },
  URL_REDIRECT_LOOP: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: the ' +
      'rule would form a loop (`details.ruleIds` in cycle order).',
  },
  URL_REDIRECT_CHAIN: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: the ' +
      'rule would form a chain (`details.chain`); resend with `flattenChains: true`.',
  },
  URL_REDIRECT_SHADOWS_LIVE_PAGE: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: an ' +
      '"always" rule over a live address, unconfirmed; resend with `confirmShadowing: true`.',
  },
  URL_REDIRECT_LIMIT_REACHED: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: the ' +
      'channel holds the most rules it may (`details.limit`: `rules` or `patterns`).',
  },
  URL_REDIRECT_LANGUAGE_NOT_SERVED: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: the ' +
      'rule names a language its channel does not offer.',
  },
  URL_REDIRECT_VERSION_CONFLICT: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §5), which did not exist when the prefix chain was deleted: the ' +
      'rule changed since the caller read it (`expectedVersion`).',
  },
  URL_REDIRECT_SOURCE_CASE_VARIANT: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, owner ruling OD-2), ' +
      'which did not exist when the prefix chain was deleted: on a case-insensitive channel the ' +
      'rule covers, an enabled rule of the same scope differs from it only in case.',
  },
  URL_REDIRECT_CASE_VARIANTS_EXIST: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, owner ruling OD-2), ' +
      'which did not exist when the prefix chain was deleted: case sensitivity cannot be turned ' +
      'off on a channel whose rules differ only in case.',
  },
  URL_REDIRECT_IMPORT_NOT_REVERTIBLE: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, ' +
      'contracts/admin-api.md §2), which did not exist when the prefix chain was deleted: the ' +
      'import was already undone, or its pre-state is no longer kept.',
  },
  URL_REDIRECT_BULK_CHANGE_IN_PROGRESS: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, T082 ruling), which did ' +
      'not exist when the prefix chain was deleted: a writer could not take url_redirects:rules ' +
      'within its lock timeout while an import or its undo held it.',
  },
  URL_REDIRECT_TEST_HOST_NOT_ALLOWED: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, contracts/admin-api.md ' +
      '§5, T105), which did not exist when the prefix chain was deleted: the live tester was asked ' +
      "to test against an origin that is neither the channel's own storefront nor an allowed host.",
  },
  URL_REDIRECT_TEST_LIMIT_REACHED: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, contracts/admin-api.md ' +
      '§5, T105), which did not exist when the prefix chain was deleted: a tester list over 10 000 ' +
      'addresses, or a live run over the per-administrator or per-instance count.',
  },
  URL_REDIRECT_OPERATION_NOT_FOUND: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, contracts/admin-api.md ' +
      '§2a, T123), which did not exist when the prefix chain was deleted: the undo of a bulk ' +
      'deletion that does not exist or is past its 180 days.',
  },
  URL_REDIRECT_OPERATION_ALREADY_UNDONE: {
    to: 'url_redirects',
    reason:
      'Minted with the `url_redirects` module (`specs/213-url-redirects/`, contracts/admin-api.md ' +
      '§2a, T123), which did not exist when the prefix chain was deleted: the undo of a bulk ' +
      'deletion whose every rule is already restored.',
  },
  FORM_NOT_FOUND: {
    to: 'forms',
    reason:
      'Minted with the `forms` module (`specs/170-forms-module/`, User Story 1), which did not exist ' +
      'when the prefix chain was deleted: a form that does not exist, or a malformed form id, which ' +
      'answers the same.',
  },
  FORM_KEY_TAKEN: {
    to: 'forms',
    reason:
      'Minted with the `forms` module (`specs/170-forms-module/`, User Story 1), which did not exist ' +
      'when the prefix chain was deleted: a form key another form already holds; keys are unique and ' +
      'name a form in exports and webhooks.',
  },
  FORM_DEFINITION_INVALID: {
    to: 'forms',
    reason:
      'Minted with the `forms` module (`specs/170-forms-module/`, User Story 1), which did not exist ' +
      'when the prefix chain was deleted: a publish refused by the definition rules, with each broken ' +
      'rule named by its element in `details.issues`.',
  },
  FORM_REVISION_CONFLICT: {
    to: 'forms',
    reason:
      'Minted with the `forms` module (`specs/170-forms-module/`, User Story 1), which did not exist ' +
      'when the prefix chain was deleted: a write naming a revision of the form that another write has ' +
      'already moved past (optimistic concurrency, R-26).',
  },
  FORM_HAS_ENTRIES: {
    to: 'forms',
    reason:
      'Minted with the `forms` module (`specs/170-forms-module/`, User Story 1), which did not exist ' +
      'when the prefix chain was deleted: deleting a form that has entries without the confirmation ' +
      'that deletes them with it (FR-013).',
  },
  FORM_NOT_ACCEPTING: {
    to: 'forms',
    reason:
      'Minted with the `forms` module (`specs/170-forms-module/`, User Story 2), which did not exist ' +
      'when the prefix chain was deleted: a submission to a form that takes none now — closed, not yet ' +
      'open, full, signed-in only, or unavailable — named by the `details.code` token.',
  },
  FORM_SUBMISSION_TOO_LARGE: {
    to: 'forms',
    reason:
      'Minted with the `forms` module (`specs/170-forms-module/`, User Story 2), which did not exist ' +
      'when the prefix chain was deleted: a form submission whose body is over the 256 KiB limit (FR-036).',
  },
  FORM_SUBMISSION_INVALID: {
    to: 'forms',
    reason:
      'Minted with the `forms` module (`specs/170-forms-module/`, User Story 3), which did not ' +
      'exist when the prefix chain was deleted: a form submission whose answers break the rules of ' +
      'the version it was sent to, each named by its field in `details.fields` (FR-034).',
  },
  FORM_ENTRY_NOT_FOUND: {
    to: 'forms',
    reason:
      'Minted with the `forms` module (`specs/170-forms-module/`, User Story 4), which did not ' +
      'exist when the prefix chain was deleted: an entry that does not exist, or one outside the ' +
      'caller\'s organisations, which answers the same (FR-046).',
  },
  FORM_ENTRY_STATUS_CONFLICT: {
    to: 'forms',
    reason:
      'Minted with the `forms` module (`specs/170-forms-module/`, User Story 4), which did not ' +
      'exist when the prefix chain was deleted: a status change or its undo naming a status the ' +
      'entry has already left (R-16).',
  },
  FORM_SCOPE_REQUIRED: {
    to: 'forms',
    reason:
      'Minted with the `forms` module (`specs/170-forms-module/`, User Story 4), which did not ' +
      'exist when the prefix chain was deleted: deleting a form with entries, or changing its ' +
      'retention, by an administrator confined to some organisations — both remove entries of every ' +
      'organisation.',
  },
  FORM_CAPTCHA_FAILED: {
    to: 'forms',
    reason:
      'Minted with the `forms` module (`specs/170-forms-module/`, User Story 6), which did not exist ' +
      'when the prefix chain was deleted: a form submission whose CAPTCHA response the configured provider did not verify, or that carried none (FR-042).',
  },
  FORM_CAPTCHA_UNAVAILABLE: {
    to: 'forms',
    reason:
      'Minted with the `forms` module (`specs/170-forms-module/`, User Story 6), which did not exist ' +
      'when the prefix chain was deleted: a form submission refused because the CAPTCHA provider could not be reached to verify it; retryable (FR-042).',
  },
  PROMOTION_USAGE_LIMIT_REACHED: {
    to: 'promotions',
    reason:
      'Minted by issue #628 (#86) for a promotion whose usage limit is reached between the cart ' +
      'and placement — the buyer\'s one refusal in the module. It was `409 VALIDATION_FAILED` ' +
      'reading `promotion_unavailable: usage limit reached for <uuid>`; the sentence now names ' +
      'the coupon applied (token `with_coupon`) and never the id.',
  },
  PROMOTION_COUPON_CODE_TAKEN: {
    to: 'promotions',
    reason:
      'Minted by issue #628 (#86) for a coupon created with a code another coupon has. It was ' +
      '`409 VALIDATION_FAILED` reading `coupon_code_taken: <code>`; the code travels as ' +
      '`couponCode` because `details.code` is the token slot.',
  },
  PROMOTION_COUPON_SPACE_EXHAUSTED: {
    to: 'promotions',
    reason:
      'Minted by issue #628 (#86) for a coupon batch whose length and format hold fewer unique ' +
      'codes than were asked for. It was `400 VALIDATION_FAILED` reading ' +
      '`coupon_space_exhausted: …`; the batch size bound beside it stays validation.',
  },
  PROMOTION_RULE_NAME_TAKEN: {
    to: 'promotions',
    reason:
      'Minted by issue #628 (#86) for a named promotion rule created or renamed onto a name ' +
      'another rule has. It was `409 VALIDATION_FAILED` reading `rule_name_taken: <name>` at ' +
      'both raise sites of `promotion-rule-store.ts`.',
  },
  PROMOTION_RULE_IN_USE: {
    to: 'promotions',
    reason:
      'Minted by issue #628 (#86) for deleting a named rule promotions reference. It was ' +
      '`409 VALIDATION_FAILED` reading `rule_in_use: referenced by N promotion(s)`; the count ' +
      'now travels as `details.promotionCount`.',
  },
  PROMOTION_ATTRIBUTE_NOT_ELIGIBLE: {
    to: 'promotions',
    reason:
      'Minted by issue #628 (#86) for a criterion naming a catalogue attribute that exists but ' +
      'is not flagged usable in promotion rules — configuration the operator can change, so a ' +
      'refusal; an attribute that names nothing stays `VALIDATION_FAILED`.',
  },
  PROMOTION_RULE_VALUES_INVALID: {
    to: 'promotions',
    reason:
      'Minted by issue #3808 for a condition whose values do not fit its operator: more than the ' +
      'one the engine reads, other than two for *between*, or a cart total that is no number ' +
      '(`details.code`). Raised by the module\'s promotion and named-rule Commands.',
  },
  NEWSLETTER_AUTOMATION_ACTIVE: {
    to: 'newsletter',
    reason:
      'Minted by issue #626 (#86) for a `newsletter` admin refusal raised as `VALIDATION_FAILED` ' +
      'with an English literal the envelope never replaces: ' +
      'editing an active automation, which has to be paused first.',
  },
  NEWSLETTER_CAMPAIGN_NOT_EDITABLE: {
    to: 'newsletter',
    reason:
      'Minted by issue #626 (#86) for a `newsletter` admin refusal raised as `VALIDATION_FAILED` ' +
      'with an English literal the envelope never replaces: ' +
      'editing a campaign that is no longer a draft or scheduled; the status travels in `details`.',
  },
  NEWSLETTER_CAMPAIGN_NOT_CANCELLABLE: {
    to: 'newsletter',
    reason:
      'Minted by issue #626 (#86) for a `newsletter` admin refusal raised as `VALIDATION_FAILED` ' +
      'with an English literal the envelope never replaces: ' +
      'cancelling a campaign that is no longer a draft or scheduled; the status travels in `details`.',
  },
  NEWSLETTER_CAMPAIGN_NOT_SENDABLE: {
    to: 'newsletter',
    reason:
      'Minted by issue #3545 with the check itself: sending or scheduling a campaign that is no longer ' +
      'a draft or scheduled; the status travels in `details`.',
  },
  NEWSLETTER_CAMPAIGN_CHANNEL_UNAVAILABLE: {
    to: 'newsletter',
    reason:
      'Minted by issue #3176 with the check itself: sending or scheduling a campaign filtered by a sales ' +
      'channel that was deleted or is switched off.',
  },
  NEWSLETTER_CAMPAIGN_AUDIENCE_EMPTY: {
    to: 'newsletter',
    reason:
      'Minted by issue #3176 with the check itself: sending or scheduling a campaign whose filters no ' +
      'active subscriber passes.',
  },
  NEWSLETTER_PROVIDER_NOT_CONFIGURED: {
    to: 'newsletter',
    reason:
      'Minted by issue #626 (#86) for a `newsletter` admin refusal raised as `VALIDATION_FAILED` ' +
      'with an English literal the envelope never replaces: ' +
      'sending a campaign while no sending provider is configured. Its `provider_not_configured` token was dropped: it was the only reason under the code.',
  },
  NEWSLETTER_CUSTOM_FIELD_KEY_TAKEN: {
    to: 'newsletter',
    reason:
      'Minted by issue #626 (#86) for a `newsletter` admin refusal raised as `VALIDATION_FAILED` ' +
      'with an English literal the envelope never replaces: ' +
      'a `409` duplicate custom-field key.',
  },
  NEWSLETTER_EMAIL_BLOCK_CODE_TAKEN: {
    to: 'newsletter',
    reason:
      'Minted by issue #626 (#86) for a `newsletter` admin refusal raised as `VALIDATION_FAILED` ' +
      'with an English literal the envelope never replaces: ' +
      'a `409` duplicate email-block code, carried as `blockCode` because `details.code` is the token slot.',
  },
  NEWSLETTER_EMAIL_BLOCK_SYSTEM: {
    to: 'newsletter',
    reason:
      'Minted by issue #626 (#86) for a `newsletter` admin refusal raised as `VALIDATION_FAILED` ' +
      'with an English literal the envelope never replaces: ' +
      'deleting a system email block.',
  },
  NEWSLETTER_TAG_CODE_TAKEN: {
    to: 'newsletter',
    reason:
      'Minted by issue #626 (#86) for a `newsletter` admin refusal raised as `VALIDATION_FAILED` ' +
      'with an English literal the envelope never replaces: ' +
      'a `409` duplicate tag code, carried as `tagCode` because `details.code` is the token slot.',
  },
  NEWSLETTER_TAG_IN_USE: {
    to: 'newsletter',
    reason:
      'Minted by issue #626 (#86) for a `newsletter` admin refusal raised as `VALIDATION_FAILED` ' +
      'with an English literal the envelope never replaces: ' +
      'deleting a tag a campaign or an automation references. Its `tag_in_use` token was dropped: the code says it.',
  },
  NEWSLETTER_CONSENT_REQUIRED: {
    to: 'newsletter',
    reason:
      'Minted by `specs/196-newsletter-consents/` (research R-17) for a public or self subscribe that ' +
      'left out a required consent (422); every missing code travels as `details.missingConsentCodes`. ' +
      'The consent definitions and the subscribe path are `newsletter`\'s own.',
  },
  NEWSLETTER_CONSENT_CODE_TAKEN: {
    to: 'newsletter',
    reason:
      'Minted by `specs/196-newsletter-consents/` (research R-17) for creating a consent definition ' +
      'whose code exists (409), carried as `consentCode` because `details.code` is the token slot.',
  },
  NEWSLETTER_CONSENT_GRANTED: {
    to: 'newsletter',
    reason:
      'Minted by `specs/196-newsletter-consents/` (research R-17) for deleting a consent definition ' +
      'somebody has given (409, FR-002); the operator deactivates it instead.',
  },
  NEWSLETTER_CONSENT_TEXT_MISSING: {
    to: 'newsletter',
    reason:
      'Minted by `specs/196-newsletter-consents/` (research R-17) for saving a consent definition ' +
      'without text in the platform default language (422), named as `details.language`.',
  },
  PREFERRED_LANGUAGE_NOT_OFFERED: {
    to: 'customers',
    reason:
      'Minted by issue #652 (D-292) for `PATCH /api/v1/me/customer/preferred-language` naming a ' +
      "language the request's sales channel does not offer (422). The route and the check are " +
      "`customers`' own, and the reader is the buyer on their account page.",
  },
  // `specs/206-module-translation-overrides/` WP-2 — the override core.
  I18N_OVERRIDES_NOT_OFFERED: {
    to: '_i18n',
    reason:
      'Minted by spec 206 WP-2 (FR-005) for a core module or an installed package declaring ' +
      '`i18n.overridesDir`, which only an overlay module may: refused where the resolved manifest ' +
      'set is assembled, naming every offender. Raised by the platform, so it sits in the platform block.',
  },
  TRANSLATION_LANGUAGE_DISABLED: {
    to: '_i18n',
    reason:
      'Minted by spec 206 WP-2 (FR-013) for a well-formed language code that is not an enabled ' +
      'translation language (422) — the admin preferred-language write today, the override writes ' +
      'of WP-3 next. Sits in the platform block.',
  },
  // `specs/206-module-translation-overrides/` WP-3 — the translations editor.
  TRANSLATION_OVERRIDE_INVALID: {
    to: '_i18n',
    reason:
      'Minted by spec 206 WP-3 (FR-030) for an override the validator refuses (422), the findings ' +
      'in `details.findings` — the editor save today, the CSV import of WP-9 next. Sits in the ' +
      'platform block.',
  },
  // `specs/206-module-translation-overrides/` WP-7 — the storefront surface.
  STOREFRONT_CATALOGUE_UNAVAILABLE: {
    to: '_i18n',
    reason:
      'Minted by spec 206 WP-7 (FR-003) for a refresh of the storefront key catalogue that could not ' +
      'read the running storefront (502); the stored copy stays. Sits in the platform block.',
  },
  // `specs/217-sitemap-index/` — a sitemap index per sales channel.
  SITEMAP_NOT_BUILT: {
    to: 'seo',
    reason:
      'Minted by feature 217 (`contracts/storefront-sitemap-api.md`) for a sitemap index asked for ' +
      'before the channel’s first build. The noun is a channel’s sitemap, `seo` rows; both raise ' +
      'sites are `seo` routes.',
  },
  // `specs/220-page-robots-canonical/` — per-page robots directives and canonical overrides.
  SEO_CANONICAL_INVALID: {
    to: 'seo',
    reason:
      'Minted by feature 220 (`contracts/directives-api.md` §2) for an admin write of a canonical ' +
      'override that is refused: a cell with a problem of its own, a page naming itself, or a ' +
      'named page that does not exist; `details.reason` says which. `VALIDATION_FAILED` is not ' +
      'reused, because an editor shows each reason inline. The noun is a page’s canonical ' +
      'override, a `seo_meta_overrides` column; the one raise site is `seo`’s override write.',
  },
  SITEMAP_NOT_ADVERTISED: {
    to: 'seo',
    reason:
      'Minted by feature 217 (`contracts/admin-api.md` §3) for a rebuild asked of a channel that ' +
      'lists no sitemap, which would build nothing. The noun is a channel’s sitemap, `seo` rows; ' +
      'the one raise site is the `seo` rebuild route.',
  },
  // `specs/214-category-url-keys/` — category URL keys per channel and language.
  CATEGORY_URL_KEY_TAKEN: {
    to: 'catalog',
    reason:
      'Minted by feature 214 (`contracts/admin-api.md` §3) for a Channel or Channel × language ' +
      'category key another live category holds on that channel, or as its Global key. The noun ' +
      'is a category URL key, a `catalog` row; the one raise site is the category key writer.',
  },
  CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS: {
    to: 'catalog',
    reason:
      'Minted by feature 214 (review of PR #2797, follow-up) for a category key write that waited ' +
      'its 30 s for the category key namespace, which a categories file past the lock bound holds ' +
      'exclusively. The noun is the category URL key namespace, a `catalog` lock; the one raise ' +
      'site is the category key writer.',
  },
  IMPORT_EXPORT_TOO_MANY_COLUMNS: {
    to: 'import_export',
    reason:
      'Minted by spec 216 (`contracts/products-csv-seo.md` §6) for a products export whose SEO ' +
      'columns, asked for with `?columns=all` or `?columns=seo`, would take the file past 500 ' +
      'columns. The noun is the import/export file; the one raise site is the products adapter.',
  },
  CATEGORIES_IMPORT_IN_PROGRESS: {
    to: 'catalog',
    reason:
      'Minted by feature 214 (coordinator ruling on PR-6) for a categories file past the lock bound ' +
      'that waited its 30 s for the category key namespace exclusively, held by another such file ' +
      'or by key writes in flight; the whole file is refused. A smaller file that waited out the ' +
      'namespace shared is refused the same way (ruling after PR #2809). The noun is the category ' +
      'URL key namespace, a `catalog` lock; the raise sites are the category key writer and the ' +
      'categories import.',
  },
  CATEGORY_TREE_BUSY: {
    to: 'catalog',
    reason:
      'Minted by issue #2811 for a category move that waited its 30 s for the category tree lock, ' +
      'held by a categories file with parent categories or by another move; issue #2949 widens it to ' +
      'any category write that waited its 30 s for a row another transaction holds. The noun is the ' +
      'category tree, a `catalog` aggregate; the raise site is the one refusal in ' +
      '`services/category-write-wait.ts`, which every category Command goes through.',
  },
  CATEGORY_URL_KEY_WRITE_CONTENDED: {
    to: 'catalog',
    reason:
      'Minted by feature 214 (ruling after PR #2809) for a category key write that waited its 5 s ' +
      'for the category row lock or one of its key locks, held by another save of the same category ' +
      'or key. The noun is a category URL key, a `catalog` row; the one raise site is the category ' +
      'key writer.',
  },
  CATALOG_LISTING_TIMED_OUT: {
    to: 'catalog',
    reason:
      'Minted by issue #3576 for a product listing, or its filter counts, that reached the 5 s ' +
      'statement time limit; it was `500 INTERNAL`. The noun is the product listing, a `catalog` ' +
      'read; the one raise site is `CatalogQueryService`.',
  },
  PRODUCT_URL_KEYS_BUSY: {
    to: 'catalog',
    reason:
      'Minted by issue #3268 for a product URL key write, or a product joining a sales channel, that ' +
      'waited its 5 s for a channel, product or key lock another such write holds. The noun is a ' +
      'product URL key, a `catalog` row; the one raise site is the product key writer.',
  },
  CATEGORY_NOT_FOUND: {
    to: 'catalog',
    reason:
      'Minted by feature 214 (`contracts/admin-api.md` §3a) for a former-spelling route naming no ' +
      'live category, apart from the row it addresses (`NOT_FOUND`). The noun is the category.',
  },
  CATEGORY_URL_KEY_SHADOWS_REDIRECT: {
    to: 'catalog',
    reason:
      'Minted by feature 214 (ruling OQ-4a, research R-19) for an admin category save whose new key ' +
      'gives the category an address where an enabled URL redirects rule starts, not confirmed in ' +
      '`confirmRedirectShadows`. The noun is a category URL key, a `catalog` row; the one raise site ' +
      'is the category admin service.',
  },
  // `specs/219-erp-stock-sync/` — the full stock synchronisation an ERP pushes.
  STOCK_SYNC_NOT_FOUND: {
    to: 'inventory',
    reason:
      'Minted by `specs/219-erp-stock-sync/` for a stock synchronisation id no session holds (404). ' +
      'The noun is the stock synchronisation, which `inventory` owns and raises.',
  },
  STOCK_MODE_CHANGED: {
    to: 'inventory',
    reason:
      'Minted by issue #3558 for a quantity or a split written by a caller who saw the product count ' +
      'its stock another way (409, `details.stockMode`). The noun is the stock, which `inventory` owns and raises.',
  },
  STOCK_VARIANTS_CHANGED: {
    to: 'inventory',
    reason:
      'Minted by issue #3558 for a split of the stock among variants that are no longer the ones the ' +
      'product has (409). The noun is the stock being split, which `inventory` owns and raises.',
  },
  STOCK_SYNC_NOT_OPEN: {
    to: 'inventory',
    reason:
      'Minted by `specs/219-erp-stock-sync/` for a batch or a completion sent to a session that is ' +
      'completed, superseded or expired (409, `details.status`). The noun is the stock ' +
      'synchronisation, which `inventory` owns and raises.',
  },
  STOCK_SYNC_INCOMPLETE: {
    to: 'inventory',
    reason:
      'Minted by `specs/219-erp-stock-sync/` for a completion whose staged batches are not exactly ' +
      '`1..batchCount` (409); the session stays open. The noun is the stock synchronisation, which ' +
      '`inventory` owns and raises.',
  },
  STOCK_SYNC_EMPTY: {
    to: 'inventory',
    reason:
      'Minted by `specs/219-erp-stock-sync/` for a completion that recognised no product, which ' +
      'would set the whole warehouse to 0 (422); the session stays open. The noun is the stock ' +
      'synchronisation, which `inventory` owns and raises.',
  },
  STOCK_SYNC_DUPLICATE_SKU: {
    to: 'inventory',
    reason:
      'Minted by `specs/219-erp-stock-sync/` for a SKU sent twice in one synchronisation (422, ' +
      '`details.skus`). The noun is the stock synchronisation, which `inventory` owns and raises.',
  },
  STOCK_SYNC_SNAPSHOT_INVALID: {
    to: 'inventory',
    reason:
      'Minted by `specs/219-erp-stock-sync/` for a `snapshotAt` in the future or not later than the ' +
      'last completed synchronisation of the warehouse (422). The noun is the stock ' +
      'synchronisation, which `inventory` owns and raises.',
  },
  PRODUCT_REVIEW_NOT_FOUND: {
    to: 'product_reviews',
    reason:
      'Minted with the `product_reviews` module (`specs/215-product-reviews/`, contracts/storefront-api.md ' +
      '§3, PR B2), which did not exist when the prefix chain was deleted: no review of the caller\'s with this id; another customer\'s review answers the same.',
  },
  PRODUCT_REVIEW_ALREADY_EXISTS: {
    to: 'product_reviews',
    reason:
      'Minted with the `product_reviews` module (`specs/215-product-reviews/`, contracts/storefront-api.md ' +
      '§3, PR B2), which did not exist when the prefix chain was deleted: the caller has already reviewed the product, on any channel (FR-014).',
  },
  PRODUCT_REVIEW_PURCHASE_REQUIRED: {
    to: 'product_reviews',
    reason:
      'Minted with the `product_reviews` module (`specs/215-product-reviews/`, contracts/storefront-api.md ' +
      '§3, PR B2), which did not exist when the prefix chain was deleted: a channel that collects reviews from verified buyers only, and no qualifying order (FR-012).',
  },
  PRODUCT_REVIEW_RATE_LIMITED: {
    to: 'product_reviews',
    reason:
      'Minted with the `product_reviews` module (`specs/215-product-reviews/`, contracts/storefront-api.md ' +
      '§3, PR B2), which did not exist when the prefix chain was deleted: the 31st author write of an account within 24 hours (FR-016).',
  },
  PRODUCT_REVIEWS_NOT_OFFERED: {
    to: 'product_reviews',
    reason:
      'Minted with the `product_reviews` module (`specs/215-product-reviews/`, contracts/storefront-api.md ' +
      '§3, PR B2), which did not exist when the prefix chain was deleted: a write on a sales channel that does not collect reviews (FR-003).',
  },
  PRODUCT_REVIEW_ON_BEHALF_REFUSED: {
    to: 'product_reviews',
    reason:
      'Minted with the `product_reviews` module (`specs/215-product-reviews/`, contracts/storefront-api.md ' +
      '§3, PR B2), which did not exist when the prefix chain was deleted: a review write from a session an administrator opened on the customer\'s behalf (FR-010a).',
  },
  PRODUCT_REVIEW_OWN_REVIEW: {
    to: 'product_reviews',
    reason:
      'Minted with the `product_reviews` module (`specs/215-product-reviews/`, contracts/storefront-api.md ' +
      '§2, PR C), which did not exist when the prefix chain was deleted: the author of a review reporting it as abusive (User Story 5).',
  },
  PRODUCT_REVIEW_INVALID_TRANSITION: {
    to: 'product_reviews',
    reason:
      'Minted with the `product_reviews` module (`specs/215-product-reviews/`, contracts/admin-api.md, ' +
      'PR B3a), which did not exist when the prefix chain was deleted: an operator rejecting a review that is already rejected.',
  },
  PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED: {
    to: 'product_reviews',
    reason:
      'Minted with the `product_reviews` module (`specs/215-product-reviews/`, contracts/admin-api.md, ' +
      'PR B3a), which did not exist when the prefix chain was deleted: a rejection for the reason `other` without an internal note (FR-021).',
  },
  PRODUCT_REVIEW_REQUESTS_NOT_OFFERED: {
    to: 'product_reviews',
    reason:
      'Minted with the `product_reviews` module (`specs/215-product-reviews/`, contracts/storefront-api.md ' +
      '§2, PR E), which did not exist when the prefix chain was deleted: a consent to review requests on a channel that sends none.',
  },
  PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY: {
    to: 'product_reviews',
    reason:
      'Minted with the `product_reviews` module (`specs/215-product-reviews/`, contracts/import-csv.md, ' +
      'PR D), which did not exist when the prefix chain was deleted: an import by an administrator limited to some organisations.',
  },
  ORGANIZATION_TAX_ID_INVALID: {
    to: 'organizations',
    reason:
      'Minted by issue #3292 for a new or changed Polish tax ID whose last digit does not match the ' +
      'other nine (registration, an operator\'s create, Convert to company, Change tax ID). The raise ' +
      'site is `organizations`\' write service; the noun is the Organization\'s tax ID.',
  },
  ORDER_BILLING_TAX_ID_INVALID: {
    to: 'orders',
    reason:
      'Minted by issue #3292 for a Polish billing tax ID typed at checkout whose last digit does not ' +
      'match the other nine. The raise site is `orders`\' placement; the noun is the order\'s billing data.',
  },
  QUOTE_PAYER_NOT_USABLE: {
    to: 'quote_requests',
    reason:
      'Minted by issue #3309 for an order placed from a quote that names another payer than the quote, or ' +
      'whose quote names a payer that cannot pay now. The noun is the quote\'s payer, as ' +
      '`QUOTE_VALIDITY_ENDED` is the quote\'s validity; the raise site is `orders`\' placement.',
  },
  RELATED_PAYER_TAX_ID_INVALID: {
    to: 'related_payers',
    reason:
      'Minted by issue #3292 for a payer request or an invitation naming a Polish tax ID whose last digit ' +
      'does not match the other nine. Raised by `related_payers`\' request service from what was sent ' +
      'alone, before the daily limit and the tax-ID lookup. `ORGANIZATION_TAX_ID_INVALID` is not reused: ' +
      'no Organization is written, and that code is `organizations`\' own.',
  },
};

/**
 * **Where D-121 puts a code the frozen chain routed elsewhere** — the re-homing
 * ledger of D-129's remaining sweep (`d129-sweep.md` §3.3, scheduled by D-185.3
 * and settled by D-186 in `specs/080-f4-real-scope/rulings.md`).
 *
 * **What it is for.** The sweep's whole job is to move routing answers; the two
 * harnesses exist to prove routing answers do not move. Spiked on this tree over
 * `ksef`'s seven codes, both refuse it — 7 `rerouted` from the equality harness,
 * 7 `undeclared` plus an `EmptyMigrationScopeError` from the progress harness,
 * because seventeen of the twenty receiving modules are ones the capture routes
 * nothing to. The harnesses are not wrong; they are being asked a question they
 * were built to answer *no* to. This is the answer: a per-code record of every
 * **deliberate** re-home. A move that is here is expected; a move that is not is
 * still `rerouted`, in the same words.
 *
 * **Neither of the two obvious alternatives was available** (§3.2). Re-freezing
 * the capture after each merge request makes all three reds disappear and proves
 * nothing about any of the 79 moves. Deleting the harnesses withdraws the
 * protection from the 210 codes that are outside this sweep entirely.
 *
 * **Why per code and not per module.** 52 of the 79 moves are invisible to every
 * other instrument, being ledgered in `UNTRANSLATED_ERROR_CODES` on both sides of
 * the move: `check:error-translations` sees a ledgered code leave one comment
 * group and join another, and its ratchet is on membership rather than on
 * grouping. For those 52 this ledger is the only thing watching (§3.5).
 *
 * **Why it starts empty, and what that does not switch off.** MR 1 of the sweep
 * is the instrument and moves no code (§5.2), so on the merge request that
 * introduces it there is nothing to record. The plan's own table asks MR 1 for
 * all 79 rows; that is measurably not available, and the measurement is in this
 * ledger's own test — an entry is a claim that the move **has been made**, so 79
 * rows over unmoved manifests is 79 `rerouted` differences and a red tree until
 * the last of them lands. Spiked over `ksef`'s seven on this tree: entries
 * without the manifest change give 7 `rerouted` and 7 `undeclared-destination`;
 * with it, 0 and 0. An entry is therefore written by the merge request that moves
 * its code, which is also the merge request whose reviewer can disagree with the
 * `reason`.
 *
 * An empty ledger is a legal state and it is handled **before** anything is
 * derived from it, never by an exclusion computed over it (issue #215's shape,
 * met once already in !1158): `intendedRouting` refuses an empty **capture** and
 * accepts empty ledgers, so with no entries the reference side is byte-identical
 * to what it was, and every floor the two harnesses carry bites exactly as it
 * did.
 *
 * **Retiring it.** It does not drain. It describes a difference from a frozen
 * capture, so it is as permanent as the capture is: it stops growing when the
 * sweep completes, and the pair is then one artefact saying *here is where every
 * code was, and here is every place one deliberately moved, with why*.
 *
 * **Writing an entry.** One per code, keyed by the code:
 *
 * - `from` — the module the frozen capture routes it to. Not a guess: an entry
 *   whose `from` the capture contradicts is a `wrong-origin` fault.
 * - `to` — the module that declares it after the move. Checked against the
 *   resolved manifest set, so an entry cannot describe a move nobody made.
 * - `tier` — which of D-121's three tiers decided it. T1 the noun, T2 the sole
 *   thrower where the code names a mechanism, T3 platform by declaration.
 * - `reason` — the sentence a reviewer can disagree with. The diff of a move is
 *   two manifest lines; this is the only part of it that carries an argument.
 *   Required by D-121 T3 for the platform block and applied here to T1 and T2 as
 *   well, because it is what makes the sweep reviewable at all.
 *
 * `specs/090-module-owned-error-codes/d129-sweep.md` Appendix A holds the tier and
 * the destination decided for each of the 100 codes; it is the design, and an
 * entry here is the claim that the move is done.
 */
export const REHOMED_ERROR_CODES: RehomedErrorCodes = {
  // ---- Tier A, MR 2 of the sweep: `ksef` (7) and `pim_ergonode` (13). Twenty
  // codes with no sentence in either language anywhere in the tree, so nothing
  // operator-visible moves with them; each was already on
  // `UNTRANSLATED_ERROR_CODES` under `_i18n` and is now on it under its own
  // module's group. Both modules already shipped an i18n bundle, and neither
  // bundle gains a key. `pim_ergonode`'s thirteen entries left with the module
  // (feature 134, T055), which took the codes to the paid repository as its own,
  // and `ksef`'s seven left the same way (T069); the frozen capture records both
  // departures where the codes used to be.
  // ---- Tier A, MR 3 of the sweep: the rest of the sentence-free block —
  // `prompt_actions` (6), `custom_fields` (5), `customers` (2),
  // `shopping_lists` (2), `price_lists` (1), `transactional_emails` (1).
  // Seventeen codes with no sentence in either language anywhere in the tree,
  // so nothing operator-visible moves with them; each was on
  // `UNTRANSLATED_ERROR_CODES` under `_i18n`. Fifteen are on it under their own
  // module's group now; the two `SHOPPING_LIST_*` codes leave the ledger
  // instead, because that module had to create a bundle anyway and §5.4's
  // recommended answer — write the sentence rather than ship `{}` — was taken.
  ASSISTANT_DISABLED: {
    from: '_i18n',
    to: 'prompt_actions',
    tier: 'T1',
    reason:
      'The noun is the prompt assistant, the LLM capability `prompt_actions` configures, ' +
      'gates and calls. It is not the module switch: this refuses a submission while the ' +
      'module is present and on and its own `assistant_enabled` kill switch is off, which is ' +
      'a state only this module has.',
  },
  ASSISTANT_NOT_CONFIGURED: {
    from: '_i18n',
    to: 'prompt_actions',
    tier: 'T1',
    reason:
      'Same noun and same owner as `ASSISTANT_DISABLED`, one condition along: the assistant ' +
      'is enabled but its provider, model or API key is missing. Both are decided in this ' +
      "module's `LlmProviderFactory` and nowhere else.",
  },
  PROMPT_PERMISSION_REVOKED: {
    from: '_i18n',
    to: 'prompt_actions',
    tier: 'T1',
    reason:
      'The noun is a prompt action plan whose step lost the permission it was planned under. ' +
      'The permission belongs to whichever module the step targets, but the refusal is about ' +
      'the plan — a `PromptActionRequest` this module owns — being abandoned mid-execution, ' +
      'which is why it is not `FORBIDDEN`.',
  },
  PROMPT_PLAN_EXPIRED: {
    from: '_i18n',
    to: 'prompt_actions',
    tier: 'T1',
    reason:
      'The noun is the plan again, and the expiry is this module\'s own lazy deadline on it: ' +
      'no sweeper, checked exactly at confirm. Nothing outside `prompt_actions` knows a plan ' +
      'has a lifetime.',
  },
  PROMPT_REQUEST_INVALID_STATE: {
    from: '_i18n',
    to: 'prompt_actions',
    tier: 'T1',
    reason:
      'The noun is the prompt action request and the refusal is its state machine — clarify, ' +
      'confirm and cancel each admit one status and answer this for the rest. The machine is ' +
      "this module's entity and this module's alone, which is what makes it not " +
      '`INVALID_TRANSITION` (the platform code D-122 keeps for a contested noun).',
  },
  PROMPT_REQUEST_IN_FLIGHT: {
    from: '_i18n',
    to: 'prompt_actions',
    tier: 'T1',
    reason:
      'Same noun: one in-flight request per operator, counted over this module\'s own rows. ' +
      'It is a 429 and is still not `RATE_LIMITED` — that code is a platform declaration ' +
      '(`GENERIC_ERROR_CODES`) about request volume, this one is a concurrency invariant of ' +
      'one entity.',
  },
  CUSTOM_FIELD_DEFINITION_INVALID: {
    from: '_i18n',
    to: 'custom_fields',
    tier: 'T1',
    reason:
      'The noun is a custom-field definition, an entity `custom_fields` owns outright. It ' +
      'refuses a definition change the registry does not admit — a locked value type, an ' +
      'option still in use — and every one of those rules lives in this module.',
  },
  CUSTOM_FIELD_HOST_MANAGED: {
    from: '_i18n',
    to: 'custom_fields',
    tier: 'T1',
    reason:
      'The noun is the definition again, and the refusal is entity-agnostic by construction: ' +
      'the generic route checks only that the entity type carries a `managedBy` marker, never ' +
      'which module it names. So it is a rule of this registry and not of the host module the ' +
      'message happens to mention.',
  },
  CUSTOM_FIELD_KEY_CONFLICT: {
    from: '_i18n',
    to: 'custom_fields',
    tier: 'T1',
    reason:
      'The noun is a custom-field key, and its uniqueness within an entity type is an ' +
      "invariant of this module's own table.",
  },
  CUSTOM_FIELD_NOT_FOUND: {
    from: '_i18n',
    to: 'custom_fields',
    tier: 'T1',
    reason:
      'The absence of a definition this module owns, raised from its own admin routes.',
  },
  CUSTOM_FIELD_VALUE_INVALID: {
    from: '_i18n',
    to: 'custom_fields',
    tier: 'T1',
    reason:
      'The word in the code is not what decides the owner, and here they happen to agree ' +
      'while the raise sites do not. Five modules raise it — `catalog`, `customers`, ' +
      '`orders`, `organizations`, `quote_requests` — and not one decides it: each hands its ' +
      "host row's values to this module's validation seam and re-answers the failures it gets " +
      'back. The judgement, the rules and the definitions the rules come from are all here ' +
      '(D-121 T1; `d129-sweep.md` §2.3 flags it by name).',
  },
  REGISTRATION_REQUIRES_ORGANIZATION: {
    from: '_i18n',
    to: 'customers',
    tier: 'T2',
    reason:
      'T1 does not decide it: the code names a registration and an Organization, and ' +
      '`organizations` owns the second noun. T2 does. The code names a mechanism — the ' +
      "storefront's standalone self-registration path — which this module implements in " +
      '`customer-registration-service.ts` and is the only thing in the tree that raises. What ' +
      "it refuses is this module's own setting being off, not a judgement `organizations` " +
      'makes.',
  },
  SHOPPING_LIST_CANNOT_DELETE_DEFAULT: {
    from: '_i18n',
    to: 'shopping_lists',
    tier: 'T1',
    reason:
      "The noun is a shopping list, this module's own entity, and the refusal is an invariant " +
      "of it: the default list is the customer's permanent anchor, so it can be emptied but " +
      'never deleted. It arrives with a sentence in both languages rather than a ledger entry ' +
      "— §5.4's recommended answer for a module that has to create a bundle anyway.",
  },
  SHOPPING_LIST_CANNOT_DELETE_LAST: {
    from: '_i18n',
    to: 'shopping_lists',
    tier: 'T1',
    reason:
      'Same noun and same owner: an account always keeps at least one list. Also written ' +
      'rather than ledgered.',
  },
  PRICE_LIST_NOT_FOUND: {
    from: '_i18n',
    to: 'price_lists',
    tier: 'T1',
    reason:
      "The noun is a price list, which `price_lists` owns; `pim_ergonode` raises it from its " +
      'mapping service after this module\'s read port answers 404, which makes it the caller ' +
      'and not the owner. The cleanest disagreement in the sweep between D-121 and the ' +
      'sole-raiser count (`d129-sweep.md` §2.2), and the reason MR 2 left it behind while ' +
      "moving thirteen of `pim_ergonode`'s own codes.",
  },
  TRANSACTIONAL_EMAIL_NOT_DEACTIVATABLE: {
    from: '_i18n',
    to: 'transactional_emails',
    tier: 'T1',
    reason:
      'The word `NOT_DEACTIVATABLE` reads like the module lifecycle and is not: the noun is ' +
      'one transactional email that the registry marks always-on, not a module an operator ' +
      "may not switch off — that is the platform's `MODULE_NOT_DEACTIVATABLE`, which stays. " +
      'The per-email control exists precisely because this module\'s own activation is ' +
      "`nonDeactivatable` (issue #89), and the registry it is read from is this module's.",
  },
  // ---- Tier B, MR 4 of the sweep: twenty codes into the six receivers that
  // already ship an i18n bundle — `catalog` (6), `customer_accounts` (7),
  // `orders` (3), `mfa` (2), `newsletter` (1), `promotions` (1). This is the
  // first batch that **deletes** from `_i18n`'s bundle: eight of the twenty
  // carried a placeholder there, the code rewritten twice, which D-186 §2
  // refuses to carry into a module's own bundle. Four were rewritten as prose
  // in the receiver's bundle (`d129-sweep.md` §5.4, which keeps that option
  // open and is not a re-opening of the ruling) and four were deleted and
  // ledgered in `UNTRANSLATED_ERROR_CODES`, every one of those four being a
  // code nothing in the tree raises.
  BULK_TOO_LARGE: {
    from: '_i18n',
    to: 'catalog',
    tier: 'T2',
    reason:
      'T1 does not decide it: "bulk" names no entity, so there is no noun to own. T2 does. ' +
      'The code names a mechanism — the 200-product ceiling on ' +
      '`POST /admin/catalog/products/bulk-update` — which `catalog` implements in ' +
      '`catalog-bulk-update.service.ts` and is the only thing in the tree that raises. Its ' +
      '`details` carry `{ maxBatchSize, recommendedSplitInto }` and no `code`, so the ' +
      'sentence it still owes belongs at the base key.',
  },
  PACKAGING_UNIT_NAME_CONFLICT: {
    from: '_i18n',
    to: 'catalog',
    tier: 'T1',
    reason:
      'The noun is a packaging unit, a row on a Product that `catalog` owns outright, and ' +
      'the uniqueness it refuses — one name per product — is an invariant of that table.',
  },
  PACKAGING_UNIT_NOT_FOUND: {
    from: '_i18n',
    to: 'catalog',
    tier: 'T1',
    reason:
      'Same noun and same owner, and this is the one of the three where the raise sites ' +
      'disagree with the answer: `carts` raises it too, from `cart-service.ts`, resolving ' +
      "the unit a line is being added in before it can price it. That is the caller reading " +
      "`catalog`'s row and renaming its absence, which D-95.2 already ruled is not " +
      'ownership.',
  },
  PACKAGING_UNIT_NOT_SUPPORTED_FOR_TYPE: {
    from: '_i18n',
    to: 'catalog',
    tier: 'T1',
    reason:
      'The noun is the packaging unit again, and the rule it refuses is about the product ' +
      "type it would hang from — virtual, bundle and grouped products take none. Both " +
      'halves of that judgement are `catalog`\'s.',
  },
  SELECTION_TOO_LARGE: {
    from: '_i18n',
    to: 'catalog',
    tier: 'T2',
    reason:
      '`BULK_TOO_LARGE`\'s twin one tier down the same reasoning: "selection" is nobody\'s ' +
      'entity, and the mechanism is the 10 000-match ceiling on ' +
      '`POST /admin/catalog/products/resolve-ids`, implemented and raised only in ' +
      "`catalog-admin.service.ts`. Kept with its sibling for the same reason a family is " +
      'kept whole: an operator meeting one of the two ceilings should not find the other ' +
      'answered by a different module.',
  },
  SYSTEM_ATTRIBUTE_SET_IMMUTABLE: {
    from: '_i18n',
    to: 'catalog',
    tier: 'T1',
    reason:
      "The noun is an Attribute Set, this module's own entity, and the refusal is the " +
      'system set\'s two invariants — its `code` is a stable integration key and cannot be ' +
      'changed, and the set itself cannot be deleted. It is the one code in this batch\'s ' +
      '`catalog` six that carried a placeholder (`"System Attribute Set Immutable."`), and ' +
      'it arrives with real prose in both languages instead: the meaning is plain at both ' +
      'raise sites and the reader is an operator on the Attribute Sets screen, so §5.4\'s ' +
      'available option was taken and the code leaves the untranslated ledger rather than ' +
      'joining it under a new owner.',
  },
  ACCOUNT_BLOCKED: {
    from: '_i18n',
    to: 'customer_accounts',
    tier: 'T1',
    reason:
      'The noun is the account, and the refusal is a `CustomerAccount` status column this ' +
      "module owns, checked in its own `customer-auth-service.ts` at sign-in. Nothing " +
      'outside the module knows an account can be blocked.',
  },
  CANNOT_DEMOTE_LAST_ADMIN: {
    from: '_i18n',
    to: 'customer_accounts',
    tier: 'T1',
    reason:
      'It reads like `organizations` and is not: the invariant is counted over ' +
      'the holders of the organization\'s Administrator role, in this module\'s ' +
      '`customer_account.change_role` Command (it replaced `role-service.ts` in ' +
      '`specs/170-organization-roles/` WP-02b), the only thing in the tree that raises it. ' +
      '`organizations` owns the ' +
      'organization; this module owns its membership. It carried a placeholder and arrives ' +
      'with prose instead (§5.4): the reader is an organization administrator managing ' +
      'their own company\'s users and the refusal has one remedy to offer.',
  },
  CANNOT_REMOVE_LAST_ADMIN: {
    from: '_i18n',
    to: 'customer_accounts',
    tier: 'T1',
    reason:
      'Same noun, same service and the same invariant read as a removal rather than a ' +
      'demotion. Also written rather than ledgered.',
  },
  CUSTOMER_ALREADY_DELETED: {
    from: '_i18n',
    to: 'customer_accounts',
    tier: 'T1',
    reason:
      'D-186 §1 settles the noun: `customer_accounts` owns the customer **record** and ' +
      '`customers` owns `CustomerAddress`. This is the record\'s soft-delete state. It is ' +
      'also one of the two codes in this batch that the *other* module raises — ' +
      '`customers`\' `customer-deletion-service.ts` throws it, and so does this module\'s ' +
      '`customer-account-lifecycle-ports.ts` — which is D-95.2\'s shape and is accepted in ' +
      'terms by the ruling: the owner of a noun is not required to be the module that ' +
      'throws about it.',
  },
  CUSTOMER_NOT_DELETED: {
    from: '_i18n',
    to: 'customer_accounts',
    tier: 'T1',
    reason:
      'The same record state read the other way round, raised only here, from ' +
      '`customer-account-lifecycle-ports.ts`: a restore refused because there is nothing ' +
      'to restore.',
  },
  CUSTOMER_NOT_FOUND: {
    from: '_i18n',
    to: 'customer_accounts',
    tier: 'T1',
    reason:
      'The second of the two codes the sibling module raises more often than the owner ' +
      'does: four of the six raise sites are in `customers` (`routes.self.ts`, ' +
      '`customer-deletion-service.ts`, `customer-moderation-service.ts`, ' +
      '`customer-org-assignment-service.ts`) and two are here. In every one of the four, ' +
      '`customers` is resolving a `CustomerAccount` before doing its own work — the caller ' +
      'reporting the absence of the owner\'s row. D-186 §1 puts the record here and ' +
      'accepts that consequence deliberately.',
  },
  CUSTOMER_RESTORE_WINDOW_ELAPSED: {
    from: '_i18n',
    to: 'customer_accounts',
    tier: 'T1',
    reason:
      'The noun is the record again and the window is a property of it: after the retention ' +
      'period the row is anonymized and there is nothing left to restore. Raised in this ' +
      'module\'s `customer-account-lifecycle-ports.ts` and, since issue #800, by ' +
      '`customers`\' `customer-deletion-service.ts` once the window has elapsed but before ' +
      'the sweep reached the row: D-95.2\'s caller shape, as for `CUSTOMER_ALREADY_DELETED`.',
  },
  CURRENCY_MISMATCH: {
    from: '_i18n',
    to: 'orders',
    tier: 'T2',
    reason:
      'T1 does not decide it and the sweep marks it a judgement: the noun is a currency, ' +
      'which `currencies` owns, and the condition is detected by `credit_limits`. But ' +
      '`credit_limits` does not raise it — its reserve port returns ' +
      "`{ ok: false, code: 'CURRENCY_MISMATCH' }` as a typed result, a `readonly code` " +
      'claim rather than a throw — and `orders` is what turns that into a 422 inside the ' +
      'placement transaction, so that a refusal rolls the Order row back. The mechanism the ' +
      'code names is the currency agreement between an order and the credit limit paying ' +
      'for it, and that agreement exists nowhere else. It carried a placeholder and arrives ' +
      'with prose (§5.4): the reader is a buyer stopped at checkout with one remedy to ' +
      'offer.',
  },
  IDEMPOTENCY_KEY_REQUIRED: {
    from: '_i18n',
    to: 'orders',
    tier: 'T2',
    reason:
      'T1 does not decide it: an idempotency key is nobody\'s entity. T2 does. The code ' +
      'names a mechanism — the `Idempotency-Key` header contract on the external order ' +
      'intake — which `orders` implements in `order-api-intake-service.ts` and alone ' +
      'raises. Its reader is a machine posting orders over the API, which is why it stays ' +
      'an `UNTRANSLATED_ERROR_CODES` entry rather than gaining a sentence with the move.',
  },
  IDEMPOTENCY_KEY_REUSED: {
    from: '_i18n',
    to: 'orders',
    tier: 'T2',
    reason:
      'Same mechanism and same service, one step further in: the key was seen before with a ' +
      'different payload hash, which is the intake\'s own stored state. Kept with its ' +
      'sibling.',
  },
  TWO_FACTOR_REQUIRED: {
    from: '_i18n',
    to: 'mfa',
    tier: 'T1',
    reason:
      "The noun is the second factor, which is this module's entire subject; it reached the " +
      'platform block only because it does not carry the `MFA_` prefix the deleted chain ' +
      'keyed on, and `mfa`\'s own manifest has recorded it as the code a reader would look ' +
      'for there and not find since Phase 3. **Nothing in the tree raises it**, so its ' +
      'placeholder is deleted and not rewritten: with no raise site, a sentence could only ' +
      'be invented from the code\'s name, which is the placeholder again in longer words. ' +
      'It joins `UNTRANSLATED_ERROR_CODES` under `mfa`.',
  },
  TWO_FACTOR_REQUIRED_BY_ROLE: {
    from: '_i18n',
    to: 'mfa',
    tier: 'T1',
    reason:
      'Same subject, and `_BY_ROLE` names `MfaOrganizationPolicy` — the per-role enforcement ' +
      'this module owns outright. Also unraised, also deleted rather than rewritten, also ' +
      'ledgered under `mfa`.',
  },
  ALREADY_SUBSCRIBED: {
    from: '_i18n',
    to: 'newsletter',
    tier: 'T1',
    reason:
      'The noun is a subscription, and `NewsletterSubscriber` with its double opt-in — which ' +
      'is what decides when a second sign-up is a duplicate rather than a re-confirmation — ' +
      'is this module\'s entity. The sweep calls the attribution weak and it is: nothing ' +
      'raises the code, and the one competing claim in the tree is a doc comment in ' +
      "`inventory`'s `availability-notification-service.ts` promising a 409 for a duplicate " +
      'restock subscribe, which that method does not issue — it returns the existing row. So ' +
      'the competing claim is a refusal nobody implemented. Unraised, so the placeholder is ' +
      'deleted rather than rewritten and the code joins `UNTRANSLATED_ERROR_CODES` under ' +
      '`newsletter`.',
  },
  PROMOTION_INVALID: {
    from: '_i18n',
    to: 'promotions',
    tier: 'T1',
    reason:
      'The noun is a promotion, which this module owns along with its rules and its Rule ' +
      'Builder. Nothing raises it: `carts` answers every coupon refusal it makes with ' +
      '`CART_COUPON_REJECTED` and a `details.code` from `couponDropReasonSchema`, and its ' +
      'manifest already records this code as one that reads like the coupon path and is not ' +
      'part of it. Unraised, so the placeholder is deleted rather than rewritten and the ' +
      'code joins `UNTRANSLATED_ERROR_CODES` under `promotions`.',
  },
  // ---- Tier B, MR 5 of the sweep: the four receivers that had to **create** an
  // i18n bundle — `credit_limits` (5), `api_keys` (3), `addresses` (2) and
  // `webhooks` (1). Nine of the eleven carried a placeholder in `_i18n`'s
  // bundle; D-186 §2 deletes those rather than carrying them, and §5.4 keeps
  // writing the prose available. Six were written and three were not, and every
  // one of the three says below which of the two grounds put it there: no raise
  // site at all, or a raise whose reader is a program and whose message names
  // something a fixed sentence would take away.
  ACTIVE_RESERVATIONS_EXIST: {
    from: '_i18n',
    to: 'credit_limits',
    tier: 'T1',
    reason:
      'The noun is a reservation against a credit limit, and `credit_limit_reservations` is ' +
      "this module's own table — the only `*Reservation` entity in the tree. The sweep calls " +
      'the attribution weak because nothing raises the code; that is also why the placeholder ' +
      'is deleted rather than rewritten and the code joins `UNTRANSLATED_ERROR_CODES` under ' +
      '`credit_limits`. With no raise site there is no refusal to describe.',
  },
  ADJUSTMENT_BELOW_ACTIVE: {
    from: '_i18n',
    to: 'credit_limits',
    tier: 'T1',
    reason:
      'The noun is the credit-limit adjustment, and both halves of the refusal — the granted ' +
      'amount and the sum of active reservations — are this module\'s rows. Its one raise is ' +
      "in this module's own routes. It carried a placeholder and arrives with prose (§5.4): " +
      'the reader is an operator lowering a limit on the Credit Limits screen, and the raise ' +
      'site states the refusal in full.',
  },
  CREDIT_LIMIT_ALREADY_GRANTED: {
    from: '_i18n',
    to: 'credit_limits',
    tier: 'T1',
    reason:
      'The noun is the credit limit itself, and the uniqueness it refuses — one limit per ' +
      "organization — is an invariant of this module's table. Raised only here. Placeholder " +
      'deleted, prose written: the reader is the operator who just pressed Grant, and the ' +
      'remedy is to adjust the existing limit instead.',
  },
  CREDIT_LIMIT_NOT_GRANTED: {
    from: '_i18n',
    to: 'credit_limits',
    tier: 'T1',
    reason:
      'Same noun, read rather than written. Six raise sites, five of them in this module and ' +
      'one in `orders`, which asks this module for the organization\'s limit before deciding ' +
      'whether a deferred-payment order can be placed — the caller reporting the absence of ' +
      "the owner's row, D-95.2's shape. Placeholder deleted, prose written: the sentence is " +
      'true of both readers, because the refusal is the same fact in each.',
  },
  LIMIT_INSUFFICIENT: {
    from: '_i18n',
    to: 'credit_limits',
    tier: 'T1',
    reason:
      'The noun is the credit limit, and the family it belongs with — `CREDIT_LIMIT_*`, ' +
      '`ADJUSTMENT_BELOW_ACTIVE`, `ACTIVE_RESERVATIONS_EXIST` — is this module\'s. `orders` ' +
      'is its only raiser because this module\'s reserve seam *returns* ' +
      "`{ ok: false, code: 'LIMIT_INSUFFICIENT' }` as a typed result rather than throwing: a " +
      '`readonly code` claim is not a raise. Placeholder deleted, prose written: the reader ' +
      'is a buyer stopped at checkout, and the two amounts the raise interpolates are already ' +
      'on the page — the checkout renders the available credit beside the order total.',
  },
  API_KEY_CHANNEL_MISMATCH: {
    from: '_i18n',
    to: 'api_keys',
    tier: 'T1',
    reason:
      'The noun is the API key and its distributor binding, both columns of this module\'s ' +
      'row, and homing it here keeps the `API_KEY_*` family in one bundle. It is the sweep\'s ' +
      'one code raised by the **platform** — the sales-channel resolver middleware — which ' +
      'D-186 §3 settles in favour of T1 as written, because the alternative is the thrower ' +
      'rule D-121 rejected by measurement. The coupling it creates is real and is the ' +
      'condition of the ruling: this merge request asserts the raise is unreachable while ' +
      '`api_keys` is absent, in ' +
      '`test/integration/_lifecycle/non-binding-degradation.integration.test.ts`. It had no ' +
      'sentence before the move and has none after; it stays on ' +
      '`UNTRANSLATED_ERROR_CODES`, under `api_keys`.',
  },
  API_KEY_NOT_BOUND: {
    from: '_i18n',
    to: 'api_keys',
    tier: 'T1',
    reason:
      'The noun is the API key\'s distributor binding. Three modules raise it — this one, ' +
      '`catalog` and `orders` — each gating its own external namespace with the identical ' +
      'sentence, which is what makes T2 inapplicable and T1 decisive: they are all asking ' +
      'the same question about somebody else\'s row. No sentence before the move and none ' +
      'after.',
  },
  API_KEY_OUT_OF_SCOPE: {
    from: '_i18n',
    to: 'api_keys',
    tier: 'T1',
    reason:
      'The noun is the API key\'s scope set, a column on this module\'s row, and this module ' +
      'raises it from its own authentication gate. It is the first code in the sweep ' +
      'ledgered **despite** a live raise site, on two grounds: its reader is an integration ' +
      'rather than a person, and the raise names the scope the key is missing — ' +
      '`API key lacks the required scope: <scope>.` — which a fixed sentence would replace ' +
      'with a vaguer one, because the envelope substitutes the message wholesale and this ' +
      'raise passes no `details` for a placeholder to be filled from. Writing the sentence ' +
      'would take information away from the only audience that meets it, so the placeholder ' +
      'is deleted and the code joins `UNTRANSLATED_ERROR_CODES` under `api_keys`. What ' +
      'would retire the entry is the raise passing its scope in `details`, at which point ' +
      'a sentence can name it.',
  },
  ADDRESS_IN_USE: {
    from: '_i18n',
    to: 'addresses',
    tier: 'T1',
    reason:
      'The noun is an address, which this module owns. Nothing in the tree raises it — T10 ' +
      'already ruled that ownership follows the noun rather than a raise site, so T1 runs ' +
      'before T3 here. Unraised is also why the placeholder is deleted rather than ' +
      'rewritten: with no raise site there is no refusal to describe, and the code joins ' +
      '`UNTRANSLATED_ERROR_CODES` under `addresses`.',
  },
  ADDRESS_NOT_OWNED: {
    from: '_i18n',
    to: 'addresses',
    tier: 'T1',
    reason:
      'The noun is an address and the refusal is about who owns it, which is this module\'s ' +
      'question about its own row. `orders` is the only raiser and reaches the row through ' +
      'this module\'s read port before placing an order, which makes it the caller and not ' +
      "the owner — D-95.2's `INVOICE_NOT_READY` shape. Placeholder deleted, prose written " +
      '(§5.4): the reader is a buyer at checkout and the refusal has one remedy to offer.',
  },
  WEBHOOK_DELIVERY_NOT_REPLAYABLE: {
    from: '_i18n',
    to: 'webhooks',
    tier: 'T1',
    reason:
      'The noun is a webhook delivery, this module\'s `webhook_deliveries` row, and the ' +
      'refusal is an invariant of that row\'s status — only `failed` and `dead_lettered` can ' +
      'be re-queued. Raised only here. Placeholder deleted, prose written (§5.4): the reader ' +
      'is an operator on the Webhooks screen, and the one thing the raise interpolates — the ' +
      'delivery\'s status — is on the row they pressed the button on.',
  },
  // ---- Tier C, MR 6 of the sweep: `admin_roles` (3). The first of the two
  // batches the sweep keeps unbatched because they carry prose somebody wrote,
  // and the module creates its i18n bundle in the same change. Noun and thrower
  // agree for all three — every raise site is in this module's
  // `services/admin-role-service.ts` — so the judgement here is not about the
  // destination but about what each sentence should say.
  ADMIN_ROLE_CODE_TAKEN: {
    from: '_i18n',
    to: 'admin_roles',
    tier: 'T1',
    reason:
      'The noun is an admin role and the refusal is of a second row under a code this ' +
      "module's `admin_roles` table already holds — a unique constraint of its own table, " +
      'raised from its own upsert. Placeholder deleted, prose written (§5.4): the reader is ' +
      'an operator saving a role on `/admin-roles`, and the remedy is one sentence long.',
  },
  ADMIN_ROLE_IN_USE: {
    from: '_i18n',
    to: 'admin_roles',
    tier: 'T1',
    reason:
      'The noun is an admin role and the refusal is of deleting one that assignees still ' +
      "hold. The sweep's only multi-token sentence: two raise sites, both passing a " +
      '`details.code` (`assigned`, `assigned_to_deleted`), so four of its six bundle keys ' +
      'are the sentences an operator actually reads and the base pair is unreachable. All ' +
      'six moved — carrying the base key rather than deleting it is measured and argued in ' +
      "this module's manifest, because P1 asks its question at `errors.<CODE>` and at no " +
      'other key.',
  },
  ADMIN_ROLE_PROTECTED: {
    from: '_i18n',
    to: 'admin_roles',
    tier: 'T1',
    reason:
      'Same noun and same owner: it refuses deleting a role another module seeded, and the ' +
      "protected set is this module's own `SYSTEM_ROLE_CODES` registry. Placeholder " +
      'deleted, prose written (§5.4) — with one repair first, since the raise interpolated ' +
      'the role code into its English message and passed no `details`, so a translated ' +
      'sentence would have rendered cleanly and lost it. The raise now carries ' +
      '`{ role: role.code }` and both sentences name it.',
  },
  // ---- Tier C, MR 7 of the sweep: `organizations` (8), the largest batch and
  // the last of Tier C. The module creates its i18n bundle in the same change.
  // Two of the eight are raised by a module that does not own them
  // (`ORG_OWNER_DEPLETION` by `customers`, `ORGANIZATION_SUSPENDED` by
  // `orders`), which is D-95.2's shape and D-186 §1's: the owner of a noun is
  // not required to be the module that throws about it. Two more are the
  // sweep's remaining always-tokened codes, so every sentence they had was
  // unreachable and the sub-keys an operator meets are written here for the
  // first time — D-190 is why the base pairs moved rather than being deleted.
  CANNOT_REVOKE_LAST_ADMIN_INVITE: {
    from: '_i18n',
    to: 'organizations',
    tier: 'T1',
    reason:
      "The noun is an organization invitation, this module's `organization_invitations` " +
      'row, and the invariant is this module\'s too: an organization may not be left with ' +
      'neither an active administrator nor a pending invitation for one. Raised once, in ' +
      "this module's `services/invitation-service.ts`. Placeholder deleted, prose written " +
      '(§5.4): the reader is an organization administrator revoking an invitation, and the ' +
      'remedy — send another one first — is one sentence long.',
  },
  EMAIL_ALREADY_IN_ORGANIZATION: {
    from: '_i18n',
    to: 'organizations',
    tier: 'T1',
    reason:
      'The noun is membership of an organization, which this module owns and invites into. ' +
      'Two raise sites, both in `services/invitation-service.ts` and both untokened — the ' +
      'address already belongs to a member, or a pending invitation for it already exists — ' +
      'so the one sentence written here has to cover both, and says so. Placeholder ' +
      'deleted, prose written (§5.4).',
  },
  EMAIL_BELONGS_TO_ANOTHER_ORGANIZATION: {
    from: '_i18n',
    to: 'organizations',
    tier: 'T1',
    reason:
      'The same noun one refusal over: the address is a member of a *different* ' +
      "organization, which only this module can know. Raised once, in this module's " +
      'invitation service. Placeholder deleted, prose written (§5.4) — the reader is the ' +
      'same organization administrator, and the two codes are deliberately different ' +
      'sentences because the remedy differs.',
  },
  ORGANIZATION_HAS_CHILDREN: {
    from: '_i18n',
    to: 'organizations',
    tier: 'T1',
    reason:
      'The noun is an organization and its sub-organizations, this module\'s own tree over ' +
      'the materialized `path` column; the refusal is backed by that table\'s ' +
      '`parent_id ON DELETE RESTRICT`. Raised once, from this module\'s admin delete route, ' +
      'and **always tokened** (`has_children`) — so the prose pair `_i18n` held rendered for ' +
      'nobody. The base pair moved under D-190 because P1 asks its question at ' +
      '`errors.<CODE>` and at no other key, and the `has_children` sentence an operator ' +
      'actually reads is written here for the first time.',
  },
  ORGANIZATION_SUSPENDED: {
    from: '_i18n',
    to: 'organizations',
    tier: 'T1',
    reason:
      "The noun is the organization's `status`, a column this module owns and moderates. " +
      '`orders` raises it once, at placement, which makes that module the caller and not ' +
      'the owner — D-95.2\'s shape for `INVOICE_NOT_READY` and D-186 §1\'s for `CUSTOMER_*`. ' +
      'Homing it with its thrower would put a sentence about an organization\'s lifecycle in ' +
      'a bundle that says nothing else about organizations. Placeholder deleted, prose ' +
      'written (§5.4): the reader is a buyer who cannot check out.',
  },
  ORGANIZATION_TAX_ID_EXISTS: {
    from: '_i18n',
    to: 'organizations',
    tier: 'T1',
    reason:
      "The noun is an organization's tax id — a unique constraint of this module's own " +
      'table, raised twice in `services/registration-service.ts` (the pre-check and the ' +
      'unique-violation catch behind it). Placeholder deleted, prose written (§5.4): the ' +
      'reader is a company registering an account, and the remedy is to sign in or ask the ' +
      'existing organization for an invitation.',
  },
  ORGANIZATION_TREE_INVALID: {
    from: '_i18n',
    to: 'organizations',
    tier: 'T1',
    reason:
      "The noun is the organization tree, this module's `path` mechanism and its two " +
      'invariants. Two raise sites, both in `services/organization-tree-service.ts` and ' +
      '**both tokened** (`cycle`, `max_depth_exceeded`), so its prose pair was unreachable ' +
      'as well; the base pair moved under D-190 and the two sub-keys are new. The depth ' +
      'raise also needed !1181\'s repair before its sentence could be written — it ' +
      'interpolated the bound into its English message and passed only the token, so a ' +
      'translated sentence would have rendered cleanly and lost the number. It now carries ' +
      '`maxDepth` beside the token, and never a second `code`.',
  },
  ORG_OWNER_DEPLETION: {
    from: '_i18n',
    to: 'organizations',
    tier: 'T1',
    reason:
      "The noun is an organization's administrator, and the invariant — an organization may " +
      'never be left with nobody able to manage it — is this module\'s, an organization ' +
      'being the unit of tenancy. All three raise sites are in `customers` (delete, block, ' +
      'unassign the last administrator), which makes that module the caller: the same ' +
      'reading D-186 §1 took for `CUSTOMER_NOT_FOUND`, homed with the owner of the record ' +
      'rather than with the service that throws about it. It had **no** sentence in either ' +
      'language and was on `UNTRANSLATED_ERROR_CODES`; one was written here (§5.4), which is ' +
      'the first time that ledger shrinks in this sweep.',
  },
};

/**
 * **Why a code stayed with the platform** — the closing gate of D-129's sweep
 * (D-186 §4, `d129-sweep.md` §6.3).
 *
 * **The problem this exists for.** The other two ledgers describe departures
 * from the frozen capture; this one describes what the capture *held*, and the
 * capture is the weakest possible evidence about it. `moduleIdForErrorCode`
 * ended in `return 'core'`, so reaching the platform block was the **default**,
 * achieved by writing nothing — a hundred codes arrived there and not one of
 * them was a decision anybody recorded. Phase 4 killed the default: a member of
 * `ERROR_CODES` that nobody declares is now a build failure naming the code. What
 * it did not kill is the habit, and the sixty-ninth code can still reach the
 * block by somebody typing one line into `_i18n`'s manifest.
 *
 * **Why an entry here and not a check.** The sweep measured the two obvious
 * scanners — *"the platform declares it and exactly one module raises it"* and
 * the family-split signal — and refused both (§6.1, §6.2): three findings and
 * four findings respectively, and every one of them correct as it stands. A
 * ledger that is 100% exceptions on the day it is written has met
 * `check:diacritic-folds`' own retiring condition before the check exists. D-186
 * accepts that argument **for the scanner and not for the gate**: what makes the
 * convention enforceable is that the block is 21 lines a reviewer reads in full,
 * and what makes a reviewer able to disagree with a line is the sentence beside
 * it.
 *
 * **What keeps it from being a hand-written list of 21** (D-100).
 * `findPlatformBlockFaults` never takes this key set as the answer. It is
 * compared against two things its author does not control: what `_i18n` declares
 * in the resolved manifest set, and `intendedRouting(capture, ledgers)` — the
 * frozen capture with both ledgers laid over it, which is the same reference
 * side the equality harness is measured by. Both directions fail. A
 * twenty-second entry is `outside-the-block` unless the capture or a ledger
 * genuinely puts the code with the platform; a code the block holds and this
 * ledger does not is `unannotated`, named in the words the gate's message gives.
 *
 * **Writing an entry.** One per code, keyed by the code:
 *
 * - `tier` — always `T3`, and a field rather than a constant because the fault
 *   it makes reachable is the interesting one: an entry written `T1` or `T2` is
 *   an author who decided the code belongs to a module and filed it here anyway.
 * - `reason` — why **no module owns the noun**. That is the only question T3
 *   answers, and it is not the same as *"the platform throws it"*: D-121
 *   rejected the thrower rule by measurement, and four of the entries below name
 *   a code exactly one module raises.
 *
 * The four grounds the twenty-one divide into are the four D-186 §4's
 * measurement names — the platform's own `MODULE_*` vocabulary (7), the
 * envelope's generic vocabulary (6), a noun with two claimants or none under
 * D-122 (7, `INVALID_TRANSITION` among them), and one platform-wide mechanism
 * declared generic before this sweep began (`RATE_LIMITED`). §2.5 of
 * `d129-sweep.md` writes that first group as six; the block holds seven, and the
 * arithmetic of the section it is in (6 + 6 + 1 + 1 + 6 = 20) is what shows the
 * miscount rather than any recount here.
 */
export const PLATFORM_OWNED_ERROR_CODES: PlatformOwnedErrorCodes = {
  // ---- The platform's own `MODULE_*` vocabulary (7). The noun is a module, and
  // the platform is what installs, composes, gates and switches one. `settings`,
  // `audit_logs` and `carts` raise four of these seven and own none of them:
  // §2.2 lists all four as disagreements between D-121 and the sole raiser, on
  // the ground that the deleted chain reached them through a rule that **named**
  // them (`startsWith('MODULE_')`), which is a decision rather than the
  // fall-through the rest of the block arrived by.
  MODULE_ACTIVATION_PROTECTED: {
    tier: 'T3',
    reason:
      'The noun is a module activation Setting, whose read-only protection the lifecycle ' +
      'imposes on every module. `settings` is its only raiser and owns the settings store, ' +
      'not the rule: the rule is that an activation control may not be edited as an ' +
      'ordinary Setting, which is Principle XVII and the platform\'s.',
  },
  MODULE_DEPENDENCIES_ABSENT: {
    tier: 'T3',
    reason:
      "The noun is a module's declared dependency set, which the lifecycle orchestrator " +
      'reads off manifests and refuses an install or an activation against. Raised only ' +
      'from the platform, and no module can own a refusal about the composition it is ' +
      'part of.',
  },
  MODULE_DEPENDENTS_PRESENT: {
    tier: 'T3',
    reason:
      'The mirror of the code above, on the withdrawal side: the same dependency graph, ' +
      'read the other way, refusing to remove a module something else needs. Same owner ' +
      'for the same reason, and the pair belongs in one bundle.',
  },
  MODULE_DISABLED: {
    tier: 'T3',
    reason:
      'The one code every gated port in the platform answers with, so its sentence has to ' +
      'be generic and its module named by interpolation (issue #161). Thirty-two modules ' +
      'name it and `carts` is the only one the raise-site scan attributed it to; the gate ' +
      'that produces it is `di.providePort`, which is the platform\'s.',
  },
  MODULE_NOT_DEACTIVATABLE: {
    tier: 'T3',
    reason:
      "The noun is a module's own `activation.nonDeactivatable` declaration, which the " +
      'orchestrator enforces on both axes and with no `--force` (D-69). The declaration is ' +
      "each module's; the refusal is the platform's, and a module cannot own the sentence " +
      'that refuses its own withdrawal.',
  },
  MODULE_NOT_FOUND: {
    tier: 'T3',
    reason:
      'The noun is a module id the registry does not hold. `audit_logs` and `product_feeds` ' +
      'name it about modules that are not theirs, which is the caller reading rather than ' +
      'the owner deciding — the registry is the platform\'s.',
  },
  MODULE_SETTING_READ_ONLY: {
    tier: 'T3',
    reason:
      'The twin of `MODULE_ACTIVATION_PROTECTED` one layer out: a manifest-declared Setting ' +
      'a module owns is not editable through the generic settings surface. `settings` ' +
      'raises it and the rule it enforces is the manifest contract, which is the ' +
      "platform's.",
  },

  // ---- The envelope's generic vocabulary (6). Every one of these is the answer
  // a hundred raise sites in dozens of modules give to a condition that is about
  // the request rather than about a noun. A sentence for one of them has to be
  // generic by construction, and homing it anywhere would put one module's
  // bundle in the path of every other module's refusals.
  FORBIDDEN: {
    tier: 'T3',
    reason:
      'The platform\'s permission refusal, raised in seventeen modules and by the admin ' +
      'guard itself. Its sentence is deliberately generic and the specific cases are ' +
      'tokens on it (issue #65) — three are declared, and the transact gates in `orders`, ' +
      '`carts` and `quote_requests` all publish the same one, which is the argument ' +
      'against homing the code with any of them.',
  },
  INTERNAL: {
    tier: 'T3',
    reason:
      'The envelope\'s own answer to an unhandled failure, which is a fact about the ' +
      'request pipeline and not about any noun. Twenty modules name it; none of them can ' +
      'own the condition, because the condition is that nobody handled it.',
  },
  NOT_FOUND: {
    tier: 'T3',
    reason:
      'The unqualified absence, named in fifty modules plus the platform\'s 404 fallback. ' +
      'Every module that owns an entity also owns a specific `*_NOT_FOUND`; what is left ' +
      'here is the case where the noun is not known at the point of the refusal.',
  },
  AMOUNT_PRECISION_EXCEEDED: {
    tier: 'T3',
    reason:
      'A typed money amount with more than two decimal places (issue #417, owner ruling of ' +
      '2026-10-24), refused on every money field a person or an integration enters — delivery ' +
      'methods, payment methods, quote requests, returns, credit limits, promotions, orders and ' +
      'invoices. The noun is the request\'s amount, which no one module owns, and the raiser is ' +
      'the error envelope reading the Zod issue `money-input.ts` tags.',
  },
  UNIT_PRICE_PRECISION_EXCEEDED: {
    tier: 'T3',
    reason:
      'A typed unit price with more than four decimal places (owner ruling of 2026-10-25) — a ' +
      'quote\'s desired, agreed or proposed price. The noun is the request\'s unit price, which no ' +
      'one module owns, and the raiser is the error envelope reading the Zod issue `money-input.ts` tags.',
  },
  IMPERSONATION_NOT_PERMITTED: {
    tier: 'T3',
    reason:
      'A change only the account holder may make, refused in a session an administrator opened on ' +
      'a customer\'s behalf. The noun is that session, which no one module owns: `organizations` ' +
      'and `customers` raise it for the password and `mfa` for two-step verification, linked ' +
      'identities and an organization\'s two-step requirement — D-122\'s identical-claimants proof.',
  },
  ORDER_STATUSES_UNAVAILABLE: {
    tier: 'T3',
    reason:
      'The order statuses a method may name cannot be read (issue #3976). Two identical ' +
      'claimants — `payment_methods` and `delivery_methods` raise it about their own methods, ' +
      'and either may be installed without the other — and the noun, the shop\'s order ' +
      'statuses, is `orders`\', the module whose absence the code reports, so it cannot carry ' +
      'the sentence either. D-122\'s identical-claimants proof.',
  },
  LINE_QUANTITY_EXCEEDED: {
    tier: 'T3',
    reason:
      'A line quantity past `LINE_QUANTITY_MAX` (issue #351, architect ruling R1 on PR #1009), ' +
      'refused on every request carrying a line — the basket, quote requests, orders, quick order, ' +
      'shopping lists, returns, external pricing and the promotion preview. The noun is the ' +
      'request\'s line quantity, which no one module owns; the raisers are the error envelope reading ' +
      'the Zod issue `line-bounds.ts` tags and `carts` for a merged or packaging-unit line.',
  },
  TRANSACTION_CONFLICT: {
    tier: 'T3',
    reason:
      'A Postgres deadlock (`40P01`) or serialization failure (`40001`) (issue #2225), mapped at ' +
      'the HTTP error boundary to a retryable 409. The noun is a concurrent write no one module ' +
      'owns; the raiser is the error envelope. Lock order stays the primary fix; this is the safety net.',
  },
  DATABASE_BUSY: {
    tier: 'T3',
    reason:
      'No database connection came free in time, mapped at the HTTP error boundary to a 503 with ' +
      '`Retry-After`. The noun is the process\'s connection pool, which no one module owns; the ' +
      'raiser is the error envelope.',
  },
  REQUEST_ORIGIN_NOT_ALLOWED: {
    tier: 'T3',
    reason:
      'A state-changing, cookie-carrying request from a page outside the deployment\'s configured ' +
      'origins. The noun is where a request comes from, which the platform\'s HTTP layer judges for ' +
      'every route before any module sees it; no module owns it, and its raiser is that check ' +
      '(`request-origin.ts`).',
  },
  // `specs/176-command-hooks-outbox/` P2 — a Command's hook chain is the
  // platform's Command Bus, which no module owns.
  COMMAND_EXTENSION_UNCLAIMED: {
    tier: 'T3',
    reason:
      'Extension input on a Command that no present hook module on its action claims. The noun is ' +
      'the Command\'s hook chain, which the platform\'s Command Bus runs for every module; the hook ' +
      'module a key was meant for is named in the details, not owned by the code.',
  },
  COMMAND_HOOK_CYCLE: {
    tier: 'T3',
    reason:
      'A hookable action reappearing in its own hook chain, or nesting past the bound. The noun is ' +
      'the hook chain the Command Bus runs, which spans the owner and every hook module at once.',
  },
  COMMAND_HOOK_DATA_MISSING: {
    tier: 'T3',
    reason:
      'A Command declared hookable that supplied no hook data. The refusal is the Command Bus\'s, ' +
      'raised for whichever owner declared the action, so no one module owns it.',
  },
  COMMAND_FIELD_INPUT_MISSING: {
    tier: 'T3',
    reason:
      'A slot projection that reached a Command with no fieldInput. The refusal is the Command Bus\'s, ' +
      'raised for whichever owner registered the writer, so no one module owns it.',
  },
  RECORD_MERGE_SAME_RECORD: {
    tier: 'T3',
    reason:
      'A record-merge refusal: a merge naming one record as both survivor and loser (422). The noun is a record merge, which the platform runs for ' +
      'every host type (`organizations` today, `projects` next), so no host module may own it.',
  },
  RECORD_MERGE_RECORD_UNAVAILABLE: {
    tier: 'T3',
    reason:
      'A record-merge refusal: a merge of a record that is deleted, already merged or, as the survivor, rejected (409). The noun is a record merge, which the platform runs for ' +
      'every host type (`organizations` today, `projects` next), so no host module may own it.',
  },
  RECORD_MERGE_ALREADY_RUNNING: {
    tier: 'T3',
    reason:
      'A record-merge refusal: a start over a record another running merge holds a lock on (409). The noun is a record merge, which the platform runs for ' +
      'every host type (`organizations` today, `projects` next), so no host module may own it.',
  },
  RECORD_MERGE_PARTICIPATION_INCOMPLETE: {
    tier: 'T3',
    reason:
      'A record-merge refusal: a start while an effectively present module holds an undeclared reference to the host (409, the runtime twin of `check:merge-participation`). The noun is a record merge, which the platform runs for ' +
      'every host type (`organizations` today, `projects` next), so no host module may own it.',
  },
  RECORD_MERGE_PARTICIPANT_CONFLICT: {
    tier: 'T3',
    reason:
      'A record-merge refusal: a start a participant reports an unresolvable conflict for (409). The noun is a record merge, which the platform runs for ' +
      'every host type (`organizations` today, `projects` next), so no host module may own it.',
  },
  RECORD_MERGE_BUSY: {
    tier: 'T3',
    reason:
      'A record-merge refusal: a start while a participant has business in flight for the loser — an unsettled placement intent or a pending gateway payment (409, retryable). The noun is a record merge, which the platform runs for ' +
      'every host type (`organizations` today, `projects` next), so no host module may own it.',
  },
  RECORD_MERGE_IN_PROGRESS: {
    tier: 'T3',
    reason:
      'A record-merge refusal: a write naming the frozen loser of a running merge (409). The noun is a record merge, which the platform runs for ' +
      'every host type (`organizations` today, `projects` next), so no host module may own it.',
  },
  RECORD_MERGE_NOT_CANCELLABLE: {
    tier: 'T3',
    reason:
      'A record-merge refusal: a cancel after a step started (409). The noun is a record merge, which the platform runs for ' +
      'every host type (`organizations` today, `projects` next), so no host module may own it.',
  },
  RECORD_MERGE_NOT_RESUMABLE: {
    tier: 'T3',
    reason:
      'A record-merge refusal: a resume of a merge that does not need attention (409). The noun is a record merge, which the platform runs for ' +
      'every host type (`organizations` today, `projects` next), so no host module may own it.',
  },
  RECORD_MERGE_ACKNOWLEDGEMENT_REQUIRED: {
    tier: 'T3',
    reason:
      'A record-merge refusal: a start without the irreversible acknowledgement (422). The noun is a record merge, which the platform runs for ' +
      'every host type (`organizations` today, `projects` next), so no host module may own it.',
  },
  RECORD_MERGE_RESIDUE: {
    tier: 'T3',
    reason:
      'A record-merge refusal: a merge stopped because finalize still found rows naming the loser (recorded on the merge). The noun is a record merge, which the platform runs for ' +
      'every host type (`organizations` today, `projects` next), so no host module may own it.',
  },
  // `specs/189-command-middleware/` P1 — command middleware is a step of the
  // platform's Command Bus, which no module owns.
  COMMAND_ADMISSION_TIMEOUT: {
    tier: 'T3',
    reason:
      'An admission rule that did not answer in time. The noun is the Command Bus\'s admission step, ' +
      'which runs every contributing module\'s rules over every module\'s Commands; the middleware is ' +
      'named in the log, not owned by the code.',
  },
  COMMAND_ADMISSION_FAILED: {
    tier: 'T3',
    reason:
      'An admission rule that failed. The noun is the Command Bus\'s admission step, which spans every ' +
      'contributing module and every Command at once, so no one module owns it.',
  },
  COMMAND_MIDDLEWARE_REENTRY: {
    tier: 'T3',
    reason:
      'A command middleware that ran a Command. The refusal is the Command Bus\'s, raised for whichever ' +
      'module contributed the middleware, so no one module owns it.',
  },
  COMMAND_ERASURE_UNBOUND: {
    tier: 'T3',
    reason:
      'An erasure the Command Bus could not bind to its grant. The noun is the bus\'s erasure binding, ' +
      'which judges every module\'s erasure Commands and every Command carrying a grant, so no one ' +
      'module owns it.',
  },
  COMMAND_BUYER_SELF_SERVICE_UNBOUND: {
    tier: 'T3',
    reason:
      'A buyer-self-service claim the Command Bus could not bind to its grant. The noun is the bus\'s ' +
      'buyer-self-service binding, which judges every module\'s claiming Commands, so no one module owns it.',
  },
  COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND: {
    tier: 'T3',
    reason:
      'A buyer-self-service port call the platform\'s call check could not bind to a caller grant. The noun is ' +
      'the kernel\'s call-grant binding, which every owner port offering the option asks, so no one module owns it.',
  },
  // `specs/187-side-table-extensions/` B1 — the include is answered by the
  // platform for every extensible host, so no one module owns it.
  ENTITY_EXTENSION_UNCLAIMED: {
    tier: 'T3',
    reason:
      'An extension include no composed loader claims. The noun is the side-table include on a host ' +
      'read port, which the platform answers for all nine hosts and every extending module at once; ' +
      'the module the include names is in the details, not owned by the code.',
  },
  COMMAND_OUTBOX_NOT_DEAD: {
    tier: 'T3',
    reason:
      'A retry of a command outbox row that is not dead. The noun is the command outbox, the ' +
      'platform\'s own table of afterCommit deliveries for every module; the hook module a row ' +
      'is for is a column of the row, not the owner of the refusal.',
  },
  OUTBOUND_DESTINATION_NOT_ALLOWED: {
    tier: 'T3',
    reason:
      'A destination that is not a public address. The noun is an outbound destination, which the ' +
      'platform\'s guard judges for every module that stores one at once; the field is in the ' +
      'details, and the module that owns the field does not own the refusal.',
  },
  POLICY_EVALUATION_FAILED: {
    tier: 'T3',
    reason:
      'A policy evaluation the mechanism refused. The noun is a policy point\'s evaluation, which the ' +
      'platform runs for every owner and every participant at once; the point and the failed ' +
      'participants are in the details, not owners of the code.',
  },
  ORDER_STALE: {
    tier: 'T3',
    reason:
      'A batch reorder whose list is not the current one (issue #1560). The noun is an ordered ' +
      'configuration list, which `crm` (Opportunity statuses) and `tasks` (Task statuses and ' +
      'priorities) each own — two claimants, so by D-122 neither owns the code.',
  },
  PAGE_BUILDER_BLOCK_CSS_INVALID: {
    tier: 'T3',
    reason:
      'A block\'s custom CSS refused on save (`specs/195-page-builder-styling-gaps/` R-05). The noun ' +
      'is page-builder content, which `cms`, `blog` and `catalog` each store — three claimants, so ' +
      'by D-122 none of them owns the code.',
  },
  UNAUTHORIZED: {
    tier: 'T3',
    reason:
      'The absence of an authenticated identity, decided by the authentication hooks before ' +
      'any module\'s route runs. `auth`, `customer_accounts` and `api_keys` each own a way ' +
      'of establishing one; none owns the refusal that applies when none did.',
  },
  VALIDATION_FAILED: {
    tier: 'T3',
    reason:
      'The Zod refusal the platform raises for every route it validates, and the code the ' +
      'envelope returns from before translating anything — its `details.code` values are ' +
      'machine discriminators, not sentence keys, which is why it declares no tokens. ' +
      'Forty-three modules reuse it and none of them owns the schema layer.',
  },
  VERSION_CONFLICT: {
    tier: 'T3',
    reason:
      'The optimistic-concurrency refusal, which is a property of how this platform writes ' +
      'rather than of what is being written: nineteen modules raise it about nineteen ' +
      'different entities. D-126 also makes it the code `TRANSLATION_PROOF` is pinned to, ' +
      'so a module owning it would own that proof as well.',
  },

  // ---- A noun with two claimants or none (7), which is D-122's rule: a noun no
  // single module owns is platform-owned, and identical claimants are the proof.
  // Six of these are §2.5's list; `INVALID_TRANSITION` is D-122 in terms — it is
  // the code the ruling was written about.
  CURRENT_PASSWORD_INVALID: {
    tier: 'T3',
    reason:
      'The noun is an account password, and two modules own an account with one: ' +
      '`admin_users` for an operator and `customer_accounts` for a buyer. Both raise it, ' +
      'about their own kind of account, which is D-122\'s identical-claimants proof.',
  },
  EMAIL_ALREADY_REGISTERED: {
    tier: 'T3',
    reason:
      'Three claimants rather than two: `admin_users`, `customer_accounts` and ' +
      '`organizations` each enforce uniqueness of an e-mail address over their own table. ' +
      'The noun is the address, which none of the three owns.',
  },
  INVALID_CREDENTIALS: {
    tier: 'T3',
    reason:
      'The sign-in failure, raised by `customer_accounts` and by `mfa`\'s self-service ' +
      're-authentication. The word also names a different noun entirely — `credentials` ' +
      'owns stored integration credentials — so the code cannot be read as that module\'s ' +
      'either, which its manifest already says in place.',
  },
  TOKEN_INVALID_OR_EXPIRED: {
    tier: 'T3',
    reason:
      'The noun is a single-use token, and two modules mint one for unrelated purposes: ' +
      '`customer_accounts` for password reset and verification, `organizations` for ' +
      'invitations. The refusal is the same sentence for both and belongs to neither.',
  },
  TERMS_VERSION_STALE: {
    tier: 'T3',
    reason:
      'The noun is the accepted terms version, which is a property of the platform\'s ' +
      'consent record rather than of a module. Nothing raises it today, which under T10 is ' +
      'not evidence of an owner — ownership follows the noun, and no module claims this ' +
      'one. It is on the defect register as an unraised code, which is a separate question ' +
      'from whose it is.',
  },
  PRICE_UNAVAILABLE: {
    tier: 'T3',
    reason:
      'The noun "price" is claimed by `catalog` and by `price_lists` both, which is D-122\'s ' +
      'condition exactly. Nothing raises it — its one hit is a mention in `orders` — so ' +
      'there is no thrower to break the tie either. §2.4 records it as the one code in this ' +
      'block the sweep left explicitly unsettled: it is a register item, not a sweep item.',
  },
  INVALID_TRANSITION: {
    tier: 'T3',
    reason:
      'The code D-122 was written about. Two identical claimants — `orders` and `returns` ' +
      'both raise it about their own state machine — and the ruling promoted the ' +
      'demonstrated sentence to the platform and deleted both copies. Re-homing it now ' +
      'would reverse a ruling this sweep is not entitled to reopen.',
  },

  // ---- Declared generic before the sweep began (1).
  RATE_LIMITED: {
    tier: 'T3',
    reason:
      'The deleted chain named it in an explicit generic list rather than reaching it by ' +
      'fall-through, which makes it the counter-example `core-block-home.md` §1.3 uses: an ' +
      'explicit T3 declaration that happens to have one raiser today. `product_feeds` is ' +
      'that raiser; the noun is a request budget, which the platform imposes and no module ' +
      'owns.',
  },

  // ---- Spec 206 (WP-2) — module translation overrides (2).
  I18N_OVERRIDES_NOT_OFFERED: {
    tier: 'T3',
    reason:
      'A module manifest declaring `i18n.overridesDir` when it is not an overlay module. The noun ' +
      'is a manifest declaration, which the platform resolves for every module before any of them ' +
      'composes — the refusal names modules of any owner, so no module owns it.',
  },
  TRANSLATION_LANGUAGE_DISABLED: {
    tier: 'T3',
    reason:
      'A language code that is not an enabled translation language. The noun is a translation ' +
      'language, which `languages` (whether the row is active) and the platform\'s translation ' +
      'layer (whether any text is served in it) both claim — two claimants, so by D-122 neither owns it.',
  },

  // ---- Spec 206 (WP-3) — the translations editor (1).
  TRANSLATION_OVERRIDE_INVALID: {
    tier: 'T3',
    reason:
      'An override text the validator refuses. The noun is a translated text of a key, and the key ' +
      'belongs to whichever module ships it — every module\'s keys can be overridden, so the refusal ' +
      'is about texts of any owner and no module owns it. The platform\'s translation layer validates ' +
      'it with the contracts\' `validateOverride`.',
  },

  // ---- Spec 206 (WP-7) — the storefront surface (1).
  STOREFRONT_CATALOGUE_UNAVAILABLE: {
    tier: 'T3',
    reason:
      'The storefront key catalogue could not be read from the running storefront. The noun is the ' +
      'storefront\'s message catalogue, which the storefront app ships and the platform\'s translation ' +
      'layer copies — no backend module owns the storefront, so no module owns the refusal.',
  },
};
