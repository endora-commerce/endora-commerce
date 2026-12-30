# Research: Quote decline reasons and customer change requests

**Measured on** `origin/master` `339b63960e`, release `0.117.0`, and compared again with master on 2026-12-28 (*Drift*, at the end). Shorthands: `CT` = `packages/contracts/src`,
`QR` = `packages/modules/quote_requests/src`, `CRM` = `packages/modules/crm/src/backend`,
`PJ` = `packages/modules/projects/src`. Prior specs are cited by number.

Each entry reads: decision, why, what was rejected.

## R-01 No announcement release is needed (FR-061)

**Decision.** The history kind `change_requested` and the event type `change-requested` ship in the same
release as the feature. The same pull request marks both sets `@extensible`, so the next addition is
announced already. T013 is a gate that measures this before the pull request may merge.

**Evidence that the rule does not cover these two sets.**

- The rule (D-302) licenses a new member in a *read position of a surface entry*: a port method's return,
  hook or outbox data, a zone's props (`backend/scripts/lib/contract-surface.ts`, header, lines 26–56 and
  90–108). `specs/conventions/contract-surface.md`, line 166 on, names what is "not on the list,
  deliberately": domain event payloads and HTTP API shapes, which Principle II versions.
- `RfqEventType` (`CT/quote-requests.ts` 204–241) and `QuoteRequestHistoryEntryKind` (421–450) are used
  only by HTTP reply schemas of that file. No port method, hook datum or zone prop reaches them: the quote
  zones pass ids (`CT/admin-contributions.ts` 1591–1613, 1864–1867).
- Precedent: `219` needed a marker first for the *status*, because `QuoteRequestRecord.status` is returned
  by `quoteRequestReadPort` (219 research R-01). The same release added the event type `superseded` and two
  history kinds with no announcement.

**What a reader does with an unknown value.** The storefront prints an unknown event type as it stands
(`storefront/lib/account/labels.tsx`, `quoteRequestEventLabel`). The admin history is typed by the kinds
and its test walks all of them (`admin/test/modules/quote_requests/RfqDetail.history.test.tsx`), so its
label is part of the same pull request. API clients read it in the release notes.

**The other sets.** CRM trigger codes are an open string (`CT/crm.ts` 1546); `BUILT_IN_QUOTE_TRIGGERS` is
a list with no closed alias. `QuoteRequestStatus` and `RfqStatus` do not change (DR-3). Record fields and
the port's `cancel` input only gain optional members, which the surface allows.

**Fallback.** T013 runs `check:release-intent -- --since v0.117.0` twice: with the two members only, then with the
markers too. A violation from the members: the markers ship alone in the next release and PR 2 waits for its tag. PR 4 and 8
are then split: their decline and cancel windows go on after PR 1 and 3, PR 5 follows both, and *Ask for a change* with its panel
waits with PR 2. A violation only from the markers: ship the members without them.

*Rejected:* announcing first anyway. It delays the feature one release for a rule that does not apply.

## R-02 The reasons list is this module's own table

**Decision.** Table `quote_decline_reasons`, `@GlobalEntity`, one service in `quote_requests`. It copies
the behaviour of the projects loss reasons, not the code:

| Behaviour | Model | Here |
| --- | --- | --- |
| Code derived with `slugify`, suffix `_2`, never changed | `PJ/backend/services/dictionary-service.ts`, `#freeCode` | same |
| No two default names alike, case ignored, archived included | `#assertNameFree`, 409 | same, plus a unique index on `lower(default_name)` |
| Writes take an advisory lock before they read names | `#lockDictionary` | same, and every write takes it (R-03) |
| Archive and restore write nothing when nothing changes | `#setArchived`, `skipAudit` | same |
| Delete refused while used, checked again in the Command | `#assertDeletable` | same |
| Built-in rows | `isSystem` | none: the list ships empty |
| `position` = last + 10 | `create` | same; gives the order of FR-005 |
| Name up to 120 characters | `PROJECT_DICTIONARY_NAME_MAX` | 120 |

