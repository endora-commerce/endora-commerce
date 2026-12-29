# Contract: Admin UI, palette, i18n and documentation (feature 224)

`CRM/` = `packages/modules/crm/src/`. Every component is the admin kit's (`@endora-commerce/admin-kit/ui`,
`/components`) — `Badge`, `Switch`/toggle, `Input`, `FigureCard`, `EChart`, `Table` (Principle IX). The UX rules of
`.claude/skills/ux-laws/SKILL.md` apply; the designer agent reviews the four screens before PR 1 and PR 2 merge.

## 1. Workflow configuration (PR 1) — `CRM/admin/pages/workflow/StatusDialog.tsx`, `StatusesTable.tsx`

- Two fields, shown only while the dialog's kind is `open`:
  - **Alert threshold (days)** — integer 1–365, empty = no alert. Hint: the 24-hour sentence and "Changing it does not alert
    for opportunities already over it."
  - **Win probability (%)** (OQ-1, ruled) — integer 0–100, empty = none. Hint: "Used to weight the value of stalled
    opportunities in analytics."
- Switching the kind away from `open` clears both in the form (the server clears them too, FR-013).
- An edit sends only what changed (the dialog's existing rule, `StatusDialog.tsx:84-86`).
- The statuses table gains a column *Alert threshold* ("7 days" / "—").

## 2. List, board, opportunity screen (PR 1)

- `StallBadge` (new, `CRM/admin/components/StallBadge.tsx`): icon `Hourglass` + text "Stalled · 12 days in Offer sent
  (limit 7)"; the long form as the badge's accessible name, a short form ("Stalled 12 d") on a board card with the long one
  in `title` and `aria-label`. Days shown = `floor((now − enteredAt) / 24 h)`.
- `OverdueBadge`: icon `CalendarX` + "Overdue since 3 Dec".
- Never colour alone (WCAG 1.4.1); warning tokens of the kit.
- List (`OpportunitiesList.tsx`): the badges in the status cell; two toggles in the filter toolbar, *Stalled only*,
  *Overdue only*, carried in the URL (`?stalled=true`, `?overdue=true`) as the other filters are; saved views store them.
- Board (`OpportunityBoard.tsx`, `BoardCardFields.tsx`): the badges on the card; the two toggles; a column header line
  "3 stalled" when `stalledCount > 0`.
- Opportunity screen (`OpportunityTitle.tsx`): the two badges beside the status.
- New route `/crm/opportunities/stalled` → the list with *Stalled only* fixed on and a heading "Stalled opportunities";
  `requiredPermission: crm:read`.

## 3. Analytics (PR 2) — `CRM/admin/pages/AnalyticsPage.tsx`, `CRM/admin/pages/analytics/`

A section heading *Stalled opportunities* under the existing grid, with the sentence on what a day is and, once known,
"Recorded from {date}" (`stall-trend.firstRecordedAt`).

| Card | Chart (`<EChart>`, `aria-hidden`) | Table (the screen reader's carrier) |
| --- | --- | --- |
| `StalledNowCard` | horizontal bars: stalled count per group, overdue as a second series | group · stalled · stalled value per currency (full / weighted) · overdue · overdue value · both |
| `StallTrendCard` | stacked bars per period: crossed / silent | period · crossed · silent · value at stall per currency |
| `StallOutcomesCard` | stacked horizontal bars per group: won / lost / closed / moved on / still stalled | group · each outcome's count and value per currency |
| `TimeInStatusCard` (extended) | a `markLine` at each status's threshold | two columns: *Alert threshold*, *Over today's threshold* |

- A *Group by* `Select` (status, representative, source, organization) on the first and third cards.
- Money: one line per currency in a cell (`RepEffectivenessCard`'s `WonValue` pattern); weighted shown as "≈ 12 400,00 PLN
  weighted" only when non-null.
- Each card is its own read with loading / empty / failed state (`FigureCard`), as the page's other cards.
- Empty state for facts-based cards before the first fact: "Nothing recorded yet. Stalls are recorded from the moment a
  status has an alert threshold."

## 4. Command palette (Principle XVI)

| Id | Target | Permission | Condition | Weight |
| --- | --- | --- | --- | --- |
| `open-stalled-opportunities` (PR 1, new) | `/crm/opportunities/stalled` | `crm:read` | `whenSetting: { code: 'crm.quote_led_mode', equals: false }` | 327 |
| `open-crm-analytics` (PR 2, existing) | — | — | gains keywords `stalled`, `stuck`, `stale`, `idle` (English, manifest) and PL keywords via its `keywordsKey` | — |

Icon `Hourglass` — add to `KnownIconNameSchema` (`packages/contracts/src/admin-actions.ts`) and
`admin/src/lib/admin-actions/icon-map.ts` in the same PR if absent (`module-admin-surfaces.md` palette item 4). The new
route is covered by the new action (palette-coverage item 7). Quote-led mode (OQ-9, ruled): no stalled action — the
board's *Stalled only* toggle, and the analytics action's keywords in PR 2.

## 5. i18n — `packages/modules/crm/i18n/en.json` and `pl.json` (flat keys)

PR 1:

| Key | en | pl |
| --- | --- | --- |
| `workflow.field.stallThresholdDays` | Alert threshold (days) | Próg alertu (dni) |
| `workflow.field.stallThresholdHint` | Days are 24-hour periods counted from the moment an opportunity enters this status. Changing the value does not alert for opportunities already over it. | Dzień to okres 24 godzin liczony od chwili, w której szansa weszła w ten status. Zmiana wartości nie wysyła alertów o szansach, które już ją przekroczyły. |
| `workflow.field.winProbability` | Win probability (%) | Prawdopodobieństwo wygranej (%) |
| `workflow.field.winProbabilityHint` | Weights the value of stalled opportunities in analytics. | Służy do ważenia wartości utkniętych szans w analityce. |
| `workflow.col.stallThreshold` | Alert threshold | Próg alertu |
| `workflow.stallThreshold.value` | {duration} | {duration} |
| `opportunity.stall.badge` | Stalled · {duration} in {status} (limit {limit}) | Utknęła · {duration} w statusie {status} (limit {limit}) |
| `opportunity.stall.badgeShort` | Stalled {days} d | Utknęła {days} d |
| `opportunity.overdue.badge` | Overdue since {date} | Po terminie od {date} |
| `opportunity.list.filter.stalled` | Stalled only | Tylko utknięte |
| `opportunity.list.filter.overdue` | Overdue only | Tylko po terminie |
| `opportunity.stalled.title` | Stalled opportunities | Utknięte szanse |
| `board.column.stalledCount` | {count} stalled | Utknięte: {count} |
| `notifications.stalled.title` | Opportunity {number} has passed the alert threshold of {status} ({days} d) | Szansa {number} przekroczyła próg alertu statusu {status} ({days} d) |
| `notifications.stalledUnassigned.title` | Opportunity {number} has passed the alert threshold of {status} ({days} d) and nobody usable is assigned to it | Szansa {number} przekroczyła próg alertu statusu {status} ({days} d), a nikt, kto może się nią zająć, nie jest do niej przypisany |
| `notifications.stalledDigest.title` | {count} opportunities have stalled | Utknięte szanse: {count} |
| `notifications.stalledDigestUnassigned.title` | {count} opportunities have stalled; nobody usable is assigned to {unassigned} of them | Utknięte szanse: {count}; do {unassigned} z nich nie jest przypisany nikt, kto może się nimi zająć |
| `opportunity.stall.tooltip` | A day is a 24-hour period counted from the moment the opportunity entered this status. | Dzień to okres 24 godzin liczony od chwili, w której szansa weszła w ten status. |
| `actions.openStalledOpportunities.label` | Stalled opportunities | Utknięte szanse |
| `actions.openStalledOpportunities.description` | Open the opportunities that have been in one status longer than its alert threshold | Otwórz szanse, które są w jednym statusie dłużej, niż pozwala jego próg alertu |
| `actions.openStalledOpportunities.keywords` | stalled, stuck, idle | utknięte, zastój, bezczynne, przeterminowane |
| `auditLog.crm.status.set_stall_threshold` | Set the alert threshold of an opportunity status | Ustawiono próg alertu statusu szansy |
| `errors.CRM_WORKFLOW_INVALID.stall_threshold_not_open` | Only an open status can have an alert threshold or a win probability. | Próg alertu i prawdopodobieństwo wygranej może mieć tylko status otwarty. |

No plural forms: the module's bundles carry none (`grep _one|_few i18n/*.json` is empty), so the strings avoid them.
`{duration}` and `{limit}` are worded on the client with `Intl.NumberFormat(…, { style: 'unit', unit: 'day' })`, as
`CRM/admin/lib/analytics-format.ts:11-29` words durations; the bell sentence uses the abbreviation `d`, which reads in both
languages, because a bell param is resolved per reader and cannot carry a pre-worded plural.

PR 2: `analytics.stall.*` (section title, the day sentence, "Recorded from {date}", the three cards' titles, descriptions,
column headers, group-by options, outcomes `won|lost|closed|movedOn|stillStalled`, `crossed|silent`, empty states),
`analytics.status.col.threshold`, `analytics.status.col.overThreshold`, `analytics.status.thresholdNote`, `opportunity.source.{manual,order,quote_request}`
if not present, and `actions.openCrmAnalytics.keywords` extended (`utknięte, zastój`). Every key in both files
(`registered-bundles-shape.test.ts`).

## 6. Documentation

- English: `packages/modules/crm/docs/crm.md` — a section *Stalled opportunities* (the definition, what a day is, the
  threshold, who is told and when not, the baseline/late/digest rules, the marks and filters) in PR 1; *Stall analytics*
  (the figures, what history before the upgrade cannot show, weighting) in PR 2.
- Polish: `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/crm.md` — the same sections, same PRs
  (`docs/docs/contributing/documentation-i18n.md`).
- No relative link to a sibling module's page or above the modules category (`module-documentation.md` 1a, 1b).
