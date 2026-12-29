# Contract: CRM admin API, setting, refusals and error codes

All routes under `/api/v1/admin/crm/`, inside CRM's gated route registration (Principle XVII).
Zod schemas in `CT/crm.ts` first.

## 1. Setting

```ts
// CRM/manifest.ts — CRM_SETTING_CODES.QUOTE_LED_MODE
{
  code: 'crm.quote_led_mode',
  name: 'One opportunity per quote (quote-led mode)',
  description: 'When on, every quote created after this is switched on gets its own sales opportunity, created and moved by the system: its stages follow the quote, its notes, messages, events and attachments are on the quote\'s page, and nobody creates or links an opportunity by hand. Quotes that already exist get none. Switching it off keeps every opportunity and its history. Off by default.',
  groupCode: 'crm',
  valueType: 'boolean',
  defaultValue: false,
  surfaceFlag: true,
}
```

Notice on `crm.auto_create_from_quote_requests` while the mode is on (setting notice registry):
"Included in quote-led mode: every new quote gets its own opportunity whatever this says."

## 2. New routes

| Method, path | Gate | Mode off | Answer |
|---|---|---|---|
| `GET quote-requests/:quoteRequestId/pairing` | `crm:read` | `200 { state: 'off' }` | `{ state: 'off' \| 'none' \| 'created' \| 'pending' \| 'failed' \| 'skipped' \| 'abandoned' \| 'detached', opportunityId?, legacy?: true }` — the caller must also hold the quote's read code (`crmOwnerReadChecks.quoteRequests`, else 404, research R-14 H-14); the quote is read first through `quoteRequestReadPort.findById` under the caller's scope; unseen → 404 `CRM_DOCUMENT_NOT_FOUND`. `legacy` for a pre-mode 1:1 link (hole H-10). |
| `GET quote-trigger-mappings` | `crm:configure` | 409 `CRM_QUOTE_LED_OFF` | `{ triggers: [{ code, label, owner, builtIn }], mappings: [{ triggerCode, opportunityStatusCode }] }`; seeds nothing (seeding runs on the settings change and in the sweep) |
| `PUT quote-trigger-mappings` | `crm:configure` | 409 `CRM_QUOTE_LED_OFF` | replaces the set; refusals `CRM_WORKFLOW_INVALID` tokens `trigger_mapping_unknown_status`, `trigger_mapping_unknown_trigger`, `trigger_mapping_duplicate` |

Quote-led mode also needs the Quote Requests module: with it absent, both mapping routes answer
409 `CRM_QUOTE_LED_OFF` with `details.reason = 'quote_requests_absent'` and the screen says so
(*Edge Cases*).

## 3. Changed routes (behaviour; shapes additive)

| Route | Change |
|---|---|
| `POST opportunities` | mode on → 409 `CRM_QUOTE_LED_MANAGED` `create` |
| `PATCH opportunities/:id` | quote's opportunity, mode on → `owner` / `value` / `managed_field` refusals (research R-10); `tagIds`, `customFieldValues` accepted |
| `POST opportunities/:id/assign` | quote's opportunity, mode on → `owner` |
| `POST/PATCH/DELETE opportunities/:id/links…` | mode on → `link` (any opportunity, FR-031/FR-036) |
| `POST opportunities/:id/transition` | quote's opportunity, mode on, either side not `open` → `closing_stage`; into the stage mapped to the `shared` trigger → `shared_stage` (added 2026-12-29) |
| `DELETE opportunities/:id` | quote's opportunity, mode on → `delete`, for every role (A-5); mode off → allowed, the pairing is `detached` first |
| `DELETE workflow/statuses/:code` | stage used by a trigger mapping → 409 `CRM_STATUS_IN_TRIGGER_MAPPING` (hole H-3) |
| `POST/PATCH workflow/statuses` | kind `closed` while mode off → `CRM_WORKFLOW_INVALID` `closed_kind_not_offered` (FR-056) |
| `GET opportunities/:id`, list, board, calendar, analytics drill-down, `documents/:kind/:id/opportunity` | add `payerOrganization?`, `quoteRequest?`, `quoteLed?` (omitted when empty) |
| `GET analytics/*` | `closed` excluded from won/lost splits; a `closed` count where a split is shown (research R-15) |

Every refusal writes nothing (one Command, refused before its first write) and is proved by a test
that sends the request directly (FR-035), and the same act through `OpportunityCommandPort`.

## 4. Error codes (CRM manifest `errorCodes`, sentences in `i18n/{en,pl}.json` `errors.<CODE>`)

```ts
{ code: 'CRM_QUOTE_LED_MANAGED', tokens: ['create', 'link', 'owner', 'value', 'managed_field', 'closing_stage', 'shared_stage', 'delete'] },
{ code: 'CRM_QUOTE_LED_OFF' },
{ code: 'CRM_STATUS_IN_TRIGGER_MAPPING' },
// CRM_WORKFLOW_INVALID gains tokens:
'trigger_mapping_unknown_status', 'trigger_mapping_unknown_trigger', 'trigger_mapping_duplicate', 'closed_kind_not_offered',
```

Sentences (en, the pl in the bundle): *create/link*: "Sales records follow quotes in this
installation. Create a quote instead." *owner*: "The owner follows the quote's assigned operator."
*value*: "The value is calculated from the quote and its order." *managed_field*: "This is set from
the quote." *closing_stage*: "The quote's progress sets this stage." *delete*: "This sales record
belongs to a quote and is removed only with the mode off."

Status codes: 409 for every `CRM_QUOTE_LED_*` (a state of the installation, not a malformed request).

## 5. Admin permissions

The mode is enforced by every route itself; the admin `whenSetting` flag only hides surfaces.
No route returns a pairing's `last_error` / `last_error_code`.


No new code. `crm:read` sees the quote tabs and the pairing; `crm:write` adds notes, messages,
events, attachments, tags and custom fields; `crm:configure` edits the trigger mapping.