*Rejected:* a shared dictionary helper in the platform. Two users do not justify it (Principle IV), and it
would touch `projects`, which spec 223 is changing. A setting holding a list: no foreign key, so no "used" check.

## R-03 Required reason: one advisory lock, taken before the quote row

**Decision.** The check runs inside the decline or cancel Command.

0. The refusals that are about the quote, in the order of R-05: not found first.
1. If the path requires a reason, or the input names one, take
   `pg_advisory_xact_lock_shared(hashtextextended('quote_requests.decline_reasons', 0))`, the repository's key pattern
   (`QR/backend/services/quote-request-list-view-service.ts` 210).
2. Read the named reason and whether an active one exists. Named but unknown or archived:
   `422 RFQ_DECLINE_REASON_UNAVAILABLE`. None named, one is active and the path requires it:
   `422 RFQ_DECLINE_REASON_REQUIRED`.
3. Then `lockUnchangedRow`, then the write.

Every write to the list takes the same lock exclusively. A decline therefore sees the list before or after
an add or an archive, never halfway, and the reason it names cannot be deleted under it. **Order: list
lock, then quote row.** List writes never lock a quote row: a delete runs only when no quote names the
reason, so the foreign key finds no row to lock. That count reads **past the tenant filter and the visibility setting** (system scope): a reason
used only by quotes the list manager may not see is still in use, and the foreign key would refuse anyway with a 500. `read committed` gives the statement after the lock a
fresh snapshot. Declines do not block each other.

**Who requires.** A flag of the Command, `requireDeclineReason`, set by the two HTTP paths and ignored for
an unshared draft, read from the row:

| Path | Requires | Accepts |
| --- | --- | --- |
| `POST /quote-requests/:id/reject-revision` | yes | yes |
| `POST /admin/quote-requests/:id/cancel`, shared quote | yes | yes |
| the same, unshared draft | no (DR-4) | yes |
| `quoteRequestCommandPort.cancel` (`services/quote-request-command-port.ts`) | never (DR-5) | yes |
| expiry, supersede, merge | not asked (FR-016) | no |

These are all the writers of `Canceled`: `quote-request-buyer-commands.ts` 553 and
`quote-request-admin-commands.ts` 380. The port runs the second one.

**Release safety.** The flag is turned on for each HTTP path by the pull request that ships that path's
picker (plan, *Delivery*). Until then the path accepts and stores a reason without requiring one. The screen that adds reasons comes last, after
both flags are on (FR-066, DR-19), so there is never an installation with a reason and a window that cannot send one.

**`reasonCode` as input** is `^[a-z0-9_]{1,64}$`, the database check. Anything else is a `400` and never reaches SQL or a log.

*Rejected:* a check in the route or service before the Command (an add in between is missed); `for share`
on the reason row alone (it does not see a reason being *added*); a check constraint (it cannot ask the list).

## R-04 "Being changed" is a moment and a number on the quote

**Decision.** Two columns: `change_requested_at` and `change_request_number`, which only grows. A quote is
being changed when **`change_requested_at` is set and the status is open** (*Pending* or *Created from
admin*). One function and one SQL fragment say so, and every reader uses them.

- The comment and the author stay in the history event `change-requested`; the latest one is the
  unanswered one. Nothing is stored twice.
- `awaiting_customer_revision_acceptance` becomes `false` while being changed and `true` again after the
  answer. Readers that know nothing of this feature then do not offer *Accept*.
- The draft guard stays shut: it also looks for an operator's revision (`services/draft-guard.ts`).

**Ending the state.** Only two writers must clear it, because only they leave the quote open:

| Event | Writer | Effect |
| --- | --- | --- |
| revision | `quote-request-admin-commands.ts`, modify (716) | clears; awaits already set there |
| shared quote that keeps this one open | new child Command in `share-command.ts`, only when the conditions below hold | clears, awaits, `version + 1` |
| approve, cancel, decline | the admin and buyer Commands | the status ends it |
| expiry | `rfq-expiry-worker.ts` 397 | the status ends it |
| superseded | `supersede-command.ts` 48 | the status ends it |
| order completes the quote | `order-completion-reactor.ts` 147 | the status ends it |

