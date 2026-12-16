# Contract: admin surfaces — kit capabilities and CRM contributions

Research R-11. Kit and contracts changes are **stream B**; CRM's use of them is **stream C**.
This file amends `specs/197-universal-record-tabs/contracts/record-tab-hosts.md` with RT16 and
RT17 (a dated amendment line is added there in T059).

## 1. `whenSetting` on gated surfaces (contracts + admin-kit + admin-shell + settings)

```ts
// CT/settings.ts — SettingManifestEntrySchema
/** Published to every admin session as a surface flag (booleans only, global value). */
surfaceFlag: z.boolean().optional(),
// refined: surfaceFlag: true requires valueType 'boolean' and defaultValue: false
// (SURFACE_FLAG_DEFAULT) — the value an unknown flag reads as.

// The effective-state payload the shell reads for module presence gains:
surfaceFlags: SurfaceFlagsSchema.optional(),       // code → global value, declared flags only
// Optional on the wire (an older server omits it), always sent by this one: an absent payload
// reads as "no flags", and every flag it does not carry reads as its declared default, false.

// CT/admin-contributions.ts and CT/admin-actions.ts
export const SurfaceSettingConditionSchema = z.object({
  code: settingCodeSchema,
  equals: z.boolean(),
}).strict();
// optional `whenSetting` on AdminNavDeclarationSchema, ModuleActionSchema and every zone
// contribution (zoneComponent, recordTabComponent, recordTabForward options)
```

- Evaluated by `surfaceConditionHolds` (`CT/settings.ts`), the one predicate: the admin's
  `useSurfaceVisibility` (`packages/admin-kit/src/lib/surface-visibility.ts`, after presence and
  permission) and the palette's server filter (`admin_actions`) both call it.
