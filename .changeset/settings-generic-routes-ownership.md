---
"@endora-commerce/mod-settings": minor
---

The generic settings routes respect the module a setting belongs to.

- **Hidden settings are not served by the generic routes.** `GET /api/v1/admin/settings/:code`, `PUT …/:code/value` and `DELETE …/:code/values` answer `404 SETTING_NOT_REGISTERED` for a setting declared `hidden: true`, as the list already left it out. The owning module's own screen, and `settingsReadPort` / `settingsAdminService` in process, are unchanged.
- **A declared `readPermission` / `writePermission` is required on top of `settings:read` / `settings:write`.** `GET …/:code` answers `403` without the read permission; `PUT` and `DELETE` answer `403` without the write permission. In `GET /api/v1/admin/settings`, a setting the caller may not read is left out, and one it may not change is returned with `editable: false` and `missingWritePermission`. The Settings screen shows such a row read-only, with a line naming the permission.
- **A declared code the platform does not know refuses the boot**, naming the setting and the code. The known codes are the core permission catalogue plus every composed module manifest's `permissions`.

A role that holds only `settings:read` / `settings:write` therefore no longer sees, or no longer edits, the settings whose manifests declare these fields; grant it the owning module's permission. The settings and the permission for each are listed in the 0.115.0 upgrade notes (*The generic settings routes respect the owning module*):

| Setting | To see it | To change it |
| --- | --- | --- |
| `crm.board_card_fields` | `crm:read` | `crm:configure` |
| `tasks.board_card_fields`, `tasks.time_zone` | `tasks:read` | `tasks:configure` |
| `search.llm.enabled`, `search.llm.embedder_credentials` | `settings:read` alone | `search:write` |
| `invoice_ledger.numbering.mode`, `invoice_ledger.ksef.routing` | `invoice_ledger:read` | `invoice_ledger:write` |
| `transactional_emails.logo_asset_id`, `.accent_color`, `.header_block_code`, `.footer_block_code` | `transactional_emails:read` | `transactional_emails:write` |
| `cms.page_builder.color_palette`, `cms.page_builder.translation.llm_credentials` | `cms.read` | `cms.write` |
| `pricing.show_list_price` | `price_lists:read` | `price_lists:write` |
| `assets.s3.bucket`, `assets.s3.access_key_id`, `assets.s3.secret_access_key`, `assets.s3.endpoint`, `assets.gcs.bucket`, `assets.gcs.service_account_json` | `assets.read` | `assets.write` |
| `forms.captcha_secret_key` | `forms:read` | `forms:write` |
| `google_analytics.server_side_api_secret` | `google_analytics:read` | `google_analytics:write` |
| `linkedin_ads.access_token` | `linkedin_ads:read` | `linkedin_ads:write` |
| `newsletter.email_credentials` | `newsletter:read` | `newsletter:write` |