**Keep-open share.** The share already locks both quotes in one statement, in id order. Its select also reads `change_requested_at`. The child Command
`quote_request.end_change_request` runs only when all of these hold for the locked older quote: the choice is *keep open*; it is being changed; same
Organization; the sharer reaches it and sees it under 222, by the judgement that *close* uses today. The child takes the row `for update` itself
(already held in this transaction) and reads it again before it writes, so it is right on its own. In every other case nothing runs: no write, version, audit entry, event or refusal.
So an unanswered *Pending* request stays unacceptable (US2.12), an *Approved* one stays approved, and a hidden one stays being changed
with the share succeeding and saying nothing about it (US2.11).

No transition leads from a closed or accepted status back to an open one, so SC-006 holds by construction.

*Rejected:* a check constraint "set only while open". A writer that forgets to clear would then fail an
order's completion or stop the expiry sweep, to protect a badge. A new status: DR-3. A table of change
requests: history already holds them.

**Note on expiry.** The keep-open answer writes no history event on the older quote, so its expiry clock
still counts from the change request. Its validity date protects it as before.

## R-05 Asking for a change, and races

**Decision.** New Command `quote_request.request_change`, new route
`POST /api/v1/quote-requests/:id/request-change` with `{ expectedRevisionNumber, comment }`. It follows
`respondToRevision` (`services/rfq-service.ts` 1141): the same finder (`findVisibleForCustomer`), the same
people (no role permission guards accept or reject today), the same revision pin.

**Order of refusals, for decline, cancel, accept and change request (FR-065).**

1. Not found: `404`, the same body for an unknown, malformed, foreign, (customer) unshared or (admin) 222-hidden id. An operator may discard an unshared draft (FR-014). Judged on a plain read before any lock,
   as the share does since `dc3ada2421`.
2. Superseded, then the status and the change-request state, then the version or revision the caller read.
3. The list lock and the reason (R-03). Decline and cancel only.
4. The quote row's lock, and points 1 and 2 again on the locked row.

So a caller who may not see a quote learns neither its state, nor whether a change was requested, nor whether a reason is required. The body's own shape
(`400`: an empty comment, a malformed code) is checked first, as on every route: it is the same for every id.

For a change request point 2 reads: not superseded; open and awaiting an answer, else `409 RFQ_NO_OFFER_TO_CHANGE`; not being changed, else
`409 RFQ_CHANGE_ALREADY_REQUESTED` (tested before *awaiting*, which is false then); the revision the customer read, else `409 VERSION_CONFLICT`. A lapsed
validity date does not refuse.

**Accept** gains one guard, after not found and superseded and before its others: being changed, `409 RFQ_BEING_CHANGED`. It is needed because
`sellerHasOffered` (`rfq-service.ts` 1961) is true for every *Created from admin* quote, whatever awaits.
Decline is not guarded.

**First recorded wins.** Every transition bumps `version` and takes the row through `lockUnchangedRow`. The
loser would answer `VERSION_CONFLICT`. As 219 did for superseded, `lockUnchangedRow` gains an option by
which the customer's three answers read the locked row first and give its reason: being changed, already
requested, or no longer open. The operator's stale save keeps `VERSION_CONFLICT` (FR-037): the change request
bumped the version, and `If-Match` is compared. **`If-Match` stays optional**: a save without it is accepted, ends the state and
counts as the seller's answer. The Admin UI always sends it.

**Against a keep-open share** both orders end well. The request first: the share waits for the row, finds it being changed and answers it. The share first,
older quote awaiting: the share leaves the row as it is, and the waiting request then succeeds. The share first, older quote being changed: a request
that read it before the commit is refused as already requested; one that reads it after is a new request with the next number.