- **An unknown flag reads as its declared default, `false`** (maintainer review, 2026-12-12; this
  replaces the original fail-closed rule). Unknown means: the payload lacks the flag (owner absent,
  its read failed), the payload has no `surfaceFlags` (an older backend), presence has not loaded
  or its fetch failed, or — on the server — the flags read failed. So a surface asking
  `equals: false` (CRM's classic *Opportunities* entries) behaves exactly as before the flag
  existed, and one asking `equals: true` (the quote-led surfaces) is shown only while the flag is
  known to be on. The default is pinned rather than carried per condition: the schema refuses a
  `surfaceFlag` whose `defaultValue` is not `false`, so the client needs no manifest to know it and
  no condition can disagree with its declaration.
- The composer refuses a `whenSetting.code` that no manifest declares with `surfaceFlag: true`
  (`whenSetting-undeclared`).
- **Refresh.** The session reads the flags with module presence. A write on the Settings page
  refreshes them in that session (nav, palette, zones follow at once); any other session sees the
  change after its next reload.
- The payload is refreshed whenever the presence payload is (the shell's existing re-read after a
  settings write); a changed flag re-renders the sidebar and palette without reload.
- Contract-surface rows: the new optional fields are *Manifest extension fields*/declaration
  fields — `stable`, `write`, compatible addition.

## 2. Record-tab `available` (RT16)

```ts
// RecordTabComponentOptions<Z>
readonly available?: () => Promise<{ readonly default: RecordTabAvailability<Z> }>;
export type RecordTabAvailability<Z extends AdminZoneName> =
  (props: AdminZoneProps<Z>, signal: AbortSignal) => Promise<boolean>;
```

Rules: imported only for a tab that passed presence, permission, `whenSetting` and `match`;
run once per props *value*; the tab is drawn only after `true`; pending, `false` or a rejection →
not drawn, no error shown, a development warning on rejection; `?tab=<id>` while not drawn opens
`defaultTab` with the address unchanged (RT12); no count is loaded before `true`.

## 3. Record-tab `forward` (RT17)

```ts
export function recordTabForward<To extends RecordTabZoneName, From extends RecordTabZoneName>(
  zone: To,
  options: ZoneComponentOptions & {
    readonly from: From;
    readonly resolve: () => Promise<{ readonly default: (props: AdminZoneProps<To>, signal: AbortSignal) => Promise<AdminZoneProps<From> | null> }>;
  },
): AdminZoneContribution;
```

Rules: `useRecordTabZone(To, props)` adds, after its own contributions, the visible contributions
of `From` (each judged by its own presence, permission, `whenSetting` and `match`, the `match`
against the resolved props), rendered and counted with the resolved props; `null` → none. The
forwarding contribution's own gates apply first. Ids keep their own; reserved or duplicate ids are
dropped as today (a forwarded tab never displaces a direct one). Forwarding is one level: a
forward of a forward is ignored. Each forwarded tab carries its **own** module's `data-module`.
`check:admin-zones` lists forwards as zone → from → module.

## 4. Host test additions (kit's own tests, plus RT14 host tests unchanged)

`admin/test/kit/kit-record-tab-zone-available.test.tsx` and `-forward.test.tsx` (the kit's tests live in `admin/test/kit/`): `available` true/false/pending/
rejected, `?tab=` to an unavailable tab, no count before `true`; forward with resolved/null props,
reserved-id collision, module off on either axis for the forwarder and the forwarded, permission
missing, `whenSetting` false. `admin/test/kit/kit-surface-visibility.test.tsx`: flag true/false/missing,
no `surfaceFlags` in the payload, presence loading and its fetch failed (missing reads as `false`).

## 5. CRM contributions (stream C, `CRM/admin/index.ts`)

| Surface | Declaration | Condition |
|---|---|---|
| nav *Opportunities* (`/crm/opportunities`) | existing | `whenSetting { crm.quote_led_mode: false }` |
| nav *Quotes board* (`/crm/board`, icon `PanelLeft`, weight 100) | new | `whenSetting … true`, `crm:read` |
| palette `open-opportunities`, `new-opportunity` | existing | `whenSetting … false` |
| palette `open-quotes-board` (`/crm/board`) | new | `whenSetting … true`, `crm:read` |
| palette `open-opportunity-board` | existing | `whenSetting … false` |
| `quote_request.detail.tabs` `crm.events`, `crm.notes`, `crm.messages`, `crm.attachments`, `crm.history` (weights 10–50) | new `recordTabComponent` | `crm:read`, `whenSetting … true`, `available` = `zones/quote-pairing.ts` |
| `recordTabForward('quote_request.detail.tabs', { from: 'opportunity.detail.tabs' })` (weight 60) | new | `crm:read`, `whenSetting … true`, `resolve` = same module |
| `quote_request.detail.sidebar` `QuoteRequestOpportunity` | existing component, mode-aware | in the mode: stage, owner, value, payer, tags (editable, `crm:write`), custom fields (editable); no link/create/open; "no sales record" otherwise (FR-023, FR-024) |
| `order.detail.sidebar`, `organization.detail.sales` | existing | rows of a quote's opportunity name the quote and lead to it; no create/link in the mode |
| Workflow configuration section *Quote triggers* (`/crm/workflow/quote-triggers`) | new section in `workflow-sections.ts` | shown only in the mode (`whenSetting` on the section's nav/tab list; the route answers the off state with the API's 409) |

`zones/quote-pairing.ts` holds one in-flight request per quote id (shared by the six probes) to
`GET quote-requests/:id/pairing` and maps `created` (or `legacy`) → `{ opportunityId }`.

The tab panels (`zones/QuoteRequestCrmTab.tsx`) load the opportunity detail once per quote and
render the existing tab components (`pages/opportunity-detail/tabs/*`) with the same
`OpportunityTabProps`; writes go through the existing routes (RT13: immediate, `ImmediateBadge`).
`HistoryTab` adds the trigger outcomes (unmapped are not shown; skipped and ignored are).

## 6. Pages that change in the mode

- `/crm/opportunities` list view → redirects to the board view; `/new` → redirects to the board
  with a notice "Start a sale with a new quote" and a link to `/quote-requests/new`.
- Board header reads *Quotes board*; a card of a quote's opportunity shows the quote number,
  buyer and value and opens the quote page; drag between open stages only (the server is the gate,
  the board disables closing columns as drop targets for those cards).
- `/crm/opportunities/:id` of a quote's opportunity → `<Navigate>` to `/quote-requests/:quoteId`
  (keeping `?tab=` mapped: `events` → `crm.events`, …).
- Stage dialog offers the `closed` kind only in the mode (FR-056); a stage that has it shows it.
- `CreateFromOpportunity` actions hidden in the mode (FR-030).
- **A-4**: wherever a quote's opportunity would link to the quote page (board card, Organization
  and order panels, calendar, analytics drill-down, mentions, search), an operator without
  `rfqs:handle` sees the quote number as plain text, no link, nothing opened. One helper,
  `opportunityHref(summary, can)`, returns `null` then and the caller renders text.
- The quote page's CRM messages tab is labelled **Internal messages** (`crm.messages`), distinct
  from the customer's quote messages.
