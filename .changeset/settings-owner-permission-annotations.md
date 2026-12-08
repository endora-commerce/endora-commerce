---
"@endora-commerce/mod-crm": patch
"@endora-commerce/mod-tasks": patch
"@endora-commerce/mod-search": patch
"@endora-commerce/mod-invoice-ledger": patch
"@endora-commerce/mod-transactional-emails": patch
"@endora-commerce/mod-cms": patch
"@endora-commerce/mod-price-lists": patch
"@endora-commerce/mod-assets-library": patch
"@endora-commerce/mod-forms": patch
"@endora-commerce/mod-google-analytics": patch
"@endora-commerce/mod-linkedin-ads": patch
"@endora-commerce/mod-newsletter": patch
---

These modules' settings manifests declare `readPermission` / `writePermission` on the settings their own screens guard, with the codes those screens already ask for, so the generic Settings screen asks for the same codes on top of `settings:read` / `settings:write`. A role that holds only `settings:read` or `settings:write` no longer sees, or no longer edits, them there; grant the module's permission:

- `crm.board_card_fields`: see `crm:read`, change `crm:configure`.
- `tasks.board_card_fields`, `tasks.time_zone`: see `tasks:read`, change `tasks:configure`.
- `search.llm.enabled`, `search.llm.embedder_credentials`: change `search:write` (seeing stays on `settings:read`).
- `invoice_ledger.numbering.mode`, `invoice_ledger.ksef.routing`: see `invoice_ledger:read`, change `invoice_ledger:write`.
- The four `transactional_emails` branding settings (`logo_asset_id`, `accent_color`, `header_block_code`, `footer_block_code`): see `transactional_emails:read`, change `transactional_emails:write`.
- `cms.page_builder.color_palette`, `cms.page_builder.translation.llm_credentials`: see `cms.read`, change `cms.write`.
- `pricing.show_list_price`: see `price_lists:read`, change `price_lists:write`.
- `assets.s3.bucket`, `assets.s3.access_key_id`, `assets.s3.secret_access_key`, `assets.s3.endpoint`, `assets.gcs.bucket`, `assets.gcs.service_account_json`: see `assets.read`, change `assets.write`.
- `forms.captcha_secret_key`: see `forms:read`, change `forms:write`.
- `google_analytics.server_side_api_secret`: see `google_analytics:read`, change `google_analytics:write`.
- `linkedin_ads.access_token`: see `linkedin_ads:read`, change `linkedin_ads:write`.
- `newsletter.email_credentials`: see `newsletter:read`, change `newsletter:write`.

`LINKEDIN_ADS_READ_PERMISSION` and `LINKEDIN_ADS_WRITE_PERMISSION` are unchanged; they are now declared before the settings manifest that names them.