**Rate limit.** `request-change` takes the module's `preHandler` limiter of the draft edit (`QR/backend/routes.customer.ts` 39, 30 a minute per caller and
quote): it carries free text and can be repeated after every answer. Accept and decline stay under the platform's limiter only: either ends the quote, so each
succeeds once, and a refused one costs one read before any lock.

*Rejected:* counting a change request as a revision (nothing in the offer changed); allowing accept (OQ-3).

## R-06 Who closed the quote

**Decision.** Column `canceled_by` (`customer`, `admin`, null), written with *Canceled*. One rule fills it for old quotes (data-model §5):
the latest `canceled` event's valid `canceledBy`; else `admin` for an administrator actor, `customer` for a customer actor; else null.

**The read port is aligned.** `quote-request-read-port.ts` 183–203 (`#records`) falls back to `admin` for an event that names nobody. It now reads the column, and for a
null the event by the same rule, so it answers null there. This is compatible with the published contract: `QuoteRequestRecord.canceledBy` already
is `'customer' | 'admin' | null` and optional (`CT/quote-requests.ts` 1772). Only its comment, "`null` while not cancelled", gains "or when it is not recorded".

*What CRM does with the null.* `canceledTrigger` still answers `canceled` for a shared quote, so the card moves as before. `triggerReason` treats an unknown closer as a customer,
so the text is stored and **no longer published**. 209 wrote that rule for this case, and it is the safe side. Such quotes are old and closed; only a sweep that catches one up is affected.

**A row that has no answer.** `20260503T141344_quote_requests_workflow` turned the legacy status `rejected`
into *Canceled* and wrote no event, and its event table allows an entry with no actor (190–191). Such a quote stays null (DR-18): it matches neither
*declined* nor *cancelled*, the report counts it in the total under its own label, which is not a link, and the screens say that the quote was canceled without saying by whom.

*Rejected:* filtering through the event table (a join per list read, and the payload is not indexed);
calling all of them operator cancels (a guess).

## R-07 Input and output names

**Decision.** Writes and events name a reason by its permanent code: `reasonCode`. Today's `reason` keeps
its meaning, the comment (FR-012, FR-023). Replies carry `declineReason: { code, name }`, the name in the
response language from the live list, archived rows included (DR-7). History events store the code only and
the name is looked up at read time.

*Rejected:* the id as input (integrations keep codes across installations); a snapshot of the name (DR-7).

## R-08 E-mails keep working in edited templates

**Decision.** The variable `reason` becomes the composed text: `<name> – <comment>`, or whichever exists.
It is composed in one place, `facts()` of `services/notifications/channel-adapters.ts` (344), with the name
in the message's language. Templates an operator edited already use `reason`, so they show the name without
an edit (FR-022). The change-request e-mail is a new template with the variable `comment`.

*Rejected:* a second variable for the name: an edited template would never show it.

## R-09 Notifications of a change request

**Decision.** A new row `change_requested` in `notification-matrix.ts`, equal to `offer_rejected` (92):
customer e-mail to all, notification centre and push to all but the actor, admin bell to operators, no admin
e-mail. Source event `change-requested`. `quote_request_notifications.change` is `varchar(32)` without a
check, so no column changes. Recording is part of the Command and delivery is later, so a bell that is off
closes its own record and the change request stands (FR-063). The matrix contract of `179` gets an amendment
file, as `192` did.

## R-10 Free text: limits, escaping, readers

| Text | Limit | Written by | Read by |
| --- | --- | --- | --- |
| comment of a decline or cancel | 0–2000, trimmed | customer, operator | both sides; other modules by port and in-process event, as today |
| comment of a change request | 1–2000, trimmed | customer | both sides, through the quote and its history |
| reason name | 1–120 | list manager | everyone who reads the quote; signed-in customers through the list |

- **E-mail.** `{{var}}` is escaped in HTML and raw in text and subject
  (`packages/email-components/src/directives/directive-engine.ts` 9–10, 170). Neither text is put in a
  subject. No new raw output.
- **Screens.** React text nodes, `whitespace-pre-wrap`; never HTML.
- **Not in** the bell, push, notification centre, PDF, search, logs or the audit trail. The centre and bell
  sentences carry only the number.
- `rfq.change_requested.v1` carries no comment, only ids.
- Not offered to outbound webhooks; `rfq.canceled.v1` is not either, and stays so.
- **Audit** (`specs/conventions/audit-state.md` §1, §2): a dictionary code is allowed, free text and labels
  are not. `hasReason` keeps meaning "a comment was given". New keys: `declineReasonCode`,
  `changeRequestNumber`. The customer's decline records neither today and gains both `hasReason` and the code.
  The reasons list itself is platform-global configuration and may record names (§5).

## R-11 List filters and report share one definition

**Decision.** `services/quote-closure-filter.ts` holds the conditions; the list and the report build from it.

- *Declined by the customer*: status *Canceled* and `canceled_by = 'customer'`.
- *Cancelled by an operator*: status *Canceled*, `canceled_by = 'admin'`, shared with the customer.
- *Report population*: status *Canceled*, shared with the customer. Discarded drafts are out.
- *Closed in a period*: `canceled_at`, `expired_at` or `superseded_at`, by status, in the half-open
  interval of the chosen days. The vocabulary calls all three closed; a report link adds the status.
- *No reason given*: status *Canceled*, shared, `decline_reason_id` null.
- *A reason*: status *Canceled* and the reason of that code. **An unknown code matches nothing**: the code is resolved first, and no row gives a condition that is false, never
  `decline_reason_id is null`. After an order completes a cancelled quote the column stays, so the status is part of the condition.

**Visibility (FR-043).** The list keeps its conditions: the tenant filter plus `quoteVisibilityWhere`
(`rfq-admin-service.ts`, `listAll`). The report is raw SQL, which the tenant filter does not reach, so it adds
the reach constraint and `quoteVisibilitySql(await quoteVisibility.current())` itself, in the form of `rfq-admin-service.ts` 548–560: `orgConstraintFor()`, and
**when `reachesNoOrganization` holds, zeros without a query**, since an empty reach must never read as no restriction. A missing context
throws. SC-003 is a test: the same reader, the same period, report total = list total.

**Links.** The list opens on the scope *mine* unless the address says otherwise (`RfqList.tsx`, `scope` state) and
today reads only `scope`, `status`, `sharing` and custom fields from the address. The new filters are read from
the address too, and every report link carries `scope=all` and `status=Canceled`. *Closer not recorded* has no link: no filter names those quotes.

**Days.** `analytics.reporting_time_zone` through `reportingTimeZonePort`, `UTC` when `analytics` is off, as
`CRM/services/reporting-time-zone.ts` does. The range arithmetic is written again here, as CRM and Projects
did, because a module may not import another's internals. New manifest edge: `nonBindingDependencies`,
`degrades-without`, to `analytics`.

**Cost.** The report is one grouped read through a partial index on `canceled_at` for shared cancelled
quotes; the reasons are joined from a table of tens of rows. *Being changed* has a partial index. The same index serves the list's period filter
for shared *Canceled* quotes, and nothing else: a period over *Expired* or *Superseded*, or over unshared cancels, has no index of its own. T048
measures the report and each of those with a **selective** period (one week of a history of years) on 100 000 quotes. Threshold: a case that scans the whole table and takes over
200 ms gets a partial index on its own column in PR 6. None is added on a guess.

*Rejected:* counts from history events (they hold several entries per quote, and an order may have
completed it since); a cache or summary table (visibility differs per reader).

## R-12 The storefront's two sections

**Decision.** `GET /api/v1/quote-requests` takes an optional `section=current|closed`. With it, the answer is today's, narrowed to that section, plus
`counts` of both sections.
Without it the answer is today's, byte for byte (DR-13, SC-004). Both share one `where`
(`rfq-service.ts`, `#listSummaries`), so visibility cannot differ. Pages: `/quote-requests` and
`/quote-requests/closed`; a static segment wins over `[id]`, and an id is a uuid.

*Closed* = *Canceled*, *Expired*, *Superseded*. *Current* = everything else, written as "not closed", so a
status added later is shown first rather than hidden.

**No pager.** FR-038 asks for sections, counts, addresses and empty sentences. Today's list is not paged, and each section is shorter than it. A pager is a change of its own.

*Rejected:* splitting in the storefront from the full list (an API client gets no sections, and the open page reads both); a
second endpoint (two places for one visibility rule).

## R-13 CRM: triggers that repeat

**Problem.** A trigger settles once per opportunity: the unique partial index
`crm_quote_trigger_outcomes_opportunity_trigger_unique (opportunity_id, trigger_code)`
(`20261208T130308_crm_quote_led_mode.ts` 176). A customer may ask for a change many times.

The code of today names that index in `on conflict ("opportunity_id", "trigger_code") where "outcome" <> 'skipped'` (`CRM/services/quote-trigger-outcomes.ts` 33). If the index is
dropped or its columns change, every settled outcome of the old code fails: during a rolling deploy, and after a code rollback.

**Decision.** A new table `crm_quote_change_outcomes` for the two repeating triggers, with `occurrence` = the quote's `changeRequestNumber` and
a unique partial index over `(opportunity_id, trigger_code, occurrence)`. The existing table, its index and its statements do not change. The old
code never reads or writes the new table, so both releases run on one schema, in either order, without a stop. `writeQuoteTriggerOutcome` and the two
lookups choose the table by whether the trigger carries an occurrence.

*Cost accepted:* two tables with one shape, and the ordering rule below reads both. A unique index cannot span them, so the opportunity's row lock is what orders them.

*Rejected:* a column `occurrence` and a wider index in the existing table (breaks the old `on conflict`, and beside the old index a second occurrence is still refused); two releases, adding the index
and code first and dropping the old index later (delays the feature one release and still leaves the second release without a code rollback); a documented stop (costs downtime, and does not help a rollback);
the number inside `trigger_code` (`change_requested:3`: no migration, but a mapping lookup by an invented code and numbers parsed out of text).

| Trigger | Owed when the quote's record says |
| --- | --- |
| `change_requested`, n | open, being changed, number n |
| `change_answered`, n | open, awaiting the customer, not being changed, number n > 0 |

The event only wakes the handler; the record decides, as for every trigger of 209. So a late event for a state that
has passed moves nothing (FR-050), and the sweep's catch-up uses the same table.

**Out of order.** Two handlers may overlap. Under the opportunity's row lock, `change_requested` n is refused as settled
when `change_answered` with the same or a later number, a later `change_requested`, or a closing trigger
(`accepted`, `converted`, `rejected`, `canceled`, `expired`, `superseded`) is settled. The same holds for
`change_answered` n, later requests and closing triggers. Otherwise a card could stay in *Being changed* after the answer.

**Every outcome is written under that lock.** Today only an applied move is: `quote-trigger-service.ts` 146–151 records `ignored_closed`, `unmapped` and *already at the stage* through
`quoteTriggerOutcomeCommand` with no lock. A decline whose trigger is unmapped could then settle between the check and the move of a `change_requested`, which would put the card into *Being changed*
for good. So `quoteTriggerOutcomeCommand` takes the opportunity `for update`, for every trigger, and then judges again: already settled, overtaken, closed, already at the stage. Lock
order is unchanged: the opportunity, then its outcomes.

**Places that assume once per trigger:** `writeQuoteTriggerOutcome` (its `on conflict` target),
`settledQuoteTriggerOutcome`, `repeatsLatestSkip` (all `services/quote-trigger-outcomes.ts`; the last one also compares `occurrence`, or a refusal of request 2 would be taken for that of request 1), the callers in
`quote-trigger-service.ts`, `catchUp` included, and the call in `opportunity-transition-service.ts` 287–297.
`domain/opportunity-stall.ts` 155–160 asks only for closing triggers, which stay where they are, and does not change.

**Defaults.** The seed gains the open stage `being_changed` after `shared`, and two mappings. Its edges come from
`planQuoteLedSeed`, which joins every open stage to every target. An installation already seeded has the mark in
`crm_seed_marks` and gets nothing (FR-051). The new targets add edges only during a first seed.

**Events.** Revision: `rfq.modified.v1`, already subscribed. Change request: new `rfq.change_requested.v1`.
Keep-open share: the share's event names the new quote, so the child Command emits `rfq.change_answered.v1`
for the older one. A Command emits at most one event, which is one more reason for a child.

*Rejected:* deleting the settled row to let a trigger fire again (loses what happened, breaks retries).

## R-14 CRM lost reason

**Decision.** `QuoteRequestRecord` gains `declineReason: { code, defaultName, name }` with every language. CRM
picks the platform's default language and stores `<name> – <comment>`, or the trigger's sentence when there is
neither (`CRM/domain/quote-triggers.ts`, `triggerReason`). Published text: null for a customer, the stored text
for an operator's cancel, unchanged from 209.

**Length.** The outbound event allows 2000 characters (`CT/crm.ts` 1740), a comment alone may have 2000, and
FR-052 wants the event to equal the stored text. So the composed text is cut at 2000 with an ellipsis, in both.
The quote keeps the full comment.

*Rejected:* widening the published limit: a subscriber may rely on it.

## R-15 Permission and places

**Decision.** `rfqs:manage_decline_reasons` guards the five writes and the screen
`/quote-requests/decline-reasons`. Reading the list and the report asks for `rfqs:read` or `rfqs:handle`.
Report: `/quote-requests/decline-report`. Both have a palette action. A role with the new permission and
neither quote permission can manage the list: the read accepts the three codes.

The delete refusal *in use* tells its holder that some quote, perhaps one they may not see, uses a reason. It names
no quote and no number. Accepted: the holder administers platform configuration.

*Rejected:* reusing `rfqs:handle` (DR-10); a tab in the settings screen (it is module content, as in projects).

## R-16 Migrations

**Decision.** Three migrations, one per pull request that needs one: `quote_requests` reasons (PR 1),
`quote_requests` change requests (PR 2), the new `crm` table (PR 7). They follow
`20261216T084045_quote_requests_base_quote_chain.ts`: `lock_timeout` 3 s, the event scan into a temporary table before any
`alter`, a second pass after it, widened checks `not valid`, and a `down()` that refuses while the new data exists. Foreign key and new checks are
`not valid` too, and the partial indexes come after both passes. All three are additive, so the previous release runs on the new schema; what it leaves behind is repaired by the re-runnable SQL of data-model §5.

`canceled_by` and `updated_at`: the backfill writes neither `version` nor `updated_at`.

## R-17 Upgrade notes

`docs/docs/upgrading-an-instance/0.118.0.md` does not exist yet, and the release pull request creates it
(`specs/conventions/release-intent.md`). **Decision:** each pull request writes its note in its changeset and in the
module page. If the version page exists when the pull request is prepared, the note goes there as well, EN and PL.

## Drift on master, `339b63960e` to 2026-12-28

- `dc3ada2421`, `share-command.ts`: a share now judges reach and 222 visibility on the plain read, before any lock, and again on the locked row. The keep-open and close logic is
  the same, so R-04 stands; its line numbers move by about 9. R-05 takes over the pattern.
- R-10: `directive-engine.ts` has not changed. `audit-state.md` gained a rule for value stores (#1031), which this feature does not use; §1, §2 and §5 are as cited.
- `packages/modules/crm` and `packages/platform/src/commands` have not changed.
- Shared files moved and need a rebase, no design change: `CT/{errors,admin-contributions}.ts`, `storefront/lib/commerce-errors.ts`, `storefront/lib/i18n/messages/account.ts`,
  `openapi-baseline.json`, `migrations-registry.generated.ts` (regenerate).

## Not verified

- `check:release-intent` was not run (T013 does).
- Query plans were not measured (T048 does).
- Principles II, XIII and the text of XVII in the convention document were read; the other principles through their
  summary in `AGENTS.md`.
